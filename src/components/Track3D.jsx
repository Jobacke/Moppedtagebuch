import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import { Play, Pause, RotateCcw, Download, Compass, Video, Eye, Mountain, Layers } from 'lucide-react';
import {
    buildTrackProjection,
    buildTerrainGrid,
    fetchSurroundingDem,
    sampleTerrainAtScene,
    generateDioramaStl
} from '../utils/terrain3d';
import { STYLE_PHASES } from '../utils/rideCoach';

const COLOR_MODES = [
    { key: 'style', label: 'Fahrstil' },
    { key: 'lean', label: 'Schräglage' },
    { key: 'speed', label: 'Tempo' },
    { key: 'dynamics', label: 'Bremsen / Zug' },
    { key: 'coach', label: 'Coach-Stellen' },
];

const CAM_MODES = [
    { key: 'orbit', label: '3D-Relief', icon: <Compass size={14} /> },
    { key: 'chase', label: 'Mitflug', icon: <Video size={14} /> },
    { key: 'top', label: 'Aufsicht', icon: <Eye size={14} /> },
];

const EXAG_OPTIONS = [
    { val: 1.2, label: '1×' },
    { val: 2.2, label: '2×' },
    { val: 3.6, label: '3,5×' },
];

const SPEED_OPTIONS = [1, 5, 15, 30];

const rgbCss = (c) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
const rgbUnit = (c) => [c[0] / 255, c[1] / 255, c[2] / 255];
const PHASE_RGB = STYLE_PHASES.map((p) => rgbUnit(p.color));

// Legenden für die übrigen Farbmodi (Fahrstil-Legende wird mit Anteilen dynamisch gebaut)
const MODE_LEGENDS = {
    lean: [
        { color: [201, 206, 212], label: '< 10°' },
        { color: [243, 197, 82], label: '10–20°' },
        { color: [255, 146, 64], label: '20–28°' },
        { color: [255, 84, 84], label: '> 28°' }
    ],
    speed: [
        { color: [108, 128, 156], label: '< 40 km/h' },
        { color: [201, 206, 212], label: '40–75' },
        { color: [243, 197, 82], label: '75–115' },
        { color: [255, 92, 84], label: '> 115' }
    ],
    dynamics: [
        { color: [255, 88, 88], label: 'Bremsen' },
        { color: [200, 206, 214], label: 'Rollen / konstant' },
        { color: [111, 211, 155], label: 'Beschleunigen' }
    ],
    coach: [
        { color: [111, 211, 155], label: 'Vorbild-Kurve' },
        { color: [255, 112, 107], label: 'Lernstelle' },
        { color: [245, 199, 82], label: 'Hinweis' }
    ]
};

/** Kurvennote → Farbe der Schräglagen-Fächer (grün = sauber, gold = ok, rot = unruhig). */
function qualityHex(q) {
    if (q >= 85) return 0x6fd39b;
    if (q >= 70) return 0xf3c552;
    return 0xff6b6b;
}

function lerpRgb(c0, c1, f) {
    const t = Math.max(0, Math.min(1, f));
    return [
        (c0[0] + (c1[0] - c0[0]) * t) / 255,
        (c0[1] + (c1[1] - c0[1]) * t) / 255,
        (c0[2] + (c1[2] - c0[2]) * t) / 255
    ];
}

function colorForPoint(p, mode, calibratedLean, coachLookup, phases) {
    if (mode === 'style' && phases) {
        return PHASE_RGB[phases[p.idx]] || PHASE_RGB[0];
    }
    if (mode === 'speed') {
        const v = p.kmh || 0;
        if (v < 40) return lerpRgb([108, 128, 156], [201, 206, 212], v / 40);
        if (v < 75) return lerpRgb([201, 206, 212], [243, 197, 82], (v - 40) / 35);
        return lerpRgb([243, 197, 82], [255, 92, 84], (v - 75) / 40);
    }
    if (mode === 'dynamics') {
        const a = p.accel || 0;
        if (a <= -0.55) return lerpRgb([210, 214, 220], [255, 88, 88], (-a - 0.55) / 1.6);
        if (a >= 0.45) return lerpRgb([210, 214, 220], [111, 211, 155], (a - 0.45) / 1.4);
        return [0.78, 0.81, 0.84];
    }
    if (mode === 'coach') {
        const tag = coachLookup.get(p.idx);
        if (tag === 'ok') return [0.44, 0.84, 0.62];
        if (tag === 'warn') return [1.0, 0.44, 0.42];
        if (tag === 'info') return [0.96, 0.78, 0.32];
        return [0.52, 0.56, 0.61];
    }
    // Standard: Schräglage (Silber → Gold → Orange → Rot)
    const a = Math.min(35, Math.abs(calibratedLean ?? p.lean ?? 0));
    if (a <= 10) return lerpRgb([201, 206, 212], [214, 196, 140], a / 10);
    if (a <= 20) return lerpRgb([214, 196, 140], [243, 197, 82], (a - 10) / 10);
    if (a <= 28) return lerpRgb([243, 197, 82], [255, 146, 64], (a - 20) / 8);
    return lerpRgb([255, 146, 64], [255, 84, 84], (a - 28) / 7);
}

/**
 * Baut ein Sport-Tourer-Modell in Anthrazit Metallic mit Fahrer.
 * Lokales Koordinatensystem: vorne = +Z, oben = +Y, rechts = -X. Drehpunkt = Reifenaufstandslinie,
 * damit sich das Bike wie in echt um die Aufstandspunkte in die Kurve legt.
 */
function createBikeMesh() {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group(); // Neigt sich mit der Schräglage um die Längsachse (Z)
    root.add(tiltGroup);

    const paintMat = new THREE.MeshPhysicalMaterial({
        color: 0x2a2e33,
        roughness: 0.28,
        metalness: 0.85,
        clearcoat: 1,
        clearcoatRoughness: 0.12
    });
    const blackMat = new THREE.MeshStandardMaterial({ color: 0x121417, roughness: 0.55, metalness: 0.35 });
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x0c0d0f, roughness: 0.9, metalness: 0.05 });
    const chromeMat = new THREE.MeshStandardMaterial({ color: 0xcfd5dc, roughness: 0.18, metalness: 1 });
    const glassMat = new THREE.MeshStandardMaterial({
        color: 0x9fb4c8,
        roughness: 0.05,
        metalness: 0.2,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide
    });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xf4f7ff, emissiveIntensity: 1.2 });
    const brakeMat = new THREE.MeshStandardMaterial({ color: 0x5a1010, emissive: 0xff2a2a, emissiveIntensity: 0.25 });
    const suitMat = new THREE.MeshStandardMaterial({ color: 0x23272c, roughness: 0.7, metalness: 0.15 });
    const helmetMat = new THREE.MeshStandardMaterial({
        color: 0xf3c552,
        emissive: 0xf3c552,
        emissiveIntensity: 0.35,
        roughness: 0.25,
        metalness: 0.3
    });

    const add = (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0, parent = tiltGroup) => {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(x, y, z);
        m.rotation.set(rx, ry, rz);
        parent.add(m);
        return m;
    };

    // Räder: Reifen (Torus) + Felge (Scheibe), Achse entlang X
    const tireGeo = new THREE.TorusGeometry(0.047, 0.017, 10, 24);
    tireGeo.rotateY(Math.PI / 2);
    const rimGeo = new THREE.CylinderGeometry(0.036, 0.036, 0.014, 18);
    rimGeo.rotateZ(Math.PI / 2);
    for (const z of [0.125, -0.125]) {
        add(tireGeo, tireMat, 0, 0.064, z);
        add(rimGeo, chromeMat, 0, 0.064, z);
    }

    // Gabel (zwei Holme mit Lenkkopfwinkel) und Schwinge
    const forkGeo = new THREE.CylinderGeometry(0.0075, 0.0075, 0.15, 8);
    for (const x of [0.021, -0.021]) add(forkGeo, chromeMat, x, 0.13, 0.105, -0.32);
    const swingGeo = new THREE.BoxGeometry(0.012, 0.016, 0.13);
    add(swingGeo, blackMat, 0.024, 0.085, -0.065, -0.25);

    // Motorblock, Tank, Sitzbank, Heck, Verkleidung mit „Schnabel“ und Scheibe
    add(new THREE.BoxGeometry(0.062, 0.07, 0.09), blackMat, 0, 0.105, 0.01);
    const tankGeo = new THREE.CapsuleGeometry(0.034, 0.075, 6, 12);
    tankGeo.rotateX(Math.PI / 2);
    const tank = add(tankGeo, paintMat, 0, 0.172, 0.03);
    tank.scale.set(1.25, 1, 1);
    add(new THREE.BoxGeometry(0.052, 0.02, 0.1), blackMat, 0, 0.19, -0.06, 0.06);
    add(new THREE.BoxGeometry(0.05, 0.03, 0.08), paintMat, 0, 0.198, -0.135, 0.2);
    add(new THREE.BoxGeometry(0.072, 0.075, 0.06), paintMat, 0, 0.2, 0.108, -0.25);
    const beakGeo = new THREE.ConeGeometry(0.03, 0.06, 4);
    beakGeo.rotateX(Math.PI / 2);
    add(beakGeo, paintMat, 0, 0.165, 0.15, 0.25, 0, Math.PI / 4);
    add(new THREE.PlaneGeometry(0.06, 0.07), glassMat, 0, 0.262, 0.112, -0.55);
    add(new THREE.BoxGeometry(0.05, 0.016, 0.012), headMat, 0, 0.195, 0.142);
    add(new THREE.BoxGeometry(0.034, 0.014, 0.01), brakeMat, 0, 0.205, -0.178);

    // Auspuff rechts (lokal -X)
    const exGeo = new THREE.CylinderGeometry(0.013, 0.011, 0.085, 10);
    exGeo.rotateX(Math.PI / 2);
    add(exGeo, chromeMat, -0.036, 0.11, -0.11, 0.12);

    // Lenker + Spiegel
    const barGeo = new THREE.CylinderGeometry(0.006, 0.006, 0.15, 8);
    barGeo.rotateZ(Math.PI / 2);
    add(barGeo, blackMat, 0, 0.232, 0.075);
    const mirrorGeo = new THREE.BoxGeometry(0.022, 0.012, 0.004);
    add(mirrorGeo, blackMat, 0.055, 0.262, 0.085);
    add(mirrorGeo, blackMat, -0.055, 0.262, 0.085);

    // Fahrer – eigene Gruppe, damit er sich zusätzlich in die Kurve hängen kann (Drehpunkt = Sitz)
    const riderGroup = new THREE.Group();
    riderGroup.position.set(0, 0.2, -0.045);
    tiltGroup.add(riderGroup);
    const thighGeo = new THREE.CapsuleGeometry(0.014, 0.06, 4, 8);
    thighGeo.rotateX(Math.PI / 2);
    add(thighGeo, suitMat, 0.032, 0.005, 0.04, 0.35, 0, 0, riderGroup);
    add(thighGeo, suitMat, -0.032, 0.005, 0.04, 0.35, 0, 0, riderGroup);
    const torsoGeo = new THREE.CapsuleGeometry(0.03, 0.07, 6, 10);
    add(torsoGeo, suitMat, 0, 0.065, 0.015, 0.42, 0, 0, riderGroup);
    const armGeo = new THREE.CapsuleGeometry(0.009, 0.08, 4, 8);
    add(armGeo, suitMat, 0.042, 0.066, 0.08, -0.86, 0, 0, riderGroup);
    add(armGeo, suitMat, -0.042, 0.066, 0.08, -0.86, 0, 0, riderGroup);
    add(new THREE.SphereGeometry(0.031, 16, 14), helmetMat, 0, 0.138, 0.058, 0, 0, 0, riderGroup);
    add(new THREE.BoxGeometry(0.04, 0.014, 0.012), blackMat, 0, 0.138, 0.087, 0, 0, 0, riderGroup); // Visier

    // Phasen-Ring am Boden: Farbe zeigt die aktuelle Fahrstil-Phase (bleibt waagerecht)
    const haloGeo = new THREE.RingGeometry(0.1, 0.15, 32);
    haloGeo.rotateX(-Math.PI / 2);
    const haloMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false
    });
    const halo = new THREE.Mesh(haloGeo, haloMat);
    halo.position.y = 0.012;
    root.add(halo);

    root.scale.setScalar(1.25);
    root.userData = { tiltGroup, riderGroup, brakeMat, haloMat };
    return root;
}

/** Erzeugt Oberfläche + geschlossenen Sockel des 3D-Geländemodells mit Höhenlinien-Färbung. */
function buildDioramaGroup(proj, terrain, exaggeration) {
    const group = new THREE.Group();
    const { nx, nz, heights, minEle, maxEle } = terrain;
    const vertScale = proj.baseVertScale * exaggeration;
    const plinthH = 0.24;
    const eleRange = Math.max(30, maxEle - minEle);

    // Höhenlinien-Intervall je nach Gesamthöhenunterschied (25 m, 50 m oder 100 m)
    const contourStep = eleRange > 900 ? 100 : eleRange > 350 ? 50 : 25;

    const topGeo = new THREE.BufferGeometry();
    const vertCount = nx * nz;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);

    const xAt = (ix) => (ix / (nx - 1) - 0.5) * proj.sceneW;
    const zAt = (iz) => (iz / (nz - 1) - 0.5) * proj.sceneD;
    const yAt = (ix, iz) => plinthH + (heights[iz * nx + ix] - minEle) * vertScale;

    for (let iz = 0; iz < nz; iz++) {
        for (let ix = 0; ix < nx; ix++) {
            const k = iz * nx + ix;
            const ele = heights[k];
            const hNorm = Math.max(0, Math.min(1, (ele - minEle) / eleRange));
            positions[k * 3] = xAt(ix);
            positions[k * 3 + 1] = yAt(ix, iz);
            positions[k * 3 + 2] = zAt(iz);

            // Anthrazit-Metallische Höhenfärbung (Tal dunkel → Gipfel silbergrau) + feine Höhenlinien
            let r = 0.11 + hNorm * 0.22;
            let g = 0.12 + hNorm * 0.24;
            let b = 0.14 + hNorm * 0.27;

            const mod = ((ele % contourStep) + contourStep) % contourStep;
            const distToContour = Math.min(mod, contourStep - mod);
            const contourBand = Math.max(2.2, contourStep * 0.065);
            if (distToContour < contourBand) {
                const boost = (1 - distToContour / contourBand) * 0.11;
                r += boost;
                g += boost;
                b += boost * 1.08;
            }

            colors[k * 3] = r;
            colors[k * 3 + 1] = g;
            colors[k * 3 + 2] = b;
        }
    }

    const indices = [];
    for (let iz = 0; iz < nz - 1; iz++) {
        for (let ix = 0; ix < nx - 1; ix++) {
            const a = iz * nx + ix;
            const b = a + 1;
            const c = a + nx;
            const d = c + 1;
            indices.push(a, c, b, b, c, d);
        }
    }

    topGeo.setIndex(indices);
    topGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    topGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    topGeo.computeVertexNormals();

    const topMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.72,
        metalness: 0.22
    });
    group.add(new THREE.Mesh(topGeo, topMat));

    // Vier geschlossene Sockelwände + dunkle Bodenplatte ("CNC-Reliefblock")
    const wallPos = [];
    const pushQuad = (ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz) => {
        wallPos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
        wallPos.push(ax, ay, az, cx, cy, cz, dx, dy, dz);
    };

    // Süd (+Z, iz = nz - 1) & Nord (-Z, iz = 0)
    for (let ix = 0; ix < nx - 1; ix++) {
        const x0 = xAt(ix), x1 = xAt(ix + 1);
        const zS = zAt(nz - 1);
        pushQuad(x0, 0, zS, x1, 0, zS, x1, yAt(ix + 1, nz - 1), zS, x0, yAt(ix, nz - 1), zS);
        const zN = zAt(0);
        pushQuad(x1, 0, zN, x0, 0, zN, x0, yAt(ix, 0), zN, x1, yAt(ix + 1, 0), zN);
    }
    // West (-X, ix = 0) & Ost (+X, ix = nx - 1)
    for (let iz = 0; iz < nz - 1; iz++) {
        const z0 = zAt(iz), z1 = zAt(iz + 1);
        const xW = xAt(0);
        pushQuad(xW, 0, z0, xW, 0, z1, xW, yAt(0, iz + 1), z1, xW, yAt(0, iz), z0);
        const xE = xAt(nx - 1);
        pushQuad(xE, 0, z1, xE, 0, z0, xE, yAt(nx - 1, iz), z0, xE, yAt(nx - 1, iz + 1), z1);
    }

    const wallGeo = new THREE.BufferGeometry();
    wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallPos, 3));
    wallGeo.computeVertexNormals();
    const wallMat = new THREE.MeshStandardMaterial({
        color: 0x141619,
        roughness: 0.55,
        metalness: 0.45,
        side: THREE.DoubleSide
    });
    group.add(new THREE.Mesh(wallGeo, wallMat));

    // Dezenter Metall-Sockelrahmen unten
    const baseFrameGeo = new THREE.BoxGeometry(proj.sceneW + 0.08, 0.05, proj.sceneD + 0.08);
    const baseFrameMat = new THREE.MeshStandardMaterial({ color: 0x2b2f35, roughness: 0.35, metalness: 0.7 });
    const baseFrame = new THREE.Mesh(baseFrameGeo, baseFrameMat);
    baseFrame.position.y = -0.025;
    group.add(baseFrame);

    // Kleiner Nord-Pfeil an der Nordkante (-Z)
    const northCone = new THREE.ConeGeometry(0.11, 0.26, 4);
    northCone.rotateX(-Math.PI / 2);
    const northMesh = new THREE.Mesh(
        northCone,
        new THREE.MeshStandardMaterial({ color: 0xdfe3e8, roughness: 0.3, metalness: 0.8 })
    );
    northMesh.position.set(0, 0.04, -proj.sceneD / 2 - 0.24);
    group.add(northMesh);

    return { group, plinthH, vertScale };
}

/** Erzeugt ein gut lesbares Text-Schild (Canvas-Sprite) mit konstanter Bildschirmgröße. */
function makeLabelSprite(line1, line2, accentHex) {
    const W = 320;
    const H = 124;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const g = canvas.getContext('2d');
    const accent = `#${accentHex.toString(16).padStart(6, '0')}`;
    const r = 26;
    g.beginPath();
    g.moveTo(r, 4);
    g.arcTo(W - 4, 4, W - 4, H - 4, r);
    g.arcTo(W - 4, H - 4, 4, H - 4, r);
    g.arcTo(4, H - 4, 4, 4, r);
    g.arcTo(4, 4, W - 4, 4, r);
    g.closePath();
    g.fillStyle = 'rgba(16, 18, 21, 0.88)';
    g.fill();
    g.lineWidth = 5;
    g.strokeStyle = accent;
    g.stroke();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#f3f4f6';
    g.font = '800 48px -apple-system, "SF Pro Display", "Segoe UI", Roboto, sans-serif';
    g.fillText(line1, W / 2, 46);
    g.fillStyle = '#b9bfc6';
    g.font = '600 31px -apple-system, "SF Pro Text", "Segoe UI", Roboto, sans-serif';
    g.fillText(line2, W / 2, 92);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(0.17, 0.066, 1);
    sprite.center.set(0.5, 0);
    sprite.renderOrder = 20;
    return sprite;
}

/**
 * Schräglagen-Fächer am Scheitel jeder Kurve: Lot (weiße Linie) gegen maximale Schräglage (farbige Kante).
 * Die Farbe zeigt die Kurvennote des Coaches. Die wichtigsten Kurven bekommen zusätzlich ein Schild.
 */
function buildCornerGlyphs(proj, corners, coachMoments, getPointY) {
    const group = new THREE.Group();
    const labels = new THREE.Group(); // wird nur in der Nahansicht eingeblendet (siehe tick)
    group.add(labels);
    const pts = proj.projected;
    if (!corners?.length || pts.length < 3) return { group, labels };

    // Schilder: zuerst Coach-Stellen, dann die tiefsten Kurven – max. 5 und nie dicht nebeneinander
    const candidates = [];
    for (const m of coachMoments || []) {
        const ci = corners.findIndex((c) => c.startIdx <= m.idx && c.endIdx >= m.idx);
        if (ci >= 0) candidates.push(ci);
    }
    [...corners.keys()]
        .sort((a, b) => corners[b].peakLean - corners[a].peakLean)
        .forEach((ci) => candidates.push(ci));
    const labelIdx = new Set();
    const placed = [];
    for (const ci of candidates) {
        if (labelIdx.size >= 5) break;
        const p = pts[corners[ci].apexIdx];
        if (!p || labelIdx.has(ci)) continue;
        if (placed.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 1.0)) continue;
        labelIdx.add(ci);
        placed.push(p);
    }

    const plumbMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55 });

    corners.forEach((c, ci) => {
        const pt = pts[c.apexIdx];
        if (!pt || c.peakLean < 15) return;
        const prev = pts[Math.max(0, c.apexIdx - 2)];
        const next = pts[Math.min(pts.length - 1, c.apexIdx + 2)];
        let tx = next.x - prev.x;
        let tz = next.z - prev.z;
        const tLen = Math.hypot(tx, tz) || 1;
        tx /= tLen;
        tz /= tLen;
        const rx = -tz;
        const rz = tx;
        const sign = c.side === 'R' ? 1 : -1;
        const theta = (Math.min(55, c.peakLean) * Math.PI) / 180;
        const radius = 0.08 + Math.min(1, c.peakLean / 40) * 0.06;
        const baseY = getPointY(pt) + 0.004;

        const segs = 14;
        const pos = [pt.x, baseY, pt.z];
        for (let s = 0; s <= segs; s++) {
            const a = (theta * s) / segs;
            const off = Math.sin(a) * radius * sign;
            pos.push(pt.x + rx * off, baseY + Math.cos(a) * radius, pt.z + rz * off);
        }
        const idx = [];
        for (let s = 1; s <= segs; s++) idx.push(0, s, s + 1);
        const fanGeo = new THREE.BufferGeometry();
        fanGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        fanGeo.setIndex(idx);
        const qHex = qualityHex(c.quality);
        const fan = new THREE.Mesh(
            fanGeo,
            new THREE.MeshBasicMaterial({ color: qHex, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false })
        );
        group.add(fan);

        // Lot und Schräglagen-Kante
        const tip = [pt.x + rx * Math.sin(theta) * radius * sign, baseY + Math.cos(theta) * radius, pt.z + rz * Math.sin(theta) * radius * sign];
        const plumbGeo = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(pt.x, baseY, pt.z),
            new THREE.Vector3(pt.x, baseY + radius * 1.05, pt.z)
        ]);
        group.add(new THREE.Line(plumbGeo, plumbMat));
        const edgeGeo = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(pt.x, baseY, pt.z),
            new THREE.Vector3(tip[0], tip[1], tip[2])
        ]);
        group.add(new THREE.Line(edgeGeo, new THREE.LineBasicMaterial({ color: qHex })));

        if (labelIdx.has(ci)) {
            const label = makeLabelSprite(
                `${Math.round(c.peakLean)}° ${c.side === 'R' ? 'rechts' : 'links'}`,
                `${c.turnInV} › ${c.apexV} › ${c.exitV} km/h`,
                qHex
            );
            label.position.set(pt.x, baseY + radius + 0.05, pt.z);
            labels.add(label);
        }
    });
    return { group, labels };
}

/** Baut das 3D-Straßenband (mit Querneigung in den Kurven), Schräglagen-Segel, Höhenschleier & Marker. */
function buildTrackMeshes(proj, terrain, exaggeration, colorMode, calibratedLean, coachMoments, style, corners) {
    const group = new THREE.Group();
    const guides = new THREE.Group(); // Segel + Fächer + Schilder – per Schalter ein-/ausblendbar
    group.add(guides);
    const { minEle } = terrain;
    const vertScale = proj.baseVertScale * exaggeration;
    const plinthH = 0.24;
    const roadLift = 0.042;

    const coachLookup = new Map();
    for (const m of coachMoments || []) {
        const s = Math.max(0, (m.startIdx ?? m.idx) - 3);
        const e = Math.min(proj.projected.length - 1, (m.endIdx ?? m.idx) + 3);
        for (let k = s; k <= e; k++) {
            coachLookup.set(k, m.severity || 'info');
        }
    }

    // Auf maximal ~1200 Stützpunkte ausdünnen für butterweiche 60 FPS auf dem iPhone
    const pts = proj.projected;
    const step = Math.max(1, Math.floor(pts.length / 1200));
    const sampled = [];
    for (let i = 0; i < pts.length; i += step) sampled.push(pts[i]);
    if (sampled[sampled.length - 1] !== pts[pts.length - 1]) sampled.push(pts[pts.length - 1]);

    const getPointY = (p) => {
        const terrEle = sampleTerrainAtScene(terrain, proj, p.x, p.z);
        const effEle = Math.max(terrEle, p.ele);
        return plinthH + (effEle - minEle) * vertScale + roadLift;
    };

    const coords = sampled.map((p) => ({
        p,
        x: p.x,
        y: getPointY(p),
        z: p.z,
        baseY: plinthH + (sampleTerrainAtScene(terrain, proj, p.x, p.z) - minEle) * vertScale
    }));

    const halfWidth = 0.055;
    const ribbonPos = [];
    const ribbonCol = [];
    const ribbonIdx = [];
    const curtainPos = [];
    const curtainCol = [];
    const curtainIdx = [];
    // Schräglagen-Segel: steht auf Geraden senkrecht (Höhe 0) und kippt in Kurven um den echten Lagewinkel
    const SAIL_H = 0.09;
    // Schräglage fürs Segel über ±2 Stützpunkte glätten, damit es eine ruhige Fläche statt Zacken bildet
    const leanAt = (c) => (calibratedLean ? calibratedLean[c.p.idx] : (c.p.lean || 0)) || 0;
    const sailLean = coords.map((_, i) => {
        let sum = 0;
        let cnt = 0;
        for (let k = Math.max(0, i - 2); k <= Math.min(coords.length - 1, i + 2); k++) {
            sum += leanAt(coords[k]);
            cnt++;
        }
        return sum / cnt;
    });
    const sailPos = [];
    const sailCol = [];
    const sailIdx = [];
    const sailEdge = [];
    const sailEdgeCol = [];
    let prevTop = null;
    const phases = style?.phases || null;

    for (let i = 0; i < coords.length; i++) {
        const cur = coords[i];
        const prev = coords[Math.max(0, i - 1)];
        const next = coords[Math.min(coords.length - 1, i + 1)];
        let tx = next.x - prev.x;
        let tz = next.z - prev.z;
        const tLen = Math.hypot(tx, tz) || 1;
        tx /= tLen;
        tz /= tLen;

        // Rechtsvektor im 3D-Raum: Tangente × Up(0,1,0) = (-tz, 0, tx)
        const rx = -tz;
        const rz = tx;

        const leanDeg = calibratedLean ? calibratedLean[cur.p.idx] : (cur.p.lean || 0);
        const bank = Math.sin(((leanDeg || 0) * Math.PI) / 180) * halfWidth * 0.85;

        const lx = cur.x - rx * halfWidth;
        const ly = cur.y + bank;
        const lz = cur.z - rz * halfWidth;
        const rpx = cur.x + rx * halfWidth;
        const rpy = cur.y - bank;
        const rpz = cur.z + rz * halfWidth;

        ribbonPos.push(lx, ly, lz, rpx, rpy, rpz);
        const col = colorForPoint(cur.p, colorMode, leanDeg, coachLookup, phases);
        ribbonCol.push(col[0], col[1], col[2], col[0], col[1], col[2]);

        curtainPos.push(cur.x, cur.y - 0.008, cur.z, cur.x, plinthH * 0.96, cur.z);
        curtainCol.push(col[0], col[1], col[2], col[0] * 0.35, col[1] * 0.35, col[2] * 0.35);

        const sLean = sailLean[i];
        const sailH = SAIL_H * Math.max(0, Math.min(1, (Math.abs(sLean) - 6) / 10));
        const th = (sLean * Math.PI) / 180; // + = rechts → Segel kippt nach rechts
        const top = [cur.x + rx * Math.sin(th) * sailH, cur.y + Math.cos(th) * sailH, cur.z + rz * Math.sin(th) * sailH];
        sailPos.push(cur.x, cur.y, cur.z, top[0], top[1], top[2]);
        sailCol.push(col[0] * 0.55, col[1] * 0.55, col[2] * 0.55, col[0], col[1], col[2]);
        if (sailH > 0.01 && prevTop) {
            sailEdge.push(prevTop[0], prevTop[1], prevTop[2], top[0], top[1], top[2]);
            sailEdgeCol.push(col[0], col[1], col[2], col[0], col[1], col[2]);
        }
        prevTop = sailH > 0.01 ? top : null;

        if (i > 0) {
            const b = (i - 1) * 2;
            ribbonIdx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
            curtainIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
            sailIdx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
        }
    }

    const ribbonGeo = new THREE.BufferGeometry();
    ribbonGeo.setIndex(ribbonIdx);
    ribbonGeo.setAttribute('position', new THREE.Float32BufferAttribute(ribbonPos, 3));
    ribbonGeo.setAttribute('color', new THREE.Float32BufferAttribute(ribbonCol, 3));
    ribbonGeo.computeVertexNormals();
    const ribbonMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.32,
        metalness: 0.25,
        emissive: 0x22252a,
        emissiveIntensity: 0.35,
        side: THREE.DoubleSide
    });
    group.add(new THREE.Mesh(ribbonGeo, ribbonMat));

    const curtainGeo = new THREE.BufferGeometry();
    curtainGeo.setIndex(curtainIdx);
    curtainGeo.setAttribute('position', new THREE.Float32BufferAttribute(curtainPos, 3));
    curtainGeo.setAttribute('color', new THREE.Float32BufferAttribute(curtainCol, 3));
    const curtainMat = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false
    });
    group.add(new THREE.Mesh(curtainGeo, curtainMat));

    const sailGeo = new THREE.BufferGeometry();
    sailGeo.setIndex(sailIdx);
    sailGeo.setAttribute('position', new THREE.Float32BufferAttribute(sailPos, 3));
    sailGeo.setAttribute('color', new THREE.Float32BufferAttribute(sailCol, 3));
    const sailMat = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.32,
        side: THREE.DoubleSide,
        depthWrite: false
    });
    guides.add(new THREE.Mesh(sailGeo, sailMat));

    if (sailEdge.length) {
        const edgeGeo = new THREE.BufferGeometry();
        edgeGeo.setAttribute('position', new THREE.Float32BufferAttribute(sailEdge, 3));
        edgeGeo.setAttribute('color', new THREE.Float32BufferAttribute(sailEdgeCol, 3));
        guides.add(new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ vertexColors: true })));
    }

    // 3D-Stecknadeln für Start, Ziel und Coach-Punkte
    const addPin = (pt, colorHex, height = 0.34, radius = 0.068) => {
        const y = getPointY(pt);
        const stemGeo = new THREE.CylinderGeometry(0.012, 0.012, height, 8);
        const stemMat = new THREE.MeshBasicMaterial({ color: colorHex });
        const stem = new THREE.Mesh(stemGeo, stemMat);
        stem.position.set(pt.x, y + height / 2, pt.z);

        const headGeo = new THREE.SphereGeometry(radius, 14, 14);
        const headMat = new THREE.MeshStandardMaterial({
            color: colorHex,
            emissive: colorHex,
            emissiveIntensity: 0.45,
            roughness: 0.25
        });
        const head = new THREE.Mesh(headGeo, headMat);
        head.position.set(pt.x, y + height, pt.z);
        group.add(stem, head);
    };

    if (pts.length >= 2) {
        addPin(pts[0], 0x6fd39b, 0.38, 0.078);
        addPin(pts[pts.length - 1], 0xdfe3e8, 0.38, 0.078);
    }

    for (const m of coachMoments || []) {
        const pt = pts[m.idx];
        if (!pt) continue;
        const cHex = m.severity === 'ok' ? 0x6fd39b : m.severity === 'warn' ? 0xff7a7a : 0xf3c552;
        addPin(pt, cHex, 0.28, 0.058);
    }

    const glyphs = buildCornerGlyphs(proj, corners, coachMoments, getPointY);
    guides.add(glyphs.group);

    return { group, getPointY, labels: glyphs.labels, guides };
}

/** Gibt Geometrien, Materialien und Text-Texturen eines Teilbaums wieder frei. */
function disposeObject(obj) {
    obj.traverse((child) => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) {
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            mats.forEach((m) => {
                if (m.map) m.map.dispose();
                m.dispose();
            });
        }
    });
}

export default function Track3D({
    ride,
    points,
    calibratedLean,
    coachMoments = [],
    corners = null,
    rideStyle = null,
    focusRequest = null,
    onHoverIndex
}) {
    const mountRef = useRef(null);
    const [colorMode, setColorMode] = useState(rideStyle ? 'style' : ride?.hasLean ? 'lean' : 'speed');
    const [camMode, setCamMode] = useState('orbit');
    const [exaggeration, setExaggeration] = useState(2.2);
    const [showGuides, setShowGuides] = useState(() => {
        try {
            return localStorage.getItem('mopped3d.guides') !== 'off';
        } catch {
            return true;
        }
    });
    const [playing, setPlaying] = useState(false);
    const [playSpeed, setPlaySpeed] = useState(15);
    const [cursorIdx, setCursorIdx] = useState(0);
    const [demGrid, setDemGrid] = useState(null);
    const [demStatus, setDemStatus] = useState('loading'); // loading | ready | fallback

    const proj = useMemo(() => buildTrackProjection(points), [points]);
    const terrain = useMemo(() => buildTerrainGrid(proj, 72, 72, demGrid), [proj, demGrid]);

    // Echte Copernicus-Geländedaten im Hintergrund nachladen
    useEffect(() => {
        let active = true;
        const ctrl = new AbortController();
        setDemGrid(null);
        setDemStatus('loading');
        fetchSurroundingDem(ride?.id || 'tour', proj, ctrl.signal)
            .then((grid) => {
                if (!active) return;
                setDemGrid(grid);
                setDemStatus('ready');
            })
            .catch(() => {
                if (active) setDemStatus('fallback');
            });
        return () => {
            active = false;
            ctrl.abort();
        };
    }, [ride?.id, proj]);

    // Zustand für WebGL-Animation ohne unnötige React-Rerender
    const threeRef = useRef(null);
    const animState = useRef({
        cursorFloat: 0,
        playing: false,
        playSpeed: 15,
        showGuides: true,
        camMode: 'orbit',
        theta: 0.42,
        phi: 0.92,
        radius: 11.2,
        roll: 0,
        target: new THREE.Vector3(0, 0.4, 0),
        goalTheta: 0.42,
        goalPhi: 0.92,
        goalRadius: 11.2,
        goalTarget: new THREE.Vector3(0, 0.4, 0)
    });

    useEffect(() => { animState.current.playing = playing; }, [playing]);
    useEffect(() => { animState.current.playSpeed = playSpeed; }, [playSpeed]);
    useEffect(() => {
        animState.current.showGuides = showGuides;
        try {
            localStorage.setItem('mopped3d.guides', showGuides ? 'on' : 'off');
        } catch {
            /* Speicher nicht verfügbar – Schalter gilt dann nur für diese Sitzung */
        }
    }, [showGuides]);
    useEffect(() => {
        animState.current.camMode = camMode;
        if (camMode === 'top') {
            animState.current.goalPhi = 0.22;
            animState.current.goalRadius = 11.8;
            animState.current.goalTarget.set(0, 0.35, 0);
        } else if (camMode === 'orbit' && animState.current.goalPhi < 0.4) {
            animState.current.goalPhi = 0.92;
        }
    }, [camMode]);

    // WebGL-Szene einmal pro Tour-Mount initialisieren
    useEffect(() => {
        const container = mountRef.current;
        if (!container) return undefined;

        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x111316);
        scene.fog = new THREE.FogExp2(0x111316, 0.022);

        const camera = new THREE.PerspectiveCamera(42, Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight), 0.08, 120);
        const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(container.clientWidth || 320, container.clientHeight || 390);
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.08;
        container.innerHTML = '';
        container.appendChild(renderer.domElement);

        // Ausleuchtung im Studio-Stil ("Anthrazit Metallic")
        const hemi = new THREE.HemisphereLight(0xeef2f7, 0x1a1c20, 0.95);
        scene.add(hemi);

        const dirMain = new THREE.DirectionalLight(0xfff7eb, 1.35);
        dirMain.position.set(6, 11, 7);
        scene.add(dirMain);

        const dirRim = new THREE.DirectionalLight(0x9fb8d8, 0.55);
        dirRim.position.set(-8, 6, -7);
        scene.add(dirRim);

        const worldGroup = new THREE.Group();
        scene.add(worldGroup);

        // Dezentes Boden-Raster unter dem Relief-Sockel
        const gridHelper = new THREE.GridHelper(18, 18, 0x2c3036, 0x1c1f24);
        gridHelper.position.y = -0.052;
        scene.add(gridHelper);

        const bike = createBikeMesh();
        scene.add(bike);

        // Pulsierender Fokus-Ring für ausgewählte Coach-Kurven
        const focusGeo = new THREE.RingGeometry(0.14, 0.21, 32);
        focusGeo.rotateX(-Math.PI / 2);
        const focusMat = new THREE.MeshBasicMaterial({
            color: 0xf3c552,
            transparent: true,
            opacity: 0,
            side: THREE.DoubleSide
        });
        const focusRing = new THREE.Mesh(focusGeo, focusMat);
        scene.add(focusRing);

        threeRef.current = {
            scene,
            camera,
            renderer,
            worldGroup,
            bike,
            focusRing,
            getPointY: null,
            proj: null
        };

        const ro = new ResizeObserver(() => {
            if (!container.clientWidth || !container.clientHeight) return;
            camera.aspect = container.clientWidth / container.clientHeight;
            camera.updateProjectionMatrix();
            renderer.setSize(container.clientWidth, container.clientHeight);
        });
        ro.observe(container);

        let rafId = 0;
        let lastTs = performance.now();
        let uiThrottle = 0;
        const chasePos = new THREE.Vector3();
        const chaseLook = new THREE.Vector3();

        const tick = (now) => {
            rafId = requestAnimationFrame(tick);
            const dt = Math.min(0.08, (now - lastTs) / 1000);
            lastTs = now;

            const st = animState.current;
            const ctx = threeRef.current;
            if (!ctx?.proj || !ctx?.getPointY) return;
            const pList = ctx.proj.projected;
            if (!pList.length) return;

            if (st.playing) {
                st.cursorFloat += dt * st.playSpeed;
                if (st.cursorFloat >= pList.length - 1) {
                    st.cursorFloat = pList.length - 1;
                    st.playing = false;
                    setPlaying(false);
                }
                if (now - uiThrottle > 90 || !st.playing) {
                    uiThrottle = now;
                    const rounded = Math.round(st.cursorFloat);
                    setCursorIdx(rounded);
                    onHoverIndex?.(rounded);
                }
            }

            // Motorrad entlang der 3D-Spur interpolieren
            const idx0 = Math.max(0, Math.min(pList.length - 1, Math.floor(st.cursorFloat)));
            const idx1 = Math.min(pList.length - 1, idx0 + 1);
            const frac = st.cursorFloat - idx0;
            const p0 = pList[idx0];
            const p1 = pList[idx1];
            const bx = p0.x + (p1.x - p0.x) * frac;
            const bz = p0.z + (p1.z - p0.z) * frac;
            const by0 = ctx.getPointY(p0);
            const by1 = ctx.getPointY(p1);
            const by = by0 + (by1 - by0) * frac;

            ctx.bike.position.set(bx, by, bz);

            // Fahrtrichtung aus Nachbarpunkten
            const lookPrev = pList[Math.max(0, idx0 - 2)];
            const lookNext = pList[Math.min(pList.length - 1, idx0 + 3)];
            const dx = lookNext.x - lookPrev.x;
            const dz = lookNext.z - lookPrev.z;
            if (Math.hypot(dx, dz) > 0.0005) {
                ctx.bike.rotation.y = Math.atan2(dx, dz);
            }
            const l0 = ctx.calibratedLean ? ctx.calibratedLean[idx0] : (p0.lean || 0);
            const l1 = ctx.calibratedLean ? ctx.calibratedLean[idx1] : (p1.lean || 0);
            const leanNow = (l0 || 0) + ((l1 || 0) - (l0 || 0)) * frac;
            // Vorzeichen: positive Schräglage = Rechtskurve. Lokal zeigt +Z nach vorn und -X nach rechts,
            // eine positive Z-Rotation kippt das Bike also nach rechts in die Kurve.
            const leanRad = (leanNow * Math.PI) / 180;
            const bikeData = ctx.bike.userData;
            bikeData.tiltGroup.rotation.z = leanRad;
            // Fahrer hängt sich zusätzlich etwas nach innen
            bikeData.riderGroup.rotation.z = leanRad * 0.22;
            bikeData.riderGroup.position.x = -Math.sin(leanRad) * 0.025;

            // Bremslicht leuchtet beim Verzögern, Phasen-Ring zeigt die Fahrstil-Phase
            const accNow = (p0.accel || 0) + ((p1.accel || 0) - (p0.accel || 0)) * frac;
            bikeData.brakeMat.emissiveIntensity = accNow <= -0.55 ? Math.min(2.6, 0.8 + -accNow * 0.9) : 0.2;
            const phaseCol = ctx.colorMode === 'style' && ctx.phases ? PHASE_RGB[ctx.phases[p0.idx]] : null;
            if (phaseCol) bikeData.haloMat.color.setRGB(phaseCol[0], phaseCol[1], phaseCol[2]);
            else bikeData.haloMat.color.setRGB(1, 1, 1);

            // Pulsierender Fokus-Ring
            if (ctx.focusRing.material.opacity > 0.02) {
                const pulse = 1 + Math.sin(now * 0.006) * 0.18;
                ctx.focusRing.scale.set(pulse, 1, pulse);
            }

            // Kameraführung
            if (st.camMode === 'chase') {
                const heading = ctx.bike.rotation.y;
                const backDist = 1.45;
                const upDist = 0.68;
                chasePos.set(
                    bx - Math.sin(heading) * backDist,
                    by + upDist,
                    bz - Math.cos(heading) * backDist
                );
                chaseLook.set(
                    bx + Math.sin(heading) * 0.85,
                    by + 0.12,
                    bz + Math.cos(heading) * 0.85
                );
                camera.position.lerp(chasePos, Math.min(1, dt * 5.5));
                st.target.lerp(chaseLook, Math.min(1, dt * 6.5));
                camera.lookAt(st.target);
                // Kamera rollt ein Stück mit in die Kurve – so fühlt sich der Mitflug wie Fahren an
                st.roll += (-leanRad * 0.35 - st.roll) * Math.min(1, dt * 6);
                camera.rotateZ(st.roll);
            } else {
                const damp = Math.min(1, dt * 9);
                st.theta += (st.goalTheta - st.theta) * damp;
                st.phi += (st.goalPhi - st.phi) * damp;
                st.radius += (st.goalRadius - st.radius) * damp;
                st.target.lerp(st.goalTarget, damp);

                const sinPhi = Math.sin(st.phi);
                camera.position.set(
                    st.target.x + st.radius * sinPhi * Math.sin(st.theta),
                    st.target.y + st.radius * Math.cos(st.phi),
                    st.target.z + st.radius * sinPhi * Math.cos(st.theta)
                );
                camera.lookAt(st.target);
                st.roll = 0;
            }

            // Kurven-Schilder nur in der Nahansicht, damit die Gesamtansicht übersichtlich bleibt
            if (ctx.guides) ctx.guides.visible = st.showGuides;
            if (ctx.labels) ctx.labels.visible = st.camMode === 'chase' || st.radius < 7;

            renderer.render(scene, camera);
        };
        rafId = requestAnimationFrame(tick);

        return () => {
            cancelAnimationFrame(rafId);
            ro.disconnect();
            disposeObject(scene);
            renderer.dispose();
            threeRef.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Gelände + Streckenband neu aufbauen, wenn sich Modus, Überhöhung oder DEM ändern
    useEffect(() => {
        const ctx = threeRef.current;
        if (!ctx) return;

        while (ctx.worldGroup.children.length) {
            disposeObject(ctx.worldGroup.children.pop());
        }

        const diorama = buildDioramaGroup(proj, terrain, exaggeration);
        const trackMesh = buildTrackMeshes(proj, terrain, exaggeration, colorMode, calibratedLean, coachMoments, rideStyle, corners);
        ctx.worldGroup.add(diorama.group);
        ctx.worldGroup.add(trackMesh.group);
        ctx.getPointY = trackMesh.getPointY;
        ctx.labels = trackMesh.labels;
        ctx.guides = trackMesh.guides;
        ctx.proj = proj;
        ctx.calibratedLean = calibratedLean;
        ctx.colorMode = colorMode;
        ctx.phases = rideStyle?.phases || null;
    }, [proj, terrain, exaggeration, colorMode, calibratedLean, coachMoments, rideStyle, corners]);

    // Wenn aus dem Coach oder der Bestenliste eine Stelle angeklickt wird → Kamera hinfliegen & markieren!
    useEffect(() => {
        if (!focusRequest || !threeRef.current?.getPointY) return;
        const idx = Math.max(0, Math.min(proj.projected.length - 1, focusRequest.idx ?? 0));
        const pt = proj.projected[idx];
        if (!pt) return;

        const y = threeRef.current.getPointY(pt);
        const st = animState.current;
        setCamMode('orbit');
        st.camMode = 'orbit';
        st.goalTarget.set(pt.x, y, pt.z);
        st.goalRadius = 3.2;
        st.goalPhi = 0.78;

        const startAt = focusRequest.autoPlay
            ? Math.max(0, (focusRequest.startIdx ?? idx) - 4)
            : idx;
        st.cursorFloat = startAt;
        setCursorIdx(startAt);
        onHoverIndex?.(startAt);

        threeRef.current.focusRing.position.set(pt.x, y + 0.015, pt.z);
        threeRef.current.focusRing.material.color.setHex(
            focusRequest.severity === 'ok' ? 0x6fd39b : focusRequest.severity === 'warn' ? 0xff7a7a : 0xf3c552
        );
        threeRef.current.focusRing.material.opacity = 0.92;

        if (focusRequest.autoPlay) {
            setPlaySpeed(5);
            st.playSpeed = 5;
            setPlaying(true);
            st.playing = true;
        } else {
            setPlaying(false);
            st.playing = false;
        }
    }, [focusRequest, proj, onHoverIndex]);

    // Touch- & Maus-Gesten für 3D-Drehen, Zoomen und Verschieben
    const pointers = useRef(new Map());
    const gesture = useRef(null);

    const onPointerDown = (e) => {
        if (e.target.closest('button, input')) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (animState.current.camMode === 'chase') {
            setCamMode('orbit');
            animState.current.camMode = 'orbit';
        }
        if (pointers.current.size === 2) {
            const [a, b] = [...pointers.current.values()];
            gesture.current = {
                mode: 'pinch',
                dist: Math.hypot(a.x - b.x, a.y - b.y),
                mx: (a.x + b.x) / 2,
                my: (a.y + b.y) / 2
            };
        } else {
            gesture.current = {
                mode: e.shiftKey || e.button === 2 ? 'pan' : 'orbit',
                x: e.clientX,
                y: e.clientY
            };
        }
    };

    const onPointerMove = (e) => {
        if (!pointers.current.has(e.pointerId)) return;
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const st = animState.current;

        if (pointers.current.size === 2 && gesture.current?.mode === 'pinch') {
            const [a, b] = [...pointers.current.values()];
            const dist = Math.hypot(a.x - b.x, a.y - b.y);
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            const scale = gesture.current.dist / Math.max(20, dist);
            st.goalRadius = Math.max(1.8, Math.min(22, st.goalRadius * scale));

            // Zwei-Finger-Verschieben
            const dx = mx - gesture.current.mx;
            const dy = my - gesture.current.my;
            const panFactor = st.goalRadius * 0.0018;
            const cosT = Math.cos(st.theta);
            const sinT = Math.sin(st.theta);
            st.goalTarget.x -= (dx * cosT + dy * sinT) * panFactor;
            st.goalTarget.z -= (-dx * sinT + dy * cosT) * panFactor;

            gesture.current = { mode: 'pinch', dist, mx, my };
            return;
        }

        if (!gesture.current) return;
        const dx = e.clientX - gesture.current.x;
        const dy = e.clientY - gesture.current.y;
        gesture.current.x = e.clientX;
        gesture.current.y = e.clientY;

        if (gesture.current.mode === 'pan') {
            const panFactor = st.goalRadius * 0.002;
            const cosT = Math.cos(st.theta);
            const sinT = Math.sin(st.theta);
            st.goalTarget.x -= (dx * cosT + dy * sinT) * panFactor;
            st.goalTarget.z -= (-dx * sinT + dy * cosT) * panFactor;
        } else {
            st.goalTheta -= dx * 0.0075;
            st.goalPhi = Math.max(0.18, Math.min(1.44, st.goalPhi - dy * 0.0065));
        }
    };

    const onPointerUp = (e) => {
        pointers.current.delete(e.pointerId);
        if (pointers.current.size === 0) gesture.current = null;
        else if (pointers.current.size === 1) {
            const [rem] = [...pointers.current.values()];
            gesture.current = { mode: 'orbit', x: rem.x, y: rem.y };
        }
    };

    const onWheel = (e) => {
        e.preventDefault();
        const st = animState.current;
        if (st.camMode === 'chase') {
            setCamMode('orbit');
            st.camMode = 'orbit';
        }
        const factor = e.deltaY > 0 ? 1.1 : 0.9;
        st.goalRadius = Math.max(1.8, Math.min(22, st.goalRadius * factor));
    };

    const resetCamera = useCallback(() => {
        const st = animState.current;
        setCamMode('orbit');
        st.camMode = 'orbit';
        st.goalTheta = 0.42;
        st.goalPhi = 0.92;
        st.goalRadius = 11.2;
        st.goalTarget.set(0, 0.4, 0);
        if (threeRef.current?.focusRing) {
            threeRef.current.focusRing.material.opacity = 0;
        }
    }, []);

    const togglePlay = () => {
        const st = animState.current;
        if (!playing && st.cursorFloat >= proj.projected.length - 2) {
            st.cursorFloat = 0;
            setCursorIdx(0);
        }
        const next = !playing;
        setPlaying(next);
        st.playing = next;
    };

    const onScrub = (e) => {
        const idx = Number(e.target.value);
        animState.current.cursorFloat = idx;
        setCursorIdx(idx);
        onHoverIndex?.(idx);
    };

    const downloadStl = () => {
        const blob = generateDioramaStl(proj, terrain, exaggeration);
        const safeName = String(ride?.title || 'Strecke')
            .replace(/[^a-zA-Z0-9äöüÄÖÜß-]+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 48);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Mopped-3D-${safeName || 'Tour'}.stl`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
    };

    const curPt = proj.projected[Math.min(proj.projected.length - 1, cursorIdx)] || proj.projected[0];
    const curLean = calibratedLean ? calibratedLean[curPt.idx] : (curPt.lean || 0);
    const leanAbs = Math.abs(curLean || 0);
    const leanSide = curLean < -1 ? 'L' : curLean > 1 ? 'R' : '';

    // Fahrstil an der aktuellen Position: Phase + zugehörige Kurve
    const phaseIdx = rideStyle?.phases ? rideStyle.phases[curPt.idx] : 0;
    const phase = STYLE_PHASES[phaseIdx] || STYLE_PHASES[0];
    const cornerIdx = rideStyle?.cornerAt ? rideStyle.cornerAt[curPt.idx] : -1;
    const curCorner = cornerIdx >= 0 && corners ? corners[cornerIdx] : null;
    const legend = colorMode === 'style'
        ? STYLE_PHASES.slice(1).map((p) => ({ color: p.color, label: p.short, share: rideStyle?.shares?.[p.key] ?? null, hint: p.hint }))
        : MODE_LEGENDS[colorMode] || [];

    return (
        <div className="track3d-card">
            <div
                ref={mountRef}
                className="track3d-stage"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onWheel={onWheel}
                onContextMenu={(e) => e.preventDefault()}
            />

            {/* Obere Steuerleiste auf der 3D-Bühne */}
            <div className="track3d-overlay-top">
                <div className="track3d-cam-pills" role="group" aria-label="Kamera">
                    {CAM_MODES.map((m) => (
                        <button
                            type="button"
                            key={m.key}
                            className={`track3d-pill ${camMode === m.key ? 'is-active' : ''}`}
                            onClick={() => setCamMode(m.key)}
                        >
                            {m.icon}
                            <span>{m.label}</span>
                        </button>
                    ))}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                    <button
                        type="button"
                        className="track3d-icon-btn"
                        onClick={resetCamera}
                        title="Ansicht zentrieren"
                        aria-label="Ansicht zentrieren"
                    >
                        <RotateCcw size={15} />
                    </button>
                    <button
                        type="button"
                        className="track3d-icon-btn"
                        onClick={downloadStl}
                        title="3D-Modell als .STL-Datei herunterladen (Vorschau & 3D-Druck)"
                        aria-label="3D-Modell als STL herunterladen"
                    >
                        <Download size={15} />
                        <span className="track3d-stl-label">.STL</span>
                    </button>
                </div>
            </div>

            {/* Gelände-Badge rechts unten im 3D-Fenster */}
            <div className="track3d-terrain-badge">
                <Mountain size={12} />
                <span>
                    {demStatus === 'ready'
                        ? '3D-Bergrelief (Copernicus DEM)'
                        : demStatus === 'loading'
                            ? 'Lade Bergrelief…'
                            : '3D-Höhenrelief'}
                </span>
            </div>

            {/* Live-Cockpit & Mitflug-Steuerung unter dem 3D-Modell */}
            <div className="track3d-hud">
                <div className="track3d-telemetry">
                    <div>
                        <span className="stat-label">Position</span>
                        <span className="num track3d-val">{(curPt.d / 1000).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} <small>km</small></span>
                    </div>
                    <div>
                        <span className="stat-label">Höhe / Steig.</span>
                        <span className="num track3d-val">
                            {Math.round(curPt.ele)} <small>m</small>
                            <small style={{ marginLeft: 5, color: curPt.grade >= 2 ? 'var(--warn)' : curPt.grade <= -2 ? 'var(--metal-300)' : 'var(--text-tertiary)' }}>
                                {curPt.grade >= 0.5 ? `↑${curPt.grade.toFixed(0)}%` : curPt.grade <= -0.5 ? `↓${Math.abs(curPt.grade).toFixed(0)}%` : '0%'}
                            </small>
                        </span>
                    </div>
                    <div>
                        <span className="stat-label">Tempo</span>
                        <span className="num track3d-val">{Math.round(curPt.kmh)} <small>km/h</small></span>
                    </div>
                    <div>
                        <span className="stat-label">Schräglage</span>
                        <span className="num track3d-val" style={{ color: leanAbs >= 25 ? 'var(--warn)' : undefined }}>
                            {leanAbs.toLocaleString('de-DE', { maximumFractionDigits: 1 })}° {leanSide && <small>{leanSide}</small>}
                        </span>
                    </div>
                </div>

                {/* Fahrstil an der aktuellen Position */}
                {rideStyle && (
                    <div className="track3d-style-row">
                        <div className="track3d-phase-chip" style={{ '--phase': rgbCss(phase.color) }} title={phase.hint}>
                            <span className="track3d-phase-dot" />
                            <span className="track3d-phase-text">
                                <strong>{phase.label}</strong>
                                <small>{phase.hint}</small>
                            </span>
                        </div>
                        {curCorner && (
                            <div className="track3d-corner-info">
                                <span className="stat-label">
                                    Kurve {cornerIdx + 1}/{corners.length} · {curCorner.isHairpin ? 'Kehre' : curCorner.side === 'R' ? 'rechts' : 'links'}
                                </span>
                                <span className="num">
                                    {Math.round(curCorner.peakLean)}° · {curCorner.turnInV}›{curCorner.apexV}›{curCorner.exitV} km/h
                                    <em style={{ color: `#${qualityHex(curCorner.quality).toString(16).padStart(6, '0')}` }}> {curCorner.quality}</em>
                                </span>
                            </div>
                        )}
                    </div>
                )}

                {/* Visuelle Schräglagen-Waage */}
                <div className="track3d-lean-meter" aria-hidden="true">
                    <span className="track3d-lean-side">L</span>
                    <div className="track3d-lean-track">
                        <div className="track3d-lean-center" />
                        <div
                            className="track3d-lean-fill"
                            style={{
                                left: curLean < 0 ? `${50 - Math.min(50, (leanAbs / 40) * 50)}%` : '50%',
                                width: `${Math.min(50, (leanAbs / 40) * 50)}%`
                            }}
                        />
                    </div>
                    <span className="track3d-lean-side">R</span>
                </div>

                {/* Abspiel-Zeitleiste */}
                <div className="track3d-player">
                    <button
                        type="button"
                        className="track3d-play-btn"
                        onClick={togglePlay}
                        aria-label={playing ? 'Mitflug pausieren' : 'Fahrt im 3D-Modell abspielen'}
                    >
                        {playing ? <Pause size={16} /> : <Play size={16} style={{ marginLeft: 2 }} />}
                    </button>
                    <input
                        type="range"
                        min={0}
                        max={Math.max(1, proj.projected.length - 1)}
                        value={cursorIdx}
                        onChange={onScrub}
                        className="track3d-scrubber"
                        aria-label="Position auf der Strecke"
                    />
                    <button
                        type="button"
                        className="track3d-speed-btn num"
                        onClick={() => {
                            const next = SPEED_OPTIONS[(SPEED_OPTIONS.indexOf(playSpeed) + 1) % SPEED_OPTIONS.length];
                            setPlaySpeed(next);
                        }}
                        title="Abspieltempo umschalten"
                    >
                        {playSpeed}×
                    </button>
                </div>

                {/* Legende zur aktuellen Einfärbung */}
                {legend.length > 0 && (
                    <div className="track3d-legend" aria-label="Legende">
                        {legend.map((l) => (
                            <span key={l.label} className="track3d-legend-item" title={l.hint || undefined}>
                                <i style={{ background: rgbCss(l.color) }} />
                                {l.label}
                                {l.share !== null && l.share !== undefined && <b className="num">{l.share} %</b>}
                            </span>
                        ))}
                        {colorMode === 'style' && (
                            <span className="track3d-legend-note">
                                {showGuides
                                    ? 'Segel = Schräglage · Fächer = max. Lage je Kurve (Farbe = Kurvennote)'
                                    : 'Segel & Fächer ausgeblendet – nur die Farben der Strecke zeigen den Fahrstil'}
                            </span>
                        )}
                    </div>
                )}

                {/* Farb-Modus & Höhen-Überhöhung */}
                <div className="track3d-options">
                    <div className="track3d-chip-group" role="group" aria-label="Einfärbung der 3D-Strecke">
                        {COLOR_MODES.filter((m) => m.key !== 'style' || rideStyle).map((m) => (
                            <button
                                type="button"
                                key={m.key}
                                className={`track3d-mini-chip ${colorMode === m.key ? 'is-active' : ''}`}
                                onClick={() => setColorMode(m.key)}
                            >
                                {m.label}
                            </button>
                        ))}
                    </div>
                    <button
                        type="button"
                        className={`track3d-mini-chip track3d-guides-chip ${showGuides ? 'is-active' : ''}`}
                        onClick={() => setShowGuides((v) => !v)}
                        aria-pressed={showGuides}
                        title="Schräglagen-Segel, Fächer und Kurven-Schilder ein- oder ausblenden"
                    >
                        <Layers size={12} />
                        Segel & Fächer {showGuides ? 'an' : 'aus'}
                    </button>
                    <div className="track3d-chip-group" role="group" aria-label="Höhen-Überhöhung">
                        <span className="stat-sub" style={{ fontSize: '0.72rem', marginRight: 2 }}>Relief</span>
                        {EXAG_OPTIONS.map((ex) => (
                            <button
                                type="button"
                                key={ex.label}
                                className={`track3d-mini-chip ${exaggeration === ex.val ? 'is-active' : ''}`}
                                onClick={() => setExaggeration(ex.val)}
                            >
                                {ex.label}
                            </button>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}

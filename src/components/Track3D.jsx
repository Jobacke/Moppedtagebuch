import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import { Play, Pause, RotateCcw, Download, Compass, Video, Eye, Mountain } from 'lucide-react';
import {
    buildTrackProjection,
    buildTerrainGrid,
    fetchSurroundingDem,
    sampleTerrainAtScene,
    generateDioramaStl
} from '../utils/terrain3d';

const COLOR_MODES = [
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

function lerpRgb(c0, c1, f) {
    const t = Math.max(0, Math.min(1, f));
    return [
        (c0[0] + (c1[0] - c0[0]) * t) / 255,
        (c0[1] + (c1[1] - c0[1]) * t) / 255,
        (c0[2] + (c1[2] - c0[2]) * t) / 255
    ];
}

function colorForPoint(p, mode, calibratedLean, coachLookup) {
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

/** Baut ein stilisiertes 3D-Motorrad (Räder, Rahmen, Verkleidung, Lenker, Fahrer-Silhouette). */
function createBikeMesh() {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group(); // Neigt sich mit der Schräglage um die Längsachse (Z)
    root.add(tiltGroup);

    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e2125, roughness: 0.4, metalness: 0.6 });
    const paintMat = new THREE.MeshStandardMaterial({ color: 0xd8dde3, roughness: 0.25, metalness: 0.82 });
    const accentMat = new THREE.MeshStandardMaterial({
        color: 0xf3c552,
        emissive: 0xf3c552,
        emissiveIntensity: 0.45,
        roughness: 0.3
    });
    const riderMat = new THREE.MeshStandardMaterial({ color: 0x2c3036, roughness: 0.65, metalness: 0.2 });

    // Räder (vorne +Z, hinten -Z)
    const wheelGeo = new THREE.TorusGeometry(0.055, 0.02, 10, 20);
    wheelGeo.rotateY(Math.PI / 2);
    const frontWheel = new THREE.Mesh(wheelGeo, darkMat);
    frontWheel.position.set(0, 0.06, 0.12);
    const rearWheel = new THREE.Mesh(wheelGeo, darkMat);
    rearWheel.position.set(0, 0.06, -0.12);
    tiltGroup.add(frontWheel, rearWheel);

    // Hauptrahmen + Tank + Sport-Tourer-Verkleidung
    const bodyGeo = new THREE.BoxGeometry(0.058, 0.075, 0.23);
    const body = new THREE.Mesh(bodyGeo, paintMat);
    body.position.set(0, 0.125, 0.0);
    tiltGroup.add(body);

    const fairingGeo = new THREE.ConeGeometry(0.048, 0.11, 8);
    fairingGeo.rotateX(Math.PI / 2);
    const fairing = new THREE.Mesh(fairingGeo, paintMat);
    fairing.position.set(0, 0.145, 0.135);
    tiltGroup.add(fairing);

    // Lenker
    const barGeo = new THREE.CylinderGeometry(0.008, 0.008, 0.16, 8);
    barGeo.rotateZ(Math.PI / 2);
    const bar = new THREE.Mesh(barGeo, paintMat);
    bar.position.set(0, 0.185, 0.065);
    tiltGroup.add(bar);

    // Fahrer-Oberkörper + Helm (leicht mit in die Kurve geneigt)
    const torsoGeo = new THREE.CapsuleGeometry(0.036, 0.08, 6, 10);
    const torso = new THREE.Mesh(torsoGeo, riderMat);
    torso.position.set(0, 0.22, -0.02);
    torso.rotation.x = 0.35;
    tiltGroup.add(torso);

    const helmetGeo = new THREE.SphereGeometry(0.036, 12, 12);
    const helmet = new THREE.Mesh(helmetGeo, accentMat);
    helmet.position.set(0, 0.295, 0.015);
    tiltGroup.add(helmet);

    // Leuchtender Positionsring am Boden zur schnellen Sichtbarkeit im gesamten Gebirgsmodell
    const haloGeo = new THREE.RingGeometry(0.09, 0.135, 24);
    haloGeo.rotateX(-Math.PI / 2);
    const haloMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.8,
        side: THREE.DoubleSide
    });
    const halo = new THREE.Mesh(haloGeo, haloMat);
    halo.position.y = 0.012;
    root.add(halo);

    root.userData.tiltGroup = tiltGroup;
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

/** Baut das 3D-Straßenband (mit Querneigung in den Kurven), Höhenschleier & Marker. */
function buildTrackMeshes(proj, terrain, exaggeration, colorMode, calibratedLean, coachMoments) {
    const group = new THREE.Group();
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
        const col = colorForPoint(cur.p, colorMode, leanDeg, coachLookup);
        ribbonCol.push(col[0], col[1], col[2], col[0], col[1], col[2]);

        curtainPos.push(cur.x, cur.y - 0.008, cur.z, cur.x, plinthH * 0.96, cur.z);
        curtainCol.push(col[0], col[1], col[2], col[0] * 0.35, col[1] * 0.35, col[2] * 0.35);

        if (i > 0) {
            const b = (i - 1) * 2;
            ribbonIdx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
            curtainIdx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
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

    return { group, getPointY };
}

export default function Track3D({
    ride,
    points,
    calibratedLean,
    coachMoments = [],
    focusRequest = null,
    onHoverIndex
}) {
    const mountRef = useRef(null);
    const [colorMode, setColorMode] = useState(ride?.hasLean ? 'lean' : 'speed');
    const [camMode, setCamMode] = useState('orbit');
    const [exaggeration, setExaggeration] = useState(2.2);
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
        camMode: 'orbit',
        theta: 0.42,
        phi: 0.92,
        radius: 11.2,
        target: new THREE.Vector3(0, 0.4, 0),
        goalTheta: 0.42,
        goalPhi: 0.92,
        goalRadius: 11.2,
        goalTarget: new THREE.Vector3(0, 0.4, 0)
    });

    useEffect(() => { animState.current.playing = playing; }, [playing]);
    useEffect(() => { animState.current.playSpeed = playSpeed; }, [playSpeed]);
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

        const disposeHierarchy = (obj) => {
            obj.traverse((child) => {
                if (child.geometry) child.geometry.dispose();
                if (child.material) {
                    if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
                    else child.material.dispose();
                }
            });
        };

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
            // Vorzeichen: positive Schräglage = Rechtskurve = Neigung nach rechts (-Z-Rotation in lokalem +Z-Vorwärtsraum)
            ctx.bike.userData.tiltGroup.rotation.z = -((leanNow * Math.PI) / 180);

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
            }

            renderer.render(scene, camera);
        };
        rafId = requestAnimationFrame(tick);

        return () => {
            cancelAnimationFrame(rafId);
            ro.disconnect();
            disposeHierarchy(scene);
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
            const ch = ctx.worldGroup.children.pop();
            ch.traverse((n) => {
                if (n.geometry) n.geometry.dispose();
                if (n.material) {
                    if (Array.isArray(n.material)) n.material.forEach((m) => m.dispose());
                    else n.material.dispose();
                }
            });
        }

        const diorama = buildDioramaGroup(proj, terrain, exaggeration);
        const trackMesh = buildTrackMeshes(proj, terrain, exaggeration, colorMode, calibratedLean, coachMoments);
        ctx.worldGroup.add(diorama.group);
        ctx.worldGroup.add(trackMesh.group);
        ctx.getPointY = trackMesh.getPointY;
        ctx.proj = proj;
        ctx.calibratedLean = calibratedLean;
    }, [proj, terrain, exaggeration, colorMode, calibratedLean, coachMoments]);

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

                {/* Farb-Modus & Höhen-Überhöhung */}
                <div className="track3d-options">
                    <div className="track3d-chip-group" role="group" aria-label="Einfärbung der 3D-Strecke">
                        {COLOR_MODES.map((m) => (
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

/*
 * Persönlicher Fahr-Coach für gespeicherte Touren im Moppedtagebuch.
 *
 * Wertet die 1-Sekunden-Spur (GPS, Höhe, Geschwindigkeit, WingMan-Schräglage)
 * fahrphysikalisch aus:
 *  1. Automatische Geradeaus-Nullpunktkalibrierung des Schräglagensensors
 *     (erkennt z. B. leicht schräg sitzenden WingMan-Adapter auf Geraden)
 *  2. Für reine GPX-Touren ohne Sensor: physikalische Schräglagen-Schätzung
 *     über Kurvenradius & Tempo (θ ≈ arctan(v² / (g·R)))
 *  3. Kurven-Zerlegung (Eingang → Scheitel → Ausgang, Kehren, Gefälle, Korrekturen)
 *  4. 5-Achsen-Bewertung + konkrete Schlüsselstellen auf der Strecke + 3 Fokus-Tipps fürs nächste Mal
 */

import { haversine } from './rides.js';

const G = 9.81;
const rad = (d) => (d * Math.PI) / 180;
const clamp = (min, max, v) => Math.max(min, Math.min(max, v));
const de1 = (v) => Number(v || 0).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const de0 = (v) => Number(v || 0).toLocaleString('de-DE', { maximumFractionDigits: 0 });

function bearing(a, b) {
    const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
    const x =
        Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
        Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
    return (Math.atan2(y, x) * 180) / Math.PI;
}

function angleDiff(a, b) {
    return ((b - a + 540) % 360) - 180;
}

function median(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function rollingMedian(arr, win = 3) {
    const half = Math.floor(win / 2);
    return arr.map((v, i) => {
        if (v === null || v === undefined) return null;
        const sub = [];
        for (let k = Math.max(0, i - half); k <= Math.min(arr.length - 1, i + half); k++) {
            if (arr[k] !== null && arr[k] !== undefined) sub.push(arr[k]);
        }
        return median(sub);
    });
}

/** Berechnet geglättete Fahrtrichtungen (Grad) und Steigungen (%) je Streckenpunkt. */
function computeKinematics(points) {
    const n = points.length;
    const headings = new Float32Array(n);
    const turnRates = new Float32Array(n); // Grad pro Sekunde (+ = rechts, - = links)
    const grades = new Float32Array(n);

    // Richtung jeweils zum nächsten Punkt mit ≥ 3 m Abstand
    let lastH = 0;
    for (let i = 0; i < n; i++) {
        let j = i + 1;
        while (j < n && (points[j].d - points[i].d) < 3.5) j++;
        if (j < n) {
            lastH = bearing(points[i], points[j]);
        }
        headings[i] = lastH;
    }

    for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 2);
        const b = Math.min(n - 1, i + 2);
        const dt = points[b].t - points[a].t;
        turnRates[i] = dt > 0 && dt <= 12 ? angleDiff(headings[a], headings[b]) / dt : 0;

        let ga = i;
        let gb = i;
        while (ga > 0 && points[i].d - points[ga].d < 40) ga--;
        while (gb < n - 1 && points[gb].d - points[i].d < 40) gb++;
        const dd = points[gb].d - points[ga].d;
        if (dd > 15 && points[ga].ele !== null && points[gb].ele !== null) {
            grades[i] = ((points[gb].ele - points[ga].ele) / dd) * 100;
        }
    }

    return { headings, turnRates, grades };
}

/**
 * Liefert für jeden Punkt eine kalibrierte Schräglage `calibratedLean` (- = links, + = rechts).
 * Bei WingMan-Daten wird der Geradeaus-Nullpunkt abgezogen; bei GPX wird aus v & Kurvenradius geschätzt.
 */
export function calibrateTrackLean(points, hasLean) {
    const n = points.length;
    const { headings, turnRates, grades } = computeKinematics(points);

    if (hasLean) {
        const smoothRaw = rollingMedian(points.map((p) => p.lean), 3);
        const straightSamples = [];
        for (let i = 3; i < n - 3; i++) {
            const kmh = points[i].kmh || 0;
            if (kmh < 38 || smoothRaw[i] === null) continue;
            const dt = points[i + 2].t - points[i - 2].t;
            if (dt <= 0 || dt > 8) continue;
            const dc = Math.abs(angleDiff(headings[i - 2], headings[i + 2]));
            if (dc < 2.4 && Math.abs(smoothRaw[i]) < 14) {
                straightSamples.push(smoothRaw[i]);
            }
        }
        const zeroOffset = straightSamples.length >= 25
            ? clamp(-8, 8, Math.round(median(straightSamples) * 10) / 10)
            : 0;

        const calibrated = smoothRaw.map((l, i) => {
            if (l === null || (points[i].kmh || 0) < 12) return 0;
            return Math.round((l - zeroOffset) * 10) / 10;
        });

        return { calibrated, zeroOffset, leanMode: 'measured', headings, turnRates, grades };
    }

    // GPX ohne WingMan: physikalische Schräglage θ = arctan(v · ω / g)
    const est = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
        const v = (points[i].kmh || 0) / 3.6;
        if (v < 4) continue;
        const omega = rad(turnRates[i]); // rad/s (+ rechts, - links)
        const deg = (Math.atan((v * omega) / G) * 180) / Math.PI;
        est[i] = clamp(-38, 38, deg);
    }
    const smoothed = rollingMedian(est, 5).map((v) => Math.round((v || 0) * 10) / 10);
    return { calibrated: smoothed, zeroOffset: 0, leanMode: 'estimated', headings, turnRates, grades };
}

/** Erkennt alle gefahrenen Kurven inkl. langsamer Spitzkehren und berechnet Kurven-Kennzahlen. */
function extractCorners(points, kin) {
    const { calibrated, headings, turnRates, grades } = kin;
    const n = points.length;
    const vSmooth = rollingMedian(points.map((p) => p.kmh || 0), 3);

    const activeSide = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
        const v = vSmooth[i];
        if (v < 13) continue;
        const l = calibrated[i];
        const tr = turnRates[i];
        // Entweder deutliche Schräglage (≥ 11.5°) ODER enge Richtungsänderung (z. B. gedrückte Spitzkehre ≥ 7.5 °/s)
        if (l <= -11.5 || (v < 42 && tr <= -7.5)) activeSide[i] = 'L';
        else if (l >= 11.5 || (v < 42 && tr >= 7.5)) activeSide[i] = 'R';
    }

    // Kurze Lücken von 1 Punkt gleicher Richtung schließen
    for (let i = 1; i < n - 1; i++) {
        if (!activeSide[i] && activeSide[i - 1] && activeSide[i - 1] === activeSide[i + 1]) {
            if (points[i + 1].t - points[i - 1].t <= 4) activeSide[i] = activeSide[i - 1];
        }
    }

    const corners = [];
    let i = 0;
    while (i < n) {
        const side = activeSide[i];
        if (!side) { i++; continue; }
        let end = i;
        while (end + 1 < n && activeSide[end + 1] === side && points[end + 1].t - points[end].t <= 3) {
            end++;
        }
        const dur = points[end].t - points[i].t + 1;
        if (dur >= 2) {
            const c = analyzeSingleCorner(points, vSmooth, calibrated, headings, grades, i, end, side);
            if (c) corners.push(c);
        }
        i = end + 1;
    }
    return corners;
}

/**
 * Findet Nachkorrekturen in einer Kurve: Der Betrag der Schräglage sinkt deutlich (≥ 2,8 °/s)
 * und wird danach wieder deutlich aufgebaut, während das Bike noch tief liegt (≥ 14°).
 * Das normale Muster „aufbauen → halten → am Ausgang aufrichten“ zählt NICHT als Korrektur.
 * @returns {number[]} Indizes, an denen die Schräglage erneut aufgebaut wird
 */
function findLeanCorrections(points, calibrated, start, end) {
    const hits = [];
    let prevDelta = 0;
    for (let k = start + 1; k <= end; k++) {
        const dt = Math.max(1, points[k].t - points[k - 1].t);
        const dm = (Math.abs(calibrated[k] || 0) - Math.abs(calibrated[k - 1] || 0)) / dt;
        if (Math.abs(dm) < 2.8) continue;
        if (prevDelta < 0 && dm > 0 && Math.abs(calibrated[k] || 0) >= 14) hits.push(k);
        prevDelta = dm;
    }
    return hits;
}

function analyzeSingleCorner(points, vSmooth, calibrated, headings, grades, start, end, side) {
    const n = points.length;
    let peakIdx = start;
    let peakLean = 0;
    let minV = Infinity;
    let minVIdx = start;

    for (let k = start; k <= end; k++) {
        const al = Math.abs(calibrated[k]);
        if (al > peakLean) {
            peakLean = al;
            peakIdx = k;
        }
        if (vSmooth[k] < minV) {
            minV = vSmooth[k];
            minVIdx = k;
        }
    }

    // Gesamte Richtungsänderung über die Kurve aufsummieren (funktioniert auch bei > 180°-Kehren)
    let cumTurn = 0;
    const pre = Math.max(0, start - 2);
    const post = Math.min(n - 1, end + 2);
    for (let k = pre; k < post; k++) {
        if (haversine(points[k], points[k + 1]) >= 1.5) {
            cumTurn += angleDiff(headings[k], headings[k + 1]);
        }
    }
    const totalAngle = Math.abs(cumTurn);
    if (peakLean < 12 && totalAngle < 36) return null;

    const isHairpin = totalAngle >= 115 && minV < 48;

    // Anfahrt (bis 5 s vor Einlenken), Einlenkpunkt, Scheitel und Ausgang (bis 4 s nach Kurvenende)
    let approachMaxV = vSmooth[start];
    for (let k = Math.max(0, start - 5); k <= start; k++) {
        if (points[start].t - points[k].t <= 6 && vSmooth[k] > approachMaxV) {
            approachMaxV = vSmooth[k];
        }
    }
    const turnInV = vSmooth[start];
    const apexIdx = isHairpin ? minVIdx : peakIdx;
    const apexV = vSmooth[apexIdx];

    let exitMaxV = vSmooth[end];
    for (let k = end; k <= Math.min(n - 1, end + 4); k++) {
        if (points[k].t - points[end].t <= 5 && vSmooth[k] > exitMaxV) {
            exitMaxV = vSmooth[k];
        }
    }

    // Verzögerung VOR tiefer Schräglage vs. IN tiefer Schräglage
    const brakeBefore = Math.max(0, approachMaxV - turnInV);
    const brakeInCorner = Math.max(0, turnInV - minV);
    const exitAccel = exitMaxV - apexV;

    // Linien-Korrekturen ("Nachdrücken"): Schräglage wird mitten im Bogen zurückgenommen und erneut aufgebaut
    const reversals = findLeanCorrections(points, calibrated, start, end).length;
    let maxLeanRate = 0;
    for (let k = start + 1; k <= end; k++) {
        const dt = Math.max(1, points[k].t - points[k - 1].t);
        const dl = Math.abs((calibrated[k] - calibrated[k - 1]) / dt);
        if (dl > maxLeanRate) maxLeanRate = dl;
    }

    const grade = grades[apexIdx] || 0;

    // Einzelkurven-Qualitätswert (0–100)
    let quality = 88;
    if (brakeInCorner > 11 && peakLean >= 18) quality -= Math.min(26, (brakeInCorner - 9) * 1.9);
    if (reversals >= 1) quality -= Math.min(24, reversals * 11);
    if (maxLeanRate > 12) quality -= Math.min(14, (maxLeanRate - 12) * 1.5);
    if (exitAccel >= 4 && exitAccel <= 26) quality += 8;
    else if (exitAccel < 1 && apexV > 28) quality -= 6;
    if (brakeBefore >= 4 && brakeInCorner <= 6) quality += 5;
    quality = Math.round(clamp(30, 99, quality));

    return {
        side,
        isHairpin,
        startIdx: start,
        apexIdx,
        endIdx: end,
        duration: points[end].t - points[start].t + 1,
        km: Math.round((points[apexIdx].d / 1000) * 10) / 10,
        lat: points[apexIdx].lat,
        lon: points[apexIdx].lon,
        ele: points[apexIdx].ele,
        grade: Math.round(grade * 10) / 10,
        peakLean: Math.round(peakLean * 10) / 10,
        totalAngle: Math.round(totalAngle),
        approachV: Math.round(approachMaxV),
        turnInV: Math.round(turnInV),
        apexV: Math.round(apexV),
        exitV: Math.round(exitMaxV),
        brakeBefore: Math.round(brakeBefore),
        brakeInCorner: Math.round(brakeInCorner),
        exitAccel: Math.round(exitAccel),
        reversals,
        maxLeanRate: Math.round(maxLeanRate * 10) / 10,
        quality
    };
}

/*
 * Fahrstil-Phasen je Streckenpunkt – Grundlage für die Einfärbung des 3D-Modells.
 * Jeder Punkt bekommt genau eine Phase, damit man im Modell auf einen Blick sieht,
 * WO gebremst, eingelenkt, gerollt, gezogen oder nachkorrigiert wurde.
 */
export const STYLE_PHASES = [
    { key: 'straight', label: 'Gerade / Verbindung', short: 'Gerade', color: [89, 96, 106], hint: 'Kein Kurvenabschnitt' },
    { key: 'brake', label: 'Anbremsen vor der Kurve', short: 'Anbremsen', color: [111, 168, 255], hint: 'Tempo vor dem Einlenken abgebaut – so soll es sein' },
    { key: 'brakeLean', label: 'Bremsen in Schräglage', short: 'Bremsen in Lage', color: [255, 84, 84], hint: 'Noch deutlich verzögert, während das Bike schon liegt' },
    { key: 'corner', label: 'Einlenken bis Scheitel', short: 'Einlenken', color: [243, 197, 82], hint: 'Bike liegt, Tempo konstant – Linie wird gezogen' },
    { key: 'coast', label: 'Rollen ohne Zug', short: 'Rollen', color: [255, 150, 64], hint: 'Nach dem Scheitel ohne Stützgas ausgerollt' },
    { key: 'drive', label: 'Stützgas & Herausbeschleunigen', short: 'Stützgas', color: [111, 211, 155], hint: 'Ab Scheitel sauber auf Zug – stabil und flüssig' },
    { key: 'correct', label: 'Nachkorrektur der Linie', short: 'Korrektur', color: [196, 140, 255], hint: 'Schräglage mitten im Bogen zurückgenommen und wieder aufgebaut' }
];

const PH = Object.fromEntries(STYLE_PHASES.map((p, i) => [p.key, i]));

/**
 * Ordnet jedem Streckenpunkt eine Fahrstil-Phase (Index in STYLE_PHASES) und die zugehörige Kurve zu.
 * @returns {{ phases: Uint8Array, cornerAt: Int32Array, shares: Object }}
 */
export function buildRideStyle(points, calibrated, corners) {
    const n = points.length;
    const phases = new Uint8Array(n); // 0 = Gerade
    const cornerAt = new Int32Array(n).fill(-1);
    if (!n) return { phases, cornerAt, shares: {} };

    const vSmooth = rollingMedian(points.map((p) => p.kmh || 0), 3);

    // Längsbeschleunigung (m/s²), über ±1 Punkt gemittelt
    const accRaw = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 1);
        const b = Math.min(n - 1, i + 1);
        const dt = points[b].t - points[a].t;
        accRaw[i] = dt > 0 && dt <= 8 ? ((vSmooth[b] - vSmooth[a]) / 3.6) / dt : 0;
    }
    const acc = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 1);
        const b = Math.min(n - 1, i + 1);
        acc[i] = (accRaw[a] + accRaw[i] + accRaw[b]) / 3;
    }

    (corners || []).forEach((c, ci) => {
        const { startIdx: s, apexIdx: ap, endIdx: e } = c;

        // 1. Anfahrt: bis 8 s vor dem Einlenken – nur echte Verzögerung zählt als Anbremsen
        for (let k = s - 1; k >= 0 && points[s].t - points[k].t <= 8; k--) {
            if (cornerAt[k] >= 0 && cornerAt[k] !== ci) break; // nicht in die vorige Kurve hineinmalen
            cornerAt[k] = ci;
            if (acc[k] <= -0.55) phases[k] = PH.brake;
        }

        // 2. In der Kurve: Einlenken → Scheitel → Ausgang
        for (let k = s; k <= e; k++) {
            cornerAt[k] = ci;
            const lean = Math.abs(calibrated[k] || 0);
            const leanLimit = c.isHairpin ? 18 : 12;
            if (acc[k] <= -0.7 && lean >= leanLimit && k <= ap + 1) {
                phases[k] = PH.brakeLean;
            } else if (k < ap) {
                phases[k] = PH.corner;
            } else if (acc[k] >= 0.25) {
                phases[k] = PH.drive;
            } else if (acc[k] <= -0.1 && !c.isHairpin && c.apexV >= 25) {
                phases[k] = PH.coast;
            } else {
                phases[k] = PH.corner;
            }
        }

        // 3. Ausgang: bis 5 s nach Kurvenende weiter auf Zug?
        for (let k = e + 1; k < n && points[k].t - points[e].t <= 5; k++) {
            if (acc[k] < 0.25) break;
            cornerAt[k] = ci;
            phases[k] = PH.drive;
        }

        // 4. Nachkorrekturen: Schräglage zurückgenommen und erneut aufgebaut
        for (const k of findLeanCorrections(points, calibrated, s, e)) {
            for (let j = Math.max(s, k - 2); j <= Math.min(e, k + 1); j++) phases[j] = PH.correct;
        }
    });

    // Anteile der Kurven-Zeit je Phase (für die Legende im 3D-Modell)
    const counts = new Array(STYLE_PHASES.length).fill(0);
    let cornerTotal = 0;
    for (let i = 0; i < n; i++) {
        if (cornerAt[i] < 0 || phases[i] === 0) continue;
        counts[phases[i]]++;
        cornerTotal++;
    }
    const shares = {};
    STYLE_PHASES.forEach((p, i) => {
        if (i === 0) return;
        shares[p.key] = cornerTotal ? Math.round((counts[i] / cornerTotal) * 100) : 0;
    });

    return { phases, cornerAt, shares };
}

/** Hauptfunktion: erstellt das vollständige Coach-Gutachten für eine gespeicherte Tour. */
export function analyzeRideCoach(points, ride = {}) {
    if (!points || points.length < 10) {
        return null;
    }

    const hasLean = Boolean(ride.hasLean && points.some((p) => p.lean !== null));
    const kin = calibrateTrackLean(points, hasLean);
    const corners = extractCorners(points, kin);

    const totalKm = (points[points.length - 1].d || ride.distance || 0) / 1000;
    const durationMin = Math.round(((points[points.length - 1].t - points[0].t) || ride.duration || 0) / 60);
    const movingMin = Math.round((ride.movingTime || (points[points.length - 1].t - points[0].t)) / 60);

    // Pausen erkennen (Standzeit ≥ 4 Minuten am Stück)
    let breaks = 0;
    let longestStintMin = 0;
    let stintStart = points[0].t;
    let stopStart = null;
    for (let i = 1; i < points.length; i++) {
        const dt = points[i].t - points[i - 1].t;
        const moving = (points[i].kmh || 0) >= 6;
        if (dt >= 240) {
            breaks++;
            longestStintMin = Math.max(longestStintMin, Math.round((points[i - 1].t - stintStart) / 60));
            stintStart = points[i].t;
            stopStart = null;
        } else if (!moving) {
            if (stopStart === null) stopStart = points[i - 1].t;
            else if (points[i].t - stopStart >= 240) {
                breaks++;
                longestStintMin = Math.max(longestStintMin, Math.round((stopStart - stintStart) / 60));
                stintStart = points[i].t;
                stopStart = points[i].t + 999999; // erst nach Weiterfahrt neu zählen
            }
        } else {
            if (stopStart !== null && stopStart > points[i].t) stintStart = points[i].t;
            stopStart = null;
        }
    }
    longestStintMin = Math.max(longestStintMin, Math.round((points[points.length - 1].t - stintStart) / 60));

    const style = buildRideStyle(points, kin.calibrated, corners);

    // Sonderfall: reine Verbindungs-/Stadtfahrt mit fast keinen Kurven
    if (corners.length < 4) {
        return {
            ...buildLowCurveReport(points, kin, corners, { totalKm, durationMin, movingMin, breaks, longestStintMin }),
            corners,
            style
        };
    }

    const lefts = corners.filter((c) => c.side === 'L');
    const rights = corners.filter((c) => c.side === 'R');
    const hairpins = corners.filter((c) => c.isHairpin);
    const downhills = corners.filter((c) => c.grade <= -4.5);

    // 1. Linienruhe & Blickführung
    const calmCorners = corners.filter((c) => c.reversals === 0 && c.maxLeanRate <= 11.5).length;
    const calmRatio = calmCorners / corners.length;
    const avgLeanRate = corners.reduce((s, c) => s + c.maxLeanRate, 0) / corners.length;
    const stabilityScore = Math.round(clamp(46, 98, 52 + calmRatio * 42 - Math.max(0, avgLeanRate - 8) * 2.2));

    // 2. Bremspunkt & Kurveneingang
    const deepBrakeCorners = corners.filter((c) => c.brakeInCorner >= 11 && c.peakLean >= 17);
    const deepBrakeRatio = deepBrakeCorners.length / corners.length;
    const cleanEntryCorners = corners.filter((c) => c.brakeInCorner <= 7).length / corners.length;
    const entryScore = Math.round(clamp(45, 98, 56 + cleanEntryCorners * 40 - deepBrakeRatio * 38));

    // 3. Stützgas & Kurvenausgang
    const activeExits = corners.filter((c) => c.exitAccel >= 4 && c.reversals === 0).length / corners.length;
    const coastingExits = corners.filter((c) => c.exitAccel <= 0 && c.apexV >= 25).length / corners.length;
    const exitScore = Math.round(clamp(48, 97, 62 + activeExits * 36 - coastingExits * 22));

    // 4. Links-/Rechts-Symmetrie (auf kalibrierter Basis!)
    const topPeak = (list) => {
        if (!list.length) return 0;
        const sorted = [...list].map((c) => c.peakLean).sort((a, b) => b - a);
        const take = sorted.slice(0, Math.min(5, sorted.length));
        return take.reduce((s, v) => s + v, 0) / take.length;
    };
    const lTop = topPeak(lefts);
    const rTop = topPeak(rights);
    const lrDiff = lefts.length >= 2 && rights.length >= 2 ? Math.abs(lTop - rTop) : 0;
    const weakerSide = lefts.length >= 2 && rights.length >= 2 && lrDiff >= 2.2
        ? (lTop < rTop ? 'L' : 'R')
        : null;
    const lQual = lefts.length ? lefts.reduce((s, c) => s + c.quality, 0) / lefts.length : 82;
    const rQual = rights.length ? rights.reduce((s, c) => s + c.quality, 0) / rights.length : 82;
    const qualGap = lefts.length >= 2 && rights.length >= 2 ? Math.abs(lQual - rQual) : 0;
    const symmetryScore = Math.round(clamp(50, 98, 97 - lrDiff * 3.8 - qualGap * 0.8));

    // 5. Rhythmus & Ausdauer (1. Hälfte vs. letztes Drittel + Pausen)
    const split = Math.floor(corners.length * 0.62);
    const earlyQual = split >= 3
        ? corners.slice(0, split).reduce((s, c) => s + c.quality, 0) / split
        : 84;
    const lateSlice = corners.slice(split);
    const lateQual = lateSlice.length >= 2
        ? lateSlice.reduce((s, c) => s + c.quality, 0) / lateSlice.length
        : earlyQual;
    const fatigueDrop = Math.max(0, earlyQual - lateQual);
    const stintPenalty = longestStintMin > 105 ? Math.min(14, (longestStintMin - 100) * 0.22) : 0;
    const rhythmScore = Math.round(clamp(50, 98, 92 - fatigueDrop * 2.1 - stintPenalty));

    const overallScore = Math.round(
        stabilityScore * 0.26 +
        entryScore * 0.24 +
        exitScore * 0.20 +
        symmetryScore * 0.15 +
        rhythmScore * 0.15
    );

    const skills = [
        {
            key: 'stability',
            label: 'Blick & Linienruhe',
            score: stabilityScore,
            detail: `${Math.round(calmRatio * 100)} % deiner Kurven ohne Nachdrücken durchgezogen`
        },
        {
            key: 'entry',
            label: 'Bremspunkt & Eingang',
            score: entryScore,
            detail: deepBrakeCorners.length === 0
                ? 'Tempo fast immer sauber vor dem Einlenken angepasst'
                : `${deepBrakeCorners.length}× erst tief in der Kurve spürbar verzögert`
        },
        {
            key: 'exit',
            label: 'Stützgas & Ausgang',
            score: exitScore,
            detail: `${Math.round(activeExits * 100)} % der Kurven mit sauberem Zug ab Scheitelpunkt`
        },
        {
            key: 'symmetry',
            label: 'Links / Rechts-Balance',
            score: symmetryScore,
            detail: lefts.length >= 2 && rights.length >= 2
                ? `Top-5 Ø ${de1(lTop)}° links vs. ${de1(rTop)}° rechts${weakerSide ? ` (${weakerSide === 'R' ? 'rechts vorsichtiger' : 'links vorsichtiger'})` : ' – sehr ausgewogen'}`
                : 'Einseitige Streckencharakteristik auf dieser Runde'
        },
        {
            key: 'rhythm',
            label: 'Rhythmus & Ausdauer',
            score: rhythmScore,
            detail: longestStintMin >= 95
                ? `Längste Etappe am Stück: ${longestStintMin} min${fatigueDrop >= 4 ? ' (Ende etwas unruhiger)' : ' (konstant geblieben)'}`
                : fatigueDrop >= 4
                    ? 'Im letzten Drittel etwas mehr Korrekturen als zu Beginn'
                    : 'Gleichmäßiger Fluss vom ersten bis zum letzten Kilometer'
        }
    ];

    const moments = selectCoachMoments(corners, { weakerSide, lTop, rTop });
    const nextRideFocus = buildNextRideFocus(skills, {
        corners,
        hairpins,
        downhills,
        deepBrakeCorners,
        weakerSide,
        lrDiff,
        fatigueDrop,
        longestStintMin
    });

    const { gradeLabel, headline, summaryText } = buildHeadline(overallScore, {
        corners,
        hairpins,
        skills,
        weakerSide
    });

    return {
        overallScore,
        gradeLabel,
        headline,
        summaryText,
        leanMode: kin.leanMode,
        zeroOffset: kin.zeroOffset,
        calibratedLean: kin.calibrated,
        grades: kin.grades,
        stats: {
            cornerCount: corners.length,
            leftCount: lefts.length,
            rightCount: rights.length,
            hairpinCount: hairpins.length,
            downhillCornerCount: downhills.length,
            calmPercent: Math.round(calmRatio * 100),
            maxCalibratedLeft: Math.round(Math.max(0, ...lefts.map((c) => c.peakLean)) * 10) / 10,
            maxCalibratedRight: Math.round(Math.max(0, ...rights.map((c) => c.peakLean)) * 10) / 10,
            breaks,
            longestStintMin
        },
        skills,
        moments,
        nextRideFocus,
        corners,
        style
    };
}

/** Wählt bis zu 4 abwechslungsreiche Lern-Stellen + 1 Vorbild-Kurve auf der Strecke aus. */
function selectCoachMoments(corners, { weakerSide }) {
    const picked = [];
    const usedRanges = [];
    const overlaps = (c) => usedRanges.some(([a, b]) => Math.abs(c.km - a) < 0.6 || (c.startIdx <= b && c.endIdx >= a));
    const mark = (c) => usedRanges.push([c.startIdx - 8, c.endIdx + 8]);

    // 1. Spätes Reinbremsen / Bergab zu schnell am Kurveneingang
    const lateBrakers = corners
        .filter((c) => c.brakeInCorner >= 11 && c.peakLean >= 16)
        .sort((a, b) => (b.brakeInCorner + (b.grade < -4 ? 5 : 0)) - (a.brakeInCorner + (a.grade < -4 ? 5 : 0)));
    if (lateBrakers[0]) {
        const c = lateBrakers[0];
        mark(c);
        const minCornerV = Math.max(0, c.turnInV - c.brakeInCorner);
        const downhillHint = c.grade <= -4
            ? ` (bei ${de0(Math.abs(c.grade))} % Gefälle schiebt das Fahrzeuggewicht zusätzlich aufs Vorderrad)`
            : '';
        picked.push({
            id: `brake-${c.apexIdx}`,
            type: 'entry',
            severity: 'warn',
            badge: 'Bremspunkt',
            title: `${c.side === 'L' ? 'Linkskurve' : 'Rechtskurve'} bei km ${c.km.toLocaleString('de-DE')} – tief in die Kurve verzögert`,
            idx: c.apexIdx,
            startIdx: c.startIdx,
            endIdx: c.endIdx,
            lat: c.lat,
            lon: c.lon,
            km: c.km,
            metricsLabel: `${c.turnInV} → ${minCornerV} km/h in ${de0(c.peakLean)}° Lage`,
            observation: `Du bist mit ${c.turnInV} km/h eingelenkt und hast in Schräglage noch ${c.brakeInCorner} km/h abgebaut${downhillHint}. Das bringt Aufstellmoment und Unruhe in die Gabel.`,
            tip: 'Bremsvorgang eine Fahrzeuglänge früher abschließen, Bremse vorm Einlenkimpuls sanft lösen und bereits vorm Scheitel leichtes Stützgas anlegen.'
        });
    }

    // 2. Nachdrücken / mehrfache Linien-Korrektur in einer Kurve
    const corrections = corners
        .filter((c) => c.reversals >= 1 && !overlaps(c))
        .sort((a, b) => (b.reversals * 10 + b.peakLean) - (a.reversals * 10 + a.peakLean));
    if (corrections[0]) {
        const c = corrections[0];
        mark(c);
        picked.push({
            id: `line-${c.apexIdx}`,
            type: 'stability',
            severity: 'warn',
            badge: 'Linienwahl',
            title: `${c.side === 'L' ? 'Linkskurve' : 'Rechtskurve'} bei km ${c.km.toLocaleString('de-DE')} – ${c.reversals > 1 ? 'mehrfach nachgedrückt' : 'Linie nachkorrigiert'}`,
            idx: c.apexIdx,
            startIdx: c.startIdx,
            endIdx: c.endIdx,
            lat: c.lat,
            lon: c.lon,
            km: c.km,
            metricsLabel: `${de1(c.peakLean)}° · ${c.apexV} km/h · ${c.duration} s`,
            observation: `Mitten im Bogen musste die Schräglage korrigiert werden – oft ein Zeichen für zu frühes Einlenken, wodurch es am Kurvenausgang eng wird.`,
            tip: c.side === 'R'
                ? 'Rechtskurve länger außen anfahren („Hinterschneiden“): erst einlenken, wenn sich die Kurve öffnet, und den Blick früh weit ans innere Kurvenende heben.'
                : 'Linkskurve im eigenen Fahrstreifen erst am späten Einlenkpunkt ansetzen (Kopf bleibt deutlich rechts der Mittellinie!) – dann ziehst du in einem einzigen sauberen Bogen durch.'
        });
    }

    // 3. Spitzkehren-Technik (falls Passfahrt mit Kehren)
    const roughHairpins = corners
        .filter((c) => c.isHairpin && !overlaps(c))
        .sort((a, b) => a.quality - b.quality);
    if (roughHairpins[0] && roughHairpins[0].quality < 88) {
        const c = roughHairpins[0];
        mark(c);
        picked.push({
            id: `hairpin-${c.apexIdx}`,
            type: 'hairpin',
            severity: 'info',
            badge: 'Spitzkehre',
            title: `${c.side === 'L' ? 'Linkskehre' : 'Rechtskehre'} (${c.totalAngle}°) bei km ${c.km.toLocaleString('de-DE')}`,
            idx: c.apexIdx,
            startIdx: c.startIdx,
            endIdx: c.endIdx,
            lat: c.lat,
            lon: c.lon,
            km: c.km,
            metricsLabel: `Scheitel ${c.apexV} km/h · ${c.grade >= 2 ? `↑ ${de1(c.grade)} %` : c.grade <= -2 ? `↓ ${de1(Math.abs(c.grade))} %` : 'eben'}`,
            observation: c.side === 'R'
                ? `Enge Rechtskehren sind der engste Radius am Pass (${c.apexV} km/h am Scheitel) – wer zu weit innen anfährt, verliert Schwung und Stabilität.`
                : `In dieser ${c.totalAngle}°-Linkskehre fiel das Tempo auf ${c.apexV} km/h${c.exitAccel < 4 ? ' mit verhaltenem Zug am Ausgang' : ''}.`,
            tip: 'Vor der Kehre bewusst weit außen bleiben, Kopf und Kinn aktiv über die Schulter zum Kehrenausgang drehen und die Maschine mit sanfter Hinterradbremse + Stützgas stabil auf Zug halten.'
        });
    }

    // 4. Verschenkter Kurvenausgang / zögerliches Stützgas (oder schwächere Schräglagenseite)
    const timidExits = corners
        .filter((c) => !c.isHairpin && c.peakLean >= 16 && c.exitAccel <= 1 && c.apexV >= 32 && c.grade > -5 && !overlaps(c))
        .sort((a, b) => (weakerSide && b.side === weakerSide ? 1 : 0) - (weakerSide && a.side === weakerSide ? 1 : 0) || b.peakLean - a.peakLean);
    if (timidExits[0] && picked.length < 4) {
        const c = timidExits[0];
        mark(c);
        picked.push({
            id: `exit-${c.apexIdx}`,
            type: 'exit',
            severity: 'info',
            badge: 'Stützgas',
            title: `${c.side === 'L' ? 'Linkskurve' : 'Rechtskurve'} bei km ${c.km.toLocaleString('de-DE')} – ohne Zug ausgerollt`,
            idx: c.apexIdx,
            startIdx: c.startIdx,
            endIdx: c.endIdx,
            lat: c.lat,
            lon: c.lon,
            km: c.km,
            metricsLabel: `${c.apexV} → ${c.exitV} km/h · ${de0(c.peakLean)}° Lage`,
            observation: `Nach dem Scheitelpunkt blieb das Tempo flach (${c.apexV} → ${c.exitV} km/h). Ohne leichtes Stützgas lastet mehr Gewicht auf dem Vorderrad.`,
            tip: 'Sobald die Linie zum Ausgang frei sichtbar ist, Millimeter für Millimeter Gas anlegen: Leichtes Stützgas entlastet die Front, beruhigt das Fahrwerk und richtet das Bike fast von selbst auf.'
        });
    }

    // 5. Vorbild-Kurve ("Deine Referenzkurve dieser Tour") – positiver Anker aus dem eigenen Fahrstil!
    const bestCorners = corners
        .filter((c) => c.peakLean >= 18 && c.reversals === 0 && c.exitAccel >= 5 && !overlaps(c))
        .sort((a, b) => (b.quality + b.peakLean * 0.4) - (a.quality + a.peakLean * 0.4));
    const refCorner = bestCorners[0] || [...corners].sort((a, b) => b.quality - a.quality)[0];
    if (refCorner) {
        picked.push({
            id: `best-${refCorner.apexIdx}`,
            type: 'praise',
            severity: 'ok',
            badge: 'Vorbild-Kurve',
            title: `Deine Referenzkurve bei km ${refCorner.km.toLocaleString('de-DE')} (${refCorner.side === 'L' ? 'Links' : 'Rechts'})`,
            idx: refCorner.apexIdx,
            startIdx: refCorner.startIdx,
            endIdx: refCorner.endIdx,
            lat: refCorner.lat,
            lon: refCorner.lon,
            km: refCorner.km,
            metricsLabel: `${de1(refCorner.peakLean)}° · ${refCorner.apexV} → ${refCorner.exitV} km/h`,
            observation: `Vor der Kurve fertig eingeteilt, in einem einzigen ruhigen Impuls auf ${de1(refCorner.peakLean)}° gelegt und ab Scheitel sauber auf ${refCorner.exitV} km/h herausbeschleunigt.`,
            tip: 'Merk dir genau dieses Gefühl (später Einlenkpunkt + ruhiger Oberkörper + sanfter Zug ab Scheitel) als Blaupause für engere oder unübersichtliche Kurven!'
        });
    }

    return picked;
}

function buildNextRideFocus(skills, ctx) {
    const tips = [];
    const sorted = [...skills].sort((a, b) => a.score - b.score);

    for (const s of sorted) {
        if (tips.length >= 3) break;
        if (s.key === 'entry' && s.score < 90) {
            tips.push({
                title: '1 Sekunde früher fertig bremsen („Langsam rein, flüssig raus“)',
                body: ctx.downhills.length >= 3
                    ? 'Gerade auf Gefällstrecken vor dem Einlenkimpuls komplett mit der Vorderbremse fertig sein – dann taucht die Gabel in Schräglage nicht mehr nach und die Linie sitzt sofort.'
                    : 'Setz dir vor Kurven einen klaren Abschlusspunkt fürs Bremsen vor dem Einlenken. Wer am Eingang 3–5 km/h ruhiger ankommt, trifft den Scheitel entspannter und kommt flüssiger raus.'
            });
        } else if (s.key === 'stability' && s.score < 90) {
            tips.push({
                title: 'Später einlenken & Blick weit voraus („Hinterschneiden“)',
                body: 'Nachdrücken in der Kurve entsteht fast immer durch einen Tick zu frühes Einlenken. Bleib außen, bis du tief in den Kurvenausgang schauen kannst – dann reicht ein einziger ruhiger Lenkimpuls.'
            });
        } else if (s.key === 'symmetry' && ctx.weakerSide) {
            tips.push({
                title: ctx.weakerSide === 'R'
                    ? 'Rechtskurven bewusst entspannen & Kopf mitdrehen'
                    : 'Linkskurven mit klarem Außen-Anfahrpunkt einleiten',
                body: ctx.weakerSide === 'R'
                    ? `Kalibriert fährst du Rechtskurven rund ${de1(ctx.lrDiff)}° zurückhaltender als Linkskurven. Dreh in Rechtskurven das Kinn aktiv Richtung Kurvenausgang und lass den rechten Arm am Lenker ganz locker.`
                    : `Deine Rechtskurven sitzen ca. ${de1(ctx.lrDiff)}° satter als Linkskurven. Nutze in Linkskurven die rechte Fahrbahnhälfte zum späten Einlenken, damit der Kopf sicher weg vom Gegenverkehr bleibt.`
            });
        } else if (s.key === 'exit' && s.score < 90) {
            tips.push({
                title: 'Frühes, feines Stützgas ab dem Scheitelpunkt',
                body: 'Lass das Motorrad in der Kurve nicht im Schiebebetrieb rollen: Sobald die Schräglage steht, minimal Stützgas anlegen (ca. 60/40 Lastverteilung aufs Hinterrad) und mit dem Öffnen der Linie sanft aufziehen.'
            });
        } else if (s.key === 'rhythm' && (ctx.longestStintMin >= 90 || ctx.fatigueDrop >= 4)) {
            tips.push({
                title: 'Kurzer Mikro-Stopp nach 75–85 Minuten',
                body: `Nach langen Abschnitten (${ctx.longestStintMin} min am Stück) schleichen sich mehr kleine Linienkorrekturen ein. 5 Minuten Helm ab, Wasser trinken und Schultern lockern hält die Präzision im letzten Drittel hoch.`
            });
        }
    }

    if (ctx.hairpins.length >= 3 && tips.length < 3) {
        tips.push({
            title: `Kehren-Feinschliff (${ctx.hairpins.length} Spitzkehren auf dieser Tour)`,
            body: 'In engen Kehren stabilisiert die Hinterradbremse gegen leichten Gaszug das Bike wie an der Schnur gezogen – Vorderradbremse in starker Lenkeinschlag-Lage komplett offen lassen.'
        });
    }

    // Falls der Fahrer überall > 90 Punkte hat: Meister-Impulse ergänzen
    const fallbacks = [
        {
            title: 'Lockere Hände am Lenker in Schräglage',
            body: 'Prüfe am Scheitelpunkt kurz deine Unterarme: Wenn du die Ellbogen locker hängen lässt, arbeitet das Fahrwerk völlig frei von Störimpulsen.'
        },
        {
            title: 'Blick-Pendel: Weitblick → Einlenkpunkt → Kurvenausgang',
            body: 'Je früher die Augen den Scheitelpunkt loslassen und zum Ausgang wandern, desto runder wird die Linie bei gleichem Sicherheitsgefühl.'
        }
    ];
    for (const f of fallbacks) {
        if (tips.length >= 3) break;
        if (!tips.some((t) => t.title === f.title)) tips.push(f);
    }

    return tips.slice(0, 3);
}

function buildHeadline(score, { corners, hairpins, skills, weakerSide }) {
    const best = [...skills].sort((a, b) => b.score - a.score)[0];
    const weakest = [...skills].sort((a, b) => a.score - b.score)[0];

    let gradeLabel = 'Guter Fluss';
    let headline = 'Saubere, kontrollierte Fahrt mit klaren Reserven';
    if (score >= 88) {
        gradeLabel = 'Souverän & rund';
        headline = 'Sehr harmonischer Kurvenstil – ruhig eingelenkt und sauber auf Zug';
    } else if (score >= 80) {
        gradeLabel = 'Flüssig & sicher';
        headline = 'Starker Grundrhythmus mit wenigen punktuellen Korrekturen';
    } else if (score < 72) {
        gradeLabel = 'Ausbaufähiger Rhythmus';
        headline = 'Gute Basis – mit ruhigerem Kurveneingang steckt hier viel mehr Leichtigkeit drin';
    }

    const passInfo = hairpins.length >= 2 ? ` inklusive ${hairpins.length} Spitzkehren` : '';
    const sideHint = weakerSide
        ? ` Auffällig: ${weakerSide === 'R' ? 'Rechtskurven' : 'Linkskurven'} gehst du etwas verhaltener an.`
        : '';
    const summaryText = `Ausgewertet wurden ${corners.length} Kurven${passInfo}. Deine größte Stärke auf dieser Runde war „${best.label}“ (${best.score}/100) – den größten Hebel fürs nächste Mal bietet „${weakest.label}“ (${weakest.score}/100).${sideHint}`;

    return { gradeLabel, headline, summaryText };
}

function buildLowCurveReport(points, kin, corners, meta) {
    // Gleichmäßigkeit des Tempos auf Etappe bewerten
    let speedJumps = 0;
    for (let i = 2; i < points.length; i++) {
        const dt = points[i].t - points[i - 2].t;
        if (dt > 0 && dt <= 4) {
            const dv = Math.abs((points[i].kmh || 0) - (points[i - 2].kmh || 0));
            if (dv >= 18) speedJumps++;
        }
    }
    const smoothScore = Math.round(clamp(68, 96, 94 - (speedJumps / Math.max(1, meta.totalKm)) * 8));
    const rhythmScore = meta.longestStintMin > 105 ? 76 : 91;
    const overallScore = Math.round((smoothScore + rhythmScore) / 2);

    return {
        overallScore,
        gradeLabel: 'Etappenfahrt',
        headline: 'Ruhige Verbindungsstrecke mit geringem Kurvenanteil',
        summaryText: `Auf diesen ${meta.totalKm.toFixed(1).replace('.', ',')} km lagen nur ${corners.length} ausgeprägte Kurven – der Coach bewertet daher vor allem Gleichmäßigkeit, Vorausschau und Pausenrhythmus.`,
        leanMode: kin.leanMode,
        zeroOffset: kin.zeroOffset,
        calibratedLean: kin.calibrated,
        grades: kin.grades,
        stats: {
            cornerCount: corners.length,
            leftCount: corners.filter((c) => c.side === 'L').length,
            rightCount: corners.filter((c) => c.side === 'R').length,
            hairpinCount: 0,
            downhillCornerCount: 0,
            calmPercent: 100,
            maxCalibratedLeft: 0,
            maxCalibratedRight: 0,
            breaks: meta.breaks,
            longestStintMin: meta.longestStintMin
        },
        skills: [
            { key: 'stability', label: 'Gleichmäßiges Tempo', score: smoothScore, detail: 'Vorausschauende Geschwindigkeitsführung auf den Geraden' },
            { key: 'rhythm', label: 'Etappen- & Pausenrhythmus', score: rhythmScore, detail: `Längster Abschnitt am Stück: ${meta.longestStintMin} min` }
        ],
        moments: [],
        nextRideFocus: [
            {
                title: 'Auf Etappen aktiv locker bleiben',
                body: 'Auf längeren Geraden regelmäßig Schultern kreisen, Knie locker an den Tank legen und die Sitzposition leicht variieren – so bist du hellwach, sobald die Kurven beginnen.'
            },
            {
                title: 'Abstand als Sichtpuffer nutzen',
                body: '3 Sekunden Sicherheitsabstand ersparen hektische Bremsmanöver und halten den Kraftstoffverbrauch spürbar niedriger.'
            }
        ]
    };
}

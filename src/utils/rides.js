/*
 * Kurvenchronik – Einlesen und Auswerten gefahrener Touren.
 *
 * Quellen:
 *  - RideLink-JSON (Premium-Export): Strecke + Geschwindigkeit + Höhe + Schräglage (WingMan) im Sekundentakt
 *  - GPX (beliebige App): nur Strecke, Höhe und Zeit – Geschwindigkeit wird berechnet, keine Schräglage
 *
 * Vorzeichen Schräglage (RideLink/WingMan): negativ = links, positiv = rechts
 * (geprüft an einer Beispielfahrt: Rechtskurven = Kurs nimmt zu = Schräglage positiv).
 */

export const TRACK_FORMAT = 1;

// Ab dieser Schräglage zählt eine Kurve (Grad) und so lange muss sie mindestens dauern (Sekunden)
const CURVE_MIN_LEAN = 12;
const CURVE_MIN_SECONDS = 2;
// Unterhalb dieser Geschwindigkeit gilt man als stehend (m/s ≈ 7 km/h)
const MOVING_SPEED = 2;
// Schräglage zählt erst ab diesem Tempo (m/s ≈ 15 km/h) – sonst würden Seitenständer und Rangieren als Kurve gewertet
const LEAN_MIN_SPEED = 4;

/* ------------------------------------------------------------------ */
/* Einlesen                                                            */
/* ------------------------------------------------------------------ */

/** Erkennt das Format am Inhalt und liefert eine einheitliche Tour (oder wirft einen Fehler mit Klartext). */
export function parseRideFile(text, fileName = '') {
    const trimmed = String(text || '').trimStart();
    if (trimmed.startsWith('{')) return parseRideLinkJson(trimmed, fileName);
    if (trimmed.startsWith('<')) return parseGpx(trimmed, fileName);
    throw new Error(`${fileName || 'Datei'}: weder RideLink-JSON noch GPX`);
}

function num(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : null;
}

export function parseRideLinkJson(text, fileName = '') {
    let json;
    try {
        json = JSON.parse(text);
    } catch {
        throw new Error(`${fileName || 'Datei'}: JSON ist beschädigt`);
    }
    const ride = json.ride || {};
    const rows = Array.isArray(json.data) ? json.data : [];
    let points = rows
        .filter((r) => num(r.gpsLat) !== null && num(r.gpsLon) !== null)
        .map((r) => ({
            t: num(r.gpsTimestamp) ?? num(r.date),
            lat: num(r.gpsLat),
            lon: num(r.gpsLon),
            ele: num(r.gpsHeight),
            v: num(r.gpsSpeed),
            lean: num(r.gyroLeaningAngle)
        }));

    // Fallback: nur Pfad ohne Sensordaten
    if (points.length < 2 && Array.isArray(json.path)) {
        points = json.path.map((p) => ({
            t: num(p.date), lat: num(p.latitude), lon: num(p.longitude), ele: null, v: null, lean: null
        }));
    }
    if (points.length < 2) throw new Error(`${fileName || 'Datei'}: keine Streckenpunkte gefunden`);

    return finalizeRide({
        source: 'ridelink',
        externalId: ride.id ? String(ride.id) : null,
        title: ride.title || null,
        start: ride.startLocation || null,
        end: ride.endLocation || null,
        points
    });
}

function attr(tag, name) {
    const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`));
    return m ? m[1] : null;
}

export function parseGpx(text, fileName = '') {
    const nameMatch = text.match(/<metadata>[\s\S]*?<name>([\s\S]*?)<\/name>/) || text.match(/<trk>\s*<name>([\s\S]*?)<\/name>/);
    const points = [];
    const re = /<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>|<trkpt\b([^>]*)\/>/g;
    let m;
    while ((m = re.exec(text))) {
        const attrs = m[1] || m[3] || '';
        const body = m[2] || '';
        const lat = num(attr(attrs, 'lat'));
        const lon = num(attr(attrs, 'lon'));
        if (lat === null || lon === null) continue;
        const ele = body.match(/<ele>([^<]+)<\/ele>/);
        const time = body.match(/<time>([^<]+)<\/time>/);
        const t = time ? Date.parse(time[1].trim()) / 1000 : null;
        points.push({ t: Number.isFinite(t) ? t : null, lat, lon, ele: ele ? num(ele[1]) : null, v: null, lean: null });
    }
    if (points.length < 2) throw new Error(`${fileName || 'Datei'}: keine Streckenpunkte im GPX`);
    if (points.some((p) => p.t === null)) throw new Error(`${fileName || 'Datei'}: GPX ohne Zeitstempel – keine gefahrene Tour`);

    return finalizeRide({
        source: 'gpx',
        externalId: null,
        title: nameMatch ? decodeXml(nameMatch[1].trim()) : null,
        start: null,
        end: null,
        points
    });
}

function decodeXml(s) {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

/* ------------------------------------------------------------------ */
/* Auswertung                                                          */
/* ------------------------------------------------------------------ */

const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

export function haversine(a, b) {
    const dLat = rad(b.lat - a.lat);
    const dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function bearing(a, b) {
    const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
    const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
    return (Math.atan2(y, x) * 180) / Math.PI;
}

function angleDiff(a, b) {
    return ((b - a + 540) % 360) - 180;
}

/** Sortiert, entfernt Dubletten, ergänzt fehlende Geschwindigkeiten und berechnet alle Kennzahlen. */
function finalizeRide(raw) {
    const pts = raw.points
        .filter((p) => p.t !== null)
        .sort((a, b) => a.t - b.t)
        .filter((p, i, arr) => i === 0 || p.t > arr[i - 1].t);
    if (pts.length < 2) throw new Error('Zu wenige gültige Streckenpunkte');

    // Kumulierte Distanz
    const dist = new Array(pts.length).fill(0);
    for (let i = 1; i < pts.length; i++) dist[i] = dist[i - 1] + haversine(pts[i - 1], pts[i]);

    // Geschwindigkeit nachrechnen, wo sie fehlt (GPX): über ±2 Punkte geglättet
    if (pts.some((p) => p.v === null)) {
        for (let i = 0; i < pts.length; i++) {
            if (pts[i].v !== null) continue;
            const a = Math.max(0, i - 2);
            const b = Math.min(pts.length - 1, i + 2);
            const dt = pts[b].t - pts[a].t;
            pts[i].v = dt > 0 ? (dist[b] - dist[a]) / dt : 0;
        }
    }

    const stats = computeStats(pts, dist);
    const first = pts[0];
    const last = pts[pts.length - 1];
    const startDate = new Date(first.t * 1000);

    const fromPlace = raw.start?.place || null;
    const toPlace = raw.end?.place || null;
    const title = raw.title || (fromPlace && toPlace ? `${fromPlace} → ${toPlace}` : `Tour vom ${startDate.toLocaleDateString('de-DE')}`);
    const countries = [...new Set([raw.start?.country, raw.end?.country].filter(Boolean))];

    return {
        id: raw.externalId ? `rl_${raw.externalId}` : `gpx_${Math.round(first.t)}`,
        source: raw.source,
        externalId: raw.externalId,
        title,
        from: fromPlace,
        to: toPlace,
        regions: [...new Set([raw.start?.region, raw.end?.region].filter(Boolean))],
        countries,
        // ISO-Zeit in lokaler Zeit – sortierbar wie die übrigen Einträge der App
        date: toLocalIso(startDate),
        startTs: first.t,
        endTs: last.t,
        hasLean: pts.some((p) => p.lean !== null),
        ...stats,
        points: pts,
        dist
    };
}

function toLocalIso(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Gleitender Median (Fenster zentriert) – entfernt einzelne Messfehler wie GPS-Sprünge oder Sensor-Zucken. */
function rollingMedian(arr, size) {
    const half = Math.floor(size / 2);
    return arr.map((x, i) => {
        if (x === null || x === undefined) return null;
        const w = [];
        for (let k = Math.max(0, i - half); k <= Math.min(arr.length - 1, i + half); k++) {
            if (arr[k] !== null && arr[k] !== undefined) w.push(arr[k]);
        }
        w.sort((a, b) => a - b);
        return w[Math.floor(w.length / 2)];
    });
}

function computeStats(pts, dist) {
    const n = pts.length;
    // Höchstwerte nur aus geglätteten Reihen: Tempo über 5 s, Schräglage über 3 s
    const vMed = rollingMedian(pts.map((p) => p.v), 5);
    const leanMed = rollingMedian(pts.map((p) => p.lean), 3);
    let movingTime = 0;
    let vMax = 0;
    let eleMax = -Infinity;
    let eleMin = Infinity;
    let eleMaxIdx = 0;
    for (let i = 0; i < n; i++) {
        const p = pts[i];
        if (i > 0) {
            const dt = p.t - pts[i - 1].t;
            if (dt <= 30 && (p.v ?? 0) >= MOVING_SPEED) movingTime += dt;
        }
        if ((vMed[i] ?? 0) > vMax) vMax = vMed[i];
        if (p.ele !== null) {
            if (p.ele > eleMax) { eleMax = p.ele; eleMaxIdx = i; }
            if (p.ele < eleMin) eleMin = p.ele;
        }
    }

    // Höhenmeter: GPS-Höhe über ±15 Punkte glätten, dann 5-m-Hysterese gegen Rauschen
    const eles = pts.map((p) => p.ele);
    let up = 0;
    let down = 0;
    let ref = null;
    for (let i = 0; i < n; i++) {
        if (eles[i] === null) continue;
        let sum = 0;
        let cnt = 0;
        for (let k = Math.max(0, i - 15); k <= Math.min(n - 1, i + 15); k++) {
            if (eles[k] !== null) { sum += eles[k]; cnt++; }
        }
        const e = sum / cnt;
        if (ref === null) { ref = e; continue; }
        const d = e - ref;
        if (d >= 5) { up += d; ref = e; } else if (d <= -5) { down -= d; ref = e; }
    }

    // Kurvigkeit: Kursänderung pro km aus der Strecke im 40-m-Raster, nur in Fahrt (≥ 20 km/h),
    // damit Rangieren, Ampeln und GPS-Zittern im Stand nicht als Kurven zählen
    const step = 40;
    const sampled = [];
    let next = 0;
    for (let i = 0; i < n; i++) {
        if (dist[i] >= next && (pts[i].v ?? 0) >= 5.5) {
            sampled.push({ p: pts[i], d: dist[i] });
            next = dist[i] + step;
        }
    }
    let turn = 0;
    for (let i = 2; i < sampled.length; i++) {
        if (sampled[i].d - sampled[i - 2].d > 3 * step) continue; // Lücke (Pause) überspringen
        const d = Math.abs(angleDiff(bearing(sampled[i - 2].p, sampled[i - 1].p), bearing(sampled[i - 1].p, sampled[i].p)));
        if (d < 90) turn += d; // Abbiegen an Kreuzungen/Wenden nicht als Kurve werten
    }
    const km = dist[n - 1] / 1000;
    const turnPerKm = km > 0 ? turn / km : 0;

    // Schräglage + Kurven (nur mit WingMan-Daten)
    let leanLeft = 0;
    let leanRight = 0;
    let leanLeftIdx = null;
    let leanRightIdx = null;
    const curves = [];
    let run = null;
    let leanSecs20 = 0;
    let leanSecs30 = 0;
    for (let i = 0; i < n; i++) {
        const l = leanMed[i];
        if (l === null || (vMed[i] ?? 0) < LEAN_MIN_SPEED) continue;
        if (l < leanLeft) { leanLeft = l; leanLeftIdx = i; }
        if (l > leanRight) { leanRight = l; leanRightIdx = i; }
        const dt = i > 0 ? Math.min(5, pts[i].t - pts[i - 1].t) : 0;
        if (Math.abs(l) >= 20) leanSecs20 += dt;
        if (Math.abs(l) >= 30) leanSecs30 += dt;

        const side = l <= -CURVE_MIN_LEAN ? 'L' : l >= CURVE_MIN_LEAN ? 'R' : null;
        if (side && run && run.side === side && pts[i].t - pts[run.end].t <= 2) {
            run.end = i;
            if (Math.abs(l) > Math.abs(leanMed[run.peak])) run.peak = i;
        } else if (side) {
            if (run) closeRun(run, pts, curves, leanMed, vMed);
            run = { side, start: i, end: i, peak: i };
        }
    }
    if (run) closeRun(run, pts, curves, leanMed, vMed);

    // Kurvenscore 0–100: Kurvigkeit der Strecke (Grad/km) auf eine Sättigungskurve gelegt.
    // ≈ 40 bei 60 °/km (kurvige Landstraße), ≈ 75 bei 150 °/km, ≈ 95 ab 330 °/km (Passstraße mit Kehren).
    const score = Math.round(100 * (1 - Math.exp(-turnPerKm / 110)));

    return {
        distance: Math.round(dist[n - 1]),
        duration: Math.round(pts[n - 1].t - pts[0].t),
        movingTime: Math.round(movingTime),
        vMax: Math.round(vMax * 3.6),
        vAvg: movingTime > 0 ? Math.round((dist[n - 1] / movingTime) * 3.6) : 0,
        eleMax: Number.isFinite(eleMax) ? Math.round(eleMax) : null,
        eleMin: Number.isFinite(eleMin) ? Math.round(eleMin) : null,
        eleMaxIdx,
        ascent: Math.round(up),
        descent: Math.round(down),
        turnPerKm: Math.round(turnPerKm),
        curveScore: score,
        leanLeft: Math.round(Math.abs(leanLeft) * 10) / 10,
        leanRight: Math.round(leanRight * 10) / 10,
        leanLeftIdx,
        leanRightIdx,
        leanSecs20: Math.round(leanSecs20),
        leanSecs30: Math.round(leanSecs30),
        curveCount: curves.length,
        curvesLeft: curves.filter((c) => c.side === 'L').length,
        curvesRight: curves.filter((c) => c.side === 'R').length,
        curves
    };
}

function closeRun(run, pts, curves, leanMed, vMed) {
    const secs = pts[run.end].t - pts[run.start].t + 1;
    if (secs < CURVE_MIN_SECONDS) return;
    const p = pts[run.peak];
    curves.push({
        side: run.side,
        lean: Math.round(Math.abs(leanMed[run.peak]) * 10) / 10,
        speed: Math.round((vMed[run.peak] ?? 0) * 3.6),
        secs,
        idx: run.peak,
        lat: p.lat,
        lon: p.lon
    });
}

/* ------------------------------------------------------------------ */
/* Kompakte Speicherung                                                */
/* ------------------------------------------------------------------ */

/*
 * Die Strecke wird als Text in einem einzigen Firestore-Feld gespeichert (Polyline-Verfahren
 * mit Differenzen, mehrere Kanäle). Eine 90-Minuten-Fahrt im Sekundentakt braucht so ~50 KB
 * statt ~1 MB als Zahlenliste – und Firestore muss nichts davon indizieren.
 *
 * Kanäle: Breite·1e5, Länge·1e5, Höhe (m), Tempo (km/h), Schräglage·2 (halbe Grad), Zeit (s)
 */
const CHANNELS = 6;
const NO_VALUE = -32768; // Platzhalter für „keine Daten“ (Höhe/Schräglage)

function encodeSigned(value, out) {
    let v = value < 0 ? ~(value << 1) : value << 1;
    while (v >= 0x20) {
        out.push(String.fromCharCode((0x20 | (v & 0x1f)) + 63));
        v >>>= 5;
    }
    out.push(String.fromCharCode(v + 63));
}

export function encodeTrack(points) {
    const out = [];
    const prev = new Array(CHANNELS).fill(0);
    const t0 = Math.round(points[0].t);
    for (const p of points) {
        const row = [
            Math.round(p.lat * 1e5),
            Math.round(p.lon * 1e5),
            p.ele === null ? NO_VALUE : Math.round(p.ele),
            Math.round((p.v ?? 0) * 3.6),
            p.lean === null ? NO_VALUE : Math.round(p.lean * 2),
            Math.round(p.t) - t0
        ];
        for (let c = 0; c < CHANNELS; c++) {
            encodeSigned(row[c] - prev[c], out);
            prev[c] = row[c];
        }
    }
    return { format: TRACK_FORMAT, t0, count: points.length, data: out.join('') };
}

export function decodeTrack(track) {
    const { data, t0 } = track;
    const pts = [];
    const prev = new Array(CHANNELS).fill(0);
    let i = 0;
    let c = 0;
    let row = [];
    while (i < data.length) {
        let shift = 0;
        let result = 0;
        let b;
        do {
            b = data.charCodeAt(i++) - 63;
            result |= (b & 0x1f) << shift;
            shift += 5;
        } while (b >= 0x20);
        const delta = result & 1 ? ~(result >>> 1) : result >>> 1;
        prev[c] += delta;
        row.push(prev[c]);
        c++;
        if (c === CHANNELS) {
            pts.push({
                lat: row[0] / 1e5,
                lon: row[1] / 1e5,
                ele: row[2] === NO_VALUE ? null : row[2],
                kmh: row[3],
                lean: row[4] === NO_VALUE ? null : row[4] / 2,
                t: t0 + row[5]
            });
            row = [];
            c = 0;
        }
    }
    // Kumulierte Distanz für Profil/Diagramme
    let d = 0;
    for (let k = 0; k < pts.length; k++) {
        if (k > 0) d += haversine(pts[k - 1], pts[k]);
        pts[k].d = d;
    }
    return pts;
}

/** Grober Streckenumriss (≈150 Punkte) für Listen-Vorschau und Gesamtkarte – passt ins Übersichts-Dokument. */
export function encodeShape(points, dist, count = 150) {
    const total = dist[dist.length - 1] || 1;
    const out = [];
    let prevLat = 0;
    let prevLon = 0;
    let j = 0;
    for (let k = 0; k <= count; k++) {
        const target = (total * k) / count;
        while (j < points.length - 1 && dist[j] < target) j++;
        const lat = Math.round(points[j].lat * 1e5);
        const lon = Math.round(points[j].lon * 1e5);
        encodeSigned(lat - prevLat, out);
        encodeSigned(lon - prevLon, out);
        prevLat = lat;
        prevLon = lon;
    }
    return out.join('');
}

export function decodeShape(str) {
    const pts = [];
    let i = 0;
    let lat = 0;
    let lon = 0;
    const read = () => {
        let shift = 0;
        let result = 0;
        let b;
        do {
            b = str.charCodeAt(i++) - 63;
            result |= (b & 0x1f) << shift;
            shift += 5;
        } while (b >= 0x20);
        return result & 1 ? ~(result >>> 1) : result >>> 1;
    };
    while (i < (str || '').length) {
        lat += read();
        lon += read();
        pts.push({ lat: lat / 1e5, lon: lon / 1e5 });
    }
    return pts;
}

/** Zerlegt eine eingelesene Tour in Übersichts-Dokument (klein, für Listen) und Streckendokument (groß, bei Bedarf). */
export function splitForStorage(ride) {
    // eslint-disable-next-line no-unused-vars
    const { points, dist, curves, ...summary } = ride;
    const topCurves = [...curves].sort((a, b) => b.lean - a.lean).slice(0, 10);
    const pick = (idx) => (idx === null || idx === undefined ? null : { lat: points[idx].lat, lon: points[idx].lon });
    return {
        summary: {
            ...summary,
            topCurves,
            leanLeftAt: pick(ride.leanLeftIdx),
            leanRightAt: pick(ride.leanRightIdx),
            eleMaxAt: pick(ride.eleMaxIdx),
            bbox: bbox(points),
            shape: encodeShape(points, dist),
            importedAt: new Date().toISOString(),
            trackFormat: TRACK_FORMAT
        },
        track: encodeTrack(points)
    };
}

export function bbox(points) {
    let s = 90, w = 180, n = -90, e = -180;
    for (const p of points) {
        if (p.lat < s) s = p.lat;
        if (p.lat > n) n = p.lat;
        if (p.lon < w) w = p.lon;
        if (p.lon > e) e = p.lon;
    }
    return { s, w, n, e };
}

/* ------------------------------------------------------------------ */
/* Anzeige-Helfer                                                      */
/* ------------------------------------------------------------------ */

export function formatDuration(secs) {
    const s = Math.max(0, Math.round(secs || 0));
    const h = Math.floor(s / 3600);
    const m = Math.round((s % 3600) / 60);
    return h > 0 ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}

export function formatDistance(meters) {
    const km = (meters || 0) / 1000;
    return `${km.toLocaleString('de-DE', { maximumFractionDigits: km < 100 ? 1 : 0 })} km`;
}

/** Farbe nach Schräglage: Silber (gerade) → Gold → Orange → Rot (≥ 35°). */
export function leanColor(lean) {
    if (lean === null || lean === undefined) return '#c9ced4';
    const a = Math.min(35, Math.abs(lean));
    const stops = [
        [0, [201, 206, 212]],
        [10, [214, 196, 140]],
        [20, [243, 197, 82]],
        [28, [255, 146, 64]],
        [35, [255, 84, 84]]
    ];
    for (let i = 1; i < stops.length; i++) {
        if (a <= stops[i][0]) {
            const [a0, c0] = stops[i - 1];
            const [a1, c1] = stops[i];
            const f = (a - a0) / (a1 - a0);
            const c = c0.map((v, k) => Math.round(v + (c1[k] - v) * f));
            return `rgb(${c[0]},${c[1]},${c[2]})`;
        }
    }
    return 'rgb(255,84,84)';
}

export function scoreLabel(score) {
    if (score >= 85) return 'Kurvenrausch';
    if (score >= 65) return 'Sehr kurvig';
    if (score >= 45) return 'Kurvig';
    if (score >= 25) return 'Abwechslungsreich';
    return 'Entspannt';
}

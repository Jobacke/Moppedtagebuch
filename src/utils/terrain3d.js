/*
 * 3D-Gelände & STL-Modell-Generator für gespeicherte Touren.
 *
 * - Projiziert GPS-Punkte (lat, lon, ele) in ein metrisches 3D-Relief-Koordinatensystem
 *   (+X = Ost, +Y = Höhe, -Z = Nord – geografisch unverzerrt und nicht gespiegelt).
 * - Erzeugt sofort ein glattes Offline-Höhenmodell aus den Streckendaten und verfeinert es
 *   bei Internetverbindung automatisch mit echten Copernicus-Geländedaten (Open-Meteo 90m DEM)
 *   für die umliegenden Berge und Täler.
 * - Kann jedes Streckenmodell als wasserdichte Binär-STL-Datei (z. B. für macOS 3D-Vorschau
 *   oder den 3D-Druck als Erinnerungs-Trophäe) exportieren.
 */

const DEM_CACHE_PREFIX = 'mopped_dem_v1_';
const memDemCache = new Map();

/** Glättet GPS-Höhen und füllt eventuelle Lücken linear auf. */
export function smoothElevations(points) {
    const n = points.length;
    const raw = points.map((p) => (Number.isFinite(p.ele) ? p.ele : null));

    // Erste und letzte gültige Höhe suchen
    let firstValid = raw.find((v) => v !== null);
    if (firstValid === undefined) {
        return new Float32Array(n).fill(500);
    }
    for (let i = 0; i < n && raw[i] === null; i++) raw[i] = firstValid;

    let prevIdx = 0;
    for (let i = 1; i < n; i++) {
        if (raw[i] !== null) {
            if (i - prevIdx > 1) {
                for (let k = prevIdx + 1; k < i; k++) {
                    const f = (k - prevIdx) / (i - prevIdx);
                    raw[k] = raw[prevIdx] + (raw[i] - raw[prevIdx]) * f;
                }
            }
            prevIdx = i;
        }
    }
    for (let i = prevIdx + 1; i < n; i++) raw[i] = raw[prevIdx];

    // Gleitendes Mittel (±6 Punkte) gegen GPS-Höhenrauschen
    const out = new Float32Array(n);
    const win = 6;
    for (let i = 0; i < n; i++) {
        let sum = 0;
        let cnt = 0;
        for (let k = Math.max(0, i - win); k <= Math.min(n - 1, i + win); k++) {
            sum += raw[k];
            cnt++;
        }
        out[i] = sum / cnt;
    }
    return out;
}

/** Berechnet Projektion, Bounding-Box (mit Rand) und 3D-Stützpunkte der Strecke. */
export function buildTrackProjection(points) {
    const eles = smoothElevations(points);
    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    for (const p of points) {
        if (p.lat < minLat) minLat = p.lat;
        if (p.lat > maxLat) maxLat = p.lat;
        if (p.lon < minLon) minLon = p.lon;
        if (p.lon > maxLon) maxLon = p.lon;
    }

    const lat0 = (minLat + maxLat) / 2;
    const lon0 = (minLon + maxLon) / 2;
    const cosLat = Math.cos((lat0 * Math.PI) / 180);
    const mPerDegLon = 111320 * cosLat;
    const mPerDegLat = 110540;

    const toMeters = (lat, lon) => ({
        mx: (lon - lon0) * mPerDegLon,
        mz: -(lat - lat0) * mPerDegLat
    });
    const toLatLon = (mx, mz) => ({
        lat: lat0 - mz / mPerDegLat,
        lon: lon0 + mx / mPerDegLon
    });

    const rawSpanX = Math.max(400, (maxLon - minLon) * mPerDegLon);
    const rawSpanZ = Math.max(400, (maxLat - minLat) * mPerDegLat);
    const maxRaw = Math.max(rawSpanX, rawSpanZ);

    // Mindestbreite 46% der Längsseite, damit auch gerade Passstraßen ein schönes Tal-/Berg-Relief zeigen
    const spanX = Math.max(rawSpanX * 1.26, maxRaw * 0.48);
    const spanZ = Math.max(rawSpanZ * 1.26, maxRaw * 0.48);
    const maxSpan = Math.max(spanX, spanZ);

    // Längste Kante im 3D-Raum = 10 Einheiten
    const sceneScale = 10 / maxSpan;
    const sceneW = spanX * sceneScale;
    const sceneD = spanZ * sceneScale;

    let eleMin = Infinity;
    let eleMax = -Infinity;
    for (let i = 0; i < eles.length; i++) {
        if (eles[i] < eleMin) eleMin = eles[i];
        if (eles[i] > eleMax) eleMax = eles[i];
    }
    if (!Number.isFinite(eleMin)) { eleMin = 500; eleMax = 550; }
    const eleSpan = Math.max(25, eleMax - eleMin);

    // Adaptive Basis-Skalierung der Höhe:
    // Reale 1:1-Skalierung plus sanfte Mindest-Plastizität für flachere Landstraßen-Touren,
    // damit sowohl Alpenpässe als auch Hausrunden als echtes 3D-Relief erkennbar sind.
    const trueVert = sceneScale;
    const minReliefHeight = 0.52; // Mindestens ~5% der Modellbreite bei 1x
    const baseVertScale = Math.max(trueVert, minReliefHeight / eleSpan);

    // Steigung (%) geglättet über ~60 m Distanz berechnen
    const grades = new Float32Array(points.length);
    for (let i = 0; i < points.length; i++) {
        let a = i;
        let b = i;
        while (a > 0 && points[i].d - points[a].d < 35) a--;
        while (b < points.length - 1 && points[b].d - points[i].d < 35) b++;
        const dd = (points[b].d || 0) - (points[a].d || 0);
        grades[i] = dd > 12 ? ((eles[b] - eles[a]) / dd) * 100 : 0;
    }

    // Längsbeschleunigung (m/s²) aus geglättetem Tempo für Brems-/Zug-Farbmodus
    const accels = new Float32Array(points.length);
    for (let i = 0; i < points.length; i++) {
        const a = Math.max(0, i - 1);
        const b = Math.min(points.length - 1, i + 1);
        const dt = points[b].t - points[a].t;
        const dv = ((points[b].kmh || 0) - (points[a].kmh || 0)) / 3.6;
        accels[i] = dt > 0 ? dv / dt : 0;
    }

    const projected = points.map((p, i) => {
        const { mx, mz } = toMeters(p.lat, p.lon);
        return {
            idx: i,
            mx,
            mz,
            x: mx * sceneScale,
            z: mz * sceneScale,
            ele: eles[i],
            grade: grades[i],
            accel: accels[i],
            kmh: p.kmh || 0,
            lean: p.lean,
            lat: p.lat,
            lon: p.lon,
            d: p.d || 0,
            t: p.t
        };
    });

    return {
        lat0,
        lon0,
        spanX,
        spanZ,
        maxSpan,
        sceneScale,
        sceneW,
        sceneD,
        eleMin,
        eleMax,
        eleSpan,
        baseVertScale,
        toMeters,
        toLatLon,
        projected
    };
}

/**
 * Erzeugt ein NX × NZ Höhenraster (in Metern ü. NN).
 * Falls `demGrid` (10×10 echte Copernicus-Höhenpunkte) vorliegt, werden echte Berge & Täler
 * genutzt und entlang des Straßenkorridors weich an die GPS-Höhe der Fahrt angebunden.
 */
export function buildTerrainGrid(proj, nx = 72, nz = 72, demGrid = null) {
    const { spanX, spanZ, projected } = proj;
    const stepSample = Math.max(1, Math.floor(projected.length / 180));
    const samples = [];
    for (let i = 0; i < projected.length; i += stepSample) {
        samples.push(projected[i]);
    }
    if (samples[samples.length - 1] !== projected[projected.length - 1]) {
        samples.push(projected[projected.length - 1]);
    }

    const heights = new Float32Array(nx * nz);
    const corridorSigma = Math.max(120, Math.min(650, proj.maxSpan * 0.032));
    const twoSigmaSq = 2 * corridorSigma * corridorSigma;
    const smoothEps = (proj.maxSpan * 0.04) ** 2;

    let gMin = Infinity;
    let gMax = -Infinity;

    for (let iz = 0; iz < nz; iz++) {
        const fz = iz / (nz - 1);
        const mz = (fz - 0.5) * spanZ;
        for (let ix = 0; ix < nx; ix++) {
            const fx = ix / (nx - 1);
            const mx = (fx - 0.5) * spanX;

            // Nächster Streckenpunkt + IDW-Interpolation aus der Strecke
            let minD2 = Infinity;
            let nearestEle = proj.eleMin;
            let wSum = 0;
            let eSum = 0;

            for (let k = 0; k < samples.length; k++) {
                const s = samples[k];
                const dx = mx - s.mx;
                const dz = mz - s.mz;
                const d2 = dx * dx + dz * dz;
                if (d2 < minD2) {
                    minD2 = d2;
                    nearestEle = s.ele;
                }
                const w = 1 / (d2 + smoothEps);
                wSum += w;
                eSum += w * s.ele;
            }
            const idwEle = wSum > 0 ? eSum / wSum : nearestEle;

            let h;
            if (demGrid && demGrid.values?.length === demGrid.rows * demGrid.cols) {
                const demEle = sampleBilinear(demGrid, fx, fz);
                // Direkt unter der Straße dominiert die GPS-Spurhöhe, außen das echte Berg-/Talrelief
                const roadBlend = Math.exp(-minD2 / twoSigmaSq);
                h = demEle * (1 - roadBlend * 0.85) + nearestEle * (roadBlend * 0.85);
            } else {
                // Offline-Fallback: sanftes topografisches Relief um die gefahrene Trasse
                const distRatio = Math.min(1, Math.sqrt(minD2) / (proj.maxSpan * 0.35));
                const wave =
                    Math.sin(mx * 0.0017 + mz * 0.0011) *
                    Math.cos(mz * 0.0019 - mx * 0.0008) *
                    Math.min(65, proj.eleSpan * 0.14) *
                    distRatio;
                const roadBlend = Math.exp(-minD2 / twoSigmaSq);
                h = (idwEle + wave) * (1 - roadBlend) + nearestEle * roadBlend;
            }

            heights[iz * nx + ix] = h;
            if (h < gMin) gMin = h;
            if (h > gMax) gMax = h;
        }
    }

    // Leichtes 3×3-Glättungsfilter für organische Höhenlinien
    const smoothed = new Float32Array(nx * nz);
    gMin = Infinity;
    gMax = -Infinity;
    for (let iz = 0; iz < nz; iz++) {
        for (let ix = 0; ix < nx; ix++) {
            let s = 0;
            let w = 0;
            for (let dz = -1; dz <= 1; dz++) {
                const zz = Math.max(0, Math.min(nz - 1, iz + dz));
                for (let dx = -1; dx <= 1; dx++) {
                    const xx = Math.max(0, Math.min(nx - 1, ix + dx));
                    const kw = dx === 0 && dz === 0 ? 4 : dx === 0 || dz === 0 ? 2 : 1;
                    s += heights[zz * nx + xx] * kw;
                    w += kw;
                }
            }
            const val = s / w;
            smoothed[iz * nx + ix] = val;
            if (val < gMin) gMin = val;
            if (val > gMax) gMax = val;
        }
    }

    return {
        nx,
        nz,
        heights: smoothed,
        minEle: Math.min(gMin, proj.eleMin),
        maxEle: Math.max(gMax, proj.eleMax),
        hasRealDem: Boolean(demGrid)
    };
}

function sampleBilinear(grid, fx, fz) {
    const { cols, rows, values } = grid;
    const gx = Math.max(0, Math.min(cols - 1.0001, fx * (cols - 1)));
    const gz = Math.max(0, Math.min(rows - 1.0001, fz * (rows - 1)));
    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    const tx = gx - x0;
    const tz = gz - z0;
    const v00 = values[z0 * cols + x0];
    const v10 = values[z0 * cols + x0 + 1];
    const v01 = values[(z0 + 1) * cols + x0];
    const v11 = values[(z0 + 1) * cols + x0 + 1];
    const a = v00 + (v10 - v00) * tx;
    const b = v01 + (v11 - v01) * tx;
    return a + (b - a) * tz;
}

/** Fragt einmalig ein 10×10 Copernicus-DEM-Höhenraster bei Open-Meteo ab (100 Punkte, kein API-Key nötig). */
export async function fetchSurroundingDem(rideId, proj, signal) {
    const cacheKey = `${DEM_CACHE_PREFIX}${rideId}`;
    if (memDemCache.has(cacheKey)) return memDemCache.get(cacheKey);
    try {
        const cached = sessionStorage.getItem(cacheKey);
        if (cached) {
            const parsed = JSON.parse(cached);
            memDemCache.set(cacheKey, parsed);
            return parsed;
        }
    } catch { /* ignore */ }

    const cols = 10;
    const rows = 10;
    const lats = [];
    const lons = [];
    for (let iz = 0; iz < rows; iz++) {
        const mz = (iz / (rows - 1) - 0.5) * proj.spanZ;
        for (let ix = 0; ix < cols; ix++) {
            const mx = (ix / (cols - 1) - 0.5) * proj.spanX;
            const ll = proj.toLatLon(mx, mz);
            lats.push(ll.lat.toFixed(5));
            lons.push(ll.lon.toFixed(5));
        }
    }

    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lats.join(',')}&longitude=${lons.join(',')}`;
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`DEM HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data?.elevation) || data.elevation.length !== cols * rows) {
        throw new Error('Ungültige DEM-Antwort');
    }

    const values = data.elevation.map((v) => (Number.isFinite(v) ? v : proj.eleMin));
    const grid = { cols, rows, values };
    memDemCache.set(cacheKey, grid);
    try {
        sessionStorage.setItem(cacheKey, JSON.stringify(grid));
    } catch { /* ignore */ }
    return grid;
}

/** Liest die Geländehöhe (in Metern) an beliebiger Szene-Koordinate (x, z) aus dem Terrain-Raster. */
export function sampleTerrainAtScene(terrain, proj, x, z) {
    const fx = x / proj.sceneW + 0.5;
    const fz = z / proj.sceneD + 0.5;
    return sampleBilinear(
        { cols: terrain.nx, rows: terrain.nz, values: terrain.heights },
        Math.max(0, Math.min(1, fx)),
        Math.max(0, Math.min(1, fz))
    );
}

/**
 * Erzeugt ein wasserdichtes Binär-STL-Modell (140 mm längste Kante) des Geländeblocks
 * inklusive erhabener 3D-Fahrspur zum Anschauen in macOS Vorschau/QuickLook oder für den 3D-Druck.
 */
export function generateDioramaStl(proj, terrain, exaggeration = 2.0) {
    const { nx, nz } = terrain;
    // Strecke auf dem Raster leicht erhaben prägen ("gravierte Passstraße"), damit sie beim 3D-Druck sichtbar ist
    const embossed = new Float32Array(terrain.heights);
    const step = Math.max(1, Math.floor(proj.projected.length / 500));
    const ridgeRadiusM = Math.max(35, proj.maxSpan * 0.011);
    const r2 = ridgeRadiusM * ridgeRadiusM;
    const ridgeBoostM = Math.max(8, (terrain.maxEle - terrain.minEle) * 0.045);

    for (let iz = 0; iz < nz; iz++) {
        const mz = (iz / (nz - 1) - 0.5) * proj.spanZ;
        for (let ix = 0; ix < nx; ix++) {
            const mx = (ix / (nx - 1) - 0.5) * proj.spanX;
            let best = Infinity;
            for (let k = 0; k < proj.projected.length; k += step) {
                const p = proj.projected[k];
                const dx = mx - p.mx;
                const dz = mz - p.mz;
                const d2 = dx * dx + dz * dz;
                if (d2 < best) best = d2;
            }
            if (best < r2 * 2.2) {
                embossed[iz * nx + ix] += ridgeBoostM * Math.exp(-best / r2);
            }
        }
    }

    // In Millimeter umrechnen (längste Kante = 140 mm, Sockelstärke = 4 mm)
    // Wichtig für STL: Z ist oben (+Z = Höhe), X = Ost, Y = Nord (-mz)
    const mmPerScene = 140 / 10;
    const vertScale = proj.baseVertScale * exaggeration;
    const baseZ = 0;
    const minTopZ = 4.0;

    const vx = (ix) => ((ix / (nx - 1) - 0.5) * proj.sceneW) * mmPerScene;
    const vy = (iz) => ((0.5 - iz / (nz - 1)) * proj.sceneD) * mmPerScene;
    const vz = (ix, iz) => minTopZ + (embossed[iz * nx + ix] - terrain.minEle) * vertScale * mmPerScene;

    const quadsTop = (nx - 1) * (nz - 1);
    const quadsBottom = (nx - 1) * (nz - 1);
    const quadsSides = 2 * (nx - 1) + 2 * (nz - 1);
    const triCount = (quadsTop + quadsBottom + quadsSides) * 2;

    const buf = new ArrayBuffer(84 + triCount * 50);
    const view = new DataView(buf);
    const header = 'Moppedtagebuch 3D-Streckenmodell (Binary STL)';
    for (let i = 0; i < 80; i++) {
        view.setUint8(i, i < header.length ? header.charCodeAt(i) : 32);
    }
    view.setUint32(80, triCount, true);

    let offset = 84;
    const writeTri = (ax, ay, az, bx, by, bz, cx, cy, cz) => {
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const wx = cx - ax, wy = cy - ay, wz = cz - az;
        let nx0 = uy * wz - uz * wy;
        let ny0 = uz * wx - ux * wz;
        let nz0 = ux * wy - uy * wx;
        const len = Math.hypot(nx0, ny0, nz0) || 1;
        nx0 /= len; ny0 /= len; nz0 /= len;

        view.setFloat32(offset, nx0, true);
        view.setFloat32(offset + 4, ny0, true);
        view.setFloat32(offset + 8, nz0, true);
        view.setFloat32(offset + 12, ax, true);
        view.setFloat32(offset + 16, ay, true);
        view.setFloat32(offset + 20, az, true);
        view.setFloat32(offset + 24, bx, true);
        view.setFloat32(offset + 28, by, true);
        view.setFloat32(offset + 32, bz, true);
        view.setFloat32(offset + 36, cx, true);
        view.setFloat32(offset + 40, cy, true);
        view.setFloat32(offset + 44, cz, true);
        view.setUint16(offset + 48, 0, true);
        offset += 50;
    };

    // Oberfläche (iz=0 ist Nord = max Y, iz=nz-1 ist Süd = min Y)
    for (let iz = 0; iz < nz - 1; iz++) {
        const y0 = vy(iz), y1 = vy(iz + 1);
        for (let ix = 0; ix < nx - 1; ix++) {
            const x0 = vx(ix), x1 = vx(ix + 1);
            const z00 = vz(ix, iz), z10 = vz(ix + 1, iz);
            const z01 = vz(ix, iz + 1), z11 = vz(ix + 1, iz + 1);
            // Normale zeigt nach +Z (oben)
            writeTri(x0, y1, z01, x1, y1, z11, x1, y0, z10);
            writeTri(x0, y1, z01, x1, y0, z10, x0, y0, z00);
            // Bodenplatte (Normale nach -Z)
            writeTri(x0, y1, baseZ, x1, y0, baseZ, x1, y1, baseZ);
            writeTri(x0, y1, baseZ, x0, y0, baseZ, x1, y0, baseZ);
        }
    }

    // Nordwand (iz = 0, Y = max) & Südwand (iz = nz - 1, Y = min)
    for (let ix = 0; ix < nx - 1; ix++) {
        const x0 = vx(ix), x1 = vx(ix + 1);
        const yN = vy(0);
        writeTri(x1, yN, baseZ, x0, yN, baseZ, x0, yN, vz(ix, 0));
        writeTri(x1, yN, baseZ, x0, yN, vz(ix, 0), x1, yN, vz(ix + 1, 0));

        const yS = vy(nz - 1);
        writeTri(x0, yS, baseZ, x1, yS, baseZ, x1, yS, vz(ix + 1, nz - 1));
        writeTri(x0, yS, baseZ, x1, yS, vz(ix + 1, nz - 1), x0, yS, vz(ix, nz - 1));
    }

    // Westwand (ix = 0, X = min) & Ostwand (ix = nx - 1, X = max)
    for (let iz = 0; iz < nz - 1; iz++) {
        const y0 = vy(iz), y1 = vy(iz + 1);
        const xW = vx(0);
        writeTri(xW, y0, baseZ, xW, y1, baseZ, xW, y1, vz(0, iz + 1));
        writeTri(xW, y0, baseZ, xW, y1, vz(0, iz + 1), xW, y0, vz(0, iz));

        const xE = vx(nx - 1);
        writeTri(xE, y1, baseZ, xE, y0, baseZ, xE, y0, vz(nx - 1, iz));
        writeTri(xE, y1, baseZ, xE, y0, vz(nx - 1, iz), xE, y1, vz(nx - 1, iz + 1));
    }

    return new Blob([buf], { type: 'model/stl' });
}

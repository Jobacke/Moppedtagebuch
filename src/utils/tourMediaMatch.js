/**
 * Automatische & manuelle Zuordnung von Galerie-Videos/-Fotos zu aufgezeichneten Touren.
 *
 * Priorität für den Aufnahmezeitpunkt eines Mediums:
 * 1. Dateiname (z. B. "202608310540.MP4", "DJI_20260831142512_0001_D.MP4", "2026-08-31_14-25-12")
 *    – immun gegen verschobene Datei-Zeitstempel nach Cloud-Kopien!
 * 2. Gespeichertes `date`-Feld (ISO-Zeitstempel in Firestore).
 */

export const isVideoMedia = (item) => {
    if (!item) return false;
    if (item.mediaType === 'video') return true;
    if (item.mimeType && item.mimeType.startsWith('video/')) return true;
    const target = `${item.name || ''} ${item.filePath || ''} ${item.url || ''}`;
    return /\.(mp4|mov|webm|m4v|3gp|avi|mkv)(\?|$)/i.test(target);
};

function toUnixSec(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n > 1e11 ? Math.round(n / 1000) : Math.round(n);
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

function formatDayKey(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatTimeLabel(d) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())} Uhr`;
}

function makeLocalDate(y, m, day, hh, mm, ss = 0) {
    const yr = Number(y);
    const mo = Number(m);
    const dy = Number(day);
    const h = Number(hh);
    const mi = Number(mm);
    const s = Number(ss || 0);
    if (yr < 2015 || yr > 2100 || mo < 1 || mo > 12 || dy < 1 || dy > 31) return null;
    if (h < 0 || h > 23 || mi < 0 || mi > 59 || s < 0 || s > 59) return null;
    const d = new Date(yr, mo - 1, dy, h, mi, s);
    if (Number.isNaN(d.getTime())) return null;
    return d;
}

/**
 * Extrahiert den Aufnahmezeitpunkt aus Dateinamen (DJI, Smartphone, etc.) oder `item.date`.
 */
export function extractMediaTime(item) {
    const name = String(item?.name || '');

    // 1. Kompaktes Muster: "202608301938.MP4" oder "DJI_20260831142512_0042_D.MP4" oder "VID_20260831_142512.mp4"
    let m = name.match(/(?:^|[^0-9])(20\d{2})(0[1-9]|1[0-2])([0-2]\d|3[01])[_-]?([01]\d|2[0-3])([0-5]\d)([0-5]\d)?(?=$|[^0-9])/);
    if (m) {
        const d = makeLocalDate(m[1], m[2], m[3], m[4], m[5], m[6] || 0);
        if (d) {
            return {
                tsSec: Math.round(d.getTime() / 1000),
                hasExactTime: true,
                dayKey: formatDayKey(d),
                timeLabel: formatTimeLabel(d),
                source: 'filename'
            };
        }
    }

    // 2. Getrenntes ISO-Muster im Dateinamen: "2026-08-31_14-25-12" oder "2026-08-31 14.25.12"
    m = name.match(/(20\d{2})[-_.](0[1-9]|1[0-2])[-_.]([0-2]\d|3[01])[T _-]([01]\d|2[0-3])[:._-]([0-5]\d)(?:[:._-]([0-5]\d))?/);
    if (m) {
        const d = makeLocalDate(m[1], m[2], m[3], m[4], m[5], m[6] || 0);
        if (d) {
            return {
                tsSec: Math.round(d.getTime() / 1000),
                hasExactTime: true,
                dayKey: formatDayKey(d),
                timeLabel: formatTimeLabel(d),
                source: 'filename'
            };
        }
    }

    // 3. Fallback: gespeichertes `item.date`
    if (item?.date) {
        const raw = String(item.date);
        const d = new Date(raw);
        if (!Number.isNaN(d.getTime())) {
            // Manuell im Datums-Picker gesetzte Daten enden auf T12:00:00.000Z (nur Tag genau)
            const isDateOnlyPicker = /T12:00:00(?:\.000)?Z$/i.test(raw) || /^\d{4}-\d{2}-\d{2}$/.test(raw);
            return {
                tsSec: Math.round(d.getTime() / 1000),
                hasExactTime: !isDateOnlyPicker,
                dayKey: formatDayKey(d),
                timeLabel: isDateOnlyPicker ? '' : formatTimeLabel(d),
                source: 'date'
            };
        }
    }

    return { tsSec: null, hasExactTime: false, dayKey: '', timeLabel: '', source: 'none' };
}

/**
 * Liefert Start- und End-Zeitstempel (Unix-Sekunden) sowie Kalendertag einer Tour.
 */
export function getRideWindow(ride) {
    if (!ride) return null;
    let startSec = toUnixSec(ride.startTs);
    let endSec = toUnixSec(ride.endTs);

    if (!startSec && ride.date) {
        const d = new Date(ride.date);
        if (!Number.isNaN(d.getTime())) {
            startSec = Math.round(d.getTime() / 1000);
        }
    }
    if (startSec && (!endSec || endSec < startSec)) {
        const dur = Number(ride.duration || ride.movingTime || 0);
        endSec = startSec + (dur > 0 ? dur : 3600);
    }

    let dayKey = '';
    if (ride.date && /^\d{4}-\d{2}-\d{2}/.test(String(ride.date))) {
        dayKey = String(ride.date).slice(0, 10);
    } else if (startSec) {
        dayKey = formatDayKey(new Date(startSec * 1000));
    }

    return { startSec, endSec, dayKey };
}

/**
 * Ordnet ein Medium (Foto/Video) automatisch oder manuell einer Tour zu.
 * Rückgabe: { ride, matchType: 'manual' | 'exact' | 'buffer' | 'day', mediaTime } oder null.
 */
export function matchMediaToRide(item, rides) {
    if (!item || !Array.isArray(rides) || !rides.length) return null;
    const mediaTime = extractMediaTime(item);

    // 0. Manuelle Entscheidung hat immer Vorrang
    if (item.rideId === 'none') return null;
    if (item.rideId) {
        const manualRide = rides.find((r) => r.id === item.rideId);
        if (manualRide) {
            return { ride: manualRide, matchType: 'manual', mediaTime };
        }
    }

    const windows = rides.map((ride) => ({ ride, win: getRideWindow(ride) })).filter((x) => x.win);

    // 1. Exakter Treffer innerhalb [startSec, endSec]
    if (mediaTime.tsSec && mediaTime.hasExactTime) {
        const exact = windows.find(
            ({ win }) => win.startSec && win.endSec && mediaTime.tsSec >= win.startSec && mediaTime.tsSec <= win.endSec
        );
        if (exact) {
            return { ride: exact.ride, matchType: 'exact', mediaTime };
        }

        // 2. Puffer ±20 Minuten (Start/Ziel/Fotostopp)
        const BUFFER_SEC = 20 * 60;
        let bestBuffer = null;
        let bestDist = Infinity;
        for (const entry of windows) {
            const { win } = entry;
            if (!win.startSec || !win.endSec) continue;
            const dist = mediaTime.tsSec < win.startSec
                ? win.startSec - mediaTime.tsSec
                : mediaTime.tsSec - win.endSec;
            if (dist <= BUFFER_SEC && dist < bestDist) {
                bestDist = dist;
                bestBuffer = entry;
            }
        }
        if (bestBuffer) {
            return { ride: bestBuffer.ride, matchType: 'buffer', mediaTime };
        }
    }

    // 3. Gleicher Kalendertag
    if (mediaTime.dayKey) {
        const sameDay = windows.filter(({ win }) => win.dayKey === mediaTime.dayKey);
        if (sameDay.length === 1) {
            return { ride: sameDay[0].ride, matchType: 'day', mediaTime };
        }
        if (sameDay.length > 1 && mediaTime.tsSec && mediaTime.hasExactTime) {
            // Mehrere Touren am selben Tag: bis ±2,5 Std. (z. B. Zeitzonen-/Uhrzeit-Versatz) zur nächsten Tour
            const MAX_SAME_DAY_GAP = 150 * 60;
            let best = null;
            let bestDist = Infinity;
            for (const entry of sameDay) {
                const { win } = entry;
                if (!win.startSec || !win.endSec) continue;
                const dist = mediaTime.tsSec < win.startSec
                    ? win.startSec - mediaTime.tsSec
                    : mediaTime.tsSec > win.endSec
                        ? mediaTime.tsSec - win.endSec
                        : 0;
                if (dist <= MAX_SAME_DAY_GAP && dist < bestDist) {
                    bestDist = dist;
                    best = entry;
                }
            }
            if (best) {
                return { ride: best.ride, matchType: 'day', mediaTime };
            }
        }
    }

    return null;
}

/**
 * Findet bei exaktem Zeit-Treffer den exakten Streckenpunkt (km, Position, Tempo) auf der Tour.
 */
export function findTrackMomentForMedia(points, item) {
    if (!Array.isArray(points) || points.length < 2 || !item) return null;
    const mediaTime = extractMediaTime(item);
    if (!mediaTime.tsSec || !mediaTime.hasExactTime) return null;

    const firstT = toUnixSec(points[0].t);
    const lastT = toUnixSec(points[points.length - 1].t);
    if (!firstT || !lastT) return null;

    // Nur Streckenposition anzeigen, wenn Zeitstempel wirklich innerhalb ±10 Min. der Fahrt liegt
    if (mediaTime.tsSec < firstT - 600 || mediaTime.tsSec > lastT + 600) return null;

    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < points.length; i++) {
        const ptSec = toUnixSec(points[i].t);
        if (!ptSec) continue;
        const diff = Math.abs(ptSec - mediaTime.tsSec);
        if (diff < bestDiff) {
            bestDiff = diff;
            bestIdx = i;
        }
    }

    const pt = points[bestIdx];
    return {
        idx: bestIdx,
        lat: pt.lat,
        lon: pt.lon,
        distKm: Number(((pt.d || 0) / 1000).toFixed(1)),
        kmh: pt.kmh || 0,
        timeLabel: mediaTime.timeLabel
    };
}

/**
 * Zählt zugeordnete Medien je Tour-ID (für schnelle Badges in der Touren-Chronik).
 */
export function countMediaByRide(photos, rides) {
    const counts = new Map();
    if (!Array.isArray(photos) || !Array.isArray(rides) || !rides.length) return counts;
    for (const p of photos) {
        const matched = matchMediaToRide(p, rides);
        if (matched?.ride?.id) {
            counts.set(matched.ride.id, (counts.get(matched.ride.id) || 0) + 1);
        }
    }
    return counts;
}

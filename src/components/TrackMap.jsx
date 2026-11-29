import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { Plus, Minus, Maximize2 } from 'lucide-react';
import { leanColor } from '../utils/rides';

/*
 * Schlanke Kartenansicht ohne Zusatzbibliothek: dunkle Kartenkacheln (CARTO, OpenStreetMap-Daten)
 * plus eine Zeichenfläche für die Strecke. Verschieben per Finger/Maus, Zoom per Knopf,
 * Doppeltipp oder Mausrad.
 */

const TILE = 256;
const MIN_Z = 3;
const MAX_Z = 18;

function project(lat, lon, z) {
    const s = TILE * 2 ** z;
    const sin = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
    return {
        x: ((lon + 180) / 360) * s,
        y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s
    };
}

function fitView(bbox, w, h, pad = 28) {
    for (let z = MAX_Z - 2; z >= MIN_Z; z--) {
        const a = project(bbox.n, bbox.w, z);
        const b = project(bbox.s, bbox.e, z);
        if (b.x - a.x <= w - pad * 2 && b.y - a.y <= h - pad * 2) {
            return { z, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
        }
    }
    const a = project(bbox.n, bbox.w, MIN_Z);
    const b = project(bbox.s, bbox.e, MIN_Z);
    return { z: MIN_Z, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
}

/**
 * @param lines   Liste von Linien: { points:[{lat,lon,lean?}], color?, byLean?, width? }
 * @param markers Liste von Punkten: { lat, lon, label?, color? }
 * @param bbox    Ausschnitt beim Öffnen { s, w, n, e }
 */
export default function TrackMap({ lines = [], markers = [], bbox, height = 300, highlight = null }) {
    const wrapRef = useRef(null);
    const canvasRef = useRef(null);
    const [size, setSize] = useState({ w: 0, h: height });
    const [view, setView] = useState(null);
    const drag = useRef(null);
    const pinch = useRef(null);

    // Größe beobachten
    useEffect(() => {
        const el = wrapRef.current;
        if (!el) return undefined;
        const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
        ro.observe(el);
        setSize({ w: el.clientWidth, h: el.clientHeight });
        return () => ro.disconnect();
    }, []);

    const bboxKey = bbox ? `${bbox.s},${bbox.w},${bbox.n},${bbox.e}` : '';
    const reset = useCallback(() => {
        if (bbox && size.w) setView(fitView(bbox, size.w, size.h));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bboxKey, size.w, size.h]);

    useEffect(() => {
        reset();
    }, [reset]);

    const zoomBy = useCallback((dz, anchor) => {
        setView((v) => {
            if (!v) return v;
            const z = Math.max(MIN_Z, Math.min(MAX_Z, v.z + dz));
            if (z === v.z) return v;
            const f = 2 ** (z - v.z);
            // Punkt unter dem Finger/Zeiger bleibt stehen
            const ax = anchor ? anchor.x - size.w / 2 : 0;
            const ay = anchor ? anchor.y - size.h / 2 : 0;
            return { z, cx: (v.cx + ax) * f - ax, cy: (v.cy + ay) * f - ay };
        });
    }, [size.w, size.h]);

    // Strecke zeichnen
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !view || !size.w) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = size.w * dpr;
        canvas.height = size.h * dpr;
        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, size.w, size.h);
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        const ox = view.cx - size.w / 2;
        const oy = view.cy - size.h / 2;
        const toPx = (p) => {
            const q = project(p.lat, p.lon, view.z);
            return [q.x - ox, q.y - oy];
        };

        for (const line of lines) {
            const pts = line.points || [];
            if (pts.length < 2) continue;
            const width = line.width || (view.z >= 13 ? 4.5 : 3.5);
            // dunkler Schatten unter der Linie für Kontrast
            ctx.beginPath();
            pts.forEach((p, i) => {
                const [x, y] = toPx(p);
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            });
            ctx.strokeStyle = 'rgba(0,0,0,0.55)';
            ctx.lineWidth = width + 3;
            ctx.stroke();

            if (!line.byLean) {
                ctx.strokeStyle = line.color || '#dfe3e8';
                ctx.lineWidth = width;
                ctx.stroke();
                continue;
            }
            // Abschnitte gleicher Farbe zusammenfassen (Schräglage auf 1° gerundet)
            let i = 0;
            while (i < pts.length - 1) {
                const key = Math.round(Math.abs(pts[i].lean ?? 0));
                ctx.beginPath();
                const [x0, y0] = toPx(pts[i]);
                ctx.moveTo(x0, y0);
                let j = i + 1;
                while (j < pts.length) {
                    const [x, y] = toPx(pts[j]);
                    ctx.lineTo(x, y);
                    if (Math.round(Math.abs(pts[j].lean ?? 0)) !== key) break;
                    j++;
                }
                ctx.strokeStyle = leanColor(key);
                ctx.lineWidth = width;
                ctx.stroke();
                i = Math.min(j, pts.length - 1);
                if (j >= pts.length) break;
            }
        }
    }, [lines, view, size.w, size.h]);

    const tiles = useMemo(() => {
        if (!view || !size.w) return [];
        const ox = view.cx - size.w / 2;
        const oy = view.cy - size.h / 2;
        const n = 2 ** view.z;
        const out = [];
        for (let tx = Math.floor(ox / TILE); tx <= Math.floor((ox + size.w) / TILE); tx++) {
            for (let ty = Math.floor(oy / TILE); ty <= Math.floor((oy + size.h) / TILE); ty++) {
                if (ty < 0 || ty >= n) continue;
                const wx = ((tx % n) + n) % n;
                const sub = 'abcd'[(wx + ty) % 4];
                out.push({
                    key: `${view.z}/${tx}/${ty}`,
                    src: `https://${sub}.basemaps.cartocdn.com/dark_all/${view.z}/${wx}/${ty}@2x.png`,
                    left: tx * TILE - ox,
                    top: ty * TILE - oy
                });
            }
        }
        return out;
    }, [view, size.w, size.h]);

    const markerPos = (m) => {
        const q = project(m.lat, m.lon, view.z);
        return { left: q.x - (view.cx - size.w / 2), top: q.y - (view.cy - size.h / 2) };
    };

    // Gesten
    const pointers = useRef(new Map());
    const onPointerDown = (e) => {
        if (e.target.closest('button')) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pointers.current.size === 2) {
            const [a, b] = [...pointers.current.values()];
            pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y) };
            drag.current = null;
        } else {
            drag.current = { x: e.clientX, y: e.clientY };
        }
    };
    const onPointerMove = (e) => {
        if (!pointers.current.has(e.pointerId)) return;
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pinch.current && pointers.current.size === 2) {
            const [a, b] = [...pointers.current.values()];
            const d = Math.hypot(a.x - b.x, a.y - b.y);
            const ratio = d / pinch.current.dist;
            if (ratio > 1.6 || ratio < 0.62) {
                const rect = wrapRef.current.getBoundingClientRect();
                zoomBy(ratio > 1 ? 1 : -1, { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top });
                pinch.current.dist = d;
            }
            return;
        }
        if (!drag.current) return;
        const dx = e.clientX - drag.current.x;
        const dy = e.clientY - drag.current.y;
        drag.current = { x: e.clientX, y: e.clientY };
        setView((v) => (v ? { ...v, cx: v.cx - dx, cy: v.cy - dy } : v));
    };
    const onPointerUp = (e) => {
        pointers.current.delete(e.pointerId);
        if (pointers.current.size < 2) pinch.current = null;
        if (pointers.current.size === 0) drag.current = null;
    };
    const onDoubleClick = (e) => {
        const rect = wrapRef.current.getBoundingClientRect();
        zoomBy(1, { x: e.clientX - rect.left, y: e.clientY - rect.top });
    };
    const wheelLock = useRef(0);
    const onWheel = (e) => {
        const now = Date.now();
        if (now - wheelLock.current < 250 || Math.abs(e.deltaY) < 4) return;
        wheelLock.current = now;
        const rect = wrapRef.current.getBoundingClientRect();
        zoomBy(e.deltaY < 0 ? 1 : -1, { x: e.clientX - rect.left, y: e.clientY - rect.top });
    };

    return (
        <div
            ref={wrapRef}
            className="track-map"
            style={{ height }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDoubleClick={onDoubleClick}
            onWheel={onWheel}
        >
            {view && tiles.map((t) => (
                <img key={t.key} className="track-map-tile" src={t.src} alt="" draggable="false"
                    style={{ left: t.left, top: t.top }} />
            ))}
            <canvas ref={canvasRef} className="track-map-canvas" style={{ width: size.w, height: size.h }} />
            {view && markers.map((m, i) => {
                const pos = markerPos(m);
                return (
                    <div key={i} className="track-map-marker" style={{ ...pos, '--marker': m.color || '#dfe3e8' }}>
                        <span className="dot" />
                        {m.label && <span className="label">{m.label}</span>}
                    </div>
                );
            })}
            {view && highlight && (
                <div className="track-map-marker is-highlight" style={markerPos(highlight)}>
                    <span className="dot" />
                </div>
            )}
            <div className="track-map-controls">
                <button type="button" className="icon-btn" onClick={() => zoomBy(1)} aria-label="Hineinzoomen"><Plus size={18} /></button>
                <button type="button" className="icon-btn" onClick={() => zoomBy(-1)} aria-label="Herauszoomen"><Minus size={18} /></button>
                <button type="button" className="icon-btn" onClick={reset} aria-label="Ganze Strecke zeigen"><Maximize2 size={16} /></button>
            </div>
            <div className="track-map-attrib">© OpenStreetMap-Mitwirkende · © CARTO</div>
        </div>
    );
}

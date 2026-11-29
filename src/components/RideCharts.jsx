import React, { useMemo, useRef, useState } from 'react';
import { decodeShape, leanColor } from '../utils/rides';

/** Kleiner Streckenumriss für Listen (aus dem groben Umriss im Übersichts-Dokument). */
export function RouteThumb({ shape, size = 44 }) {
    const d = useMemo(() => {
        const pts = decodeShape(shape);
        if (pts.length < 2) return '';
        const k = Math.cos((pts[0].lat * Math.PI) / 180);
        const xs = pts.map((p) => p.lon * k);
        const ys = pts.map((p) => -p.lat);
        const minX = Math.min(...xs), maxX = Math.max(...xs);
        const minY = Math.min(...ys), maxY = Math.max(...ys);
        const span = Math.max(maxX - minX, maxY - minY) || 1;
        const pad = 5;
        const s = (size - pad * 2) / span;
        const offX = pad + ((size - pad * 2) - (maxX - minX) * s) / 2;
        const offY = pad + ((size - pad * 2) - (maxY - minY) * s) / 2;
        return xs.map((x, i) => `${i ? 'L' : 'M'}${(offX + (x - minX) * s).toFixed(1)},${(offY + (ys[i] - minY) * s).toFixed(1)}`).join('');
    }, [shape, size]);

    return (
        <div className="route-thumb" style={{ width: size, height: size }} aria-hidden="true">
            <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
                <path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
            </svg>
        </div>
    );
}

/**
 * Höhenprofil (oben) und Schräglagen-Band (unten: rechts nach oben, links nach unten) über die Distanz.
 * Finger/Maus über das Diagramm → onHover(index) markiert die Stelle auf der Karte.
 */
export function ProfileChart({ points, hasLean, onHover }) {
    const W = 640;
    const H_ELE = 120;
    const H_LEAN = hasLean ? 90 : 0;
    const GAP = hasLean ? 14 : 0;
    const H = H_ELE + GAP + H_LEAN;
    const ref = useRef(null);
    const [hover, setHover] = useState(null);

    const model = useMemo(() => {
        const total = points[points.length - 1]?.d || 1;
        const eles = points.map((p) => p.ele).filter((e) => e !== null);
        const eMin = eles.length ? Math.min(...eles) : 0;
        const eMax = eles.length ? Math.max(...eles) : 1;
        const eSpan = Math.max(50, eMax - eMin);
        const x = (d) => (d / total) * W;
        const yE = (e) => H_ELE - 6 - ((e - eMin) / eSpan) * (H_ELE - 14);

        // Höhenfläche aus ~W Stützpunkten
        let area = '';
        let line = '';
        const step = Math.max(1, Math.floor(points.length / W));
        const sampled = points.filter((_, i) => i % step === 0 && points[i].ele !== null);
        sampled.forEach((p, i) => {
            const cmd = `${i ? 'L' : 'M'}${x(p.d).toFixed(1)},${yE(p.ele).toFixed(1)}`;
            line += cmd;
            area += cmd;
        });
        if (sampled.length) area += `L${x(sampled[sampled.length - 1].d).toFixed(1)},${H_ELE}L${x(sampled[0].d).toFixed(1)},${H_ELE}Z`;

        // Schräglage je Pixelspalte: stärkster Wert der Spalte
        const bars = [];
        if (hasLean) {
            const cols = 160;
            const buckets = Array.from({ length: cols }, () => ({ l: 0, r: 0 }));
            for (const p of points) {
                if (p.lean === null) continue;
                const c = Math.min(cols - 1, Math.floor((p.d / total) * cols));
                if (p.lean < buckets[c].l) buckets[c].l = p.lean;
                if (p.lean > buckets[c].r) buckets[c].r = p.lean;
            }
            const mid = H_ELE + GAP + H_LEAN / 2;
            const scale = (H_LEAN / 2 - 4) / 40;
            const bw = W / cols;
            buckets.forEach((b, c) => {
                if (b.r > 1) bars.push({ x: c * bw, y: mid - b.r * scale, h: b.r * scale, w: bw - 0.8, color: leanColor(b.r) });
                if (b.l < -1) bars.push({ x: c * bw, y: mid, h: -b.l * scale, w: bw - 0.8, color: leanColor(b.l) });
            });
        }
        return { total, eMin, eMax, x, yE, area, line, bars };
    }, [points, hasLean, H_LEAN, GAP]);

    const pick = (clientX) => {
        const rect = ref.current.getBoundingClientRect();
        const f = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        const target = f * model.total;
        let lo = 0, hi = points.length - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (points[mid].d < target) lo = mid + 1; else hi = mid;
        }
        setHover(lo);
        onHover?.(lo);
    };
    const clear = () => {
        setHover(null);
        onHover?.(null);
    };

    const hp = hover !== null ? points[hover] : null;
    const midLean = H_ELE + GAP + H_LEAN / 2;

    return (
        <div className="profile-chart">
            <div className="profile-readout" aria-live="polite">
                {hp ? (
                    <>
                        <span><b className="num">{(hp.d / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })}</b> km</span>
                        {hp.ele !== null && <span><b className="num">{hp.ele}</b> m</span>}
                        <span><b className="num">{hp.kmh}</b> km/h</span>
                        {hp.lean !== null && <span><b className="num">{Math.abs(hp.lean).toLocaleString('de-DE')}°</b> {hp.lean < -1 ? 'links' : hp.lean > 1 ? 'rechts' : ''}</span>}
                    </>
                ) : (
                    <span className="stat-sub">Über das Diagramm wischen, um die Stelle auf der Karte zu sehen</span>
                )}
            </div>
            <svg
                ref={ref}
                viewBox={`0 0 ${W} ${H}`}
                preserveAspectRatio="none"
                className="profile-svg"
                onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); pick(e.clientX); }}
                onPointerMove={(e) => pick(e.clientX)}
                onPointerLeave={clear}
                onPointerUp={(e) => { if (e.pointerType !== 'mouse') clear(); }}
                role="img"
                aria-label={`Höhenprofil von ${model.eMin} bis ${model.eMax} Metern${hasLean ? ' mit Schräglagen' : ''}`}
            >
                <defs>
                    <linearGradient id="eleFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="rgba(223,227,232,0.38)" />
                        <stop offset="100%" stopColor="rgba(223,227,232,0.02)" />
                    </linearGradient>
                </defs>
                <path d={model.area} fill="url(#eleFill)" />
                <path d={model.line} fill="none" stroke="#dfe3e8" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
                {hasLean && (
                    <>
                        <line x1="0" x2={W} y1={midLean} y2={midLean} stroke="rgba(255,255,255,0.18)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                        {model.bars.map((b, i) => <rect key={i} x={b.x} y={b.y} width={b.w} height={Math.max(0.5, b.h)} fill={b.color} />)}
                    </>
                )}
                {hp && (
                    <line x1={model.x(hp.d)} x2={model.x(hp.d)} y1="0" y2={H} stroke="#ffffff" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
                )}
            </svg>
            <div className="profile-legend">
                <span>{model.eMin} – {model.eMax} m</span>
                {hasLean && <span>Schräglage: ▲ rechts · ▼ links</span>}
                <span>{(model.total / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} km</span>
            </div>
        </div>
    );
}

/** Farblegende der Schräglage. */
export function LeanLegend() {
    const stops = [0, 10, 20, 28, 35];
    return (
        <div className="lean-legend" aria-label="Farbskala Schräglage">
            <span className="lean-legend-bar" style={{ background: `linear-gradient(90deg, ${stops.map((s) => leanColor(s)).join(',')})` }} />
            <span className="lean-legend-labels"><span>0°</span><span>10°</span><span>20°</span><span>30°+</span></span>
        </div>
    );
}

import React, { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ChevronLeft, Pencil, Trash2, CornerUpLeft, CornerUpRight, Mountain, Timer, Gauge, Waypoints, Route as RouteIcon, TrendingUp } from 'lucide-react';
import { useRides } from '../hooks/useRides';
import { formatDistance, formatDuration, scoreLabel } from '../utils/rides';
import { formatDate } from '../utils/format';
import { LoadingBlock, EmptyState } from './ui';
import TrackMap from './TrackMap';
import { ProfileChart, LeanLegend } from './RideCharts';

const de = (n, digits = 0) => Number(n || 0).toLocaleString('de-DE', { maximumFractionDigits: digits, minimumFractionDigits: digits });

/** Detailansicht einer Tour: Karte nach Schräglage eingefärbt, Kennzahlen, Profil, stärkste Kurven. */
const TourDetail = ({ onNavigate }) => {
    const { id } = useParams();
    const { data: rides, loading, loadTrack, removeRide, renameRide } = useRides();
    const ride = rides.find((r) => r.id === id);
    const [points, setPoints] = useState(null);
    const [trackError, setTrackError] = useState(null);
    const [hoverIdx, setHoverIdx] = useState(null);
    const [focus, setFocus] = useState(null);

    useEffect(() => {
        let alive = true;
        setPoints(null);
        setTrackError(null);
        loadTrack(id).then((p) => alive && setPoints(p)).catch((e) => alive && setTrackError(e));
        return () => { alive = false; };
    }, [id, loadTrack]);

    const lines = useMemo(() => (points ? [{ points, byLean: Boolean(ride?.hasLean) }] : []), [points, ride?.hasLean]);

    const markers = useMemo(() => {
        if (!points?.length || !ride) return [];
        const m = [
            { ...points[0], label: 'Start', color: '#6fd39b' },
            { ...points[points.length - 1], label: 'Ziel', color: '#dfe3e8' },
        ];
        if (ride.hasLean && ride.leanLeftAt && ride.leanLeft > 0) m.push({ ...ride.leanLeftAt, label: `${de(ride.leanLeft, 1)}° L`, color: '#ff7a7a' });
        if (ride.hasLean && ride.leanRightAt && ride.leanRight > 0) m.push({ ...ride.leanRightAt, label: `${de(ride.leanRight, 1)}° R`, color: '#ff7a7a' });
        return m;
    }, [points, ride]);

    if (loading && !ride) return <LoadingBlock rows={4} />;
    if (!ride) {
        return (
            <EmptyState icon={<RouteIcon size={40} />} title="Tour nicht gefunden"
                action={<button type="button" className="secondary-btn" onClick={() => onNavigate('/tours')}>Zur Übersicht</button>} />
        );
    }

    const highlight = hoverIdx !== null && points ? points[hoverIdx] : focus;
    const viewBox = focus
        ? { s: focus.lat - 0.004, n: focus.lat + 0.004, w: focus.lon - 0.006, e: focus.lon + 0.006 }
        : ride.bbox;

    const onRename = async () => {
        const t = window.prompt('Name der Tour', ride.title);
        if (t && t.trim() && t.trim() !== ride.title) await renameRide(ride.id, t.trim());
    };
    const onDelete = async () => {
        if (!window.confirm(`„${ride.title}“ wirklich löschen? Die Tour kann danach erneut importiert werden.`)) return;
        await removeRide(ride.id);
        onNavigate('/tours');
    };

    const topCurves = ride.topCurves || [];

    return (
        <div className="fade-in">
            <div className="tour-head">
                <button type="button" className="icon-btn" onClick={() => onNavigate('/tours')} aria-label="Zurück zu den Touren"><ChevronLeft size={20} /></button>
                <div style={{ minWidth: 0, flex: 1 }}>
                    <h2 className="page-title" style={{ fontSize: '1.3rem' }}>{ride.title}</h2>
                    <p className="page-subtitle">
                        {formatDate(ride.date, { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })} · {String(ride.date || '').slice(11, 16)} Uhr
                    </p>
                </div>
                <button type="button" className="icon-btn" onClick={onRename} aria-label="Tour umbenennen"><Pencil size={17} /></button>
            </div>

            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                {points ? (
                    <TrackMap lines={lines} markers={markers} bbox={viewBox} height={340} highlight={highlight} />
                ) : trackError ? (
                    <div className="empty-state">Strecke konnte nicht geladen werden: {trackError.message}</div>
                ) : (
                    <div className="skeleton" style={{ height: 340, borderRadius: 0 }} />
                )}
            </div>
            {ride.hasLean && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 8 }}>
                    <LeanLegend />
                    {focus && <button type="button" className="link-btn" onClick={() => setFocus(null)}>Ganze Strecke</button>}
                </div>
            )}

            <section className="paint-panel" style={{ marginTop: '1rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem' }}>
                    <div>
                        <div className="stat-label">Kurvenscore</div>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                            <span className="num tours-hero">{ride.curveScore}</span>
                            <span className="stat-sub" style={{ fontSize: '0.95rem' }}>{scoreLabel(ride.curveScore)}</span>
                        </div>
                        <div className="stat-sub">{de(ride.turnPerKm)}° Richtungsänderung pro km</div>
                    </div>
                    {ride.hasLean && (
                        <div style={{ textAlign: 'right' }}>
                            <div className="stat-label">Kurven</div>
                            <div className="stat-value">{de(ride.curveCount)}</div>
                            <div className="stat-sub">{ride.curvesLeft} links · {ride.curvesRight} rechts</div>
                        </div>
                    )}
                </div>
                <div className="tours-kpis">
                    <Kpi icon={<RouteIcon size={14} />} label="Strecke" value={formatDistance(ride.distance)} />
                    <Kpi icon={<Timer size={14} />} label="Fahrzeit" value={formatDuration(ride.movingTime)} sub={`gesamt ${formatDuration(ride.duration)}`} />
                    <Kpi icon={<Gauge size={14} />} label="Ø / max" value={`${ride.vAvg} / ${ride.vMax}`} sub="km/h" />
                    <Kpi icon={<TrendingUp size={14} />} label="Höhenmeter" value={`↑ ${de(ride.ascent)}`} sub={`↓ ${de(ride.descent)} m`} />
                    <Kpi icon={<Mountain size={14} />} label="Höchster Punkt" value={ride.eleMax !== null ? `${de(ride.eleMax)} m` : '–'} />
                    {ride.hasLean ? (
                        <Kpi icon={<Waypoints size={14} />} label="Über 20°" value={ride.leanSecs20 >= 60 ? `${Math.round(ride.leanSecs20 / 60)} min` : `${ride.leanSecs20 || 0} s`} sub="Zeit in tiefer Lage" />
                    ) : (
                        <Kpi icon={<Waypoints size={14} />} label="Schräglage" value="–" sub="nur mit RideLink-JSON" />
                    )}
                </div>
                {ride.hasLean && (
                    <div className="lean-duel">
                        <div><CornerUpLeft size={16} /><span className="num">{de(ride.leanLeft, 1)}°</span><span className="stat-sub">max. links</span></div>
                        <div><span className="stat-sub">max. rechts</span><span className="num">{de(ride.leanRight, 1)}°</span><CornerUpRight size={16} /></div>
                    </div>
                )}
            </section>

            <h3 className="section-title">Profil</h3>
            <div className="card">
                {points ? <ProfileChart points={points} hasLean={ride.hasLean} onHover={setHoverIdx} /> : <div className="skeleton" style={{ height: 180 }} />}
            </div>

            {topCurves.length > 0 && (
                <>
                    <h3 className="section-title">Stärkste Kurven dieser Tour</h3>
                    <div className="card list" style={{ padding: 0 }}>
                        {topCurves.slice(0, 5).map((c, i) => (
                            <button type="button" key={c.idx} className="list-row surface-tappable"
                                onClick={() => { setFocus({ lat: c.lat, lon: c.lon }); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
                                <div className="rank-bubble num">{i + 1}</div>
                                <div className="list-row-main">
                                    <div className="list-row-title">{c.side === 'L' ? 'Linkskurve' : 'Rechtskurve'}</div>
                                    <div className="list-row-sub">{c.speed} km/h · {c.secs} s in Schräglage · auf der Karte zeigen</div>
                                </div>
                                <div className="list-row-value">{de(c.lean, 1)}°</div>
                            </button>
                        ))}
                    </div>
                </>
            )}

            <div className="stat-sub" style={{ margin: '1.2rem 0 0.4rem' }}>
                Quelle: {ride.source === 'ridelink' ? 'RideLink (WingMan)' : 'GPX-Datei'}
                {ride.from && ride.to ? ` · ${ride.from} → ${ride.to}` : ''}
                {ride.countries?.length ? ` · ${ride.countries.join(', ')}` : ''}
            </div>
            <button type="button" className="danger-btn" onClick={onDelete} style={{ marginTop: '0.6rem' }}>
                <Trash2 size={16} /> Tour löschen
            </button>
        </div>
    );
};

function Kpi({ icon, label, value, sub }) {
    return (
        <div className="tours-kpi">
            <div className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>{icon}{label}</div>
            <div className="stat-value" style={{ fontSize: '1.15rem' }}>{value}</div>
            {sub && <div className="stat-sub">{sub}</div>}
        </div>
    );
}

export default TourDetail;

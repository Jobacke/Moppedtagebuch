import React, { useMemo, useRef, useState, useEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { Upload, Route as RouteIcon, Trophy, Map as MapIcon, List, ChevronRight, Mountain, Timer, Waypoints, Flag, CornerUpLeft, CornerUpRight, Gauge } from 'lucide-react';
import MediaGalleryIcon from './MediaGalleryIcon';
import { useRides } from '../hooks/useRides';
import { useCollection } from '../hooks/useFirestore';
import { decodeShape, formatDistance, formatDuration, scoreLabel } from '../utils/rides';
import { countMediaByRide } from '../utils/tourMediaMatch';
import { formatDate, formatMonth } from '../utils/format';
import { PageHeader, EmptyState, LoadingBlock, DataError, Sheet } from './ui';
import { RouteThumb } from './RideCharts';
import TrackMap from './TrackMap';
import Gallery from './Gallery';

const VIEWS = [
    { key: 'list', label: 'Chronik', icon: <List size={15} /> },
    { key: 'best', label: 'Rekorde', icon: <Trophy size={15} /> },
    { key: 'map', label: 'Karte', icon: <MapIcon size={15} /> },
    { key: 'gallery', label: 'Galerie', icon: <MediaGalleryIcon size={17} /> },
];

const de = (n, digits = 0) => Number(n || 0).toLocaleString('de-DE', { maximumFractionDigits: digits, minimumFractionDigits: digits });

const TOURS_RETURN_KEY = 'mopped_tours_return_state';

function readToursReturnState() {
    try {
        const raw = sessionStorage.getItem(TOURS_RETURN_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        if (parsed.ts && Date.now() - parsed.ts > 2 * 60 * 60 * 1000) {
            sessionStorage.removeItem(TOURS_RETURN_KEY);
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

/** Reiter „Touren“: Kurvenchronik mit Import, Jahresbilanz, Chronik, Rekorden, Karte und Touren-Galerie. */
const Tours = ({ onNavigate, initialView = 'list' }) => {
    const location = useLocation();
    const navigationType = useNavigationType();
    const { data: rides, loading, error, cloud, importFiles } = useRides();
    const { data: photos } = useCollection('photos');

    const [pendingRestore, setPendingRestore] = useState(() => {
        const wantsRestore = Boolean(location.state?.restoreTours) || navigationType === 'POP';
        if (!wantsRestore) {
            try { sessionStorage.removeItem(TOURS_RETURN_KEY); } catch { /* ignore */ }
            return null;
        }
        const saved = readToursReturnState();
        if (saved) return saved;
        if (location.state?.focusRideId) {
            return {
                rideId: location.state.focusRideId,
                rowKey: location.state.focusRideId,
                view: initialView,
                year: 'all',
                scrollY: null
            };
        }
        return null;
    });

    const [view, setView] = useState(() => (initialView === 'gallery' ? 'gallery' : (pendingRestore?.view || initialView)));
    const [year, setYear] = useState(() => pendingRestore?.year || 'all');
    const [flashRowKey, setFlashRowKey] = useState(null);
    const [importState, setImportState] = useState(null);
    const fileRef = useRef(null);
    const prevInitialViewRef = useRef(initialView);

    const mediaCountMap = useMemo(() => countMediaByRide(photos, rides), [photos, rides]);

    useEffect(() => {
        if (prevInitialViewRef.current !== initialView) {
            prevInitialViewRef.current = initialView;
            setView(initialView);
        }
    }, [initialView]);

    const handleOpenRide = (rideId, rowKey = null) => {
        try {
            sessionStorage.setItem(TOURS_RETURN_KEY, JSON.stringify({
                scrollY: Math.round(window.scrollY || 0),
                view,
                year,
                rideId,
                rowKey: rowKey || rideId,
                ts: Date.now()
            }));
        } catch { /* ignore */ }
        onNavigate(`/tours/${rideId}`, { state: { from: location.pathname } });
    };

    useEffect(() => {
        if (!pendingRestore) return;
        if (view !== 'gallery' && loading && !rides.length) return;

        const targetKey = pendingRestore.rowKey || pendingRestore.rideId;
        const savedY = typeof pendingRestore.scrollY === 'number' ? pendingRestore.scrollY : null;

        let raf2 = 0;
        const raf1 = requestAnimationFrame(() => {
            raf2 = requestAnimationFrame(() => {
                let el = null;
                if (targetKey && view !== 'gallery') {
                    const esc = (val) => (typeof CSS !== 'undefined' && CSS.escape
                        ? CSS.escape(String(val))
                        : String(val).replace(/"/g, '\\"'));
                    el = document.querySelector(`[data-return-key="${esc(targetKey)}"]`)
                        || (pendingRestore.rideId ? document.querySelector(`[data-ride-id="${esc(pendingRestore.rideId)}"]`) : null);
                }

                if (el) {
                    if (savedY !== null && savedY >= 0) {
                        window.scrollTo({ top: savedY, behavior: 'instant' });
                        const rect = el.getBoundingClientRect();
                        const topSafe = 80;
                        const bottomSafe = window.innerHeight - 104;
                        if (rect.top < topSafe || rect.bottom > bottomSafe) {
                            el.scrollIntoView({ block: 'center', behavior: 'instant' });
                        }
                    } else {
                        el.scrollIntoView({ block: 'center', behavior: 'instant' });
                    }
                    setFlashRowKey(el.getAttribute('data-return-key') || targetKey);
                } else if (savedY !== null && savedY >= 0) {
                    window.scrollTo({ top: savedY, behavior: 'instant' });
                }

                try { sessionStorage.removeItem(TOURS_RETURN_KEY); } catch { /* ignore */ }
                setPendingRestore(null);
            });
        });

        return () => {
            cancelAnimationFrame(raf1);
            if (raf2) cancelAnimationFrame(raf2);
        };
    }, [pendingRestore, loading, rides.length, view]);

    useEffect(() => {
        if (!flashRowKey) return;
        const t = setTimeout(() => setFlashRowKey(null), 1700);
        return () => clearTimeout(t);
    }, [flashRowKey]);

    const years = useMemo(() => [...new Set(rides.map((r) => String(r.date || '').slice(0, 4)).filter(Boolean))].sort().reverse(), [rides]);
    const shown = useMemo(() => (year === 'all' ? rides : rides.filter((r) => String(r.date || '').startsWith(year))), [rides, year]);

    const totals = useMemo(() => {
        const t = { km: 0, time: 0, up: 0, curves: 0, score: 0, countries: new Set() };
        shown.forEach((r) => {
            t.km += (r.distance || 0) / 1000;
            t.time += r.movingTime || 0;
            t.up += r.ascent || 0;
            t.curves += r.curveCount || 0;
            t.score += r.curveScore || 0;
            (r.countries || []).forEach((c) => t.countries.add(c));
        });
        t.avgScore = shown.length ? Math.round(t.score / shown.length) : 0;
        return t;
    }, [shown]);

    const onFiles = async (e) => {
        const files = [...(e.target.files || [])];
        e.target.value = '';
        if (!files.length) return;
        setImportState({ running: true, done: 0, total: files.length });
        try {
            const result = await importFiles(files, (p) => setImportState((s) => ({ ...s, ...p })));
            setImportState({ running: false, result });
        } catch (err) {
            setImportState({ running: false, result: { added: [], replaced: [], skipped: [], failed: [err?.message || String(err)] } });
        }
    };

    const importButton = (
        <button type="button" className="icon-btn primary" onClick={() => fileRef.current?.click()} aria-label="Fahrten importieren" title="Fahrten importieren" disabled={!cloud}>
            <Upload size={18} />
        </button>
    );

    return (
        <div className="fade-in">
            <PageHeader
                title="Touren"
                subtitle={view === 'gallery' ? 'Fotos & Videos deiner Reisen & Alben' : 'Kurvenchronik – 3D-Modell, Fahr-Coach & Galerie'}
                action={view === 'gallery' ? null : importButton}
            />
            <input ref={fileRef} type="file" multiple accept=".json,.gpx,application/json,application/gpx+xml" onChange={onFiles} style={{ display: 'none' }} />

            <div className="segmented" role="tablist" aria-label="Bereich Touren">
                {VIEWS.map((v) => (
                    <button key={v.key} role="tab" aria-selected={view === v.key} className={view === v.key ? 'active' : ''} onClick={() => setView(v.key)}>
                        {v.icon}{v.label}
                    </button>
                ))}
            </div>

            {view === 'gallery' ? (
                <Gallery onNavigate={onNavigate} />
            ) : (
                <>
                    <DataError errors={[error]} />

                    {!cloud ? (
                        <EmptyState icon={<RouteIcon size={40} />} title="Nur mit Cloud-Anmeldung"
                            text="Touren werden in deiner Cloud gespeichert. Bitte melde dich im Moppedtagebuch an." />
                    ) : loading && !rides.length ? (
                        <LoadingBlock rows={4} />
                    ) : !rides.length ? (
                        <EmptyState
                            icon={<RouteIcon size={40} />}
                            title="Noch keine Touren"
                            text="Exportiere in RideLink eine Fahrt als JSON (mit Schräglage) oder GPX, sichere sie in „Dateien“ und importiere sie hier. Mehrere Dateien auf einmal gehen auch."
                            action={<button type="button" className="btn-primary" onClick={() => fileRef.current?.click()}><Upload size={18} /> Fahrten importieren</button>}
                        />
                    ) : (
                        <>
                            {years.length > 1 && (
                                <div className="chip-row" role="tablist" aria-label="Jahr">
                                    <button type="button" className={`chip ${year === 'all' ? 'active' : ''}`} onClick={() => setYear('all')}>Gesamt</button>
                                    {years.map((y) => (
                                        <button type="button" key={y} className={`chip ${year === y ? 'active' : ''}`} onClick={() => setYear(y)}>{y}</button>
                                    ))}
                                </div>
                            )}

                            <section className="paint-panel" style={{ marginTop: '0.5rem', marginBottom: '1rem' }}>
                                <div className="stat-label">{year === 'all' ? 'Gesamtbilanz' : `Saison ${year}`}</div>
                                <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.4rem', marginTop: 2 }}>
                                    <span className="num tours-hero">{de(totals.km)}</span>
                                    <span className="stat-sub" style={{ fontSize: '1rem' }}>km</span>
                                </div>
                                <div className="tours-kpis">
                                    <Kpi icon={<Flag size={14} />} label="Touren" value={de(shown.length)} />
                                    <Kpi icon={<Timer size={14} />} label="Fahrzeit" value={formatDuration(totals.time)} />
                                    <Kpi icon={<Mountain size={14} />} label="Höhenmeter" value={de(totals.up)} />
                                    <Kpi icon={<Waypoints size={14} />} label="Kurven" value={de(totals.curves)} />
                                    <Kpi icon={<Gauge size={14} />} label="Ø Kurvenscore" value={de(totals.avgScore)} />
                                    <Kpi icon={<MapIcon size={14} />} label="Länder" value={totals.countries.size ? de(totals.countries.size) : '–'} />
                                </div>
                            </section>

                            {view === 'list' && (
                                <Chronicle
                                    rides={shown}
                                    mediaCountMap={mediaCountMap}
                                    focusRideId={pendingRestore?.rideId || null}
                                    flashRowKey={flashRowKey}
                                    onOpen={(id) => handleOpenRide(id, id)}
                                />
                            )}
                            {view === 'best' && (
                                <BestList
                                    rides={shown}
                                    flashRowKey={flashRowKey}
                                    onOpen={(id, rowKey) => handleOpenRide(id, rowKey)}
                                />
                            )}
                            {view === 'map' && <OverviewMap rides={shown} />}
                        </>
                    )}
                </>
            )}

            <Sheet
                open={Boolean(importState)}
                onClose={() => { if (!importState?.running) setImportState(null); }}
                title="Fahrten importieren"
                subtitle={importState?.running ? `${importState.done} von ${importState.total} verarbeitet` : 'Fertig'}
                icon={<Upload size={20} />}
            >
                {importState?.running ? (
                    <div className="progress" style={{ margin: '0.5rem 0 1rem' }}>
                        <span style={{ width: `${Math.round((importState.done / importState.total) * 100)}%` }} />
                    </div>
                ) : importState?.result ? (
                    <ImportResult result={importState.result} onClose={() => setImportState(null)} />
                ) : null}
            </Sheet>
        </div>
    );
};

function Kpi({ icon, label, value }) {
    return (
        <div className="tours-kpi">
            <div className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>{icon}{label}</div>
            <div className="stat-value" style={{ fontSize: '1.15rem' }}>{value}</div>
        </div>
    );
}

function ScoreBadge({ score }) {
    return (
        <span className="score-badge" title={`Kurvenscore ${score} – ${scoreLabel(score)}`} aria-label={`Kurvenscore ${score}`}>
            {score}
        </span>
    );
}

const CHRONICLE_OPEN_KEY = 'mopped_chronicle_open';

function readChronicleOpen() {
    try {
        const saved = JSON.parse(localStorage.getItem(CHRONICLE_OPEN_KEY) || 'null');
        return saved && typeof saved === 'object' ? saved : {};
    } catch {
        return {};
    }
}

/** Chronik nach Monaten – jeder Monat klappt auf/zu; der neueste ist anfangs offen, die Auswahl bleibt gespeichert. */
function Chronicle({ rides, mediaCountMap, focusRideId, flashRowKey, onOpen }) {
    const groups = useMemo(() => {
        const map = new Map();
        rides.forEach((r) => {
            const key = String(r.date || '').slice(0, 7);
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(r);
        });
        return [...map.entries()];
    }, [rides]);

    const focusMonthKey = useMemo(() => {
        if (!focusRideId) return null;
        const found = rides.find((r) => r.id === focusRideId);
        return found ? String(found.date || '').slice(0, 7) : null;
    }, [rides, focusRideId]);

    const latest = groups[0]?.[0];
    const [openState, setOpenState] = useState(readChronicleOpen);
    const isOpenIn = (state, key) => (key in state ? state[key] : key === latest);

    useEffect(() => {
        if (!focusMonthKey) return;
        setOpenState((prev) => {
            if (isOpenIn(prev, focusMonthKey)) return prev;
            const next = { ...prev, [focusMonthKey]: true };
            try {
                localStorage.setItem(CHRONICLE_OPEN_KEY, JSON.stringify(next));
            } catch { /* ignore */ }
            return next;
        });
    }, [focusMonthKey]);

    const toggle = (key) => {
        setOpenState((prev) => {
            const next = { ...prev, [key]: !isOpenIn(prev, key) };
            try {
                localStorage.setItem(CHRONICLE_OPEN_KEY, JSON.stringify(next));
            } catch { /* ignore */ }
            return next;
        });
    };

    return groups.map(([key, list]) => {
        const km = list.reduce((s, r) => s + (r.distance || 0), 0);
        const open = isOpenIn(openState, key) || key === focusMonthKey;
        const panelId = `chronicle-${key}`;
        return (
            <section key={key}>
                <button
                    type="button"
                    className="section-title-row chronicle-month"
                    aria-expanded={open}
                    aria-controls={panelId}
                    onClick={() => toggle(key)}
                >
                    <h3 className="section-title">
                        <ChevronRight size={15} className={`chronicle-chevron${open ? ' is-open' : ''}`} aria-hidden="true" />
                        {formatMonth(`${key}-01`)}
                    </h3>
                    <span className="stat-sub">
                        {list.length} {list.length === 1 ? 'Tour' : 'Touren'} · {formatDistance(km)}
                    </span>
                </button>
                {open && (
                    <div id={panelId} className="card list" style={{ padding: 0 }}>
                        {list.map((r) => (
                            <button
                                type="button"
                                key={r.id}
                                data-ride-id={r.id}
                                data-return-key={r.id}
                                className={`list-row surface-tappable${flashRowKey === r.id ? ' tour-return-flash' : ''}`}
                                onClick={() => onOpen(r.id)}
                            >
                                <RouteThumb shape={r.shape} />
                                <div className="list-row-main">
                                    <div className="list-row-title">{r.title}</div>
                                    <div className="list-row-sub">
                                        {formatDate(r.date, { weekday: 'short', day: '2-digit', month: '2-digit' })} · {formatDistance(r.distance)} · {formatDuration(r.movingTime)}
                                        {r.hasLean && r.leanLeft + r.leanRight > 0 ? ` · max. ${de(Math.max(r.leanLeft, r.leanRight), 1)}°` : ''}
                                        {mediaCountMap?.get(r.id) ? ` · 🎬 ${mediaCountMap.get(r.id)}` : ' · 3D & Coach'}
                                    </div>
                                </div>
                                <ScoreBadge score={r.curveScore} />
                                <ChevronRight size={18} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
                            </button>
                        ))}
                    </div>
                )}
            </section>
        );
    });
}

function BestList({ rides, flashRowKey, onOpen }) {
    const records = useMemo(() => {
        const best = (fn) => rides.reduce((a, r) => (a === null || fn(r) > fn(a) ? r : a), null);
        const withLean = rides.filter((r) => r.hasLean);
        const items = [];
        const add = (icon, label, ride, value) => ride && items.push({ icon, label, ride, value });
        if (withLean.length) {
            const bestOf = (fn) => withLean.reduce((a, r) => (a === null || fn(r) > fn(a) ? r : a), null);
            add(<CornerUpLeft size={18} />, 'Tiefste Schräglage links', bestOf((r) => r.leanLeft || 0), null);
            add(<CornerUpRight size={18} />, 'Tiefste Schräglage rechts', bestOf((r) => r.leanRight || 0), null);
        }
        add(<Waypoints size={18} />, 'Kurvigste Tour', best((r) => r.curveScore || 0), null);
        add(<Flag size={18} />, 'Meiste Kurven', best((r) => r.curveCount || 0), null);
        add(<RouteIcon size={18} />, 'Längste Tour', best((r) => r.distance || 0), null);
        add(<Mountain size={18} />, 'Höchster Punkt', best((r) => r.eleMax || 0), null);
        add(<Mountain size={18} />, 'Meiste Höhenmeter', best((r) => r.ascent || 0), null);
        return items.map((it) => ({ ...it, value: recordValue(it.label, it.ride) }));
    }, [rides]);

    const curves = useMemo(() => rides
        .flatMap((r) => (r.topCurves || []).map((c) => ({ ...c, ride: r })))
        .sort((a, b) => b.lean - a.lean)
        .slice(0, 10), [rides]);

    return (
        <>
            <h3 className="section-title">Rekorde</h3>
            <div className="card list" style={{ padding: 0 }}>
                {records.map((it) => {
                    const rowKey = `record:${it.label}`;
                    return (
                        <button
                            type="button"
                            key={it.label}
                            data-ride-id={it.ride.id}
                            data-return-key={rowKey}
                            className={`list-row surface-tappable${flashRowKey === rowKey ? ' tour-return-flash' : ''}`}
                            onClick={() => onOpen(it.ride.id, rowKey)}
                        >
                            <div className="icon-bubble">{it.icon}</div>
                            <div className="list-row-main">
                                <div className="list-row-title">{it.label}</div>
                                <div className="list-row-sub">{it.ride.title} · {formatDate(it.ride.date)}</div>
                            </div>
                            <div className="list-row-value">{it.value}</div>
                        </button>
                    );
                })}
            </div>

            {curves.length > 0 && (
                <>
                    <h3 className="section-title">Top 10 Kurven</h3>
                    <div className="card list" style={{ padding: 0 }}>
                        {curves.map((c, i) => {
                            const rowKey = `curve:${c.ride.id}-${c.idx}`;
                            return (
                                <button
                                    type="button"
                                    key={`${c.ride.id}-${c.idx}`}
                                    data-ride-id={c.ride.id}
                                    data-return-key={rowKey}
                                    className={`list-row surface-tappable${flashRowKey === rowKey ? ' tour-return-flash' : ''}`}
                                    onClick={() => onOpen(c.ride.id, rowKey)}
                                >
                                    <div className="rank-bubble num">{i + 1}</div>
                                    <div className="list-row-main">
                                        <div className="list-row-title">{c.side === 'L' ? 'Linkskurve' : 'Rechtskurve'} · {c.speed} km/h</div>
                                        <div className="list-row-sub">{c.ride.title} · {formatDate(c.ride.date)}</div>
                                    </div>
                                    <div className="list-row-value">{de(c.lean, 1)}°</div>
                                </button>
                            );
                        })}
                    </div>
                    <p className="stat-sub" style={{ marginTop: '0.6rem' }}>Schräglage gemessen vom RideLink WingMan.</p>
                </>
            )}
        </>
    );
}

function recordValue(label, r) {
    switch (label) {
        case 'Tiefste Schräglage links': return `${de(r.leanLeft, 1)}°`;
        case 'Tiefste Schräglage rechts': return `${de(r.leanRight, 1)}°`;
        case 'Kurvigste Tour': return `${r.curveScore} Pkt.`;
        case 'Meiste Kurven': return de(r.curveCount);
        case 'Längste Tour': return formatDistance(r.distance);
        case 'Höchster Punkt': return `${de(r.eleMax)} m`;
        case 'Meiste Höhenmeter': return `${de(r.ascent)} hm`;
        default: return '';
    }
}

function OverviewMap({ rides }) {
    const { lines, box } = useMemo(() => {
        const ls = rides.map((r) => ({ points: decodeShape(r.shape), color: 'rgba(243,197,82,0.85)', width: 2.5 }));
        const b = rides.reduce((a, r) => (r.bbox ? {
            s: Math.min(a.s, r.bbox.s), w: Math.min(a.w, r.bbox.w), n: Math.max(a.n, r.bbox.n), e: Math.max(a.e, r.bbox.e)
        } : a), { s: 90, w: 180, n: -90, e: -180 });
        return { lines: ls, box: b.s <= b.n ? b : null };
    }, [rides]);

    if (!box) return null;
    return (
        <>
            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                <TrackMap lines={lines} bbox={box} height={420} />
            </div>
            <p className="stat-sub" style={{ marginTop: '0.6rem' }}>Alle {rides.length} Touren im gewählten Zeitraum (vereinfachte Strecken).</p>
        </>
    );
}

function ImportResult({ result, onClose }) {
    const rows = [
        { label: 'Neu importiert', items: result.added },
        { label: 'Aktualisiert', items: result.replaced },
        { label: 'Schon vorhanden', items: result.skipped },
        { label: 'Fehler', items: result.failed, danger: true },
    ].filter((r) => r.items.length);

    return (
        <div>
            {rows.map((r) => (
                <div key={r.label} style={{ marginBottom: '0.9rem' }}>
                    <div className="stat-label" style={r.danger ? { color: 'var(--danger)' } : undefined}>{r.label} ({r.items.length})</div>
                    <ul className="import-list">
                        {r.items.slice(0, 12).map((t, i) => <li key={i}>{t}</li>)}
                        {r.items.length > 12 && <li>… und {r.items.length - 12} weitere</li>}
                    </ul>
                </div>
            ))}
            <div className="sheet-actions">
                <button type="button" className="btn-primary" onClick={onClose} style={{ width: '100%' }}>Fertig</button>
            </div>
        </div>
    );
}

export default Tours;

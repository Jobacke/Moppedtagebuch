import React, { useMemo, useState } from 'react';
import { Play, MapPin, Plus, X, Unlink, Film, Image as ImageIcon } from 'lucide-react';
import {
    isVideoMedia,
    extractMediaTime,
    findTrackMomentForMedia,
    getRideWindow,
    matchMediaToRide
} from '../utils/tourMediaMatch';
import { formatDate } from '../utils/format';

const formatMB = (bytes) => {
    if (!bytes) return '';
    return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
};

const MATCH_BADGE_LABELS = {
    exact: 'Exakt auf Strecke',
    buffer: 'Zeitnah',
    day: 'Gleicher Tag',
    manual: 'Manuell'
};

/**
 * Zeigt alle automatisch oder manuell zugeordneten Videos & Fotos einer Tour,
 * inkl. Streckenposition („bei km X“), Vollbild-Player und 1-Tipp-Zuordnung.
 */
const TourMediaSection = ({ ride, rides, points, photos, onUpdatePhoto, onJumpToMoment }) => {
    const [activeItem, setActiveItem] = useState(null);
    const [showPicker, setShowPicker] = useState(false);

    const rideWin = useMemo(() => getRideWindow(ride), [ride]);

    const matchedEntries = useMemo(() => {
        if (!ride || !Array.isArray(photos)) return [];
        return photos
            .map((item) => {
                const match = matchMediaToRide(item, rides);
                if (!match || match.ride?.id !== ride.id) return null;
                const moment = findTrackMomentForMedia(points, item);
                return { item, matchType: match.matchType, mediaTime: match.mediaTime, moment };
            })
            .filter(Boolean)
            .sort((a, b) => (a.mediaTime.tsSec || 0) - (b.mediaTime.tsSec || 0));
    }, [ride, rides, points, photos]);

    // Kandidaten für manuelle Zuordnung (noch nicht dieser Tour zugeordnet, nach zeitlicher Nähe sortiert)
    const candidateItems = useMemo(() => {
        if (!showPicker || !ride || !Array.isArray(photos)) return [];
        const matchedIds = new Set(matchedEntries.map((e) => e.item.id));
        const refSec = rideWin?.startSec || 0;
        return photos
            .filter((p) => !matchedIds.has(p.id))
            .map((p) => {
                const mt = extractMediaTime(p);
                const distSec = refSec && mt.tsSec ? Math.abs(mt.tsSec - refSec) : Number.MAX_SAFE_INTEGER;
                return { item: p, mediaTime: mt, distSec };
            })
            .sort((a, b) => a.distSec - b.distSec)
            .slice(0, 30);
    }, [showPicker, ride, photos, matchedEntries, rideWin]);

    const handleUnlink = async (e, item) => {
        e.stopPropagation();
        await onUpdatePhoto(item.id, { rideId: 'none' });
        if (activeItem?.id === item.id) setActiveItem(null);
    };

    const handleAssign = async (item) => {
        await onUpdatePhoto(item.id, { rideId: ride.id });
    };

    return (
        <div className="tour-media-wrap">
            {matchedEntries.length === 0 ? (
                <div className="card empty-state" style={{ marginTop: '0.85rem', padding: '1.5rem 1rem' }}>
                    <Film size={32} style={{ opacity: 0.45, marginBottom: '0.5rem' }} />
                    <div style={{ fontWeight: 700, marginBottom: '0.25rem' }}>Noch keine Videos oder Fotos für diese Tour</div>
                    <p style={{ margin: '0 0 1rem', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                        DJI-Videos aus demselben Zeitraum werden automatisch erkannt – oder du ordnest vorhandene Galerie-Einträge manuell zu.
                    </p>
                    <button
                        type="button"
                        className="btn-primary"
                        onClick={() => setShowPicker(true)}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    >
                        <Plus size={16} /> Video / Foto aus Galerie zuordnen
                    </button>
                </div>
            ) : (
                <>
                    <div className="tour-media-grid">
                        {matchedEntries.map(({ item, matchType, mediaTime, moment }) => {
                            const isVid = isVideoMedia(item);
                            return (
                                <article
                                    key={item.id}
                                    className="card tour-media-card"
                                    onClick={() => setActiveItem({ item, moment, mediaTime })}
                                >
                                    <div className="tour-media-thumb">
                                        {isVid ? (
                                            item.posterUrl ? (
                                                <img src={item.posterUrl} alt={item.name} loading="lazy" />
                                            ) : (
                                                <video src={item.url} muted playsInline preload="metadata" />
                                            )
                                        ) : (
                                            <img src={item.url} alt={item.name} loading="lazy" />
                                        )}

                                        {isVid && (
                                            <div className="tour-media-play" aria-hidden="true">
                                                <Play size={22} fill="currentColor" style={{ marginLeft: 2 }} />
                                            </div>
                                        )}

                                        <span className="tour-media-tag">
                                            {MATCH_BADGE_LABELS[matchType] || 'Zugeordnet'}
                                        </span>

                                        <button
                                            type="button"
                                            className="tour-media-unlink"
                                            onClick={(e) => handleUnlink(e, item)}
                                            title="Zuordnung zu dieser Tour lösen"
                                            aria-label="Zuordnung lösen"
                                        >
                                            <Unlink size={12} />
                                        </button>
                                    </div>

                                    <div className="tour-media-info">
                                        <div className="tour-media-name" title={item.name}>
                                            {isVid ? <Film size={13} /> : <ImageIcon size={13} />}
                                            <span>{item.name}</span>
                                        </div>
                                        <div className="tour-media-meta">
                                            {mediaTime.timeLabel && <span>{mediaTime.timeLabel}</span>}
                                            {moment && <span>· bei km {moment.distKm.toLocaleString('de-DE')}</span>}
                                            {item.sizeBytes ? <span>· {formatMB(item.sizeBytes)}</span> : null}
                                        </div>
                                        {moment && onJumpToMoment && (
                                            <button
                                                type="button"
                                                className="tour-media-loc-btn"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    onJumpToMoment({
                                                        idx: moment.idx,
                                                        startIdx: Math.max(0, moment.idx - 8),
                                                        endIdx: moment.idx + 8,
                                                        lat: moment.lat,
                                                        lon: moment.lon,
                                                        severity: 'info'
                                                    }, false);
                                                }}
                                            >
                                                <MapPin size={12} /> Auf Strecke zeigen
                                            </button>
                                        )}
                                    </div>
                                </article>
                            );
                        })}
                    </div>

                    <div style={{ marginTop: '0.75rem', display: 'flex', justifyContent: 'center' }}>
                        <button
                            type="button"
                            className="secondary-btn"
                            onClick={() => setShowPicker((v) => !v)}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.82rem', padding: '7px 14px' }}
                        >
                            <Plus size={15} />
                            {showPicker ? 'Auswahl schließen' : 'Weiteres Video / Foto zuordnen'}
                        </button>
                    </div>
                </>
            )}

            {/* Manueller Zuordnungs-Picker */}
            {showPicker && (
                <div className="card" style={{ marginTop: '0.85rem', padding: '0.9rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
                        <strong style={{ fontSize: '0.88rem' }}>Aus deiner Galerie zuordnen</strong>
                        <button type="button" className="icon-btn" onClick={() => setShowPicker(false)} aria-label="Schließen">
                            <X size={16} />
                        </button>
                    </div>
                    {candidateItems.length === 0 ? (
                        <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                            Alle Galerie-Einträge sind bereits dieser Tour zugeordnet.
                        </p>
                    ) : (
                        <div className="tour-media-picker-list">
                            {candidateItems.map(({ item, mediaTime }) => {
                                const isVid = isVideoMedia(item);
                                return (
                                    <button
                                        key={item.id}
                                        type="button"
                                        className="tour-media-picker-row"
                                        onClick={() => handleAssign(item)}
                                    >
                                        <div className="tour-media-picker-thumb">
                                            {isVid && item.posterUrl ? (
                                                <img src={item.posterUrl} alt="" loading="lazy" />
                                            ) : !isVid ? (
                                                <img src={item.url} alt="" loading="lazy" />
                                            ) : (
                                                <Film size={16} />
                                            )}
                                        </div>
                                        <div style={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
                                            <div className="tour-media-picker-title">{item.name}</div>
                                            <div className="tour-media-picker-sub">
                                                {mediaTime.dayKey ? formatDate(mediaTime.dayKey, { day: '2-digit', month: '2-digit', year: 'numeric' }) : ''}
                                                {mediaTime.timeLabel ? ` · ${mediaTime.timeLabel}` : ''}
                                                {item.sizeBytes ? ` · ${formatMB(item.sizeBytes)}` : ''}
                                            </div>
                                        </div>
                                        <span className="tour-media-picker-add">+ Hinzufügen</span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            {/* Inline Vollbild-Player */}
            {activeItem && (
                <div
                    className="tour-media-lightbox"
                    onClick={() => setActiveItem(null)}
                    role="dialog"
                    aria-modal="true"
                >
                    <div className="tour-media-lightbox-inner" onClick={(e) => e.stopPropagation()}>
                        <button
                            type="button"
                            className="tour-media-lightbox-close"
                            onClick={() => setActiveItem(null)}
                            aria-label="Schließen"
                        >
                            <X size={22} />
                        </button>

                        {isVideoMedia(activeItem.item) ? (
                            <video
                                key={activeItem.item.id}
                                src={activeItem.item.url}
                                poster={activeItem.item.posterUrl || undefined}
                                controls
                                autoPlay
                                playsInline
                                className="tour-media-lightbox-media"
                            />
                        ) : (
                            <img
                                src={activeItem.item.url}
                                alt={activeItem.item.name}
                                className="tour-media-lightbox-media"
                            />
                        )}

                        <div className="tour-media-lightbox-bar">
                            <span>
                                <strong>{activeItem.item.name}</strong>
                                {activeItem.mediaTime?.timeLabel ? ` · ${activeItem.mediaTime.timeLabel}` : ''}
                                {activeItem.moment ? ` · bei km ${activeItem.moment.distKm.toLocaleString('de-DE')}` : ''}
                            </span>
                            {activeItem.moment && onJumpToMoment && (
                                <button
                                    type="button"
                                    className="tour-media-loc-btn"
                                    onClick={() => {
                                        const m = activeItem.moment;
                                        setActiveItem(null);
                                        onJumpToMoment({
                                            idx: m.idx,
                                            startIdx: Math.max(0, m.idx - 8),
                                            endIdx: m.idx + 8,
                                            lat: m.lat,
                                            lon: m.lon,
                                            severity: 'info'
                                        }, false);
                                    }}
                                >
                                    <MapPin size={13} /> Auf Strecke zeigen
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default TourMediaSection;

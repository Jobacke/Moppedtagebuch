import React from 'react';
import {
    Sparkles,
    Target,
    Compass,
    Play,
    CheckCircle2,
    AlertTriangle,
    Info,
    SlidersHorizontal
} from 'lucide-react';

function scoreColor(score) {
    if (score >= 85) return 'var(--ok)';
    if (score >= 73) return 'var(--warn)';
    return 'var(--danger)';
}

function MomentIcon({ severity }) {
    if (severity === 'ok') return <CheckCircle2 size={16} style={{ color: 'var(--ok)', flexShrink: 0 }} />;
    if (severity === 'warn') return <AlertTriangle size={16} style={{ color: 'var(--danger)', flexShrink: 0 }} />;
    return <Info size={16} style={{ color: 'var(--warn)', flexShrink: 0 }} />;
}

/**
 * Persönlicher Fahr-Coach für eine gespeicherte Tour:
 * Gesamtbewertung, 5-Achsen-Profil, 3 Fokus-Punkte fürs nächste Mal und
 * anklickbare Schlüsselstellen auf der Strecke (direkt verknüpft mit dem 3D-Modell).
 */
export default function RideCoach({ report, onInspectMoment }) {
    if (!report) return null;

    const { overallScore, gradeLabel, headline, summaryText, leanMode, zeroOffset, stats, skills, moments, nextRideFocus } = report;

    return (
        <div className="coach-wrap">
            {/* 1. Coach-Gesamturteil */}
            <section className="paint-panel coach-hero-panel">
                <div className="coach-hero-top">
                    <div>
                        <div className="stat-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Sparkles size={14} style={{ color: 'var(--warn)' }} />
                            Fahr-Coach · Auswertung
                        </div>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 4 }}>
                            <span className="num tours-hero">{overallScore}</span>
                            <span className="coach-grade-pill" style={{ borderColor: scoreColor(overallScore), color: scoreColor(overallScore) }}>
                                {gradeLabel}
                            </span>
                        </div>
                    </div>
                    {stats.cornerCount > 0 && (
                        <div style={{ textAlign: 'right' }}>
                            <div className="stat-label">Ruhe-Quote</div>
                            <div className="stat-value num">{stats.calmPercent} %</div>
                            <div className="stat-sub">ohne Nachdrücken</div>
                        </div>
                    )}
                </div>

                <div className="coach-headline">{headline}</div>
                <p className="coach-summary">{summaryText}</p>

                <div className="coach-meta-chips">
                    <span className="coach-meta-chip">{stats.cornerCount} Kurven geprüft</span>
                    {stats.hairpinCount > 0 && (
                        <span className="coach-meta-chip">{stats.hairpinCount} {stats.hairpinCount === 1 ? 'Spitzkehre' : 'Spitzkehren'}</span>
                    )}
                    {leanMode === 'measured' && Math.abs(zeroOffset) >= 1.5 && (
                        <span className="coach-meta-chip" title="Dein WingMan-Sensor zeigt auf Geraden einen konstanten Montagewinkel – der Coach zieht diesen Nullpunkt für faire Links-/Rechts-Vergleiche automatisch ab.">
                            <SlidersHorizontal size={12} />
                            Nullpunkt kalibriert ({zeroOffset > 0 ? '+' : ''}{zeroOffset.toLocaleString('de-DE')}°)
                        </span>
                    )}
                    {leanMode === 'estimated' && (
                        <span className="coach-meta-chip">GPX-Physikmodell (aus Radius & Tempo)</span>
                    )}
                </div>
            </section>

            {/* 2. Dein Fokus fürs nächste Mal (Top 3 Impulse) */}
            {nextRideFocus?.length > 0 && (
                <>
                    <h3 className="section-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Target size={16} style={{ color: 'var(--warn)' }} />
                        Dein Fokus fürs nächste Mal
                    </h3>
                    <div className="coach-focus-list">
                        {nextRideFocus.map((item, i) => (
                            <div key={item.title} className="card coach-focus-card">
                                <div className="rank-bubble num">{i + 1}</div>
                                <div style={{ minWidth: 0 }}>
                                    <div className="coach-focus-title">{item.title}</div>
                                    <p className="coach-focus-body">{item.body}</p>
                                </div>
                            </div>
                        ))}
                    </div>
                </>
            )}

            {/* 3. 5-Achsen-Fahrprofil */}
            <h3 className="section-title">Fahrtechnik im Detail</h3>
            <div className="card coach-skills-card">
                {skills.map((s) => (
                    <div key={s.key} className="coach-skill-row">
                        <div className="coach-skill-head">
                            <span className="coach-skill-label">{s.label}</span>
                            <span className="num coach-skill-score" style={{ color: scoreColor(s.score) }}>{s.score} <small>/ 100</small></span>
                        </div>
                        <div className="coach-skill-bar">
                            <span style={{ width: `${s.score}%`, background: scoreColor(s.score) }} />
                        </div>
                        <div className="stat-sub">{s.detail}</div>
                    </div>
                ))}
            </div>

            {/* 4. Konkrete Schlüsselstellen auf der Strecke */}
            {moments?.length > 0 && (
                <>
                    <h3 className="section-title">Schlüsselstellen dieser Strecke</h3>
                    <div className="coach-moments-list">
                        {moments.map((m) => (
                            <article key={m.id} className={`card coach-moment-card is-${m.severity}`}>
                                <div className="coach-moment-top">
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                        <MomentIcon severity={m.severity} />
                                        <span className={`coach-badge is-${m.severity}`}>{m.badge}</span>
                                    </div>
                                    <span className="coach-metrics num">{m.metricsLabel}</span>
                                </div>

                                <h4 className="coach-moment-title">{m.title}</h4>
                                <p className="coach-moment-obs">{m.observation}</p>
                                <div className="coach-moment-tip">
                                    <strong>Beim nächsten Mal:</strong> {m.tip}
                                </div>

                                {onInspectMoment && (
                                    <div className="coach-moment-actions">
                                        <button
                                            type="button"
                                            className="coach-action-btn"
                                            onClick={() => onInspectMoment(m, false)}
                                        >
                                            <Compass size={14} />
                                            Im 3D-Modell zeigen
                                        </button>
                                        <button
                                            type="button"
                                            className="coach-action-btn is-primary"
                                            onClick={() => onInspectMoment(m, true)}
                                        >
                                            <Play size={14} />
                                            Kurve abspielen
                                        </button>
                                    </div>
                                )}
                            </article>
                        ))}
                    </div>
                </>
            )}
        </div>
    );
}

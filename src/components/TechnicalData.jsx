import React, { useState, useEffect } from 'react';
import { Pencil, Check, X, KeyRound, ChevronRight, Lock, UserCheck } from 'lucide-react';
import { useDocument } from '../hooks/useFirestore';
import { useAuth } from '../contexts/AuthContext';
import { LoadingBlock } from './ui';
import ChangePinSheet from './ChangePinSheet';
import { formatKm, formatDate, formatHuAu, parseHuAu, DEFAULT_HU_AU } from '../utils/format';

const DEFAULTS = {
    manufacturer: 'Kawasaki',
    model: 'Versys 1000 SE',
    year: '2021',
    licensePlate: 'M-N 594',
    currentKm: '12450',
    nextServiceDue: '15000',
    nextHuAu: DEFAULT_HU_AU,
    vin: '',
    engine: '1043 ccm Inline-4',
    power: '120 PS (88 kW)',
    torque: '102 Nm @ 7500 rpm',
    weight: '257 kg',
    fuelCapacity: '21 L',
    tiresFront: '120/70 ZR17',
    tiresRear: '180/55 ZR17',
    battery: 'YTZ10S'
};

// Gruppierung & deutsche Bezeichnungen
const GROUPS = [
    {
        title: 'Fahrzeug',
        fields: [
            ['manufacturer', 'Hersteller'],
            ['model', 'Modell'],
            ['year', 'Baujahr'],
            ['licensePlate', 'Kennzeichen'],
            ['vin', 'Fahrgestellnummer']
        ]
    },
    {
        title: 'Laufleistung & Termine',
        fields: [
            ['currentKm', 'KM-Stand', 'km'],
            ['nextServiceDue', 'Nächster Service bei', 'km'],
            ['nextHuAu', 'Nächste HU / AU', 'huau']
        ]
    },
    {
        title: 'Motor & Gewicht',
        fields: [
            ['engine', 'Motor'],
            ['power', 'Leistung'],
            ['torque', 'Drehmoment'],
            ['weight', 'Gewicht'],
            ['fuelCapacity', 'Tankinhalt']
        ]
    },
    {
        title: 'Reifen & Elektrik',
        fields: [
            ['tiresFront', 'Reifen vorne'],
            ['tiresRear', 'Reifen hinten'],
            ['battery', 'Batterie']
        ]
    }
];

const HIDDEN = new Set(['lastUpdated', 'lastUpdatedIso']);
const KNOWN = new Set(GROUPS.flatMap((g) => g.fields.map(([k]) => k)));

const prettify = (key) => {
    const s = key.replace(/([A-Z])/g, ' $1').trim();
    return s.charAt(0).toUpperCase() + s.slice(1);
};

const TechnicalData = () => {
    const { currentUser, requireAuth, setRequireAuth, logout } = useAuth();
    const { data: remoteData, update, loading } = useDocument('technical_data');
    const [localData, setLocalData] = useState(DEFAULTS);
    const [isEditing, setIsEditing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [pinSheetOpen, setPinSheetOpen] = useState(false);

    useEffect(() => {
        if (remoteData && !isEditing) {
            setLocalData({ ...remoteData, nextHuAu: remoteData.nextHuAu !== undefined ? remoteData.nextHuAu : DEFAULT_HU_AU });
        }
    }, [remoteData, isEditing]);

    const handleChange = (key, value) => setLocalData((prev) => ({ ...prev, [key]: value }));

    const handleSave = async () => {
        const nextHuAuRaw = String(localData?.nextHuAu ?? '').trim();
        const parsedHuAu = nextHuAuRaw ? parseHuAu(nextHuAuRaw) : null;
        if (nextHuAuRaw && !parsedHuAu) {
            alert('Bitte HU/AU im Format MM/JJJJ eingeben (z. B. 04/2027).');
            return;
        }
        setSaving(true);
        try {
            const payload = { ...localData, nextHuAu: parsedHuAu ? parsedHuAu.label : '' };
            await update(payload);
            setLocalData(payload);
            setIsEditing(false);
        } finally {
            setSaving(false);
        }
    };

    const handleCancel = () => {
        setLocalData(remoteData ? { ...remoteData, nextHuAu: remoteData.nextHuAu !== undefined ? remoteData.nextHuAu : DEFAULT_HU_AU } : DEFAULTS);
        setIsEditing(false);
    };

    if (loading) return <LoadingBlock rows={6} />;

    const extraFields = Object.keys(localData || {})
        .filter((k) => !KNOWN.has(k) && !HIDDEN.has(k))
        .map((k) => [k, prettify(k)]);
    const groups = extraFields.length ? [...GROUPS, { title: 'Weitere Angaben', fields: extraFields }] : GROUPS;

    const display = (value, unit) => {
        if (value === undefined || value === null || value === '') return '–';
        if (unit === 'km') return formatKm(value);
        if (unit === 'huau') return formatHuAu(value);
        return value;
    };

    return (
        <div className="fade-in">
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginBottom: '0.25rem' }}>
                {isEditing ? (
                    <>
                        <button className="secondary-btn" onClick={handleCancel} style={{ minHeight: 40 }}>
                            <X size={16} /> Abbrechen
                        </button>
                        <button className="btn-primary" onClick={handleSave} disabled={saving} style={{ minHeight: 40 }}>
                            <Check size={16} /> {saving ? 'Speichere …' : 'Speichern'}
                        </button>
                    </>
                ) : (
                    <button className="secondary-btn" onClick={() => setIsEditing(true)} style={{ minHeight: 40 }}>
                        <Pencil size={16} /> Bearbeiten
                    </button>
                )}
            </div>

            {groups.map((group) => (
                <div key={group.title}>
                    <div className="group-header"><span>{group.title}</span></div>
                    <div className="list">
                        {group.fields.map(([key, label, unit]) => (
                            <div key={key} className="kv-row">
                                <span className="kv-label">{label}</span>
                                {isEditing ? (
                                    <input
                                        className="kv-input"
                                        type="text"
                                        inputMode={unit === 'km' ? 'numeric' : 'text'}
                                        placeholder={unit === 'huau' ? 'MM/JJJJ (z. B. 04/2027)' : undefined}
                                        value={localData?.[key] ?? ''}
                                        onChange={(e) => handleChange(key, e.target.value)}
                                        aria-label={label}
                                    />
                                ) : (
                                    <span className={`kv-value ${unit ? 'num' : ''}`} style={key === 'vin' ? { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.88rem' } : undefined}>
                                        {display(localData?.[key], unit)}
                                    </span>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            ))}

            <div className="group-header"><span>Sicherheit &amp; Anmeldung</span></div>
            <div className="list">
                <button type="button" className="list-row" onClick={() => setRequireAuth(!requireAuth)}>
                    <span className="icon-bubble"><Lock size={18} /></span>
                    <span className="list-row-main">
                        <span className="list-row-title" style={{ display: 'block' }}>Passwort- &amp; PIN-Abfrage beim Start</span>
                        <span className="list-row-sub" style={{ display: 'block' }}>
                            {requireAuth ? 'Aktiv – Anmeldung & PIN beim Öffnen erforderlich' : 'Aus (Standard) – Direktstart ohne Passwort'}
                        </span>
                    </span>
                    <span className="version-badge" style={{ marginLeft: 'auto' }}>{requireAuth ? 'EIN' : 'AUS'}</span>
                </button>
                <button type="button" className="list-row" onClick={() => setPinSheetOpen(true)}>
                    <span className="icon-bubble"><KeyRound size={18} /></span>
                    <span className="list-row-main">
                        <span className="list-row-title" style={{ display: 'block' }}>App-PIN ändern</span>
                        <span className="list-row-sub" style={{ display: 'block' }}>4-stelliger PIN zum Entsperren</span>
                    </span>
                    <ChevronRight size={16} color="var(--text-tertiary)" />
                </button>
                <button type="button" className="list-row" onClick={() => logout()}>
                    <span className="icon-bubble"><UserCheck size={18} /></span>
                    <span className="list-row-main">
                        <span className="list-row-title" style={{ display: 'block' }}>
                            {currentUser?.isDefaultUser ? 'Mit Cloud-Konto anmelden' : 'Cloud-Konto abmelden'}
                        </span>
                        <span className="list-row-sub" style={{ display: 'block' }}>
                            {currentUser?.isDefaultUser ? 'Direktstart aktiv (Johannes)' : `Angemeldet als ${currentUser?.email || 'Johannes'}`}
                        </span>
                    </span>
                    <ChevronRight size={16} color="var(--text-tertiary)" />
                </button>
            </div>
            <ChangePinSheet open={pinSheetOpen} onClose={() => setPinSheetOpen(false)} />

            {localData?.lastUpdated && (
                <p className="stat-sub" style={{ textAlign: 'center', marginTop: '1.2rem' }}>
                    KM-Stand zuletzt aktualisiert am {formatDate(localData.lastUpdated)}
                </p>
            )}
        </div>
    );
};

export default TechnicalData;

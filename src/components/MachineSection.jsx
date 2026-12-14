import React from 'react';
import { useLocation } from 'react-router-dom';
import { Settings2, Package, Box } from 'lucide-react';
import { PageHeader } from './ui';

const SEGMENTS = [
    { path: '/tech', label: 'Daten', icon: <Settings2 size={15} /> },
    { path: '/accessories', label: 'Zubehör', icon: <Package size={15} /> },
    { path: '/showroom', label: '3D', icon: <Box size={15} /> },
];

/** Bereich „Maschine“: Technik, Zubehör und 3D-Showroom unter einem Tab. */
const MachineSection = ({ children, onNavigate }) => {
    const location = useLocation();

    return (
        <div className="fade-in">
            <PageHeader title="Maschine" subtitle="Technische Daten, Umbauten & 3D-Showroom" />
            <div className="segmented" role="tablist" aria-label="Bereich Maschine">
                {SEGMENTS.map((seg) => {
                    const active = location.pathname === seg.path;
                    return (
                        <button
                            key={seg.path}
                            role="tab"
                            aria-selected={active}
                            className={active ? 'active' : ''}
                            onClick={() => onNavigate(seg.path)}
                        >
                            {seg.icon}
                            {seg.label}
                        </button>
                    );
                })}
            </div>
            {children}
        </div>
    );
};

export default MachineSection;

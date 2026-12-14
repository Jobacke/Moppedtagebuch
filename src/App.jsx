import React, { useState, useEffect, useCallback, Suspense, lazy } from 'react';
import { flushSync } from 'react-dom';
import { BrowserRouter as Router, Routes, Route, useNavigate, useLocation, useNavigationType } from 'react-router-dom';
import { Lock, Wallet, Wrench, Plus, RefreshCw, Gauge, Route as RouteIcon } from 'lucide-react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { useDocument, useCollection, triggerManualFirestoreRefresh } from './hooks/useFirestore';
import Dashboard from './components/Dashboard';
import TechnicalData from './components/TechnicalData';
import Finance from './components/Finance';
import Service from './components/Service';
import Accessories from './components/Accessories';
import Tours from './components/Tours';
import TourDetail from './components/TourDetail';
import MachineSection from './components/MachineSection';
const Showroom3D = lazy(() => import('./components/Showroom3D'));
import Login from './components/Login';
import PinLock from './components/PinLock';
import QuickEntryModal from './components/QuickEntryModal';
import ErrorBoundary from './components/ErrorBoundary';
import UpdateBanner from './components/UpdateBanner';
import RideInbox from './components/RideInbox';
import BikeEmblem from './components/BikeEmblem';
import MotorbikeIcon from './components/MotorbikeIcon';
import { createPinRecord, verifyPin } from './utils/pin';
import './index.css';
import './tours.css';

const APP_VERSION = '2.8.1';

function parseQuickUrlParams() {
  const params = new URLSearchParams(window.location.search);
  const hasQuickTrigger =
    params.has('quick') ||
    params.has('km') ||
    params.has('addKm') ||
    params.has('amount');

  if (!hasQuickTrigger) return null;

  return {
    quick: params.get('quick') === '1' || params.get('quick') === 'true',
    km: params.get('km') || '',
    addKm: params.get('addKm') || '',
    amount: params.get('amount') || '',
    station: params.get('station') || '',
    cat: params.get('cat') || 'Fuel',
    desc: params.get('desc') || '',
    date: params.get('date') || '',
    autosave: params.get('autosave') === '1' || params.get('autosave') === 'true'
  };
}

function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <MainRouter />
      </AuthProvider>
      <UpdateBanner />
    </ErrorBoundary>
  );
}

function MainRouter() {
  const { currentUser } = useAuth();

  if (!currentUser) {
    return <Login />;
  }

  return <PinGate />;
}

const UNLOCK_KEY = 'mopped_unlocked_until';
const UNLOCK_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

function PinGate() {
  // PIN liegt nur als PBKDF2-Hash in users/{uid}/data/security – nie im Quellcode
  const { requireAuth } = useAuth();
  const { data: security, update: updateSecurity, loading } = useDocument('security');
  const hasQuickLink = Boolean(parseQuickUrlParams());
  const [isLocked, setIsLocked] = useState(() => {
    if (!requireAuth) return false;
    const unlockedUntil = parseInt(localStorage.getItem(UNLOCK_KEY) || '0', 10);
    return !(unlockedUntil > Date.now() || hasQuickLink);
  });

  // Alte, im Code hinterlegte PIN-Überschreibung entfernen
  useEffect(() => {
    localStorage.removeItem('mopped_pin');
  }, []);

  const unlock = () => {
    localStorage.setItem(UNLOCK_KEY, String(Date.now() + UNLOCK_DURATION_MS));
    setIsLocked(false);
  };

  const handleLock = () => {
    localStorage.removeItem(UNLOCK_KEY);
    setIsLocked(true);
  };

  if (requireAuth && loading && !security) {
    return (
      <div style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center' }}>
        <BikeEmblem size={170} state="pulse" />
      </div>
    );
  }

  const hasPin = Boolean(security?.pinHash);

  // PIN-Setup nur verlangen, wenn Passwort-/PIN-Schutz aktiviert ist (oder manuell gesperrt wurde)
  if ((requireAuth || isLocked) && !hasPin && !hasQuickLink) {
    return (
      <PinLock
        mode="setup"
        onSetPin={async (newPin) => {
          await updateSecurity(await createPinRecord(newPin));
          unlock();
        }}
      />
    );
  }

  if (isLocked) {
    return (
      <PinLock
        mode="unlock"
        onUnlock={async (inputPin) => {
          const ok = await verifyPin(inputPin, security);
          if (ok) unlock();
          return ok;
        }}
      />
    );
  }

  return (
    <Router basename={import.meta.env.BASE_URL}>
      <MainLayout onLock={handleLock} />
    </Router>
  );
}

const MACHINE_PATHS = ['/tech', '/accessories', '/showroom'];

function MainLayout({ onLock }) {
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();

  const { data: techData, update: updateTechData } = useDocument('technical_data');
  const { add: addFinanceEntry } = useCollection('finance');

  const [quickParams, setQuickParams] = useState(() => parseQuickUrlParams());
  const [isQuickModalOpen, setIsQuickModalOpen] = useState(() => Boolean(parseQuickUrlParams()));
  const [isRefreshing, setIsRefreshing] = useState(false);

  const clearUrlParams = () => {
    setQuickParams(null);
    if (window.location.search) {
      const cleanUrl = window.location.origin + window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
    }
  };

  // Alle 15 Sekunden im Vordergrund (besonders für iOS Home-Screen-App) live vom Server abgleichen
  useEffect(() => {
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        triggerManualFirestoreRefresh();
      }
    }, 15000);
    return () => clearInterval(interval);
  }, []);

  // Beim Seitenwechsel nach oben scrollen – außer beim Zurückkehren in die Touren-Liste
  useEffect(() => {
    const isToursOrGallery = location.pathname === '/tours' || location.pathname === '/gallery';
    const isTourDetail = location.pathname.startsWith('/tours/');
    if (!isToursOrGallery && !isTourDetail) {
      try {
        sessionStorage.removeItem('mopped_tours_return_state');
      } catch { /* ignore */ }
    }
    const shouldRestoreTours = isToursOrGallery && (
      Boolean(location.state?.restoreTours) ||
      (navigationType === 'POP' && (() => {
        try {
          return Boolean(sessionStorage.getItem('mopped_tours_return_state'));
        } catch {
          return false;
        }
      })())
    );
    if (!shouldRestoreTours) {
      window.scrollTo({ top: 0 });
    }
  }, [location.pathname, location.key, location.state, navigationType]);

  const handleManualSync = () => {
    setIsRefreshing(true);
    triggerManualFirestoreRefresh();
    setTimeout(() => setIsRefreshing(false), 700);
  };

  // Seitenwechsel mit sanfter View-Transition (wo unterstützt)
  const go = useCallback((path, options) => {
    if (path === location.pathname && !options?.state) return;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (document.startViewTransition && !reduceMotion) {
      document.startViewTransition(() => {
        flushSync(() => navigate(path, options));
      });
    } else {
      navigate(path, options);
    }
  }, [navigate, location.pathname]);

  const openQuick = () => setIsQuickModalOpen(true);

  const isMachine = MACHINE_PATHS.includes(location.pathname);
  const tabs = [
    { path: '/', label: 'Übersicht', short: 'Start', icon: <Gauge size={22} />, active: location.pathname === '/' },
    { path: '/tours', label: 'Touren', icon: <RouteIcon size={22} />, active: location.pathname.startsWith('/tours') || location.pathname === '/gallery' },
    { path: '/finance', label: 'Kosten', icon: <Wallet size={22} />, active: location.pathname === '/finance' },
    { fab: true },
    { path: '/service', label: 'Service', icon: <Wrench size={22} />, active: location.pathname === '/service' },
    { path: '/tech', label: 'Maschine', short: 'Bike', icon: <MotorbikeIcon size={22} />, active: isMachine },
  ];

  return (
    <div className="app-container">
      <header className="topbar">
        <div className="brand">
          <img className="brand-mark" src={`${import.meta.env.BASE_URL}icon-192.png?v=2`} alt="" width={36} height={36} draggable="false" />
          <div className="brand-text" style={{ flexDirection: 'row', alignItems: 'center', gap: '8px' }}>
            <span className="brand-name">Moppedtagebuch</span>
            <span
              className="brand-version"
              role="button"
              tabIndex={0}
              style={{
                cursor: 'pointer',
                fontSize: '11px',
                fontWeight: 700,
                padding: '2px 8px',
                borderRadius: '999px',
                background: 'rgba(255,255,255,0.1)',
                border: '1px solid rgba(255,255,255,0.18)',
                lineHeight: 1.35,
                whiteSpace: 'nowrap'
              }}
              title="Tippen zum Prüfen & Laden neuer Versionen"
              onClick={async (e) => {
                const el = e.currentTarget;
                const orig = `v${APP_VERSION}`;
                try {
                  const res = await fetch(`${import.meta.env.BASE_URL}version.json?t=${Date.now()}`, { cache: 'no-store' });
                  if (!res.ok) throw new Error('HTTP ' + res.status);
                  const d = await res.json();
                  const remote = d && typeof d.version === 'string' ? d.version.trim() : '';
                  if (remote && remote !== APP_VERSION) {
                    el.textContent = `Lade v${remote}…`;
                    try {
                      if ('caches' in window) {
                        const ks = await caches.keys();
                        await Promise.all(ks.map((k) => caches.delete(k)));
                      }
                      if ('serviceWorker' in navigator) {
                        const regs = await navigator.serviceWorker.getRegistrations();
                        await Promise.all(regs.map((r) => r.update().catch(() => {})));
                      }
                    } catch {}
                    const u = new URL(window.location.href);
                    u.searchParams.set('_r', String(Date.now()));
                    window.location.replace(u.toString());
                  } else {
                    el.textContent = `✓ v${APP_VERSION}`;
                    setTimeout(() => { el.textContent = orig; }, 1800);
                  }
                } catch {
                  el.textContent = 'Offline';
                  setTimeout(() => { el.textContent = orig; }, 1800);
                }
              }}
            >
              v{APP_VERSION}
            </span>
          </div>
        </div>
        <div className="topbar-actions">
          <button
            className="icon-btn"
            onClick={handleManualSync}
            aria-label="Jetzt mit Cloud synchronisieren"
            title="Jetzt mit Cloud synchronisieren"
          >
            <RefreshCw size={18} className={isRefreshing ? 'spin-icon' : ''} />
          </button>
          <button className="icon-btn" onClick={onLock} aria-label="App sperren" title="App sperren">
            <Lock size={18} />
          </button>
        </div>
      </header>

      <main className="app-main">
        <Routes>
          <Route path="/" element={<Dashboard onOpenQuickEntry={openQuick} onNavigate={go} />} />
          <Route path="/tours" element={<Tours onNavigate={go} />} />
          <Route path="/tours/:id" element={<TourDetail onNavigate={go} />} />
          <Route path="/finance" element={<Finance />} />
          <Route path="/service" element={<Service />} />
          <Route path="/tech" element={<MachineSection onNavigate={go}><TechnicalData /></MachineSection>} />
          <Route path="/accessories" element={<MachineSection onNavigate={go}><Accessories /></MachineSection>} />
          <Route path="/gallery" element={<Tours onNavigate={go} initialView="gallery" />} />
          <Route
            path="/showroom"
            element={
              <MachineSection onNavigate={go}>
                <Suspense fallback={<div className="card" style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)' }}>Lade 3D-Showroom…</div>}>
                  <Showroom3D />
                </Suspense>
              </MachineSection>
            }
          />
        </Routes>
      </main>

      <RideInbox onOpenTours={() => go('/tours')} />

      <QuickEntryModal
        isOpen={isQuickModalOpen}
        onClose={() => {
          setIsQuickModalOpen(false);
          clearUrlParams();
        }}
        techData={techData}
        updateTechData={updateTechData}
        addFinanceEntry={addFinanceEntry}
        initialParams={quickParams || {}}
        onClearParams={clearUrlParams}
      />

      <nav className="nav-bar nav-six" aria-label="Hauptnavigation">
        {tabs.map((tab) =>
          tab.fab ? (
            <button
              key="fab"
              className="nav-fab"
              onClick={openQuick}
              aria-label="KM-Stand oder Tankrechnung erfassen"
              title="KM & Tanken erfassen"
            >
              <Plus size={28} strokeWidth={2.6} />
            </button>
          ) : (
            <button
              key={tab.path}
              className={`nav-item ${tab.active ? 'active' : ''}${tab.short ? ' has-short' : ''}`}
              onClick={() => go(tab.path)}
              aria-current={tab.active ? 'page' : undefined}
              aria-label={tab.label}
            >
              {tab.icon}
              <span className="nav-label nav-label--long" aria-hidden="true">{tab.label}</span>
              {tab.short && <span className="nav-label nav-label--short" aria-hidden="true">{tab.short}</span>}
            </button>
          )
        )}
      </nav>
    </div>
  );
}

export default App;

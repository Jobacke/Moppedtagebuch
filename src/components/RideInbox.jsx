import { useEffect, useRef, useState } from 'react';
import { collection, deleteDoc, doc, getDoc, getDocs } from 'firebase/firestore';
import { Route as RouteIcon, X } from 'lucide-react';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { importRideFiles } from '../hooks/useRides';

/*
 * Kurvenchronik-Eingang: Touren, die am iPhone über „Teilen → Kurvenchronik“ geschickt wurden.
 * Das Google-Apps-Script legt sie ab unter
 *   users/{uid}/ride_inbox/{rideId}              – Kopf (Titel, km, Anzahl Teile)
 *   users/{uid}/ride_inbox_parts/{rideId}_{n}    – Inhalt (gekürztes RideLink-JSON, in Teilen)
 * Beim Öffnen bzw. Zurückkehren in die App werden sie mit demselben Code wie der Datei-Import
 * übernommen und danach aus dem Eingang gelöscht.
 */

const CHECK_MIN_GAP_MS = 20 * 1000;

export default function RideInbox({ onOpenTours }) {
    const { currentUser } = useAuth();
    const uid = currentUser?.uid;
    const cloud = Boolean(currentUser && !currentUser.isDefaultUser);
    const [notice, setNotice] = useState(null);
    const busy = useRef(false);
    const lastCheck = useRef(0);

    useEffect(() => {
        if (!cloud || !uid) return undefined;
        let hideTimer = null;

        const check = async () => {
            if (busy.current || Date.now() - lastCheck.current < CHECK_MIN_GAP_MS) return;
            busy.current = true;
            lastCheck.current = Date.now();
            try {
                const result = await processInbox(uid);
                if (result) {
                    setNotice(result);
                    clearTimeout(hideTimer);
                    hideTimer = setTimeout(() => setNotice(null), 9000);
                }
            } catch {
                /* offline oder kein Zugriff – beim nächsten Öffnen erneut */
            } finally {
                busy.current = false;
            }
        };

        const onVisible = () => {
            if (document.visibilityState === 'visible') check();
        };
        check();
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', check);
        return () => {
            clearTimeout(hideTimer);
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('focus', check);
        };
    }, [cloud, uid]);

    if (!notice) return null;

    const parts = [];
    if (notice.added.length) {
        parts.push(`${notice.added.length === 1 ? 'Neue Tour übernommen' : `${notice.added.length} neue Touren übernommen`}: ${notice.added.join(', ')}`);
    }
    if (notice.replaced.length) {
        parts.push(`${notice.replaced.length === 1 ? 'Tour aktualisiert' : `${notice.replaced.length} Touren aktualisiert`}: ${notice.replaced.join(', ')}`);
    }
    const text = parts.length ? parts.join(' · ') : 'Touren aus RideLink waren schon vorhanden.';

    return (
        <div className="ride-inbox-toast" role="status">
            <button
                type="button"
                className="ride-inbox-toast__main"
                onClick={() => {
                    setNotice(null);
                    onOpenTours?.();
                }}
            >
                <RouteIcon size={18} />
                <span>
                    {text}
                    {notice.failed.length > 0 && (
                        <span className="ride-inbox-toast__warn"> · {notice.failed.length} fehlerhaft</span>
                    )}
                </span>
            </button>
            <button type="button" className="ride-inbox-toast__close" onClick={() => setNotice(null)} aria-label="Schließen">
                <X size={16} />
            </button>
        </div>
    );
}

/** Holt alle Fahrten aus dem Eingang, übernimmt sie und räumt auf. Liefert null, wenn nichts da war. */
async function processInbox(uid) {
    const heads = await getDocs(collection(db, `users/${uid}/ride_inbox`));
    if (heads.empty) return null;

    const files = [];
    const partIds = [];
    for (const head of heads.docs) {
        const { parts = 1, title } = head.data();
        const count = Number(parts) || 1;
        const chunks = [];
        for (let n = 0; n < count; n++) {
            const id = `${head.id}_${n}`;
            partIds.push(id);
            const snap = await getDoc(doc(db, `users/${uid}/ride_inbox_parts/${id}`));
            chunks.push(snap.exists() ? snap.data().data || '' : '');
        }
        const body = chunks.join('');
        files.push({ name: title || `RideLink ${head.id}`, text: async () => body });
    }

    const existingSnap = await getDocs(collection(db, `users/${uid}/rides`));
    const existing = existingSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const result = await importRideFiles(uid, files, existing);

    // Aufräumen – auch fehlerhafte Dateien, sonst kämen sie bei jedem Start wieder
    for (const head of heads.docs) await deleteDoc(head.ref);
    for (const id of partIds) await deleteDoc(doc(db, `users/${uid}/ride_inbox_parts/${id}`));

    return result;
}

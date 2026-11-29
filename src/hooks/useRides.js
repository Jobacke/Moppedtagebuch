import { useCallback } from 'react';
import { doc, setDoc, deleteDoc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { useCollection } from './useFirestore';
import { parseRideFile, splitForStorage, decodeTrack } from '../utils/rides';

/*
 * Touren der Kurvenchronik:
 *  users/{uid}/rides/{id}        – Übersicht (klein, wird live geladen)
 *  users/{uid}/ride_tracks/{id}  – komplette Strecke (groß, nur beim Öffnen einer Tour)
 */

const trackCache = new Map();

/**
 * Liest Dateien ein. RideLink-JSON ersetzt eine vorhandene Fassung derselben Fahrt (GPX oder älteres JSON)
 * und wird dabei mit der aktuellen Auswertung neu berechnet; GPX wird übersprungen, wenn die Fahrt schon da ist.
 * Ein selbst vergebener Titel bleibt beim Ersetzen erhalten.
 *
 * files: Liste von Objekten mit { name, text(): Promise<string> } (File oder gleichwertig)
 * existing: bereits gespeicherte Übersichten (für die Doppelten-Prüfung)
 */
export async function importRideFiles(uid, files, existing = [], onProgress) {
    const known = [...existing];
    const result = { added: [], replaced: [], skipped: [], failed: [] };
    let i = 0;
    for (const file of files) {
        i++;
        onProgress?.({ done: i - 1, total: files.length, name: file.name });
        try {
            const text = await file.text();
            const ride = parseRideFile(text, file.name);
            const twin = known.find((r) => r.id === ride.id || Math.abs((r.startTs || 0) - ride.startTs) <= 120);
            if (twin && ride.source !== 'ridelink') {
                result.skipped.push(ride.title);
                continue;
            }
            const { summary, track } = splitForStorage(ride);
            if (twin?.customTitle) {
                summary.title = twin.title;
                summary.customTitle = true;
            }
            await setDoc(doc(db, `users/${uid}/ride_tracks/${ride.id}`), track);
            await setDoc(doc(db, `users/${uid}/rides/${ride.id}`), summary);
            trackCache.delete(ride.id);
            if (twin) {
                if (twin.id !== ride.id) await removeRideDocs(uid, twin.id);
                result.replaced.push(summary.title);
            } else {
                result.added.push(summary.title);
            }
            known.push(summary);
        } catch (err) {
            result.failed.push(`${file.name}: ${err?.message || err}`);
        }
    }
    onProgress?.({ done: files.length, total: files.length });
    return result;
}

export function useRides() {
    const { currentUser } = useAuth();
    const rides = useCollection('rides');
    const uid = currentUser?.uid;
    const cloud = Boolean(currentUser && !currentUser.isDefaultUser);

    const importFiles = useCallback(async (files, onProgress) => {
        if (!cloud) throw new Error('Touren werden in der Cloud gespeichert – bitte zuerst anmelden.');
        const result = await importRideFiles(uid, files, rides.data || [], onProgress);
        await rides.refresh();
        return result;
    }, [cloud, uid, rides]);

    const loadTrack = useCallback(async (id) => {
        if (trackCache.has(id)) return trackCache.get(id);
        const snap = await getDoc(doc(db, `users/${uid}/ride_tracks/${id}`));
        if (!snap.exists()) throw new Error('Strecke nicht gefunden');
        const pts = decodeTrack(snap.data());
        trackCache.set(id, pts);
        return pts;
    }, [uid]);

    const removeRide = useCallback(async (id) => {
        await removeRideDocs(uid, id);
        trackCache.delete(id);
        await rides.refresh();
    }, [uid, rides]);

    const renameRide = useCallback(async (id, title) => {
        await setDoc(doc(db, `users/${uid}/rides/${id}`), { title, customTitle: true }, { merge: true });
        await rides.refresh();
    }, [uid, rides]);

    return { ...rides, cloud, importFiles, loadTrack, removeRide, renameRide };
}

async function removeRideDocs(uid, id) {
    await deleteDoc(doc(db, `users/${uid}/rides/${id}`));
    await deleteDoc(doc(db, `users/${uid}/ride_tracks/${id}`));
}

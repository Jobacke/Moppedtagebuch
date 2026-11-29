# 🗺️ RideLink-Tour → Kurvenchronik (iPhone-Teilen-Menü)

Nach einer Tour schickst du die Fahrt direkt aus der **RideLink-App** in die Kurvenchronik des Moppedtagebuchs –
ohne Mac, ohne Datei-Import. Fahrten unter **18 km** werden automatisch ignoriert.

**Ablauf später:** RideLink → Fahrt öffnen → Teilen-Symbol oben rechts → **JSON** → im Teilen-Menü **„Kurvenchronik“**
→ Mitteilung „✅ … liegt bereit“ → beim nächsten Öffnen des Moppedtagebuchs ist die Tour da.

---

## Schritt 1: Apps Script aktualisieren (einmalig, ca. 2 Minuten)

1. Öffne dein Bot-Projekt auf [script.google.com](https://script.google.com).
2. Ersetze den gesamten Code durch den Inhalt von `mopped_2tage_bot.gs` und speichere (`Cmd + S`).
3. **Wichtig – damit die Web-App-Adresse gleich bleibt** (sonst funktioniert der km-Kurzbefehl nicht mehr):
   **„Bereitstellen“ → „Bereitstellungen verwalten“** → bei der vorhandenen Web-App auf den **Stift ✏️** →
   bei **Version** „**Neue Version**“ wählen → **„Bereitstellen“**.
   *(Nicht „Neue Bereitstellung“ – das erzeugt eine neue Adresse.)*

Die Web-App-Adresse (`https://script.google.com/macros/s/.../exec`) ist dieselbe wie beim km-Kurzbefehl.
Du findest sie dort in der Aktion „Inhalte von URL abrufen“ oder unter „Bereitstellungen verwalten“.

---

## Schritt 2: Kurzbefehl „Kurvenchronik“ anlegen (einmalig, 3 Aktionen)

App **„Kurzbefehle“** → **`+`** → Name: **`Kurvenchronik`**

1. Unten auf **ⓘ** (Details) → **„Im Share-Sheet anzeigen“** einschalten.
   Oben erscheint „Empfängt **Alle Typen** aus **Share-Sheet**“ → auf „Alle Typen“ tippen → alles abwählen, nur **„Dateien“** aktiv lassen.
   Darunter „Wenn keine Eingabe vorhanden“: **„Stopp und Antwort“**.

2. Aktion **„Mit jedem Objekt wiederholen“** hinzufügen → Eingabe: **Kurzbefehleingabe**.
   *(So kannst du auch mehrere Fahrten auf einmal teilen.)*

3. **Innerhalb** der Wiederholung: Aktion **„Inhalte von URL abrufen“**
   * **URL:** deine Web-App-Adresse und dahinter
     `?token=DEIN_TOKEN&action=ride`
     *(DEIN_TOKEN = derselbe Text wie im km-Kurzbefehl beim Feld `token`)*
   * Auf **`>`** tippen:
     * **Methode:** `POST`
     * **Anfragetext:** `Datei`
     * **Datei:** Variable **„Wiederholungsobjekt“** auswählen

4. **Innerhalb** der Wiederholung, darunter: Aktion **„Mitteilung anzeigen“**
   * Text: Variable **„Inhalte von URL“**
   * Titel (über `>`): `🗺️ Kurvenchronik`

Fertig – der Kurzbefehl sieht so aus:

```
Mit jedem Objekt in Kurzbefehleingabe wiederholen
    Inhalte von URL abrufen   (POST, Anfragetext: Datei = Wiederholungsobjekt)
    Mitteilung anzeigen       (Inhalte von URL)
Wiederholung beenden
```

---

## Schritt 3: Test

RideLink → eine Fahrt über 18 km öffnen → Teilen-Symbol → **JSON** → im Teilen-Menü **„Kurvenchronik“**
(falls nicht sichtbar: ganz unten „Aktionen bearbeiten …“ und Kurvenchronik als Favorit hinzufügen).

Erwartete Mitteilung:
> `✅ Mainburg → Neubiberg (75,7 km) liegt bereit – wird beim Öffnen des Moppedtagebuchs übernommen.`

Dann das Moppedtagebuch öffnen (oder in die schon offene App wechseln) – oben erscheint
> `Neue Tour übernommen: Mainburg → Neubiberg`

Ein Tipp auf die Meldung öffnet die Touren.

---

## Was sonst noch passiert

* **Hinweis beim km-Abgleich:** Erkennt der km-Kurzbefehl beim Öffnen von RideLink ein Plus von mindestens 18 km,
  steht im Banner zusätzlich „Neue Tour? Fahrt öffnen → Teilen → JSON → Kurvenchronik“.
* **Doppelt geteilt?** Kein Problem – die Fahrt wird nur aktualisiert, nicht doppelt angelegt.
  Ein selbst vergebener Tourname bleibt erhalten.
* **GPX geteilt?** Wird abgelehnt mit Hinweis, JSON zu nehmen (nur JSON enthält die Schräglage).
* **Technik:** Das Apps Script legt die Fahrt (auf die nötigen Messwerte gekürzt) in Firestore unter
  `users/{uid}/ride_inbox` + `ride_inbox_parts` ab. Das Moppedtagebuch wertet sie beim Öffnen mit
  `src/utils/rides.js` aus – derselbe Code wie beim Datei-Import – und leert den Eingang danach.

# Admin-Dashboard

Web-SPA, served vom Core unter `/admin` (Vite + Svelte 5 runes + Tailwind
v4; der Build liegt in `server/dashboard`, das gebaute Bundle ist ins
Core-Image eingebacken). Die Sichtbarkeit der Screens hängt von der
Nutzerrolle ab — nur `admin` sieht den vollen Satz.

```text
Login
└── Overview
    ├── Plugins ── Plugin detail
    ├── Marketplace (npm)
    ├── Voice console
    ├── Users & roles
    ├── AI provider
    ├── Env variables
    ├── Software updates (admin)
    ├── Remote access
    └── Audit log
```

1. **Login** — Nutzername/Passwort → JWT; die Rolle bestimmt die sichtbaren
   Screens und verfügbaren Tools. Eine abgelaufene Sitzung wird bei JEDEM
   Request behandelt, aber ein einzelner 401 wirft den Benutzer nicht von
   selbst raus: die App fragt zuerst `/auth/me` mit demselben Token erneut
   an — erst eine wirklich tote Sitzung meldet den Benutzer ab, landet auf
   dem Anmeldebildschirm und zeigt einen „Sitzung abgelaufen“-Hinweis mit
   dem Request, der sie beendet hat — keine Seite bleibt endlos laden.
2. **Dashboard** — ein Widget-Raster auf einem 4-Spalten-Layout (2 auf
   Handys, breite Widgets passen sich der schmaleren Rasterhöhe an). Über
   dem Raster sitzt fest eine **Systemleiste** (pulsierende Health-Punkte
   von Kern / STT / TTS — der Puls ist Kosmetik, die Prüfung selbst läuft
   im 30-s-Refresh —, aktivierte Plugins und der aktive AI-Provider stehen
   rechtsbündig ohne Punkte: Zähler, keine Live-Statusse). Jedes
   **Plugin kann
   Widgets anbieten** (im Manifest deklariert — siehe
   [plugins-api.md](plugins-api.md), „Dashboard widgets"): cameras zeigt
   den letzten Bewegungs-Schnappschuss, Tuya kombiniert schnelle
   Geräte-Schalter mit **Sensor-Diagrammen** — ein 24-h-Sparkline je
   Messwert (Temperatur, Spannung, Strom, Leistung, Energie, Luftfeuchte,
   Beleuchtungsstärke, Batterie) mit dem aktuellen Wert und einer
   ↑/↓-Marke gegen das 24-h-Mittel — und über einen Laufzeit-Hook je Gerät
   eine **Diagramm-Karte** (aus dem Picker hinzufügbar, gleiche Diagramme
   plus Schalter), scenarios Schnellstart-Knöpfe, Orbit
   das aktuelle Wetter, backup das Alter der letzten Sicherung; der Kern
   liefert zusätzlich eine Live-Event-Kachel. Jeder Nutzer ordnet sein
   eigenes Dashboard: **Edit layout** aktiviert den Drag-and-Drop-Modus
   (pointer-basiert, touch-tauglich) — Ziehen einer Kachel verschiebt sie im
   Fluss, die Größen-Taste wechselt ihre Fläche innerhalb des
   plugin-deklarierten min/max (1×1, 2×1, 1×2, 2×2 …), ✕ entfernt sie, und
   hinzufügen geht über einen Picker der noch nicht platzierten Widgets;
   Save speichert die Anordnung pro Nutzer, Cancel macht sie rückgängig.
   Jede Kachel eines Widgets mit Einstellungen trägt einen ⚙-Knopf (siehe
   [plugins-api.md](plugins-api.md), „Widget settings"): es öffnet sich
   ein Modal mit seinen eigenen Optionen — die Tuya-Übersicht filtert
   nur-online gegen alle Geräte plus eine Geräte-Checkboxliste, die
   Geräte-Karte wählt den Diagrammzeitraum (24 h / 7 d / 30 d) und die
   gezeichneten Parameter. Die Tuya-Übersicht ist nur Schalter, die
   Geräte-Karten sind nur Diagramme; ihr Einstellungs-Picker listet nur
   schaltbare Geräte, und das Umschalten von der Kachel verlangt zuerst
   eine ✓/✕-Bestätigung (nach ein paar Sekunden selbst abgebrochen);
   dasselbe Widget darf mehrfach mit
   unterschiedlichen Einstellungen platziert werden — zwei Karten eines
   Geräts, eine für Temperatur, eine für Luftfeuchte.
3. **Plugins** — Tabelle (Name, Version, aktiviert, Scopes, `minRole`) mit
   Enable/Disable, Update und Rollback. Der Update-Flow zeigt einen
   **Permission-Diff-Dialog** („die neue Version fordert `system:exec` —
   freigeben?") und einen Fortschrittsbalken für die Phasen migrate →
   swap → health-check.
4. **Plugin-Detail** — Manifest-Betrachter, Versionshistorie,
   Migrationsstatus, Audit-Spur pro Plugin.
5. **Marketplace (npm)** — Plugins aus der npm-Registry suchen, installieren
   und aktualisieren; jede Zeile trägt ihre Trust-Markierung (offiziell =
   npm-Scope der Organisation, geprüft = von der Organisation gesichtete
   Liste, unverifiziert = explizite Eigenrisiko-Bestätigung); siehe
   [marketplace.md](marketplace.md).
6. **Voice-Konsole** — vom Browser-Mikrofon aufnehmen → sendet `.wav` an
   `/voice`, spielt die TTS-Antwort ab; zeigt Transkript + gewähltes Tool +
   Args. Der Hauptscreen zum Debuggen des Tool-Matchings des Agents.
7. **Users & roles** — Haushaltsmitglieder, Rollen-Dropdown
   (admin/user/guest/kid), zeitliche Beschränkungen für kids,
   Voice-Profil-Enrollment für die Sprechererkennung.
8. **AI provider** — Provider-Wechsel (mock / lokales Ollama / Llama.cpp /
   OpenAI / Anthropic / OpenRouter), Modellauswahl, Temperature, Fallback-Provider.
   Each provider keeps its own settings (model, base URL, key); the
   selected one is the default that answers requests.
9. **Env variables** — Key-Liste mit maskierten Werten; Secrets lassen sich
   überschreiben, sind nach dem Speichern aber nie wieder einsehbar.
10. **Software-Updates** (Admin) — aktuelle Version, Kanal stable/unstable, „Nach Updates suchen“, das verfügbare Release mit seinen Notizen und der bestätigte **Jetzt aktualisieren**-Ablauf (DB-Schnappschuss → Host-Updater → Gesundheitscheck, Live-Fortschritt) plus **Zurückrollen** mit einem Klick — Aktualisierungen geschehen nur hier; im manuellen Modus verweist die Seite stattdessen auf die Dokumentation. Details in [deployment.md](deployment.md) → „Software-Updates & Rollback“.
11. **Remote access** — Status des Hub-Tunnels, Verbindungs-QR-Code
    (kodiert als `holai://connect?hub=…&home=…&key=…&ek=…`), Hub-Credentials,
    Register / Pair-Key rotieren; siehe [hub.md](hub.md). Die Rotation erhält den vorherigen Paarschlüssel als Legacy-Gnadenfrist — Telefone mit altem Code arbeiten weiter und aktualisieren sich selbst; der Widerruf („Revoke old phones“) ist der harte Schnitt, alle alten Codes funktionieren nicht mehr.
12. **Audit log** — filterbare Tabelle: wer, wann, welches Tool, Args,
    Ergebnis; CSV-Export. Die Ergebnis-Spalte zeigt die gespeicherte
    Antwort — das Tool-Ergebnis, die Antwort des Agenten oder den
    JSON-Körper einer Plugin-Route (vollständiger Text im Tooltip); der
    CSV-Export führt ebenfalls eine result-Spalte.
    Ein Kontrollkästchen über dem Tool-Feld schaltet zwischen „nur“ und
    „ausblenden“ um (angehakt — nur dieses Tool zeigen, abgehakt — seine
    Einträge verbergen).
   Every chat/voice request also logs the AGENT step as tool "agent":
   which provider decided and answered (e.g. "openrouter/nvidia/…" —
   external LLM usage is visible here), the question, the language and
   the tool it called — plus the answer that came back.
13. **Ereignis-Prioritäten** — die Ereignis-Tags des Zuhauses: eine Regel passt auf Typ, Quelle und/oder ein Textfragment und weist `moderate` (eine Mitteilung auf den Handys — z. B. eine Person vor der Kamera) oder `alarm` (die Handys spielen eine Sirene auch im Hintergrund, der Lautsprecher spricht die Nachricht — Feuer, Gas, Wasser) zu. Ereignisse passieren nur in der Zukunft, daher sind Regeln manuell; eine Liste „Letzte Ereignisse“ (seit Neustart) erlaubt es, ein vergangenes Ereignis zu markieren und die Regel vorzufüllen; die Liste ist filterbar (Typ, Quelle, Priorität, Freitextsuche über Text und Parameter) und zeigt die Parameter jedes Ereignisses — eine `tool.call`-Zeile verrät, welches Tool lief, von wem und mit welchem Ergebnis. Der erste Treffer gewinnt, ohne Regel gilt normal; moderate/alarm-Ereignisse landen zusätzlich im Audit-Log als Tool `events`.
14. **KI-Berechtigungen** (Admin) — was die KI selbstständig benutzen darf, pro Benutzer
    ([architecture.md](architecture.md) „KI-Berechtigungen & Consent“): drei Modi pro Subjekt —
    `immer erlauben`, `jedes Mal fragen` (Standard: ein Dialog in der App /
    ein gesprochenes Ja-Nein am Lautsprecher) und `verweigern`. Die Seite listet die
    externen KI-Dienste, die Steuer-Aktionen jedes Tools und die tuya-Geräte; eine
    offene Consent-Anfrage lässt sich auch hier indirekt beantworten — der „Immer“-
    Button im App-Dialog schreibt in denselben Speicher. Modusänderungen landen im Audit.
15. **Plugin-Seiten** — jedes installierte Plugin mit einem `ui`-Manifest-
    Block bekommt automatisch einen Navigationseintrag und rendert im
    Dashboard unter `#/pui/<plugin-name>`; Community-Tools mit
    Konfigurations-UI verhalten sich also wie erstklassige Screens
    (Seitenvertrag: [plugins-api.md](plugins-api.md)).

## Dashboard-i18n

Das UI liefert en/ru/es/de/pl/fr/nl. Strings liegen in einer Datei
(`dashboard/src/lib/i18n.ts`); die Sprache erkennt sich automatisch aus dem
Browser-Locale, ein Override-Selektor sitzt unten in der Sidebar und
persistiert in `localStorage 'holai_lang'`; fehlende Keys fallen auf
Englisch zurück (nie leerer Text). `dashboard/tests/i18n-keys.mjs` garantiert,
dass jede Sprache denselben Keysatz abdeckt. Ein Sprachwechsel aktualisiert
offene Plugin-Seiten live (Storage-Event, kein Reload). Ein Sonnen/Mond-Schalter
neben der Sprachauswahl schaltet das gemeinsame Schwarz/Weiß-Theme — Schwarz
ist der Standard, die Wahl persistiert im Browser (localStorage) und
Plugin-Seiten folgen ihr ebenfalls.

## Entwicklungshinweise

- Dev-Modus: `npm run dev` in `server/dashboard` (Vite proxyt `/api` + WS zu
  Port 8080).
- Eine Komponenten-Stiländerung ist in `/admin` erst live nach
  `npm run build` in `server/dashboard` und einem Neustart/Rebuild des Core.
- Konventionen: Svelte 5 runes (`$state`, `$derived`) — keine Legacy-`let`-
  Reaktivität; shadcn-artige Primitive in `src/lib/ui/*.svelte`; das ganze
  HTTP über `src/lib/api.ts` (JWT aus dem Auth-Store).

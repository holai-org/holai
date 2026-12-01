# Agent und Antwortsprache

## AI-Provider

Die Agent-Schicht mappt eine Anfrage auf `{tool, args, reply}`. Konfiguriert
wird sie im Dashboard (AI-Provider-Screen), gespeichert im Settings-Store:

- **Mock-Matcher** (Standard einer frischen Instanz) — deterministisches
  Keyword-Matching, kein Netzwerk; das primäre Tool für lokale Entwicklung
  und CI-Tests.
- **Lokales Ollama** — der eigene Container des ollama-Plugins oder ein
  externer Ollama-/Llama.cpp-Endpunkt; siehe
  [plugins/ollama.md](plugins/ollama.md).
- **Cloud-LLM** — OpenAI / Anthropic / OpenRouter.
  Schlüssel werden direkt im AI-Provider-Screen eingegeben (nach dem
  Speichern maskiert). Mehrere Provider können gleichzeitig vorgehalten
  werden — jeder mit eigenem Modell, Base URL und Key; der ausgewählte
  Provider ist der Standard, der Anfragen beantwortet, der Fallback nutzt
  seinen eigenen gespeicherten Eintrag.
  OpenRouter ist OpenAI-kompatibel — Standard-Base-URL
  https://openrouter.ai/api/v1, Modell-IDs sehen aus wie
  "openai/gpt-4o-mini".
  Eine INLINE-Erwähnung ist einmalig: «Frage … Für die Antwort nutze
  openrouter» nutzt den genannten Provider NUR für diese Anfrage — die
  Direktive wird aus der Frage entfernt und nichts gespeichert;
  unkonfigurierte Provider werden ignoriert.
- **dynamischer Pro-User-Override** — der gesprochene Befehl «antworte mit
  openrouter» schaltet um, WELCHER Provider für DIESEN Nutzer antwortet,
  bis «nutze den Standard-Provider» das zurücksetzt; der
  Dashboard-Standard bleibt unangetastet. Der Ziel-Provider muss im
  AI-Provider-Screen konfiguriert sein (ein unkonfigurierter wird
  abgelehnt, mit lokalisierter Meldung); die Bestätigung wird in der
  aktuellen Sprache gesprochen.
- **Fallback-Provider** — wird benutzt, wenn der primäre nicht erreichbar
  ist.

Der Agent erhält nur die Tools, die die Rolle des aktuellen Nutzers erlaubt
(siehe [architecture.md](architecture.md) → Erzwingungsablauf).

## Der Chat-Fallback

Ein Plugin darf `chat(text, ctx)` exportieren — das ERSTE aktivierte Plugin,
das das tut, wird zum Konversational-Fallback: Es beantwortet jede Anfrage,
zu der kein Tool passt (und jeden Fall, in dem der konfigurierte
LLM-Provider versagte). Das ollama-Plugin ist die Referenzimplementierung.
Rückgabe `{reply, model?}` oder `null` zum Ablehnen. Die eigenen
erfolgreichen Antworten eines ECHTEN Providers werden nie ersetzt — der
Fallback füllt nur die Lücke. Ist auch das Fallback-Modell down, bleibt die
lokalisierte „kein passendes Tool"-Formel als letzte Verteidigungslinie.

## Antwortsprache (i18n)

Jeder Text, den der Core an eine Person ZURÜCKGIBT — die Agent-Antwort,
Dienstformeln („Erledigt", „Sorry: …") und das gesprochene Audio — kommt in
der Sprache der Frage (`server/src/core/i18n.js`):

- die Anfrage darf ein explizites `language` mitbringen (BCP-47, „de");
  andernfalls wird die Sprache aus dem Fragetext selbst erkannt
  (Skript-Heuristiken: kyrillisch→ru; spanische/deutsche/polnische
  Diakritika und Stoppwort-Hinweise; en als Standard) — eine russische
  Textfrage braucht KEINEN language-Parameter, um auf Russisch mit der
  russisch passenden Piper-Stimme beantwortet zu werden;
- `t(lang, key, vars)` — Sprachkatalog → „en"-Katalog → der Key selbst.
  Mitgelieferte Keys: `DID_NOT_UNDERSTAND`, `NO_TOOL`, `DONE`,
  `SORRY_ERROR`, `TOOL_FAILED` (en, ru, es, de, pl, fr, nl — eine neue Sprache wird
  als ein neuer Katalogblock ergänzt; `server/tests/i18n.js` sichert
  Detektion + Fallbacks ab);
- die Stimme der Antwort folgt derselben erkannten Sprache (Language-Mapping
  der Speech-Einstellungen);
- freie Antworten des LLM-Providers bleiben in dem, womit das Modell
  antwortet (meist die Sprache des Nutzers).

## Konversationskontext (Wiederholungs-/Fortsetzungsfragen)

Der Decide-Schritt läuft immer mit dem aktuellen Dialog als vorherigen
Nachrichten, damit sich "repeat the last message" / "was hast du zum Kessel
gesagt?" ihren Kontext behalten — in der Text- wie in der Voice-Pipeline:

- `/chat`-Clients bringen ihre eigene Historie mit (`{mine, text}` — die
  letzten ~20 Runden; die Client-Historie gewinnt);
- `/voice`-Clients schicken nur Audio — der Core hält einen kleinen
  **rollierenden Speicher pro Nutzer** (letzte 12 Austausche, 6 h, im RAM)
  und merkt sich jeden Austausch selbst; der Decision-Prompt sagt dem
  Modell explizit, dass die vorherigen Nachrichten vorhanden sind, damit
  kleine lokale Modelle aufhören zu behaupten, sie hätten keine Historie;
- der abgeflachte Dialog bringt schwache lokale Modelle dazu, Antworten
  wortwörtlich zu wiederholen — eine Folgefrage ("wie ist die Luftfeuchtigkeit dort?")
  führt dasselbe Tool-Gespräch fort.

## Der „Sprache wechseln"-Befehl (Session-Sprache)

Ein gesprochener Befehl wechselt die AKTUELLE Pipeline-Sprache für den
Nutzer: DE «ändere die Sprache auf Deutsch» — dieselbe Befehlsform
existiert in jeder der sieben Sprachen; "switch to …"-Formen, nackte Namen/Codes und
«auto» (zurück zur Detektion pro Aufnahme) werden akzeptiert. Das
Trigger-Matching lebt in `src/core/langCommand.js` (getestet).

- Wirkung: die Präferenz wird in der Datenbank persistiert (pro Nutzer-ID) —
  der Nutzer kann beliebig oft wechseln. Jede folgende Chat-/Voice-Anfrage
  dieses Nutzers nutzt sie als Pipeline-Sprache: STT erhält den
  Sprach-HINT (genaues Transkript), gesprochene Formeln und die TTS-Stimme
  folgen ihr.
- Priorität: explizites `language`-Feld der Anfrage > Session-Sprache des
  Nutzers > Texterkennung > STT-Auto-Guess.
- Die Bestätigung wird in der NEUEN Sprache gesprochen («Von jetzt an
  antworte ich auf Deutsch.»); `speech.language`-
  Events gehen an die Clients. Unbekannter Sprachname → die lokalisierte
  „nicht erkannt"-Formel, nichts ändert sich.
- Empfehlung für Haushalte mit einer Hauptsprache: stattdessen die
  STT-Sprache in den Speech-Einstellungen festnageln („Sprache wechseln" ist
  am besten für Haushalte, die Sprachen wirklich mischen).

## Dashboard-i18n

Das Admin-UI bringt denselben Sprachsatz mit (en, ru, es, de, pl, fr, nl). Strings
liegen in einer Datei, `dashboard/src/lib/i18n.ts`; die Sprache wird
automatisch aus dem Browser-Locale erkennt, ein Override-Selektor sitzt
unten in der Sidebar und persistiert in `localStorage 'holai_lang'`;
fehlende Keys fallen auf Englisch zurück. `dashboard/tests/i18n-keys.mjs`
garantiert, dass jede Sprache denselben Keysatz abdeckt. Plugin-Seiten
betten den gemeinsamen Loader `src/plugin-ui-i18n.js` ein — Details für
Plugin-Autoren: [plugins-api.md](plugins-api.md).

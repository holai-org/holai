# Dokumentacja API

Bazowy URL: `/api/v1` (port 8080, ten sam host co panel). Wszystkie trasy oprócz `/auth/login` i `/health` wymagają `Authorization: Bearer <JWT>`; egzekwowanie zakresów opisano w [architecture.md](architecture.md).

## Auth i zdrowie

| Metoda | Ścieżka | Zakres | Opis |
|--------|------|-------|-------------|
| POST | `/auth/login` | publiczny | `{username, password, remember?}` → `{token, user}` (JWT, osadzona rola) |
| POST | `/auth/guest` | publiczny | Sesja gościa bez hasła (rola o najmniejszych uprawnieniach); akceptuje tę samą flagę `remember` |
| GET | `/health` | publiczny | Stan rdzenia + STT + TTS + pluginów |

Domyślnie wydany JWT wygasa po `JWT_TTL` (12 h). Podanie
`"remember": true` zamiast tego wydaje długoterminowy token
(`JWT_LONG_TTL`, domyślnie 90 dni), aby klienci mobilni utrzymywali
sesję między uruchomieniami aplikacji — już przechowują go lokalnie
i ponownie używają przez `/auth/me`. Token jest samowystarczalny:
zmiana roli/hasła zaczyna obowiązywać dopiero przy ponownym
logowaniu, a wszystkie wcześniej wydane tokeny są naraz unieważniane
przez rotację `JWT_SECRET`.

## Głos i wykonanie

| Metoda | Ścieżka | Zakres | Opis |
|--------|------|-------|-------------|
| POST | `/voice` | dowolny uwierzytelniony | Multipart `.wav` (16 kHz PCM), pole **`audio`** — pełny pipeline STT → Agent → Tool → TTS; opcjonalne pole multipart `history` (`łańcuch JSON w formacie [{mine, text}]`, jak w `/chat`), aby asystent zachował dialog w pipeline głosowym; bez niego kontekstem jest prowadzona w rdzeniu krążąca pamięć per-user. Zwraca JSON + `audioId` |
| POST | `/chat` | dowolny uwierzytelniony | Wariant tekstowy: JSON `{text, language?, history?}` **lub** multipart z `text` + dołączonym plikiem `media` (zdjęcie/wideo). `history` to ostatni kontekst rozmowy (`[{mine, text}, …]`, ostatnie ~20 tur), który klienci przesyłają, aby Agent widział trwającą rozmowę, a nie tylko bieżącą wiadomość. Dołączone media są przechowywane, audytowane i pokazywane Agentowi jako część kontekstu wiadomości |
| POST | `/tts` | dowolny uwierzytelniony | `{text, language?}` — syntezuje dowolny tekst po stronie klienta przez pipeline piper; zwraca bajty `audio/wav`. Głos wybierany jest tak samo jak dla zapisanych odpowiedzi (mapa per język przez `/settings/speech`); bez kontenera TTS → 502. Wyróżnienia Markdown w `text` są usuwane z wersji mówionej, jak dla odpowiedzi |
| POST | `/tools/:name` | zakresy per plugin | Bezpośrednie wywołanie narzędzia bez głosu; argumenty walidowane względem manifestowych `parameters` |
| GET | `/tools` | dowolny uwierzytelniony | Narzędzia dostępne dla *bieżącego użytkownika* (już odfiltrowane rolą) |
| GET | `/audio/:id` | dowolny uwierzytelniony | Pobiera wygenerowaną odpowiedź TTS po id |
| POST | `/media` | dowolny uwierzytelniony | Samodzielny upload załącznika czatu (multipart `file`, ≤ 25 MB) — zwraca `{id, kind, mime, size, url}` |
| GET | `/media/:id` | dowolny uwierzytelniony | Wcześniej przesłane media |
| POST | `/notify` | dowolny uwierzytelniony | `{title, body, audioId?}` — publikuje powiadomienie w aplikacji (push na telefon, gdy zdalnie) |
| POST | `/dictation` | dowolny uwierzytelniony | Jeden chunk wav **długiego dyktowania** — głos nagrywany minutami albo godzinami i dostarczany jako DANE, nigdy jako komenda. Multipart `audio` (chunk wav) albo JSON `{id, audioBase64, target, doc, final}` (droga przez tunel huba). Pola: `id` (id sesji, generuje klient), `target` (`message` \| `docs` \| `obsidian` — honorowany na PIERWSZYM chunku), `doc` (nazwa dokumentu/notatki, opcjonalnie), `final` (`1` na ostatnim chunku; final bez audio finalizuje transkrypcję taką, jaka jest). Każdy chunk jest transkrybowany od razu (faster-whisper per chunk trzyma latencję płaską; język wykryty w pierwszym chunku przypina podpowiedź dla reszty); odpowiedź z `final: true` niesie `{text, minutes, chars, reply, confirmAudioId, audioId, delivered}` — `audioId` to wpis `/media/:id` ze SCALONYM nagraniem (cel message), `confirmAudioId` krótkie potwierdzenie głosowe. Sesje żyją w `data/dictation/<id>/` i przeżywają restart rdzenia; twardy limit to 2 h (sesja sama się finalizuje na limicie) |
| GET | `/dictation/:id` | dowolny uwierzytelniony | Status sesji: `{id, target, doc, language, seconds, chars, final, text}` — transkrypcja do tej pory |

Ukończone dyktowanie jest rozgłaszane do wszystkich klientów jako
zdarzenie **`dictation`** (`{by, id, minutes, chars, target, doc, audioId,
text (pierwsze 4000 znaków), truncated}`) — inne urządzenia renderują je
jako kartę w feedzie; pełna transkrypcja pozostaje dostępna przez
`GET /dictation/:id`. Cele dostawy: `message` → karta w feedzie plus
całe nagranie (wpis media); `docs` → tekst idzie przez narzędzie
[google_docs](plugins/google_docs.md) (datowany blok na górze dokumentu,
tytuł domyślny "holai notes"); `obsidian` → tekst jest dopisywany do
notatki (domyślnie `Dictation.md`) przez narzędzie
[obsidian](plugins/obsidian.md). Gdy plugin celu nie jest
zainstalowany/połączony, dyktowanie uczciwie degraduje się do karty
wiadomości.

Potok `/voice` niesie też START dyktowania: frazy jak „dyktowanie”,
"dictation", "dictation to my document" dopasowują się PRZED agentem i
odpowiadają `tool: "dictation"`, `args: {action: "start", target}`
(głosowe potwierdzenie) — na tym most głośnika wchodzi w stan długiego
nagrywania; dyktowanie KOŃCZY słowo aktywacji (głośnik) albo przycisk
stop (klient).

Przykładowa odpowiedź `/voice`:

```json
{
  "transcript": "turn off the lights in the kitchen",
  "tool": "manage_light",
  "args": { "room": "kitchen", "action": "off" },
  "result": { "success": true, "message": "The lighting in the kitchen is off." },
  "audioId": "resp_ab12cd"
}
```

Gdy kontenery STT/TTS są nieosiągalne, `/voice` zwraca 502 z URL usługi —
to zamierzona degradacja, nie błąd; `/chat` działa samodzielnie
(awaria TTS jedynie usuwa `audioId`).

## Pluginy

| Metoda | Ścieżka | Zakres | Opis |
|--------|------|-------|-------------|
| GET | `/plugins` | dowolny uwierzytelniony | Zainstalowane pluginy: wersja, stan włączenia, przyznane zakresy, `minRole` |
| GET | `/plugins/:name/manifest` | dowolny uwierzytelniony | Surowy `manifest.json` |
| POST | `/plugins/:name/enable` | `plugins:update` | Rejestruje narzędzie u Agenta |
| POST | `/plugins/:name/disable` | `plugins:update` | Wyrejestrowuje narzędzie, instancja odładowana |
| POST | `/plugins/install` | `plugins:install` | Pakiet npm (name/version) → instalacja stawiana etapami; niesprawdzone pakiety (poza scope @holai-org i poza listą zatwierdzonych) wymagają `acknowledgeRisk: true` (docs/marketplace.md „Weryfikacja pluginów i zaufanie”) |
| POST | `/plugins/:name/apply-update` | `plugins:update` | Uruchamia validate → migrate → swap → health check; zwraca diff uprawnień, gdy wymagana jest zgoda administratora |
| POST | `/plugins/:name/rollback` | `plugins:update` | Cofa do poprzedniej wersji |
| GET | `/plugins/:name/migrations` | dowolny uwierzytelniony | Lista zastosowanych / oczekujących migracji |
| GET | `/plugins/updates` | dowolny uwierzytelniony | Wersje zainstalowane vs najnowsze dla zablokowanych pakietów |
| DELETE | `/plugins/:name` | `plugins:remove` | Odinstalowanie (stan zachowany na ponowną instalację) |
| * | `/plugins/<plugin>/<path>` | rola/zakres per trasa | Własne trasy HTTP pluginu — kontrakt w [plugins-api.md](plugins-api.md) |

Strony UI pluginów są serwowane (statycznie) pod `GET /plugins-ui/<plugin>/<path>`;
uwierzytelniają się, wywołując powyższe API z tokenem panelu.

## Ustawienia, użytkownicy, audyt, rejestr

| Metoda | Ścieżka | Zakres | Opis |
|--------|------|-------|-------------|
| GET/PUT | `/settings/ai-provider` | `settings:ai-provider` | Dostawca, model, temperatura, fallback |
| GET/PUT | `/settings/env` | `env:read` / `env:write` | Zmienne env; sekrety są tylko do zapisu i maskowane w GET |
| GET/POST | `/users` | `users:manage` | Profile gospodarstwa, role, ograniczenia dzieci, rejestracja głosowa |
| GET | `/audit` | `audit:read` | Log z możliwością zapytań (filtruj po użytkowniku, narzędziu, przedziale dat od/do; paginacja przez `limit` + `offset`).Filtr narzędzia domyślnie obejmuje; `toolExclude=1` zamiast tego usuwa wpisy narzędzia. Każdy wiersz niesie też odpowiedź: wynik narzędzia, odpowiedź agenta, treść JSON trasy pluginu |
| GET/PUT | `/events/priorities` | `settings:events` | Zasady priorytetów zdarzeń (panel → Priorytety zdarzeń): zasada dopasowuje typ, źródło i/lub fragment tekstu i nadaje `moderate` albo `alarm`; wygrywa pierwsze trafienie, bez zasady obowiązuje `normal` |
| GET | `/events/recent` | `settings:events` | Ostatnie ~200 opublikowanych zdarzeń (pierścień, od restartu) — edytor zasad „oznacz miniony zdarzenie” |
| GET | `/events/alarms?since=ISO` | dowolny uwierzytelniony |  — cienkie klienty odpytują go (głośnik wypowiada zdarzenia ALARM na głos); `deep=1` czyta też trwałą historię audytu dla dogonięcia przez telefon po offline |
| GET | `/consent/pending` | dowolny uwierzytelniony | Otwarte prośby o pozwolenie AI ([architecture.md](architecture.md) „Uprawnienia AI i zgoda”) — własne; admin widzi wszystkie. Odpowiedź `{requests: [{id, userId, username, kind, key, name, at}]}` |
| POST | `/consent/respond` | właściciel lub admin | `{id, allow, always?}` odpowiada na oczekującą prośbę; `always:true` podnosi tryb obiektu do `allow`. Błędy: 403 (nie właściciel), 404 (już odpowiedziano/wygasło) |
| GET/PUT | `/permissions/:userId` | `settings:ai-permissions` | Tryby uprawnień AI per użytkownik: mapy `{provider, tool, device, scenario}` z wartościami `allow/ask/deny` (domyślnie `ask`); PUT przyjmuje `{kind, key, mode}` |
| GET | `/permissions/catalog` | `settings:ai-permissions` | Co w ogóle wolno pozwalać: zewnętrzni providerzy + akcje `control` każdego narzędzia; klucze urządzeń daje `GET /plugins/tuya/devices` |
| POST | `/stt` | dowolny uwierzytelniony | Goła transkrypcja: multipart `audio` (wav 16 kHz PCM) → `{text, language}` — mówione odpowiedzi zgody głośnika; bez agenta i narzędzi |
| GET | `/registry/search?q=` | `plugins:install` | Wyszukiwanie marketplace npm |
| GET | `/registry/:pkg` | `plugins:install` | Szczegóły pakietu + podgląd manifestu + zakresy + `trust` (oficjalny/zatwierdzony/niesprawdzony) |
| GET | `/updates` | dowolny uwierzytelniony | Stan aktualizacji oprogramowania rdzenia: bieżąca wersja, kanał, najnowsze wydanie kanału, `updateAvailable`, żądanie w kolejce, żywy status aktualizatora, historia (docs/deployment.md „Aktualizacje oprogramowania i wycofanie”) |
| POST | `/updates/check` | dowolny uwierzytelniony | Wymuś teraz odpytanie wydań GitHub (cache feedu 10 min; `HOLO_GH_API` podmienia bazę API — dla testów/forów) |
| PUT | `/updates/channel` | `settings:updates` | `{channel: stable\|unstable, repo?: owner/name}` — kanał decyduje, czy przeglądy się liczą |
| POST | `/updates/apply` | `settings:updates` | `{version?}` (domyślnie: najnowsze wydanie kanału) — migawka bazy → żądanie w kolejce dla aktualizatora hosta; tylko tryb docker (w innym wypadku 409 z poleceniami ręcznymi) |
| POST | `/updates/rollback` | `settings:updates` | `{version?}` (domyślnie: poprzednia wersja) — odkłada tak samo ukształtowane żądanie wycofania (poprzedni obraz + migawka bazy sprzed aktualizacji) |

**WebSocket** `ws://…/api/v1/events` — wypycha zdarzenia na żywo do panelu:
zmiana stanu pluginu, postęp aktualizacji, kroki migracji, błędy, przychodzące
polecenia, przełączenia `speech.language`. Zdalne telefony odbierają te zdarzenia
jako ramki `push` przez hub (patrz [hub.md](hub.md)). Każde zdarzenie niesie `priority`, gdy zasada pasuje (`moderate`/`alarm` — patrz `/events/priorities`).
Brama uprawnień AI publikuje `consent.request` (dialog w aplikacji / mówione pytanie na głośniku) i `consent.done` (odpowiedź lub timeout) dla każdego kontrolowanego wywołania — patrz docs/architecture.md.

## Tokeny maszynowe (plugin → rdzeń / uwierzytelnianie sidecar)

`ctx.token(ttl='10m')` wykuwa krótkożyjący JWT z rolą admin i
`sub: plugin-<name>` — standardowe uwierzytelnienie między pluginem, API rdzenia
i jego własnymi kontenerami worker. Cameras-worker jest użytkownikiem wzorcowym:
worker → wywołania ingest do rdzenia niosą własny, samowykuty maszynowy JWT; odwołanie =
rotacja `JWT_SECRET`.

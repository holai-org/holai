# Agent i język odpowiedzi

## Dostawcy AI

Warstwa Agenta mapuje żądanie na `{tool, args, reply}`. Konfiguracja odbywa się w panelu (ekran dostawcy AI), a zapis trafia do magazynu ustawień:

- **mock matcher** (domyślny w świeżej instancji) — deterministyczne dopasowanie słów kluczowych, bez sieci; podstawowe narzędzie do lokalnego rozwoju i testów CI.
- **lokalny Ollama** — własny kontener pluginu ollama lub zewnętrzny endpoint
  Ollama / Llama.cpp; patrz [plugins/ollama.md](plugins/ollama.md).
- **chmurowy LLM** — OpenAI / Anthropic / OpenRouter.
  Klucze wprowadza się bezpośrednio na ekranie dostawcy AI w panelu (po
  zapisaniu są maskowane). Można przechowywać kilku dostawców naraz —
  każdy z własnym modelem, base URL i kluczem; wybrany dostawca jest
  domyślny i odpowiada na żądania, a fallback używa własnego zapisanego
  wpisu.
  OpenRouter jest zgodny z OpenAI — domyślny base URL
  https://openrouter.ai/api/v1, identyfikatory modeli wyglądają jak
  "openai/gpt-4o-mini".
  Wzmianka INLINE działa jednorazowo: «pytanie … Odpowiadaj przez
  openrouter» używa wskazanego dostawcy TYLKO dla tego żądania —
  dyrektywa jest wycinana z pytania i nigdzie nie jest zapisywana;
  nieskonfigurowani dostawcy są ignorowani.
- **dynamiczne przełączenie per użytkownik** — komenda głosowa «odpowiadaj
  przez openrouter» przełącza, KTÓRY dostawca odpowiada temu
  użytkownikowi, dopóki komenda «użyj domyślnego dostawcy» tego nie
  cofnie; domyślne ustawienie panelu pozostaje nietknięte. Dostawca
  docelowy musi być skonfigurowany na ekranie dostawcy AI
  (nieskonfigurowany jest odrzucany z lokalizowanym komunikatem);
  potwierdzenie jest wypowiadane w bieżącym języku.
- **fallback provider** — używany, gdy podstawowy jest nieosiągalny.

Agent otrzymuje wyłącznie narzędzia dozwolone dla roli bieżącego użytkownika
(patrz [architecture.md](architecture.md) → przepływ egzekwowania).

## Fallback czatu

Plugin może eksportować `chat(text, ctx)` — PIERWSZY włączony plugin, który to robi, staje się konwersacyjnym fallbackiem: odpowiada na każde żądanie, do którego nie pasuje żadne narzędzie (i w każdym przypadku, gdy skonfigurowany dostawca LLM zawiedzie). Plugin ollama jest implementacją wzorcową. Zwróć `{reply, model?}` albo `null`, aby odmówić. Własne udane odpowiedzi PRAWDZIWEGO dostawcy nigdy nie są zastępowane — fallback jedynie wypełnia lukę. Jeśli także model fallbacku leży, zlokalizowany zwrot „no matching tool” pozostaje ostatnią linią obrony.

## Język odpowiedzi (i18n)

Każdy tekst, który rdzeń ZWRACA człowiekowi — odpowiedź agenta, frazy usługowe („Done”, „Sorry: …”) i wypowiadane audio — przychodzi w języku pytania (`server/src/core/i18n.js`):

- żądanie może nieść wyraźne `language` (BCP-47, „de”); w przeciwnym razie język jest wykrywany z samego tekstu pytania (heurystyki pisma:
  cyrylica→ru; hiszpańskie/niemieckie/polskie diakrytyki i wskazówki cechujące słownictwo; domyślnie en) — rosyjskie pytanie tekstowe NIE WYMAGA parametru language, aby zostać odpowiedzianym po rosyjsku głosem piper rosyjsko-dopasowanym;
- `t(lang, key, vars)` — katalog języka → katalog „en” → sam klucz.
  Dołączone klucze: `DID_NOT_UNDERSTAND`, `NO_TOOL`, `DONE`, `SORRY_ERROR`,
  `TOOL_FAILED` (en, ru, es, de, pl, fr, nl — nowy język dodaje się jako jeden nowy blok
  katalogu; `server/tests/i18n.js` chroni detekcję + fallbacki);
- głos odpowiedzi podąża za tą SAMĄ wykrytą mową (mapowanie języka ustawień
  mowy);
- odpowiedzi bez udziału dostawcy LLM pozostają w tym, w czym odpowie model
  (zwykle język użytkownika).

## Kontekst rozmowy (pytania o powtórzenie/kontynuację)

Krok decyzyjny zawsze działa z niedawną rozmową jako wcześniejszymi
wiadomościami, więc "repeat the last message" / „co mówiłeś o kotle?”
zachowują swój kontekst — zarówno w potoku tekstowym, jak i głosowym:

- klienci `/chat` przywożą ze sobą własną historię (`{mine, text}` —
  ostatnie ~20 tur; historia klienta wygrywa);
- klienci `/voice` wysyłają tylko audio — rdzeń prowadzi niewielką
  **toczącą się pamięć per użytkownik** (ostatnie 12 wymian, 6 h, w RAM) i
  sam pamięta każdą wymianę; prompt decyzyjny mówi modelowi wprost, że
  wcześniejsze wiadomości są obecne, żeby słabe lokalne modele przestały
  twierdzić, że nie mają historii;
- spłaszczona rozmowa skłania słabe lokalne modele do dosłownego
  powtarzania odpowiedzi — pytanie dopełniające („jaka jest tam wilgotność?”) kontynuuje tę samą rozmowę z narzędziem.

## Polecenie „change language” (język sesyjny)

Polecenie głosowe zmienia BIEŻĄCY język potoku dla użytkownika:
PL «zmień język na polski» — ta sama forma polecenia istnieje w każdym
z siedmiu języków; akceptowane są też formy „switch to …”, same nazwy/kody oraz «auto» (powrót do detekcji per nagranie). Dopasowywanie wyzwalaczy żyje w `src/core/langCommand.js` (testowane).

- Skutek: preferencja jest utrwalana w bazie danych (per identyfikator użytkownika) —
  użytkownik może przełączać dowolną ilość razy. Każde kolejne żądanie chat/voice tego użytkownika używa jej jako języka potoku: STT otrzymuje PODOWIEDŹ języka (dokładniejsza transkrypcja), wypowiadane frazy i głos TTS za nią podążają.
- Priorytet: wyraźne pole `language` żądania > język sesyjny użytkownika >
  detekcja z tekstu > zgadywanie automatyczne STT.
- Potwierdzenie jest wypowiadane w NOWYM języku («Od teraz odpowiadam
  po polsku.»); zdarzenia `speech.language` trafiają do klientów. Nieznana nazwa języka → zlokalizowana fraza „did not recognize”, nic się nie zmienia.
- Rekomendacja dla gospodarstw z jednym głównym językiem: przypnij język STT w
  ustawieniach mowy zamiast tego („change language” jest najlepsze dla gospodarstw, które faktycznie mieszają języki).

## i18n panelu

Panel administratora dostarcza ten sam komplet języków (en, ru, es, de, pl, fr, nl). Napisy żyją w jednym pliku, `dashboard/src/lib/i18n.ts`; język jest automatycznie wykrywany z ustawień narodowych przeglądarki, przełącznik nadpisania leży na dole paska bocznego i utrwala się w `localStorage 'holai_lang'`; brakujące klucze spadają do angielskiego.
`dashboard/tests/i18n-keys.mjs` gwarantuje, że każdy język obejmuje TEN SAM zestaw kluczy. Strony pluginów osadzają współdzielony loader `src/plugin-ui-i18n.js` — szczegóły dla autorów pluginów: [plugins-api.md](plugins-api.md).

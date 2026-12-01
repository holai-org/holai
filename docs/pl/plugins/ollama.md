# ollama — wewnętrzny lokalny LLM asystenta

Gotowy plugin, który domyka największą lukę ery dopasowywacza słów kluczowych:
KAŻDE żądanie, którego żadne narzędzie nie może obsłużyć („jaka jest pogoda?”, luźna rozmowa,
„opowiedz mi o X”), zostaje odpowiedziane przez LOKALNY model zamiast frazy
„przepraszam, brak narzędzia”.

## Jak działa

- Plugin `server/plugins/ollama/` dostarcza własny `docker-compose.yml`
  (usługa `ollama-local`, obraz ollama/ollama, nazwany wolumen
  `ollama-local-data`) + sąsiedni `docker-compose.gpu.yml` (rezerwacja
  GPU). Instalator scala je ze stosem ([deployment.md](../deployment.md)) — bez socketa docker, bez SDK na hoście,
  nic dodatkowego do skonfigurowania.
- Rdzeń bare-metal uruchamia ten sam plik sam
  (`docker compose -f plugins/ollama/docker-compose.yml up -d` przez docker CLI; rdzeń skonteneryzowany nigdy nie odpala dockera).
- Modele są pobierane przez API Ollama (pull z postępem) i POZOSTAJĄ w
  wolumenie — restart/aktualizacja/reinstalacja pluginu nigdy nie pobiera ponownie
  (stan żyje w centralnej bazie przez `ctx.sqlStore`, modele w wolumenie
  dockera).
- Kolejność odkrywania URL (wygrywa pierwszy odpowiadający, utrwalana): utrwalony URL →
  `OLLAMA_URL` (magazyn env / process env) → `http://ollama-local:11434` →
  `http://host.docker.internal:11434` → `http://localhost:11434`. Brak serwera → degraduje
  z dokładną podpowiedzią startową (endpoint statusu + wiadomość narzędzia); inne
  narzędzia działają dalej.

## Konfiguracja

1. Zainstaluj plugin (instalator go wypisuje; albo włącz go na ekranie
   Plugins).
2. Uruchom kontener modelu: strona panelu pluginu oferuje postęp pobierania; we wdrożeniu compose wykonaj
   `docker compose -f server/plugins/ollama/docker-compose.yml up -d` raz.
3. Model domyślny `qwen3:1.7b` instaluje się automatycznie przy pierwszym zapytaniu.
4. Opcjonalnie: przełącz dostawcę AI na Ollama na ekranie dostawcy AI, albo
   zostaw dostawcę i traktuj narzędzie tylko jako LLM sterowalny poleceniem.

## Strona administracyjna (`#/pui/ollama`)

Status (używany URL, model domyślny, gotowość), menu modeli (zainstalowane
modele + sugestie + domyślny), asynchroniczne pobierania modeli z postępem
(zdarzenia `ollama.pull`; UI odpytuje).

## Narzędzie + fallback

`POST /api/v1/tools/ollama`:

| action | args | co |
|---|---|---|
| `ask` | `prompt` | wyślij prompt, zwróć odpowiedź modelu (pierwsze zapytanie zainstaluje model domyślny) |
| `models` | — | modele zainstalowane + sugestie + domyślny |
| `install` | `model` | rozpocznij pobieranie (asynchronicznie; zdarzenia postępu) |
| `set` | `model` | uczynić model domyślnym (instaluje go automatycznie, gdy brakuje) |

Wybory modeli (WSZYSTKIE instalowalne; menu przy konfiguracji + strona admina):
`qwen3:1.7b` (domyślny), `gemma3:1b`, `llama3.2:1b`, `llama3.2:3b`,
`qwen3:0.6b`, `tinyllama`, albo DOWOLNY inny tag z ollama.com. Prompt językowy jest
wysyłany z każdym żądaniem („answer in the language the user wrote in”) — zgodnie z modelem; TTS podąża za językiem pytania (patrz
[../agent-and-language.md](../agent-and-language.md)).

## Jako konwersacyjny fallback

Plugin eksportuje `chat(text, ctx)` i rejestruje się jako FALLBACK:
decyzje agenta wywołują go dokładnie wtedy, gdy (a) mock matcher nie znalazł narzędzia,
albo (b) skonfigurowany dostawca LLM rzucił. Własne udane odpowiedzi PRAWDZIWEGO
dostawcy nigdy nie są zastępowane. Jeśli także model fallbacku leży, zlokalizowana fraza
„no matching tool” pozostaje ostatnią linią obrony.

Gdy plugin [orbit](orbit.md) jest zainstalowany, fallback w każdym kroku
DODATKOWO dostaje zwięzłą linię faktów (miejsce domu, czas lokalny,
bieżąca pogoda, najbliższe święta, zbliżające się urodziny, ustawione
budziki) — cache wewnątrz orbit na 10 minut — więc pytania o
pogodę/czas/święta dostają odpowiedzi z prawdziwych danych bez skoku
narzędziem.

## Testy

`server/tests/ollama.js` (fałszywy serwer ollama; install→ask→set + agent
decyduje). Integrację GPU/docker-compose waliduje doctor
([../getting-started.md](../getting-started.md)), a nie testy jednostkowe.

# google_docs — agent zapisuje w Google Docs i Sheets

Agent może **zapisywać dane w kontach Google użytkownika** — np. „zapisz ten
rachunek w moim arkuszu” (czat zasilający paragony/zdjęcia/głos w
dokumentach/arkuszach). Jeden plugin, jedno narzędzie: `google_docs` z przełącznikiem `action`.

## Instalacja

- Wybierz plugin w instalatorze albo włącz go z ekranu Plugins.
- Utwórz projekt Google Cloud z włączonymi interfejsami **Docs, Sheets i Drive**; utwórz poświadczenia OAuth consent (typ *Web application*; ekran zgody domyślnie pozostaje w trybie *test* i wpuszcza tylko konta, które administrator wprost doda jako użytkowników testowych).
- Wstaw `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` na ekranie zmiennych Env.
- Zarejestruj **JEDEN wspólny redirect URI dla WSZYSTKICH pluginów holai Google**:

  ```text
  GET /api/v1/oauth/google/callback?state=<plugin>:<nonce>
  ```

  np. `http://<home>:8080/api/v1/oauth/google/callback`. Trasa rdzenia
  rozsyła według prefiksu pluginu jednorazowego nonce `state` do callbacku
  właścicielskiego pluginu — ten sam klient OAuth działa więc dla każdego
  pluginu Google (Documents/Sheets, Cameras, …). Legacy ścieżki per plugin
  (`…/plugins/<name>/oauth/callback`) pozostają jako aliasy.

## Podłączanie kont (strona administracyjna `#/pui/google_docs`)

- Strona pokazuje jeden przycisk **Connect Google** na konto z opcjonalną
  etykietą („personal”, „work”, „bills”) — etykieta nazywa konto.
- Klik → zgoda Google otwiera się w **popupie**; strona callbacku sygnalizuje
  otwierającego okno (`postMessage 'holai-oauth-done'`), zamyka się sama, a lista
  kont odświeża się automatycznie. **Wyłącznie popup**: jeśli przeglądarka
  zablokuje popup, strona pokazuje podpowiedź („allow popups”) zamiast
  nawigować sama od siebie — strona admina nigdy nie opuszcza panelu.
- Tokeny zawierają `refresh_token` (`access_type=offline&prompt=consent`);
  tokeny dostępu są cicho odświeżane przez plugin, nigdy pokazywane klientom.
- Konta są przechowywane w centralnej bazie SQLite (wiersz
  `plugin-google_docs-accounts` przez `ctx.sqlStore`, przeżywa aktualizacje
  pluginu). Każde konto odpowiada po swojej **nazwie** (etykieta lub email,
  bez rozróżniania wielkości liter); pierwsze podłączone jest domyślne.
- Kilka kont: powtórz przepływ z (bądź bez) inną etykietą.

## Działania narzędzia

`POST /api/v1/tools/google_docs { action, … }` (rola user; audytowane):

| action | params | co się dzieje |
|--------|--------|--------------|
| `accounts` | — | podłączone konta (etykiety/email), spośród których agent może wybierać |
| `save` | `text`, `title`, `account?` | dokłada datowany blok tekstu do Dokumentu Google (tworzonego po nazwie, gdy brakuje; najnowszy wpis na górze) |
| `record` | `title`, `values`, `account?` | dokłada wiersz do Arkusza Google (tworzonego po nazwie, gdy brakuje; klucze `values` stają się kolumnami; tworzone arkusze dostają wiersz nagłówkowy) |

- Wyraźne id `docs/x` albo `sheets/d<id>` skaczą wprost do znanego celu.
- Bez podłączonego/uwierzytelnionego konta narzędzie zawodzi z czytelnym,
  ludzkim słowem ułożonym napisem `error` (pluginy nigdy nie rzucają surowych błędów).
- Funkcja [dyktowania](../api.md) jeździ przez to narzędzie po stronie serwera: transkrypcja długiego nagrania głosowego jest dostarczana akcją `save` (tytuł domyślny „holai notes”), gdy użytkownik dyktuje do dokumentu.

## Przykład: zeskanowany rachunek

Agent prosi wizyjny LLM o przeczytanie zdjęcia (trasa `chat` już
dołącza ustrukturyzowaną notatkę „the user attached an image bill.jpg”), wyodrębnia
sprzedawcę/sumę/datę i wywołuje
`google_docs { action: "record", title: "bills-2026", values: { vendor: …,
total: …, date: … } }` — wiersz ląduje w domyślnym Arkuszu Google konta. Dowolny
dostawca wypełniający `values` z kontekstu czatu działa.

## Szczegóły przechowywania

Miejsca i tokeny żyją wyłącznie w centralnej bazie SQLite (`ctx.sqlStore`,
wiersz `plugin-google_docs-accounts`).
Plugin cameras wielokrotnie używa dokładnie tej samej logiki przycisku Connect dla
swojego celu Drive dla klipów ([plugins/cameras.md](cameras.md)).

# backup — kopie zapasowe ZIP na wypadek awarii i ich wycofanie

Bezpiecznik całej instalacji holai: wtyczka pakuje **jeden plik ZIP** z
pełną konfiguracją — tylko zrzut bazy SQLite, która teraz zawiera wszystko
(użytkownicy, ustawienia, zmienne środowiskowe, wybór/blokada wtyczek,
tabela `config` i stan każdej wtyczki) — dzięki temu świeża instalacja na
nowym sprzęcie po przywróceniu to znowu ten sam dom. Gdy sprzęt umrze,
kopia leży w Google Drive (domyślnie) albo na FTP/S3.

Wtyczka wyłącznie dla roli admin (zakres admin), wszystko na stronie
wtyczki „Kopie zapasowe i przywracanie".

## Co jest w środku ZIP-a

```
manifest.json          app "holai", kind "backup", createdAt, dbBytes
db/holai.db            spójny zrzut SQLite (WAL) z całym stanem
files/<plugin>/…       katalogi, które plugin DEKLARUJE do backupu
```

Cały trwały stan holai żyje w `data/` (zob.
[../architecture.md](../architecture.md)); stan każdej wtyczki to wiersze
centralnej bazy (`ctx.sqlStore`), nie osobne pliki. Dlatego ZIP plus
świeża instalacja to kompletny dom: użytkownicy, logowania, głosy, wtyczki,
ich podłączone konta i ustawienia. Dodatkowo do kopii trafiają katalogi,
które manifest pluginu deklaruje jako `backup.include` (np. [sejf
Obsidian](obsidian.md) — pliki md edytowane przez użytkownika, żyjące tylko
w systemie plików); pole wyboru **„Wykonywać kopię folderów danych
pluginów”** na stronie pluginu (domyślnie włączone) decyduje, czy trafiają
one do kopii. Limity: jeden plik 12 MB, 192 MB na kopię, większe załączniki
są pomijane. Przywrócenie zmienia dokładnie zadeklarowane katalogi; wtyczki
bez deklaracji zachowują swoje aktualne pliki.

- Media (`data/audio`, klipy kamer we własnym wolumenie, głos odpowiedzi)
  celowo **nie** są włączane — są odtwarzalne, to nie konfiguracja.
- ZIP zawiera **tajemnice** (tokeny, klucze API z magazynu env) — przechowuj
  go tylko w podłączonej chmurze, nie przesyłaj mailem.

## Harmonogram i przechowywanie

Okresowość (strona wtyczki, także głosowo przez agenta):

| tryb | znaczenie |
|---|---|
| `change` | kopia po każdej zmianie ustawień — monitorowany jest odcisk mtime bazy; pięć minut ciszy scala serie edycji w jedną kopię |
| `daily` | raz dziennie (domyślnie) |
| `weekly` | raz na 7 dni |
| `off` | tylko przycisk „Utwórz kopię teraz" / narzędzie agenta |

**Przechowywanie** (domyślnie **3**): zostawiane jest ostatnie N kopii —
zarówno lokalnie (`data/plugin-data/backup/backups/`), jak i w każdym
docelowym miejscu w chmurze; starsze są automatycznie usuwane. Lista na
stronie to **dziennik uruchomień** (ostatnie 50), a nie zestaw
przechowywanych kopii: wiersze, których zip został usunięty przez
retencję, pozostają w niej — przygaszone, z oznaczeniem „usunięty przez
retencję", bez pobierania/zastosowania — i taki wiersz można usunąć
przyciskiem Usuń jak każdy inny.

## Miejsca docelowe (Google Drive domyślnie)

- **Google Drive** (domyślne, rozwinięte): ten sam OAuth z jednym przyciskiem
  co w pozostałych wtyczkach Google — wciśnij *Połącz*, wyraź zgodę w
  okienku, gotowe. Wymaga `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` na
  ekranie zmiennych env i zarejestrowanego redirectu
  `/api/v1/oauth/google/callback` (zob. [../agent-and-language.md](../agent-and-language.md)).
  Wysyłka idzie do folderu w Drive (nazwa konfigurowalna, domyślnie
  `holai backups`, tworzony gdy go brak). Można podłączyć kilka kont;
  wysyła pierwsze z nich.
- **FTP** (zwinięte domyślnie): host, port, użytkownik, hasło, opcjonalny
  katalog. Zwykły FTP po TCP (bez FTPS), tryb pasywny.
- **S3** (zwinięte domyślnie): endpoint, region, bucket, access key,
  secret key, prefiks. Działa z AWS i każdym magazynem zgodnym z S3
  (MinIO, B2, Scaleway …), podpis V4.

Każda kopia jest wysyłana do **wszystkich skonfigurowanych miejsc naraz**
(awaria sprzętu może pociągnąć też sieć — drugi adres to tania polisa)
plus kopia lokalna na samej maszynce.

## Przywracanie

1. **Wgraj** ZIP na stronie wtyczki (lub przeciągnij) — wtyczka czyta
   manifest, sprawdza bazę i pokazuje podsumowanie: czas kopii, rozmiar
   bazy i listę wtyczek z manifestu.
2. **Zastosuj** — za dialogiem potwierdzenia, bo zastosowanie wymazuje
   bieżącą konfigurację (tekst potwierdzenia mówi to wprost; nic nie trzeba
   wpisywać, wystarczy klik). Przed wymazaniem wtyczka automatycznie robi
   **kopia zabezpieczającą** obecnego stanu, więc zastosowanie zawsze da się
   odwrócić.
3. **Zrestartuj** rdzeń (strona o tym mówi) — plik bazy jest podmieniany na
   dysku (`holai.db.pending` zużywa rdzeń przed pierwszym połączeniem), a
   świeży proces wczytuje przywróconych użytkowników/ustawienia. Po każdym
   restarcie docker/rdzenia przywrócony dom działa (dane logowania wracają
   z kopii — łącznie z hasłem admin z momentu utworzenia ZIP-a).
4. **Cofnij** — dopóki istnieje kopia zabezpieczająca, „Cofnij ostatnie
   przywrócenie" przywraca stan sprzed zastosowania (z własnym
   potwierdzeniem i restartem).

Świeża instalacja bez poprzednika: uruchom holai raz, zaloguj się, włącz
wtyczkę backup, wgraj ZIP, potwierdź, zrestartuj. Gotowe.

## Narzędzie agenta (POST /api/v1/tools/backup, rola admin)

| action | co robi |
|---|---|
| `status` | bieżący harmonogram, liczba przechowanych, miejsca docelowe, ostatnia kopia (kiedy, rozmiar, dokąd poszła), ostatnie przywrócenie |
| `run` | utwórz kopię teraz (to samo co przycisk) |

Przywracanie **celowo nie ma** narzędzia agenta — wymazanie domu głosem to
operacja wyłącznie w UI, z potwierdzeniem.

## Diagnozowanie problemów

- Przycisk Połącz zgłasza brak danych logowania → najpierw ustaw
  `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (ekran zmiennych env).
- „brak skonfigurowanego miejsca docelowego" → podłącz konto Drive (albo
  wypełnij FTP/S3); kopie lokalne powstają także bez żadnego celu.
- Przywracanie odrzuca ZIP → to musi być kopia holai (manifest z
  `app: "holai"`, `kind: "backup"`) i zawierać `db/holai.db`.
- Po zastosowaniu coś dziwnego → wciśnij „Cofnij ostatnie przywrócenie"
  (odtworzy dokładnie stan sprzed zastosowania) albo wgraj starszy ZIP z
  chmury.

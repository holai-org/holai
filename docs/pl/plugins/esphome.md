# esphome — provisioning urządzeń z przeglądarki

Wprowadzanie nowego sprzętu ESP do domu musi być możliwe **bez SSH ani
wiersza poleceń**: użytkownik buduje/flashuje swoją płytkę ESP i podłącza ją jako pełnoprawe urządzenie. Plugin esphome jest wzorcowym przykładem
pluginu niebędącego kodem rdzenia i dostarczającego własną stronę administracyjną.

## Instalacja

- Wybierz plugin w instalatorze; strona administracyjna jest dostępna pod
  `#/pui/esphome` od razu.
- Opcjonalnie: **lokalna usługa kompilacji** (~+2 GB — CLI esphome albo
  lekki kontener `esphome-build`):

  ```sh
  docker compose --profile flash up -d
  ```

  albo ustaw `ESPHOME_CMD` (ekran zmiennych Env) na zainstalowane lokalnie CLI esphome
  (`pip install esphome`). Gdy żadne nie jest skonfigurowane, przycisk „Compile & flash”
  wyjaśni się sam.

## Co zawiera plugin

- **Predefiniowane konfiguracje** — gotowe do flashowania konfiguracje YAML dla
  popularnych ról holai (satelita głosowy, przekaźnik lampy, czujnik klimatu). Każdy preset
  ma nazwę, opis i kod YAML; presety są tylko do odczytu.
- **Strona biblioteki konfiguracji**:
  1. Wybierz konfigurację predefiniowaną (bądź własną) — zobacz kod + opis.
  2. **Edytuj** — otwieranie *predefiniowanej* konfiguracji do edycji zawsze tworzy
     **nową kopię** (własny wpis); *własne* konfiguracje są edytowane w miejscu.
  3. **Usuń** własne konfiguracje (presetów nie można usunąć).
  4. **Pobierz** YAML jako plik.
  5. **Zainstaluj na urządzeniu** — patrz niżej.
- Własne konfiguracje są przechowywane w centralnej **bazie** (wiersz
  `plugin-esphome-configs` przez `ctx.sqlStore`, przeżywają aktualizacje
  pluginu), nigdy wewnątrz folderu pluginu.

## Instalowanie na urządzeniu

UI pluginu pokazuje **dwa przyciski instalacji** na każdą konfigurację; oba
dbają o „minimalne działania użytkownika” — wszystko dzieje się w przeglądarce
z panelu:

| Przycisk | Wymaganie | Jak działa |
|--------|-------------|--------------|
| **Install via ESPHome Web** (domyślny) | brak (przeglądarka + internet) | Otwiera hostowaną usługę flashowania web.esphome.io — podłącz urządzenie po USB, Web Serial go flashuje |
| **Compile & flash** (opcjonalny) | kompilator skonfigurowany przez zmienne env | Plugin kompiluje **na serwerze**, serwuje artefakty z manifestem ESP Web Tools, a strona pokazuje natywnego kreatora flashowania |

Backend bezpośredniej kompilacji jest z premedytacją opcjonalny (narzędzia esphome to pobieranie ~2 GB używane rzadko).

Endpointy kompilacji (tylko admin): `POST /api/v1/plugins/esphome/build/:id`,
`GET /api/v1/plugins/esphome/build/:id/manifest` (manifest ESP Web Tools),
`GET .../parts/:file` — artefakty są kopiowane do katalogu danych pluginu, więc
przeglądarka podczas flashowania rozmawia wyłącznie z rdzeniem.

## Zakres i bezpieczeństwo

- Plugin nigdy sam nie rozmawia z prawdziwym urządzeniem; **przeglądarką** jest
  flasher (Web Serial). Żadnych niebezpiecznych operacji po stronie serwera.
- Trasy zapisu/usunięcia konfiguracji wymagają `admin`; część narzędzia głosowego
  może tylko czytać (agent może odpowiedzieć „które konfiguracje urządzeń mamy”).

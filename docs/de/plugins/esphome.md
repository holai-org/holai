# esphome — Device-Provisionierung aus dem Browser

Neue ESP-Hardware ins Haus zu bringen muss OHNE SSH oder Kommandozeile
möglich sein: der Nutzer baut/flashet sein ESP-Board und verbindet es als
erstklassiges Gerät. Das esphome-Plugin ist das Referenzbeispiel eines
Plugins, das kein Core-Code ist und seine eigene Admin-Seite mitbringt.

## Installation

- Wähle das Plugin im Installer; die Admin-Seite ist sofort unter
  `#/pui/esphome` verfügbar.
- Optional: der **lokale Compile-Dienst** (~+2 GB — esphome-CLI oder der
  schlanke `esphome-build`-Container):

  ```sh
  docker compose --profile flash up -d
  ```

  oder setze `ESPHOME_CMD` (Env-Variables-Screen) auf eine lokal installierte
  esphome-CLI (`pip install esphome`). Mit beidem unkonfiguriert erklärt
  sich der „Compile & flash"-Button selbst.

## Was das Plugin enthält

- **Vordefinierte Konfigurationen** — flash-fertige YAML-Konfigurationen für
  beliebte holai-Rollen (Voice-Satellit, Relais-Licht, Klimasensor). Jedes
  Preset hat einen Namen, eine Beschreibung und den YAML-Code; Presets sind
  schreibgeschützt.
- **Konfig-Bibliothek-Screen**:
  1. Eine vordefinierte (oder eigene) Konfiguration wählen — Code +
     Beschreibung ansehen.
  2. **Bearbeiten** — das Öffnen einer *vordefinierten* Konfiguration zum
     Bearbeiten erzeugt immer eine **neue Kopie** (eigener Eintrag);
     *eigene* Konfigurationen werden in-place bearbeitet.
  3. **Löschen** eigener Konfigurationen (Presets können nicht gelöscht
     werden).
  4. **Herunterladen** des YAML als Datei.
  5. **Auf einem Gerät installieren** — siehe unten.
- Eigene Konfigurationen liegen in der zentralen **DB** (Zeile
  `plugin-esphome-configs` via `ctx.sqlStore`, überlebt Plugin-Updates), nie
  im Plugin-Ordner.

## Auf einem Gerät installieren

Das Plugin-UI zeigt **zwei Install-Buttons** pro Konfiguration; beide
erhalten „minimale Nutzeraktionen" — alles passiert im Browser aus dem
Dashboard:

| Button | Voraussetzung | Wie es funktioniert |
|--------|-------------|--------------|
| **Install via ESPHome Web** (Standard) | keine (Browser + Internet) | Öffnet den gehosteten Flash-Dienst web.esphome.io — Gerät über USB verbinden, Web Serial flashet es |
| **Compile & flash** (optional) | ein per Env-Variablen konfigurierter Compiler | Das Plugin kompiliert **auf dem Server**, serviert die Artefakte mit einem ESP-Web-Tools-Manifest und die Seite zeigt den nativen Flash-Assistenten |

Das Direct-Compile-Backend ist absichtlich optional (die esphome-Toolchain
ist ein ~2-GB-Download, der selten genutzt wird).

Compile-Endpunkte (nur admin): `POST /api/v1/plugins/esphome/build/:id`,
`GET /api/v1/plugins/esphome/build/:id/manifest` (ESP Web Tools Manifest),
`GET .../parts/:file` — Artefakte werden in das Datenverzeichnis des
Plugins kopiert, damit der Browser beim Flashen nur mit dem Core spricht.

## Scope & Sicherheit

- Das Plugin spricht nie selbst mit einem echten Gerät; der **Browser** ist
  der Flasher (Web Serial). Keine gefährlichen Operationen serverseitig.
- Konfig-Schreib-/Lösch-Routen verlangen `admin`; der Voice-Tool-Teil darf
  nur lesen (der Agent kann „welche Geräte-Konfigurationen haben wir"
  beantworten).

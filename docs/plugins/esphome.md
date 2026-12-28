# esphome — device provisioning from the browser

Bringing new ESP hardware into the home must be possible **without SSH or
command line**: the user builds/flashes their ESP board and connects it as a
first-class device — and the device **reports to holai itself** over HTTP.
The esphome plugin is the reference example of a plugin that is not core code
and ships its own admin page.

## Installation

- Select the plugin in the installer; the admin page is available at
  `#/pui/esphome` immediately.
- The **local compile service** (~+2 GB — the lightweight `esphome-build`
  container) compiles the YAML configs for direct browser flashing:

  ```sh
  docker compose --profile flash up -d
  ```

  The installer offers it when esphome is selected; without it the
  "Compile & flash" button stays disabled. Alternative for bare-metal
  installs: set `ESPHOME_CMD` (Env variables screen) to a locally installed
  esphome CLI (`pip install esphome`).

## What the plugin contains

- **Predefined configurations** — ready-to-flash YAML configs for popular
  holai roles (voice satellite, relay light, climate sensor for the classic
  ESP32 and for the ESP32-C3). Each preset has a name, description and the
  YAML code; presets are read-only.
- **Config library screen**:
  1. Choose a predefined (or custom) configuration — see code + description.
  2. **Edit** — opening a *predefined* config for editing always creates a
     **new copy** (custom entry); *custom* configs are edited in place.
  3. **Delete** custom configurations (presets cannot be deleted).
  4. **Download** the YAML as a file.
  5. **Install on a device** — see below.
- Custom configurations are stored in the central **db** (row
  `plugin-esphome-configs` via `ctx.sqlStore`, survives plugin updates),
  never inside the plugin folder.

## Installing on a device

The plugin UI shows one install path per configuration — everything happens
in the browser from the dashboard:

| Button | Requirement | How it works |
|--------|-------------|--------------|
| **Compile & flash** (default) | the local compile service (or `ESPHOME_CMD`) | The plugin compiles **on the server**, serves the artifacts with an ESP Web Tools manifest and the page shows the native flash wizard |

web.esphome.io is deliberately NOT offered here: it cannot compile the
plugin's YAML configs — it only flashes ready-made .bin files from an
external ESPHome dashboard.

Compile endpoints (admin only): `POST /api/v1/plugins/esphome/build/:id`,
`GET /api/v1/plugins/esphome/build/:id/manifest` (ESP Web Tools manifest),
`GET .../parts/:file` — artifacts are copied into the plugin's data dir so
the browser only talks to the core while flashing.

## Telemetry — devices report to holai over HTTP

The flashed sensor/switch devices push their readings straight to the core —
no broker, no third-party service: **holai reads its devices**.

- The device YAML carries an `http_request` block that POSTs
  `{"device": "holai-climate", "temperatureC": 21.4, "humidityPercent": 44}`
  every 60 s to `POST /api/v1/plugins/esphome/telemetry` (the relay light
  pushes `lightOn`, the climate sensors temperature + humidity).
- The push is authenticated with the **ingest token**: devices send it as the `X-Ingest-Token` header.
  Both values land in `secrets.yaml` at compile time — `holai_core_url`
  (the full ingest endpoint, e.g. `http://192.168.1.10:8080/api/v1/plugins/esphome/telemetry`, derived automatically from the address the dashboard is opened via`) and
  `ingest_token`. The installer pre-fills the host's LAN address into `HOLAI_LAN_URL`, so the derivation also works when the dashboard is opened from the server itself.
- The route is public (a device cannot log in) — its protection is the
  token, compared constant-time. Rotation (↻ in the Secrets dialog) invalidates old tokens: update the devices' `secrets.yaml`.
- holai stores the latest values plus the last 48 samples per device
  (fleet capped at 32 devices — a new device evicts the one silent the
  longest).
- The **Devices — live readings** panel on the page lists every reporting
  device with its values and a last-seen badge (green = seen within the
  last 5 min); devices silent for a week drop out of the list automatically.
- The **assistant reads the devices**: the esphome tool gained a
  `readings` action — ask "what's the temperature at holai-climate" and
  the agent answers from the pushed values.
- The classic-ESP32 and ESP32-C3 climate presets share the same flow —
  pick the variant matching your board (a wrong `board:` produces firmware
  the flash wizard refuses to install on the real chip).

The assistant understands **aliases**: in the Devices panel click ✏ next
to a device and add any-language aliases (e.g. «котельная» for
boiler-room-temprature). Questions mentioning an alias — including case
endings — reach the device; switching commands ("turn off the light in
…") stay with the switching tools. The alias also becomes the device's
display name in the panel and on its dashboard widget.

## Client dashboard widget

Every device that has pushed readings appears as a tile in the home
dashboard of the **holai client app**: the card shows the device name, a
live dot (green = seen within the last 5 min), all current readings with
their units and a sparkline of the last ~48 minutes (48 samples, one per
minute). The tile appears on the dashboard automatically once a device starts
reporting; if you removed it, re-add it from the **Add widget** picker —
each device gets its own card. The ⚙ button on the tile chooses which readings the card
shows; the language follows the client's app language.

## Charts — the history of every reading

Every push is stored as a history sample (a year of retention), so both the
plugin page and the client dashboard draw how a value changed over time:

- On the **plugin page** click 📊 next to a device: the chart modal shows any
  reading over 7 days / a month / 3 / 6 / 12 months or custom dates, with an
  auto or fixed aggregation interval, hover tooltips and avg/min/max. The
  ⚙-style select switches between the device's readings.
- The **dashboard widget** draws a sparkline per reading; its ⚙ settings
  choose the chart period (24 h / 7 d / 30 d) and which readings to show.
- The samples are the pushes themselves — a device that pushes every minute
  gets minute resolution, a deep-sleep device gets one point per cycle (the
  gaps are real). History starts accumulating when this feature arrived.

## Deep sleep for battery devices

A battery sensor node does not have to stay online: enable **Power saving —
deep sleep** in the config's Secrets dialog and the device lives a different
cycle — wake, read the sensors, push once to holai, sleep for the chosen
number of minutes (default 5). A sleeping ESP32 draws micro-amps instead of
~80 mA, so the battery lasts weeks instead of hours.

- The rewrite happens **at compile time** — the YAML you see in the editor
  stays untouched. Sensors slower than the ~30 s wake window are sped up to
  15 s, the push runs once per wake and the window always ends in
  `deep_sleep.enter` (a Wi-Fi outage sleeps instead of draining the battery).
- The Devices panel and the dashboard widget stay honest: a deep-sleep
  device's dot remains green across its (normal) multi-minute gaps, and the
  assistant mentions the cadence instead of reporting the device as gone.
- Not for everything: the voice satellite streams live audio and the relay
  light must stay awake to react — the dialog hides the option for them, and
  the server refuses the patch (HTTP 400).
- The rewrite also hardens **Wi-Fi for the wake cycle**: it waits up to
  2 minutes for the network (a router may reject the first quick re-auths
  with `Auth Expired`), sets `power_save_mode: none` and `fast_connect`
  (connection details live in RTC memory — waking skips the scan+probe
  dance; a failed fast connect still falls back to a scan), and drops the
  association cleanly before sleeping: a silent power-off leaves a stale
  client entry at the AP that gets the next auth refused.
- **Reflashing**: the device is awake for ~2 min every cycle — catch the
  window, or hold the board's BOOT button while plugging USB (always works).

## Scope & security

- The plugin never talks to a real device itself; the **browser** is the
  flasher (Web Serial). The only server-side input is the telemetry ingest,
  protected by the ingest token (constant-time comparison).
- Config write/delete routes require `admin`; the voice tool part can only
  read (the agent answers "which device configs do we have" and reads the
  pushed device readings).

# mqtt — devices over the MQTT broker

A pre-built plugin that connects **generic MQTT devices** (DIY lights,
sockets, blinds, fans, thermostats, locks, sensors and power meters whose
firmware already speaks MQTT) to holai. There is no gateway in between:
the plugin is itself the MQTT client — it subscribes to the whole broker,
keeps the live state of the devices you registered in its **device
registry**, maps spoken commands to published payloads, and discovers new
device topics on the fly. It ships a command mapper with real-unit sensor
readings, an availability tracking, a status poller and 5-minute history
sampling.

| | |
|---|---|
| Tool | `mqtt` (role `kid`; scopes `devices:mqtt:read` / `devices:mqtt:write`) |
| Dashboard | Device registry editor, discovered-topics panel, devices grid with toggles/sliders/sensors, rename, history charts, runtime widget cards |
| Settings | MQTT broker URL, username/password |
| State | db rows `plugin-mqtt-*` (`config`, `devices`, `aliases`, `hist-…`) — no files on disk |
| External services | An **MQTT broker** (the plugin ships a `mosquitto` sidecar) — degrades with hints when absent |

## Single home, one broker

This is a **house-level integration**: every registered device is visible
to whoever passes the tool's role/scope gate. Device names are what you
gave them in the registry (the plugin's rename button stores a local alias
the voice assistant matches on, without touching the broker).

## How it works

- **Device registry instead of a gateway.** A raw broker announces
  nothing, so the device list lives in the db (`plugin-mqtt-devices`).
  Each entry describes one device:
  - `name` — how you and the assistant call it;
  - `stateTopic` — where the device publishes its state (required);
  - `commandTopic` — where commands are published (optional — a
    read-only sensor needs none);
  - `availTopic` — optional availability topic (`online`/`offline`,
    plain or `{"state":…}`);
  - `format` — `json` (default; a bare `true`/`false`/number also works
    and maps to the state key) or `plain` (text/number payloads);
  - `keys` — JSON key overrides (`state`, `brightness`, `position`,
    `color`, `color_temp`, `setpoint` — default keys are the plain
    names, the setpoint defaults to `target_temperature`);
  - `onPayload` / `offPayload` — custom ON/OFF payloads for `plain`
    devices (default `ON`/`OFF`);
  - `brightnessMax` — the device's brightness scale (default 255; set
    100 for percent devices);
  - `colorTempRange` — optional `[min, max]` mireds range (default
    153–500 when the seen values are mireds, percent passthrough
    otherwise).
- **One MQTT connection** subscribes `#` (broker internals `$SYS…` are
  ignored). Every message on a registered device's state topic is parsed
  and merged into the in-memory live state, so reads never touch the
  network and voice answers stay instant. The device list itself comes
  from the registry — it survives a dead broker.
- **Control** publishes to the device's command topic. The ON/OFF values
  are derived from the device's last seen state (`ON`/`OFF` strings,
  booleans, `1`/`0`); brightness maps the spoken percent onto the
  device's scale, colour temperature onto mireds (or percent for percent
  devices), colour publishes `{h,s,v}`, covers take `position`, the
  thermostat half-degree setpoint is clamped to 5–40 °C. After the
  publish the plugin waits (up to ~2 s) for the state topic to echo the
  change before answering. A device that has never reported state
  promises no commands (honest), and the admin `publish` action writes
  any raw topic/payload for everything the mapper does not know.
- **Availability**: devices with an `availTopic` show their real online
  state; everything else counts as online (the plugin never invents
  "offline").
- **Discovery**: any unregistered topic whose JSON payload carries
  recognizable device keys (`state`, `brightness`, `position`, `color`,
  `color_temp`, `temperature`, `humidity`, `battery`, `power`, `energy`,
  `voltage`, `current`, `illuminance`, `pressure`, `contact`, `motion`,
  …) lands in a discovery buffer (50 most recent topics) with a sample
  payload, a suggested name and command topic. It feeds the plugin
  page's "Discovered topics" panel and the admin `learn` tool action.
- **Refresh loop**: every 60 s the plugin makes sure the MQTT connection
  is alive (the client auto-reconnects); every 5 minutes the fresh
  numeric readings of all devices are sampled into history; daily prune
  after 370 days. Anything changed by holai publishes `mqtt.device` to
  the event bus.

## Setup

1. **Install the plugin** (local folder `server/plugins/mqtt/`; restart
   the core so the loader picks it up). The plugin ships an optional
   compose sidecar file (`docker-compose.yml`) with **mosquitto**; the
   installer merges it into the main stack. If the stack already runs a
   broker as the service `mosquitto`, the definitions merge — keep
   exactly one. `docker compose up -d mosquitto` when needed.
2. **Point your devices at the broker** (their firmware settings) and
   make them publish state JSON to a state topic.
3. **Register the devices**: watch the "Discovered topics" panel on the
   plugin page — press **Add** on a topic to open the editor prefilled
   (name + command topic suggested), adjust, save. Or press **Add
   device** and fill the topics by hand.
4. **Configure the plugin** on its page: broker URL (inside the compose
   network the default `mqtt://mosquitto:1883` is already right) and
   optional broker credentials; press **Test**.
5. Without a reachable broker the device list still loads from the
   registry; only control/publish need the connection and answer with
   actionable hints when it is down.

Running the broker elsewhere (a Raspberry Pi, a NAS, …) is equally fine —
the plugin only needs the broker URL and credentials.

## Admin page (`#/pui/mqtt`)

- **Connection** — broker URL, username/password (password
  write-only), **Test** (connects and counts registry devices),
  **Remove** (keeps the device registry).
- **Discovered topics** — every unregistered topic that looks like
  device state, with its last payload and an **Add** button that opens
  the editor prefilled; refresh and clear buttons.
- **Devices** — a grid of cards (filter box + "show offline" toggle):
  a real on/off switch for every switchable device, brightness and
  colour-temperature sliders, blind position + open/close, lock/unlock,
  ±1° thermostat controls, live sensor readouts (temperature, humidity,
  power, energy, illuminance, pressure, battery, …) as card lines, a
  per-device property details view and a global refresh; auto-refresh
  every 15 s. Clicking a card name renames the device inline (✓ saves
  the local alias, ✕/Esc cancels; empty resets to the registry name) —
  the alias is what the voice assistant and the search match on. The
  ✎ button opens the **device editor** (topics, payload format,
  payloads, scales), the ✕ button removes the device from the registry.
  The card's chart icon opens the **history chart** (below).

## History and charts

Every **5 minutes** the plugin samples the fresh numeric properties of
every device into the central db — one plugin store row per device and
day, pruned after **370 days** (a year of charts). Each card's chart
icon opens a modal for that device: any numeric property as the series,
predefined periods (7 d / 30 d / 3 / 6 / 12 months) or a custom range,
auto or fixed bucketing. For `power` the chart integrates the buckets
into energy (`kWh` period total, dashed cumulative line); for
accumulating meters (`energy`, already in kWh) it sums the deltas over
meter resets; for plain sensors it shows the averaged series with
min/avg/max.

History route: `GET /device/:id/history?from=&to=&bucket=&code=`.

## The `mqtt` tool

`POST /api/v1/tools/mqtt` (roles `user+`; guests cannot use the tool —
as in holai's other device scopes, kid tokens need the admin's scope
grant):

| action | args | what |
|---|---|---|
| `devices` | optional `query` | the registry with type, online state, latest status and the supported commands (filtered by name when `query` given) |
| `value` | `device`, optional `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | read the sensor values of one device and answer in plain words — "what is the temperature in the kitchen?" style questions; readings are spoken in real units (°C/%, lx, hPa, V/A/W/kWh — devices report real units, no scaling) |
| `control` | `device`, `command`, optional `value` | switch a device by (fuzzy-matched) name: `on`, `off`, `toggle`, `brightness` (0–100), `color_temp` (0–100), `color` (`"h,s,v"`), `position` (0–100, covers), `temp` (°C, thermostat), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | full device detail incl. its topics, payload format and key mapping |
| `learn` | — | the discovery buffer: unregistered topics that look like device state (admin-only) |
| `publish` | `topic`, `payload` | raw publish for everything the mapper does not know — firmware-specific payloads, restart commands, … (admin-only; strings that look like booleans/numbers are coerced) |

The agent's typical flow: `devices {query:"bedroom"}` → `control
{device:"bedroom light", command:"off"}`. Ambiguous names return the
closest device names in the error so the voice follow-up question works.
For sensor questions the flow is simply `value {device:"kitchen"}` —
the reply text is what the assistant speaks.

## Routes (plugin page backend)

| Method/Path | Role | What |
|---|---|---|
| `GET /api/v1/plugins/mqtt/config` | admin | masked config + connection state + registry/discovery counts |
| `PUT /api/v1/plugins/mqtt/config` | admin | save `{url, username, password}` — empty `password` keeps the stored one; reconnects |
| `DELETE /api/v1/plugins/mqtt/config` | admin | remove the stored connection config (the device registry survives) |
| `GET /api/v1/plugins/mqtt/test` | admin | connect probe |
| `GET /api/v1/plugins/mqtt/discover` | admin | the discovery buffer |
| `DELETE /api/v1/plugins/mqtt/discover` | admin | clear the discovery buffer |
| `GET /api/v1/plugins/mqtt/devices` | user | registry with latest status |
| `POST /api/v1/plugins/mqtt/device` | admin | add a device definition (validated) |
| `PUT /api/v1/plugins/mqtt/device/:id` | admin | update a device definition |
| `DELETE /api/v1/plugins/mqtt/device/:id` | admin | remove it from the registry |
| `GET /api/v1/plugins/mqtt/device/:id` | user | detail incl. topics and the raw definition |
| `GET /api/v1/plugins/mqtt/device/:id/history` | user | chart series |
| `POST /api/v1/plugins/mqtt/control` | user | mapped control `{device, command, value?}` |
| `PUT /api/v1/plugins/mqtt/device/:id/name` | user | store/remove the local alias |
| `POST /api/v1/plugins/mqtt/refresh` | user | reconnect the MQTT client |
| `POST /api/v1/plugins/mqtt/publish` | admin | raw `{topic, payload}` publish |

## Testing

`server/tests/mqtt.js` runs fully offline against a **fake MQTT
client** (`node tests/mqtt.js`): it verifies the registry CRUD and
validation, the topic routing (state merge, bare scalars, plain
payloads, availability, echo/command-topic exclusion, `$SYS` filtering),
the discovery buffer + suggestions, the command mapping for
lights/switches/booleans/covers/thermostats/locks (incl. scale
inference, mireds vs percent, HSV payloads), fuzzy name matching with
closest-match hints, the sensor `value` phrasing (multilingual word
lists, en/ru), the raw `publish` action, config routes (masked
password, write-only), the history sampling + aggregation + chart
route, and role gating on the tool.

## Troubleshooting

- **`MQTT broker unreachable`** — wrong URL, or mosquitto is not
  started: `docker compose up -d mosquitto`. Inside the compose network
  the broker is reachable as `mosquitto:1883` — not `localhost`.
- **Nothing shows up in Discovered topics** — the payload must be a
  JSON object with at least one recognized device key (plain debug
  values, app heartbeats and `$SYS` internals are ignored); register
  the device manually with **Add device** instead.
- **A device answers "not reported state yet"** — JSON devices get
  their on/off values from the last seen state: wait for the first
  state message (or send one) before controlling.
- **A device answers "command not available"** — its state never
  showed that capability (e.g. a pure sensor): the `publish` action
  writes any topic/payload the device accepts.
- **Brightness overshoots** — the device probably uses a percent scale:
  set `brightnessMax: 100` in the editor.
- **Device shows offline although it works** — the configured
  availability topic is not fed (or says something else than
  `online`/`true`); clear the field in the editor.
- **The device list is empty after a restart** — the registry is in the
  db and survives restarts; if you removed the db row, re-add the
  devices (the discovery buffer helps).

# zigbee — Zigbee devices via Zigbee2MQTT

A pre-built plugin that connects **Zigbee devices** (lights, sockets,
wall switches, blinds/curtains, fans, thermostats, locks, sirens and
every sensor Zigbee2MQTT knows) to holai. The brains of the integration
is **[Zigbee2MQTT](https://www.zigbee2mqtt.io)**: it talks to the Zigbee
radio stick (coordinator) and publishes everything to an **MQTT
broker**; the plugin speaks that broker with the officially documented
topic API (`zigbee2mqtt/<name>/set`, `bridge/devices`, `bridge/info`,
`bridge/request/…`). It ships a device cache from the retained bridge
announcements, live state by subscription, a command mapper, group
scenes, join-permit management, a status poller and 5-minute history
sampling.

| | |
|---|---|
| Tool | `zigbee` (role `kid`; scopes `devices:zigbee:read` / `devices:zigbee:write`) |
| Dashboard | Devices grid with toggles/sliders/sensors, rename, join button, group scenes, history charts, runtime widget cards |
| Settings | MQTT broker URL, base topic, username/password |
| State | db rows `plugin-zigbee-*` (`config`, `aliases`, `hist-…`) — no files on disk |
| External services | An **MQTT broker** (the plugin ships a `mosquitto` sidecar) + **Zigbee2MQTT** (sidecar, needs the Zigbee USB coordinator passed through) — both degrade with hints when absent |

## Single home, one broker

This is a **house-level integration**: every device on the Zigbee2MQTT
network is visible to whoever passes the tool's role/scope gate. Device
names are what you named them in Zigbee2MQTT (the plugin's rename button
stores a local alias the voice assistant matches on, without touching
the gateway).

## How it works

- **Config: `url` / `base` / `username` / `password`** live in
  `ctx.sqlStore`; env vars `ZIGBEE_MQTT_URL`, `ZIGBEE_MQTT_BASE`,
  `ZIGBEE_MQTT_USERNAME`, `ZIGBEE_MQTT_PASSWORD` work as defaults (store
  wins). Default URL is `mqtt://mosquitto:1883` (the shipped sidecar),
  default base topic `zigbee2mqtt`.
- **One MQTT connection** subscribes `<base>/#`. Retained announcements
  fill the caches: `bridge/devices` (the device list with exposes — the
  capability model of every device), `bridge/groups` (groups + their
  scenes), `bridge/info` (version, permit-join state). Live device state
  arrives on `<base>/<name>` (and `<base>/<name>/availability` for the
  online flag) and is kept in memory, so reads never touch the network
  and voice answers stay instant.
- **Control** publishes a JSON payload to `<base>/<name>/set`:
  `{"state":"ON"}`, `{"brightness":180}`, `{"color_temp":370}`,
  `{"color":{"x":0.32,"y":0.34}}` (converted from the spoken HSV),
  `{"position":60}`, `{"fan_mode":"medium"}`,
  `{"current_heating_setpoint":21.5}`, `{"state":"LOCK"}`. Multi-gang
  devices take `state_l2`-style keys when an outlet number is given.
  After the publish the plugin waits (up to ~3 s) for the state topic to
  echo the change before answering — Zigbee devices report their state
  asynchronously, so the written values are confirmed before the tool
  replies.
- **Availability**: devices with availability reporting show their real
  online state; devices on networks without it count as online (the
  plugin never invents "offline").
- **Join permit**: `permit` opens the network for new devices
  (`bridge/request/permit_join`, 10–254 s); the admin page shows the
  countdown. Pairing itself stays in the Zigbee2MQTT frontend or on the
  device's button.
- **Refresh loop**: every 60 s the plugin makes sure the MQTT connection
  is alive (the client auto-reconnects); every 5 minutes the fresh
  numeric readings of all devices are sampled into history; daily prune
  after 370 days. Anything changed by holai publishes `zigbee.device` to
  the event bus.

## Setup

1. **Install the plugin** (local folder `server/plugins/zigbee/`;
   restart the core so the loader picks it up). The plugin ships an
   optional compose sidecar file (`docker-compose.yml`) with
   **mosquitto + zigbee2mqtt**; the installer merges it into the main
   stack. Zigbee2MQTT needs the **Zigbee USB coordinator**: adjust the
   `devices:` mapping in the service (e.g.
   `/dev/serial/by-id/usb-ITead_Sonoff_…:/dev/ttyUSB0` — see the
   Zigbee2MQTT "Supported adapters" page for your stick) and start it:
   `docker compose up -d mosquitto zigbee2mqtt`. Open the Z2M frontend
   (port `8080` in the container; map it in the sidecar if you want it
   in the browser) to finish its first-start setup.
2. **Pair devices** (Z2M frontend → Permit join → hold the device's
   pairing button) and give them **room-style names** ("kitchen light").
3. **Configure the plugin** on its page: broker URL (inside the compose
   network the default `mqtt://mosquitto:1883` is already right), base
   topic and optional broker credentials; press **Test**.
4. Without a reachable broker everything degrades to actionable hints
   with the exact missing step, instead of failing.

Running Zigbee2MQTT elsewhere (a Raspberry Pi, Home Assistant's Mosquitto
add-on, …) is equally fine — the plugin only needs the broker URL and
the base topic.

## Admin page (`#/pui/zigbee`)

- **Connection** — broker URL, base topic, username/password
  (password write-only), **Test** (connects and counts devices),
  **Remove**.
- **Join new devices** — a button with a countdown chip: opens the
  network for 60 s (or a chosen duration), shows the Z2M frontend link
  for pairing.
- **Devices** — a grid of cards (filter box + "show offline" toggle):
  a real on/off switch for every switchable device (incl. per-outlet
  switches on multi-gang devices), brightness and colour-temperature
  sliders, blind position + open/close, lock/unlock, fan speed buttons,
  ±1° thermostat controls, live sensor readouts (temperature, humidity,
  power, energy, illuminance, pressure, battery, …) as card lines, a
  per-device property details view and a global refresh; auto-refresh
  every 15 s. Clicking a card name renames the device inline (✓ saves
  the local alias, ✕/Esc cancels; empty resets to the gateway's own
  name) — the alias is what the voice assistant and the search match
  on. The card's chart icon opens the **history chart** (below).
- **Groups & scenes** — every Z2M group with its scenes and a run
  button.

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

## The `zigbee` tool

`POST /api/v1/tools/zigbee` (roles `user+`; guests cannot use the tool —
as in holai's other device scopes, kid tokens need the admin's scope
grant):

| action | args | what |
|---|---|---|
| `devices` | optional `query` | list of devices with type, online state and latest status (filtered by name when `query` given) |
| `value` | `device`, optional `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | read the sensor values of one device and answer in plain words — "what is the temperature in the kitchen?" style questions; readings are spoken in real units (°C/%, lx, hPa, V/A/W/kWh — Zigbee2MQTT reports real units, no scaling) |
| `control` | `device`, `command`, optional `value`, `outlet` | switch a device by (fuzzy-matched) name: `on`, `off`, `toggle`, `brightness` (0–100), `color_temp` (0–100), `color` (`"h,s,v"`), `position` (0–100, covers), `speed` (`low`/`medium`/`high`), `temp` (°C, thermostat), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | full device detail incl. the raw property list |
| `scenes` | — | group scenes (group + scene name) |
| `trigger` | `sceneId` | recall a group scene |
| `permit` | optional `value` (seconds, default 60) | open the network for new devices (admin-only) |
| `dp` | `device`, `dpCode`, `dpValue` | raw property write `{"<dpCode>": <dpValue>}` for unmapped devices (admin-only) |

The agent's typical flow: `devices {query:"bedroom"}` → `control
{device:"bedroom light", command:"off"}`. Ambiguous names return the
closest device names in the error so the voice follow-up question works.
For sensor questions the flow is simply `value {device:"kitchen"}` —
the reply text is what the assistant speaks.

## Routes (plugin page backend)

| Method/Path | Role | What |
|---|---|---|
| `GET /api/v1/plugins/zigbee/config` | admin | masked config + connection state |
| `PUT /api/v1/plugins/zigbee/config` | admin | save `{url, base, username, password}` — empty `password` keeps the stored one; reconnects |
| `DELETE /api/v1/plugins/zigbee/config` | admin | remove stored config |
| `GET /api/v1/plugins/zigbee/test` | admin | connect probe: device count + Z2M version |
| `GET /api/v1/plugins/zigbee/devices` | user | device list with latest status |
| `GET /api/v1/plugins/zigbee/device/:id` | user | detail incl. raw properties |
| `GET /api/v1/plugins/zigbee/device/:id/history` | user | chart series |
| `POST /api/v1/plugins/zigbee/control` | user | mapped control `{device, command, value?, outlet?}` |
| `PUT /api/v1/plugins/zigbee/device/:id/name` | user | store/remove the local alias |
| `POST /api/v1/plugins/zigbee/refresh` | user | reconnect the MQTT client and refetch the caches |
| `POST /api/v1/plugins/zigbee/permit` | admin | `{seconds?}` open the join window |
| `GET /api/v1/plugins/zigbee/groups` | user | groups with their scenes |
| `POST /api/v1/plugins/zigbee/trigger` | user | `{sceneId}` recall a scene (publishes `zigbee.scene`) |

## Testing

`server/tests/zigbee.js` runs fully offline against a **fake MQTT
client** (`node tests/zigbee.js`): it verifies the topic routing
(bridge/devices · groups · info · state · availability · multi-segment
names), the command mapping for lights/switches/outlets/covers/fans/
thermostats/locks (incl. HSV→xy conversion and colour-temperature
mireds), fuzzy name matching with closest-match hints, the sensor
`value` phrasing (multilingual word lists, en/ru), group scene recall,
permit join, config routes (masked password, write-only), the history
sampling + aggregation + chart route, and role gating on the tool.

## Troubleshooting

- **`MQTT broker unreachable`** — wrong URL, or mosquitto is not
  started: `docker compose up -d mosquitto`. Inside the compose network
  the broker is reachable as `mosquitto:1883` — not `localhost`.
- **Test OK but no devices** — Zigbee2MQTT is not running or publishes
  under another base topic: check its `mqtt.base_topic` config and the
  plugin's base field.
- **A device answers "command not available"** — its exposes do not
  carry the property (e.g. a pure sensor): the `dp` action writes any
  raw property the gateway accepts.
- **Device is offline right after pairing** — availability reporting
  needs Z2M's `availability` feature on; without it the plugin counts
  devices as online.
- **New devices do not appear** — the device list comes from retained
  announcements: press **Refresh** (reconnects) or wait for the next
  warmup tick.
- **Scenes empty** — Zigbee2MQTT groups have no scenes yet (scenes are
  created in the Z2M frontend or by bound remotes).
- **Permit join does nothing** — some coordinators limit the join
  window; pairing itself is done in the Z2M frontend, this button only
  opens the network.

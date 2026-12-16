# matter — Matter devices via the Matter Server controller

A pre-built plugin that connects **Matter devices** (lights, plugs, wall
switches, blinds/curtains, fans, thermostats, locks, sirens and every
sensor the fabric holds — native Matter devices and everything a bridge
brings into the fabric) to holai. The brain of the integration is the
**[Matter Server](https://github.com/matter-js/python-matter-server)**
(the Open Home Foundation's certified Matter controller daemon): it
pairs the devices into its own fabric and exposes an officially
documented **WebSocket API** on port 5580 (`start_listening` node
snapshot, server-pushed attribute events, `device_command` /
`write_attribute` writes, `commission_with_code` pairing). On board: a
device cache from the node dump, live state by event, a command mapper
with the Matter scales, commissioning by pairing code, a state poller
and 5-minute history sampling.

| | |
|---|---|
| Tool | `matter` (role `kid`; scopes `devices:matter:read` / `devices:matter:write`) |
| Dashboard | Device grid with switches/sliders/sensors, renaming, pairing by code, history charts, runtime widget cards |
| Settings | WebSocket URL of the Matter Server controller |
| State | db rows `plugin-matter-*` (`config`, `aliases`, `hist-…`) — no files on disk |
| External services | The **Matter Server** controller (the plugin ships a sidecar compose file) + a reachable Matter network (mDNS, IPv6) — degraded with hints when absent |

## A house, one controller

This is a **house-level** integration: every endpoint in the
controller's fabric is visible for anyone who passes the role/scope
check. Device names are the ones the device (or its bridge) carries in
`nodeLabel` — the rename button stores a local alias the voice
assistant matches, without touching the fabric.

## How it works

- **Config: `url`** lives in `ctx.sqlStore`; the environment variable
  `MATTER_SERVER_URL` serves as the default (the store wins). Default
  URL `ws://host.docker.internal:5580/ws` — the shipped sidecar
  publishes its WebSocket there (Docker Desktop resolves the host
  out of the box; on a Linux host add
  `extra_hosts: ["host.docker.internal:host-gateway"]` to the core
  service or run the controller inside the project network and use
  `ws://matter-server:5580/ws`).
- **One WebSocket connection.** On connect the controller answers with
  its server info (fabric id, schema, SDK version); `start_listening`
  then dumps every commissioned node once, and from that point on the
  controller pushes live events: `attribute_updated`
  (`[node, "endpoint/cluster/attribute", value]`), `node_added` /
  `node_updated` / `node_removed`, `endpoint_removed`. Reads never
  touch the network and voice answers are instant.
- **Endpoints are devices.** Every endpoint with a real device type
  (lights 0x0100…, plugs, switches, door lock, window covering,
  thermostat, fan, sensors, electrical sensor …) becomes one holai
  device, addressed as `node:endpoint` — a two-gang wall switch is two
  devices, no outlet numbers needed. Root/aggregator/bridged-node and
  pure utility endpoints are skipped. Names come from `nodeLabel`
  (bridged devices carry theirs in BridgedDeviceBasicInformation),
  falling back to product name and `node N endpoint E`.
- **Control** sends what Matter natively speaks:
  `device_command` On/Off/Toggle (OnOff), MoveToLevelWithOnOff
  (brightness, level 0–254), MoveToHueAndSaturation + a level write
  (colour, spoken HSV; saturation/hue on the 0–254 scale),
  MoveToColorTemperature (colour temperature in mireds, bounded by the
  bulb's physical range), a `write_attribute` of
  TargetPositionLiftPercent100ths (blinds — Matter counts 0 = open,
  10000 = closed, the plugin converts the spoken 0–100 % "open"),
  UpOrOpen/DownOrClose, a PercentSetting write (fan speed, spoken
  words low/medium/high or a percentage), Occupied heating/cooling
  setpoint writes (°C × 100, picked by the thermostat's SystemMode),
  a SystemMode write (heat/cool/auto/off …), Lock/Unlock (door lock).
  After the write the plugin waits (up to ~2.5 s) for the reported
  attribute echo — devices report asynchronously, so the write is
  confirmed before the answer.
- **Readings come in real units.** The plugin converts the Matter
  scales: temperature and humidity × 100 → °C/%, pressure (kPa × 10)
  → hPa, illuminance (log10 encoding) → lx, power/current/voltage
  (mW/mA/mV) → W/A/V, energy (mWh) → kWh, battery (0–200) → %, cover
  positions to "percent open". The spoken `value` action classifies
  readings by their semantic key, so Matter's numeric cluster ids
  never surface.
- **Availability**: the controller's `available` flag is the device's
  real online state; nodes without it count as online (the plugin
  never invents "offline").
- **Commissioning**: Matter is the reverse of a radio pairing window —
  the **device** shows the code. `pair` sends
  `commission_with_code` with the QR string (`MT:…`) or the manual
  pairing code of a device in pairing mode; discovery is network-only
  (the sidecar has no Bluetooth). After commissioning the node dump
  refreshes and the new endpoints appear in the grid.
- **Refresh loop**: every 60 s the plugin keeps the WebSocket alive
  (reconnecting automatically after a drop, re-running
  `start_listening` on reconnect); every 5 minutes fresh numeric
  readings of all devices go into the history; daily pruning after
  370 days. Everything holai changes publishes `matter.device` on the
  event bus.

## Installation

1. **Install the plugin** (local folder `server/plugins/matter/`;
   restart the core so the loader picks it up). The plugin ships a
   compose sidecar file (`docker-compose.yml`) with the **Matter
   Server** controller; the installer merges it into the main stack.
   The controller needs real network access for mDNS: the shipped
   service runs with `network_mode: host` (the official
   recommendation — on Docker Desktop enable its host networking
   feature first if you have not). Start it:
   `docker compose up -d matter-server`. The fabric (pairing keys)
   lives in a Docker volume — keep it in backups.
2. **Pair devices into the controller's fabric.** Either press the
   device's pairing button and read its code (QR sticker / its own
   app's "pair" screen), or — for devices already paired to another
   controller — let that controller open a commissioning window
   ("share" the device) and paste the shown code. Enter the code on
   the plugin page (**Pair device**) — the controller does the rest.
3. **Give the devices room-like names** ("kitchen light") — the name
   travels into `nodeLabel`, which the plugin reads (renaming inside
   the device's own app or a bridge frontend works too).
4. **Point the plugin page at the controller**: default
   `ws://host.docker.internal:5580/ws` is already correct for the
   shipped sidecar; press **Test**.
5. Without a reachable controller everything degrades into actionable
   hints with the exact missing step, instead of failing.

## Admin page (`#/pui/matter`)

- **Connection** — controller URL, **Test** (connects, dumps the
  fabric and counts the devices), **Remove**.
- **Add new devices** — a pairing-code input + button: the controller
  commissions the device over the network; the new endpoints appear
  in the grid below (rename them there).
- **Devices** — a grid of cards (filter field + "show offline"): a
  real on/off switch for every switchable device, a brightness slider
  on dimmers, blind position + open/close, lock, ±1° thermostat,
  live sensor readings (temperature, humidity, power, energy,
  illuminance, pressure, battery, …) as card rows, a detailed
  property view per device and a global refresh; auto-refresh every
  15 s. A click on the card name renames the device inline (✓ saves
  the local alias, ✕/Esc cancels; empty restores the fabric name) —
  the alias is what the voice assistant and the search match on. The
  chart icon of a card opens the **history** (below).

## History and charts

Every **5 minutes**, the plugin samples the fresh numeric properties
of each device into the central db — one row per device and day,
pruned after **370 days** (a year of charts). The chart icon opens a
window for that device: any numeric property as a series, predefined
periods (7 d / 30 d / 3 / 6 / 12 months) or a custom range, auto or
fixed bucketing. For `power` the chart integrates the buckets into
energy (period total in `kWh`, dotted cumulative line); for meters
(`energy`, already in kWh) it sums the deltas across resets; for
simple sensors it shows the averaged series with min/avg/max.

History route: `GET /device/:id/history?from=&to=&bucket=&code=`.

## The tool `matter`

`POST /api/v1/tools/matter` (roles `user+`; guests cannot — as with
holai's other device scopes, kid tokens need the admin's scope grant):

| action | arguments | effect |
|---|---|---|
| `devices` | optional `query` | list of devices with type, online state and last status (filtered by name if `query` is given) |
| `value` | `device`, optional `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | reads a device's sensor readings and answers in words — questions like "what temperature in the kitchen?"; readings are spoken in real units (°C/%, lx, hPa, V/A/W/kWh — the plugin converts Matter's scales). A thermostat's room temperature answers "temperature" |
| `control` | `device`, `command`, optional `value` | switches a device by (fuzzy-matched) name: `on`, `off`, `toggle`, `brightness` (0–100), `color` (`"h,s,v"`), `color_temp` (kelvin), `position` (0–100, blinds), `speed` (`low`/`medium`/`high` or a percentage), `temp` (°C, thermostat), `mode` (heat/cool/auto/off …), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | full detail including the raw attribute list (`dpCodes` with cluster, attribute, value and the `endpoint/cluster/attribute` path) |
| `pair` | `code` (admin only) | commissions a device from its pairing code (`MT:…` QR string or the manual code); network-only discovery |
| `dp` | `device`, `dpCode`, `dpValue` (admin only) | raw attribute write `"<endpoint>/<cluster>/<attribute>"` for anything the mapper does not cover |

The typical agent flow: `devices {query:"bedroom"}` → `control
{device:"bedroom light", command:"off"}`. Ambiguous names return the
closest device names in the error so the voice retry works. For
sensor questions, `value {device:"kitchen"}` is enough — the reply
text is what the assistant speaks.

Matter has no controller-side scene store — scenes live in the
controller ecosystems (the phone apps), so the tool has no
scenes/trigger actions.

## Routes (backend of the plugin page)

| Method/Path | Role | Effect |
|---|---|---|
| `GET /api/v1/plugins/matter/config` | admin | config + connection state + controller/fabric info |
| `PUT /api/v1/plugins/matter/config` | admin | saves `{url}` — reconnects |
| `DELETE /api/v1/plugins/matter/config` | admin | removes the stored config |
| `GET /api/v1/plugins/matter/test` | admin | connection probe: device count + fabric + SDK version |
| `GET /api/v1/plugins/matter/devices` | user | list of devices with last status |
| `GET /api/v1/plugins/matter/device/:id` | user | details incl. the raw attribute list |
| `GET /api/v1/plugins/matter/device/:id/history` | user | chart series |
| `POST /api/v1/plugins/matter/control` | user | mapped command `{device, command, value?}` |
| `PUT /api/v1/plugins/matter/device/:id/name` | user | saves/removes the local alias |
| `POST /api/v1/plugins/matter/refresh` | user | reconnects the client and re-dumps the fabric |
| `POST /api/v1/plugins/matter/pair` | admin | `{code}` commissions a device |
| `POST /api/v1/plugins/matter/device/:id/commands` | admin | raw attribute write `{path: "cluster/attribute", value}` on the device's endpoint |

## Tests

`server/tests/matter.js` runs fully offline against a **fake
WebSocket client** that plays the controller (it answers every API
command and can push attribute events): `node tests/matter.js`. It
verifies the connect flow (server info, `start_listening` dump), the
endpoint→device model (bridges, standalone nodes, skipped utility
endpoints, names), the semantic status keys with all unit
conversions, live event updates (attribute/node/endpoint), the
command mapping for dimmers/switches/plugs/blinds/fans/thermostats/
locks (incl. HSV, kelvin, the inverted cover scale and setpoint
scaling), fuzzy name matching with suggestions, the `value` phrasings
(multilingual word lists, en/ru), commissioning (admin-only, network
code), config routes, history sampling + aggregation + the chart
route, and role gating.

## Troubleshooting

- **`controller unreachable`** — wrong URL or the sidecar is not
  running: `docker compose up -d matter-server`. Inside Docker
  Desktop the default `ws://host.docker.internal:5580/ws` is already
  right; on a Linux host, add the host-gateway mapping for
  `host.docker.internal` to the core service (or run the controller
  inside the project network and use `ws://matter-server:5580/ws`).
- **Commissioning fails** — the device is not in pairing mode (press
  its button again), the code is mistyped, or the network path to the
  device is broken: Matter needs mDNS + IPv6 on the LAN; the
  controller's logs say which side failed.
- **Test OK but no devices** — the fabric has no paired devices yet:
  pair them (see Installation), then press **Refresh**.
- **A device answers "command not available"** — its clusters offer
  no matching write (e.g. a pure sensor): the `dp` action writes any
  raw attribute the device accepts (the property detail lists the
  paths).
- **A device is offline right after commissioning** — battery devices
  sleep; the controller marks them available when they next report.
  Without an availability signal the plugin counts devices as online.
- **The pairing code is already used** — a device can hold only a
  limited number of fabrics; free one up in the device's own app (or
  the controller's fabric list) and try again.
- **New devices do not appear** — press **Refresh** (re-dumps the
  fabric) or wait for the next warmup tick.

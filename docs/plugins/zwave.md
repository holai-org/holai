# zwave — Z-Wave devices via Z-Wave JS UI

A pre-built plugin that connects **Z-Wave devices** (lights, sockets,
wall switches, blinds/curtains, fans, thermostats, locks, sirens and
every sensor the controller interviews) to holai. The brains of the
integration is **[Z-Wave JS UI](https://zwave-js.github.io/zwave-js-ui/)**
(the standard Z-Wave gateway): it talks to the Z-Wave USB controller and
publishes everything to an **MQTT broker**; the plugin speaks that broker
with the officially documented topic API (`<prefix>/<node>/…/set` value
writes, the `getNodes`/`startInclusion`/scene gateway APIs, `<node>/status`
availability, `<node>/nodeinfo` details). It ships a device cache from the
gateway's `getNodes` answer, live state by subscription, a command mapper,
scene recall, inclusion management, a status poller and 5-minute history
sampling.

| | |
|---|---|
| Tool | `zwave` (role `kid`; scopes `devices:zwave:read` / `devices:zwave:write`) |
| Dashboard | Devices grid with toggles/sliders/sensors, rename, inclusion button, scenes, history charts, runtime widget cards |
| Settings | MQTT broker URL, base topic, gateway name, username/password |
| State | db rows `plugin-zwave-*` (`config`, `aliases`, `hist-…`) — no files on disk |
| External services | An **MQTT broker** (the plugin ships a `mosquitto` sidecar) + **Z-Wave JS UI** (sidecar, needs the Z-Wave USB controller passed through) — both degrade with hints when absent |

## Single home, one broker

This is a **house-level integration**: every device on the Z-Wave network
is visible to whoever passes the tool's role/scope gate. Device names are
what you named them in the gateway (the plugin's rename button stores a
local alias the voice assistant matches on, without touching the
controller).

## How it works

- **Config: `url` / `base` / `name` / `username` / `password`** live in
  `ctx.sqlStore`; env vars `ZWAVE_MQTT_URL`, `ZWAVE_MQTT_BASE`,
  `ZWAVE_MQTT_NAME`, `ZWAVE_MQTT_USERNAME`, `ZWAVE_MQTT_PASSWORD` work as
  defaults (store wins). Default URL is `mqtt://mosquitto:1883` (the
  shipped sidecar), default base topic `zwave`, default gateway name
  `zwave-js-ui` (the gateway's own MQTT settings name).
- **One MQTT connection** subscribes `<base>/#`. The device list comes
  from the gateway's **`getNodes` API call** (names, locations, product
  info, and every valueId with its capabilities); retained value topics
  fill the live state cache, so reads never touch the network and voice
  answers stay instant. `…/status` topics carry the ready/dead flag,
  `…/nodeinfo` merges renames and product changes.
- **Topic modes**: the gateway publishes value topics either as
  `<loc>/<name>/<ClassName>/endpoint_<N>/<Property>` (named mode) or as
  `<loc>/<id>/<cc>/<endpoint>/<property>` (valueId mode), plus
  dash-joined location-name forms for status/nodeinfo. The plugin
  registers all forms per node from the `getNodes` answer and attributes
  every inbound topic exactly — a meter's `value` registers under both
  its property keys, multi-gang switches under their endpoints.
- **Control** publishes `{"value": …}` to the value topic + `/set`:
  `targetValue` `true/false` (binary switches), `0–99` levels (dimmers:
  on/off drives max/min), `targetColor` `"#rrggbb"` (converted from the
  spoken HSV), `setpoint` °C (thermostats, clamped to the value's range),
  `mode` by state label, `targetMode` `true/false` (locks). Multi-gang
  devices take an outlet number that maps to the endpoint. After the
  publish the plugin waits (up to ~3 s) for the device's reported value
  (`currentValue`) to echo the change before answering — Z-Wave devices
  report asynchronously, so the written values are confirmed before the
  tool replies.
- **Availability**: nodes with status reporting show their real online
  state; nodes without it count as online (the plugin never invents
  "offline").
- **Inclusion**: `permit` starts inclusion (`startInclusion` API) and
  auto-stops it after the window (10–300 s, default 60); the admin page
  shows the countdown. Secure (S2) devices confirm their key in the
  gateway frontend; pairing itself is the device's pairing button.
- **Refresh loop**: every 60 s the plugin makes sure the MQTT connection
  is alive (the client auto-reconnects) and loads the node list after a
  reconnect; every 5 minutes the fresh numeric readings of all devices
  are sampled into history; daily prune after 370 days. Anything changed
  by holai publishes `zwave.device` to the event bus.

## Setup

1. **Install the plugin** (local folder `server/plugins/zwave/`;
   restart the core so the loader picks it up). The plugin ships an
   optional compose sidecar file (`docker-compose.yml`) with
   **mosquitto + zwave-js-ui**; the installer merges it into the main
   stack. Z-Wave JS UI needs the **Z-Wave USB controller**: adjust the
   `devices:` mapping in the service (use the stable
   `/dev/serial/by-id/…` path of your stick, mapped to `/dev/zwave`) and
   start it: `docker compose up -d mosquitto zwave-js-ui`.
2. **First-start setup in the gateway frontend** (port `8091` in the
   container, published on `127.0.0.1:8098`): Settings → Z-Wave → Serial
   Port `/dev/zwave`; then Settings → MQTT: enable the gateway, broker
   URL `mqtt://mosquitto:1883`, topic prefix `zwave` (the plugin's
   default base). This one-time configuration is done in the gateway's
   own UI — it has no env-based setup.
3. **Include devices** (gateway frontend → "Add node"/inclusion, or the
   plugin page's **Open network** button → press the device's pairing
   button) and give them **room-style names** ("kitchen light").
4. **Configure the plugin** on its page: broker URL (inside the compose
   network the default `mqtt://mosquitto:1883` is already right), base
   topic, gateway name (as set in the gateway's MQTT settings) and
   optional broker credentials; press **Test**.
5. Without a reachable broker everything degrades to actionable hints
   with the exact missing step, instead of failing.

Running Z-Wave JS UI elsewhere (a Raspberry Pi, Home Assistant's Z-Wave
JS add-on with its own MQTT gateway, …) is equally fine — the plugin
only needs the broker URL, the base topic and the gateway name.

## Admin page (`#/pui/zwave`)

- **Connection** — broker URL, base topic, gateway name, username/password
  (password write-only), **Test** (connects, loads the node list and
  counts devices), **Remove**.
- **Add new devices** — an inclusion button with a countdown chip: opens
  the network for 60 s (or a chosen duration), stops automatically;
  secure devices confirm their key in the gateway frontend.
- **Devices** — a grid of cards (filter box + "show offline" toggle): a
  real on/off switch for every switchable device (incl. per-outlet
  switches on multi-gang devices), a brightness slider on dimmers, blind
  position + open/close, lock/unlock, ±1° thermostat controls, live
  sensor readouts (temperature, humidity, power, energy, illuminance,
  pressure, battery, …) as card lines, a per-device property details
  view and a global refresh; auto-refresh every 15 s. Clicking a card
  name renames the device inline (✓ saves the local alias, ✕/Esc
  cancels; empty resets to the gateway's own name) — the alias is what
  the voice assistant and the search match on. The card's chart icon
  opens the **history chart** (below).
- **Scenes** — every scene stored in the gateway with a run button.

## History and charts

Every **5 minutes** the plugin samples the fresh numeric properties of
every device into the central db — one plugin store row per device and
day, pruned after **370 days** (a year of charts). Each card's chart
icon opens a modal for that device: any numeric property as the series,
predefined periods (7 d / 30 d / 3 / 6 / 12 months) or a custom range,
auto or fixed bucketing. For `power` the chart integrates the buckets
into energy (`kWh` period total, dashed cumulative line); for meters
(`energy`, already in kWh) it sums the deltas over meter resets; for
plain sensors it shows the averaged series with min/avg/max.

History route: `GET /device/:id/history?from=&to=&bucket=&code=`.

## The `zwave` tool

`POST /api/v1/tools/zwave` (roles `user+`; guests cannot use the tool —
as in holai's other device scopes, kid tokens need the admin's scope
grant):

| action | args | what |
|---|---|---|
| `devices` | optional `query` | list of devices with type, online state and latest status (filtered by name when `query` given) |
| `value` | `device`, optional `reading` (`temperature`/`humidity`/`illuminance`/`pressure`/`voltage`/`current`/`power`/`energy`/`battery`), `dpCode` | read the sensor values of one device and answer in plain words — "what is the temperature in the kitchen?" style questions; readings are spoken in real units (°C/%, lx, hPa, V/A/W/kWh — Z-Wave reports real units, no scaling). Values are classified by their unit first (a meter's watt register is `power`, its kWh register is `energy`) |
| `control` | `device`, `command`, optional `value`, `outlet` | switch a device by (fuzzy-matched) name: `on`, `off`, `toggle`, `brightness` (0–100), `color` (`"h,s,v"`), `position` (0–100, covers), `speed` (`low`/`medium`/`high` or a percent), `temp` (°C, thermostat), `mode` (by state label: heat/cool/auto/off …), `lock`/`unlock`, `open`/`close` |
| `status` | `device` | full device detail incl. the raw valueId list (`dpCodes` with property, command class, endpoint, unit, read/write) |
| `scenes` | — | the scenes stored in the gateway |
| `trigger` | `sceneId` | recall a scene (by id or name) |
| `permit` | optional `value` (seconds, default 60) | start inclusion for new devices (admin-only) |
| `dp` | `device`, `dpCode`, `dpValue`, optional `outlet` | raw property write `{"<dpCode>": <dpValue>}` for unmapped devices (admin-only) |

The agent's typical flow: `devices {query:"bedroom"}` → `control
{device:"bedroom light", command:"off"}`. Ambiguous names return the
closest device names in the error so the voice follow-up question works.
For sensor questions the flow is simply `value {device:"kitchen"}` —
the reply text is what the assistant speaks.

## Routes (plugin page backend)

| Method/Path | Role | What |
|---|---|---|
| `GET /api/v1/plugins/zwave/config` | admin | masked config + connection state + gateway version |
| `PUT /api/v1/plugins/zwave/config` | admin | save `{url, base, name, username, password}` — empty `password` keeps the stored one; reconnects |
| `DELETE /api/v1/plugins/zwave/config` | admin | remove stored config |
| `GET /api/v1/plugins/zwave/test` | admin | connect probe: node count + gateway client name + version |
| `GET /api/v1/plugins/zwave/devices` | user | device list with latest status |
| `GET /api/v1/plugins/zwave/device/:id` | user | detail incl. the raw valueId list |
| `GET /api/v1/plugins/zwave/device/:id/history` | user | chart series |
| `POST /api/v1/plugins/zwave/control` | user | mapped control `{device, command, value?, outlet?}` |
| `PUT /api/v1/plugins/zwave/device/:id/name` | user | store/remove the local alias |
| `POST /api/v1/plugins/zwave/refresh` | user | reconnect the MQTT client and refetch the node list |
| `POST /api/v1/plugins/zwave/permit` | admin | `{seconds?}` start the inclusion window |
| `GET /api/v1/plugins/zwave/scenes` | user | the gateway's scenes |
| `POST /api/v1/plugins/zwave/trigger` | user | `{sceneId}` recall a scene (publishes `zwave.scene`) |
| `POST /api/v1/plugins/zwave/device/:id/commands` | admin | raw write `{property, value, endpoint?}` |

## Testing

`server/tests/zwave.js` runs fully offline against a **fake MQTT
client** that plays the gateway (answers every `api/<name>/set` call):
`node tests/zwave.js`. It verifies the topic routing in both gateway
topic modes (named/valueId, with and without location, property-keyed
meter values, node status/nodeinfo, echo filtering), the command mapping
for dimmers/switches/outlets/covers/fans/thermostats/locks (incl.
HSV→RGB conversion and value-range clamping), fuzzy name matching with
closest-match hints, the sensor `value` phrasing (multilingual word
lists, unit-based classification, en/ru), scene recall through the
gateway API, inclusion (admin-only, clamped window), config routes
(masked password, write-only), the history sampling + aggregation +
chart route, and role gating on the tool.

## Troubleshooting

- **`MQTT broker unreachable`** — wrong URL, or mosquitto is not
  started: `docker compose up -d mosquitto`. Inside the compose network
  the broker is reachable as `mosquitto:1883` — not `localhost`.
- **`the gateway did not answer the getNodes API call`** — the MQTT
  gateway is not enabled in Z-Wave JS UI (Settings → MQTT) or its topic
  prefix differs from the plugin's base topic. The Test button then
  says exactly which side to fix.
- **Test OK but no devices** — the controller has no included nodes yet,
  or the node list is stale: press **Refresh** (reconnects and re-runs
  `getNodes`).
- **A device answers "command not available"** — its valueIds do not
  carry a writeable match (e.g. a pure sensor): the `dp` action writes
  any raw property the gateway accepts.
- **A device is offline right after inclusion** — battery devices sleep;
  status reporting follows the gateway's node status. Without any
  status topic the plugin counts devices as online.
- **Inclusion does not find the device** — the window is short: press
  the pairing button while the countdown chip is visible; secure (S2)
  devices confirm their key in the gateway frontend.
- **Scenes empty** — no scenes are stored in the gateway yet (create
  them in its frontend).
- **New devices do not appear** — the node list comes from `getNodes`:
  press **Refresh** or wait for the next warmup tick.

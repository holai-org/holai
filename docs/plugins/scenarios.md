# scenarios — home automations from device conditions

A pre-built plugin that turns the home into a set of **automations**:
a scenario watches INPUT data (device states from the device plugins,
the wall clock, or any event on the home **event bus**) and, when its
conditions hold, runs an action CASCADE (switch devices, wait between
steps, push a message, call any other tool, publish an event back to
the bus). Scenarios are created and run **by voice** and edited in the
**dashboard** — the plugin page under `#/pui/scenarios`.

Think of the classic two halves of every smart-home app, brought
together: a device registry (what exists, what it reports) and an
automation engine (WHEN something → DO something). holai already has
the devices — this plugin adds the WHEN→DO layer on top of them.

## Scenario model

```json
{
  "name": "Person at the front door",
  "enabled": true,
  "trigger": { "type": "event", "event": "cameras.detect",
               "matches": [ { "path": "camera", "op": "==", "value": "Front door" },
                            { "path": "labels", "op": "==", "value": "person" } ] },
  "conditions": [ { "device": "phone dad", "attribute": "presence", "op": "==", "value": true } ],
  "actions": [
    { "type": "device", "provider": "tuya", "device": "porch light", "command": "on" },
    { "type": "notify", "text": "Person at the front door." }
  ],
  "cooldownSeconds": 120
}
```

| part | what |
|---|---|
| `trigger` | WHAT starts the scenario — exactly one of: **condition** (a device reading crosses a threshold: `{device, provider, attribute, op, value, forSeconds?}`), **event** (an event on the home bus: `{event: "cameras.detect", matches?: [{path, op, value}]}`), **schedule** (`{kind:"daily", time:"22:00", weekdays:[1..7]?}` or `{kind:"interval", minutes:30}`), **manual** (voice phrase or the dashboard's Run button) |
| `conditions` | optional guards that must ALL hold when the trigger wants to fire: device comparisons (same shape as a condition trigger) and/or a time window (`{window:{start,end}}`, overnight windows wrap midnight) |
| `actions` | the ordered cascade: `{type:"device", …}` (control a device), `{type:"wait", seconds}` (pause between steps, ≤ 300 s), `{type:"notify", text}` (push to the phones), `{type:"tool", plugin, args}` (call any other holai tool — media, orbit reminders, …), `{type:"event", event, payload?}` (publish an event back to the bus — the next event-triggered scenario picks it up), `{type:"scenario", name}` (run an existing scenario — chains cap at depth 3 and a scenario cannot run itself, so an accidental A→B→A loop terminates) |
| `phrases` | extra spoken aliases for the run-by-voice matching ("I go out", "goodnight" …) |
| `cooldownSeconds` | minimum seconds between two fires of the same scenario (default 300) — a flapping sensor must not machine-gun the cascade |

## How the engine works

- A **timer tick** (default every 20 s, `checkSeconds` in the plugin
  settings) evaluates the enabled scenarios in the core process — the
  same timezone-aware in-process scheduler pattern the orbit plugin
  uses. No sidecar, no external scheduler.
- Device readings come from the **device plugins**: each tick the
  engine refreshes a snapshot through every configured **provider**
  (default: AUTO — every installed plugin with a `devices`/`players`
  tool action is asked, so tuya, zigbee, zwave, matter and mqtt are all
  in without any setup; save an explicit provider list in the settings
  to narrow it) by calling its tool `devices` action (the snapshot
  is cached for a minute, so a quiet home costs one provider call).
- **Condition triggers fire on the TRANSITION**: the reading must leave
  the threshold zone and enter it again before the scenario can fire
  once more (plus the cooldown). `forSeconds` requires the condition to
  hold that long continuously (e.g. "above 30° for 2 minutes") — a
  sensor blip does not trip the cascade.
- **Schedules** fire once per matching minute (daily, with an optional
  weekday mask) or every N minutes (interval).
- **Event triggers** need no tick at all: the engine subscribes to the
  home event bus (`ctx.on`) and reacts the moment a matching event is
  published — a camera detection becomes a switched light within
  milliseconds. The same guards (device conditions, time windows) and
  the cooldown apply as for any other trigger.
- Actions run **in order**; a failed step is logged, the cascade
  continues (one offline device must not block the rest); every fire is
  recorded on the scenario (`lastFiredAt`, `firedCount`, `lastError`)
  and pushed as a `scenarios.fired` event to the phones.

## Providers — where devices come from

The engine speaks ONE convention to every device plugin: the tool must
accept `devices` (→ `data.devices`: rows with `id`, `name`, `status`
DP map, `online`) and `control` (`{device, command, value, outlet}` —
fuzzy-matched names). `tuya` implements it today; a future device
integration only needs the same two actions, then its tool name goes
into the provider list on the plugin page (Settings panel) and all of
its devices immediately become scenario material.

The `devices` tool action shows the live registry — every provider's
devices with their attributes — which is also how the assistant learns
what can be wired into a scenario.

Device references survive renames: a scenario binds its devices by id
(the name is kept for display), so renaming a device in its provider
never blocks editing or firing — the editor shows the current names and
the save canonicalizes the stored ones.

## Events — the home bus

Every plugin publishes to one internal event bus (`ctx.publish`), and
the scenarios engine sits on the receiving end (`ctx.on`). A trigger of
type `event` fires the moment a matching event flows by — no polling,
no tick wait. The event payload is a plain object whose fields the
trigger can inspect and the cascade can reuse.

Events available today (each plugin invents its own `<plugin>.<event>`
names; `notify` is the generic phone-push event all plugins speak):

| event | published by | payload highlights |
|---|---|---|
| `notify` | cameras, backup, orbit, scenarios, … | `message`, `title`, `body`, `kind`, `source` |
| `cameras.detect` | cameras | `camera`, `camId`, `objects[]` (`label`, `score`), `labels`, `clip`, `snapshot` |
| `cameras.status` | cameras | `camera`, `camId`, `online` |
| `scenarios.fired` | scenarios | `name`, `reason`, `ok`, `results[]` |
| `orbit.location`, `orbit.alarm` | orbit | `place` / `alarm` |
| `ollama.pull` | ollama | `model`, `pct` / `status` |
| `tool.call` | core | `plugin`, `username`, `success`, `durationMs` |

The `events` tool action (and the editor's trigger picker) lists the
most recent event types the engine has actually seen — bind a trigger
to what really flows, not to a guess. The editor's **Event type** field
also autocompletes WITHOUT any traffic: plugins declare the events they
publish in their manifest (`"events"`, see
[plugins-api.md](../plugins-api.md) "manifest.json"), and the editor
merges those declarations, the two core events (`notify`, `tool.call`)
and the recent ring into one list — `cameras.detect` is offered on a
fresh boot, before a single detection has happened.

- **Trigger matches** — optional `matches: [{path, op, value}]` on
  payload paths (dot paths, e.g. `camera`, `objects.0.label`): all must
  hold, ops are the familiar `> < >= <= == !=`. A missing path never
  matches.
  The editor autocompletes the **path** per selected event type — from
  the plugin's declared `fields` plus the dot paths its samples
  actually carried — so a typo cannot slip in; a wrong path just never
  matches. The **value** box autocompletes too: static `values` from the
  plugin's declaration (e.g. `true`/`false` for `cameras.status` online)
  and live names via `valuesFrom` — real scenario names for
  `scenarios.fired`/`name`, real camera names for `cameras.detect`/`camera`.
- **Payload templating** — `{{path}}` inside `notify.text`, string
  `tool` args and `event` payload values is replaced with the event
  value (`"Someone at {{camera}}"` → `"Someone at Front door"`; an
  unknown path stays visible as the literal token).
- **Publishing back** — the `event` action writes to the bus
  (`{type:"event", event:"my.event", payload:{…}}`), which is how a
  cascade fans out to other event-triggered scenarios.

### Loop protection

Chains through events could circle forever (A publishes `x`, B reacts
to `x` and publishes `y`, C reacts to `y` and publishes `x` …). Two
guards make that impossible:

1. **Save-time cycle check** — before a scenario with event wiring is
   saved, the engine walks the event graph of all saved scenarios
   (who triggers on which event, who publishes which). If the new
   wiring closes a cycle back to one of its own trigger events — or
   triggers and publishes the same event — the save is rejected with
   an explicit "event loop" error naming the chain.
2. **Runtime chain guard** — every cascade stamps the events it
   publishes (both `event` and `notify` actions) with its lineage
   (the scenario ids that produced it); a trigger whose scenario
   already appears in an incoming event's lineage is refused, and a
   lineage deeper than the hop budget is dropped — so no publish path
   (notify included) can close a loop, even with scenarios saved by an
   older core.

The same depth cap still bounds plain scenario→scenario chains
(max depth 3, no self-run).

### When to use the event action

A scenario that only PUBLISHES (no device step) is a **router**: one
trigger, one place to maintain, many consumers. "Freeze watch" watches
a sensor and publishes `home.freeze_warning` with the reading in the
payload (`{{value}}`, `{{device}}`, `{{attribute}}` — condition
triggers carry them too); the push, the heater and anything you add
LATER trigger on `home.freeze_warning` — re-pointing the sensor or
renaming it means editing ONE scenario, not five. Prefer the
`scenario` action for a simple linear A→B handoff (it reports failures
on the scenario card); use the `event` action when several automations
must react to the same detection, or when the consumer set may grow.
Loops stay impossible: the save-time cycle check and the runtime
lineage budget above refuse any wiring whose events flow back into
their own triggers.

## By voice

Typical phrases (the assistant composes the structured scenario; the
tool validates names against the registry and answers with the closest
existing devices when a name is off):

- "Make a scenario: if the hallway temperature is above 30 degrees for
  two minutes, switch off the heater outlet and tell me about it."
- "Every day at eleven in the evening turn off all the lights and close
  the curtains." (a schedule scenario; the assistant lists one device
  action per light)
- "When the front door camera sees a person and I'm at home, turn on
  the porch light." (an event scenario: trigger `cameras.detect` with
  matches, the presence check as a device guard)
- "Run the scenario I go out." — and the short form works too:
  "**I go out**" / "goodnight" run a scenario whose NAME or `phrases`
  match the spoken words (exact → prefix → word overlap). If nothing
  matches, the answer lists the available scenario names, so the
  follow-up "create it" flows naturally.
- "Which scenarios are there?", "Enable/Disable the scenario …",
  "Delete the scenario …".

A scenario fires from voice even when its trigger is a condition or a
schedule — the manual run simply executes the cascade now.

## Dashboard page (`#/pui/scenarios`)

- **Scenario cards** — name, trigger summary, guards, action list,
  enabled toggle, **Run now**, last-fired info (time, count, last
  error), edit and delete.
- **Editor** — name + voice aliases; trigger picker (manual /
  condition / event / daily / interval) with provider, device and
  attribute selects fed by the live registry (event triggers get an
  event-name field fed by the recent-bus list plus payload match rows);
  guard builder (extra conditions +
  time window); action builder (device step, wait, notify, generic
  tool call, event publish) with drag-free add/remove ordering;
  cooldown. The editor
  is registry-constrained: device lists show online devices only (an
  "include offline devices" checkbox lifts it everywhere), attributes
  offer exactly the codes the selected device reports, the comparison
  ops and the value field follow the attribute's type (booleans get
  `=`/`≠` and an on/off pick, numbers get the full range and a numeric
  field), and device actions list only controllable devices — a sensor
  can be watched in a trigger or guard, but cannot be switched. The
  modal opens with a short guide explaining manual creation, "hold
  for", cooldown and the seconds convention.
- **Debug (dry run)** — the Debug button (on the cards and in the
  editor) evaluates the scenario against the live registry: whether the
  trigger condition holds right now (with the device's current reading),
  which guards hold, and what each action would do — nothing is
  executed, nothing recorded. The editor has a "dry run" checkbox (on
  by default); untick it to start the cascade for real (in the
  background). The editor debug works on the UNSAVED state, so you can
  test before saving.
- **Settings (admin)** — provider tool list (comma-separated) and the
  check interval.

## The `scenarios` tool

`POST /api/v1/tools/scenarios` (roles `user+`):

| action | args | what |
|---|---|---|
| `list` | — | the scenarios with their trigger/action summaries and last-fired state |
| `devices` | — | the live device registry (per provider: devices + attribute codes/values) |
| `events` | — | the most recent event types seen on the bus (type, time, source, sample payload) — what event triggers can bind to |
| `create` | `name`, `trigger`, `actions`, optional `phrases`, `conditions`, `cooldownSeconds`, `enabled` | create a scenario (validated: unknown device/attribute names return the closest existing ones; event wiring is cycle-checked) |
| `run` | `name` or `query` | run a scenario now (fuzzy-matched over names + phrases) |
| `enable` / `disable` | `name` | toggle a scenario |
| `delete` | `name` | remove a scenario |

## Routes (plugin page backend)

| Method/Path | Role | What |
|---|---|---|
| `GET /api/v1/plugins/scenarios/scenarios` | user | full scenario list |
| `POST /api/v1/plugins/scenarios/scenarios` | admin | create/update (body carries `id` for updates) |
| `DELETE /api/v1/plugins/scenarios/scenarios?id=` | admin | delete |
| `POST /api/v1/plugins/scenarios/run` | user | `{id}` — run now |
| `POST /api/v1/plugins/scenarios/toggle` | admin | `{id, enabled}` |
| `GET /api/v1/plugins/scenarios/registry` | user | device snapshot per provider |
| `GET /api/v1/plugins/scenarios/events` | user | recent event types seen on the bus (the trigger picker's source) |
| `GET /api/v1/plugins/scenarios/settings` | user | providers + check interval |
| `PUT /api/v1/plugins/scenarios/settings` | admin | `{providers: [tool names], checkSeconds}` |

## Storage and limits

Everything lives in `ctx.sqlStore('scenarios')` (the central db — it
travels in the backup zip with the rest of the home state); the engine
keeps only in-memory runtime state (armed-since markers, running
flags), so a restart re-arms condition triggers from scratch — the
cooldown bookkeeping (`lastFiredAt`, `lastFiredDay`) is persisted and
survives. Manual `notify` actions and the fired-event pushes reuse the
core event bus (`notify` type) — phones receive them like any other
home event.

## Testing

`server/tests/scenarios.js` runs fully offline against a fake provider
tool (`node tests/scenarios.js`): creation validation, transition +
for-duration + cooldown semantics, guards and time windows, ordered
action cascades with waits, fuzzy run matching over names and phrases,
daily/interval schedules, event triggers (dispatch, payload matches,
templating), the `event` action with publish, save-time event-loop
rejection and the runtime chain guard, enable/disable/delete and store
persistence across engine restarts.

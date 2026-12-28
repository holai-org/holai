const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exec } = require('child_process');

/** per-config device secret keys (secrets.yaml at compile time). */
const SECRET_KEYS = ['wifi_ssid', 'wifi_password', 'holai_core_url', 'ingest_token', 'api_key'];

/**
 * ESPHome device provisioning plugin.
 *
 * - `presets/` — shipped, read-only YAML configurations (code + description).
 *   The device presets PUSH their readings to holai over HTTP (the ingest
 *   route below) — holai reads the devices, no third-party server involved.
 * - Custom copies live in the plugin data dir (survives plugin updates).
 * - Editing a preset in the UI always creates a new custom copy; customs are
 *   edited in place and can be deleted.
 * - Installs: ESPHome Web link, or a direct browser flash via ESP Web Tools
 *   when the `ESPHOME_CMD` env variable points to an esphome CLI.
 *
 * The plugin has no dangerous privileges of its own: it only reads/writes its
 * own data dir and (optionally) runs the user-configured esphome CLI.
 */
class EsphomePlugin {
  constructor() {
    this.meta = {
      'holai-voice-satellite-esp32-s3': {
        name: 'Voice satellite (ESP32-S3)',
        chip: 'esp32-s3-devkitc-1',
        family: 'ESP32-S3',
        description: 'Standalone smart speaker with the INMP441 microphone and MAX98357A amplifier: wake word + voice assistant streaming. See the wiring notes in the YAML header.',
      },
      'holai-light-relay-esp32': {
        name: 'Relay light (ESP32)',
        chip: 'esp32dev',
        family: 'ESP32',
        description: 'Single relay/contactor on GPIO5 — a binary light whose on/off state is pushed to holai over HTTP every 60 s.',
      },
      'holai-climate-sensor-dht22-esp32': {
        name: 'Climate sensor (ESP32 + DHT22)',
        chip: 'esp32dev',
        family: 'ESP32',
        description: 'AM2302/DHT22 temperature + humidity node — pushes readings to holai over HTTP every 60 s (ask the assistant about temperature/humidity).',
      },
      'holai-climate-sensor-dht22-esp32-c3': {
        name: 'Climate sensor (ESP32-C3 + DHT22)',
        chip: 'esp32-c3-devkitm-1',
        family: 'ESP32-C3',
        description: 'AM2302/DHT22 temperature + humidity node for the ESP32-C3 — pushes readings to holai over HTTP every 60 s.',
      },
    };
  }

  routes(ctx) {
    // custom configs live in the CENTRAL SQLite holai.db (row
    // `plugin-esphome-configs`) — the db is the only persistent state layer;
    // pre-registry builds kept configs.json in the data dir: first read
    // imports the file (when the store is empty) and removes it, so a
    // restore of an old format-1 backup re-imports its payload too
    const sql = ctx.sqlStore('configs');
    const importLegacy = () => {
      try {
        const legacy = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'configs.json'), 'utf8'));
        if (legacy && typeof legacy === 'object' && Object.keys(legacy).length) {
          sql.set('configs', legacy);
          fs.rmSync(path.join(ctx.dataDir, 'configs.json'), { force: true });
        }
      } catch { /* no legacy file — fine */ }
    };
    this.store = {
      read: () => {
        if (sql.get('configs') === undefined) importLegacy();
        return sql.get('configs') || { customs: [] };
      },
      write: (data) => sql.set('configs', data),
    };
    /** Fills placeholders shared by all configs; returns the YAML text. */
    const loadYaml = (id, family = null) => {
      const preset = this.meta[id];
      return fs.readFileSync(path.join(__dirname, 'presets', `${id}.yaml`), 'utf8');
    };
    this.ctxRef = ctx;

    // ---- device telemetry (HTTP push from the flashed devices) ----
    // devices POST their readings with the INGEST TOKEN shown on the page;
    // the route is public (a device cannot log in) — its protection is the
    // token itself. State lives in the central db (row plugin-esphome-telemetry).
    const tele = ctx.sqlStore('telemetry');
    const teleStore = {
      read: () => tele.get('data') || { token: null, devices: {} },
      write: (d) => tele.set('data', d),
    };
    this.teleRead = () => teleStore.read();

    // ---- per-config device secrets (Wi-Fi + ingest) ----
    // the builder resolves !secret from a secrets.yaml; holai keeps the
    // values in the db (row plugin-esphome-secrets) and hands them to the
    // builder at compile time (buildRemote) / writes them into the build dir
    // (buildLocal) — nothing is published back to the browser pages
    const secStore = ctx.sqlStore('secrets');
    this.secretsFor = (id) => secStore.get(`s-${id}`) || null;

    return [
      { method: 'GET', path: '/status', role: 'user', handler: (req, res) => {
        const env = this.envOf(ctx);
        res.json({
          remoteBuilder: env.ESPHOME_URL ? String(env.ESPHOME_URL) : null,
          cliAvailable: Boolean(env.ESPHOME_CMD),
          cli: env.ESPHOME_CMD ? String(env.ESPHOME_CMD) : null,
          canFlash: Boolean(env.ESPHOME_URL || env.ESPHOME_CMD),
        });
      } },
      // ingest: a flashed device pushes {device, ...readings}; token from the
      // header (preferred) or ?token= — hash-compared, constant-time
      { method: 'POST', path: '/telemetry', public: true, handler: (req, res) => {        const given = req.get ? (req.get('x-ingest-token') || req.query.token) : (req.headers?.['x-ingest-token'] || req.query?.token);
        const st = teleStore.read();
        if (!st.token || !given || !timingSafeEq(given, st.token)) {
          return res.status(401).json({ error: 'invalid ingest token (the current one is shown on the ESPHome page)' });
        }
        const body = req.body || {};
        const device = String(body.device || '').trim();
        if (!device || device.length > 64) return res.status(400).json({ error: '"device" is required (max 64 chars)' });
        // readings = flat body minus the reserved keys; sane values only
        const readings = {};
        for (const [k, v] of Object.entries(body)) {
          if (k === 'device') continue;
          if (typeof v === 'number' && Number.isFinite(v)) readings[k] = Math.round(v * 1000) / 1000;
          else if (typeof v === 'boolean') readings[k] = v;
          else if (typeof v === 'string' && v.length <= 64) readings[k] = v;
        }
        if (!Object.keys(readings).length) return res.status(400).json({ error: 'no readings in the body' });
        const ts = new Date().toISOString();
        // cap the fleet: a new device evicts the one silent the longest
        if (!st.devices[device] && Object.keys(st.devices).length >= 32) {
          let oldest = null;
          for (const [name, d] of Object.entries(st.devices)) {
            if (!oldest || d.ts < st.devices[oldest].ts) oldest = name;
          }
          if (oldest) delete st.devices[oldest];
        }
        const dev = st.devices[device] || { history: [] };
        dev.readings = readings;
        dev.ts = ts;
        dev.history = [...(dev.history || []), { ts, ...readings }].slice(-48);
        st.devices[device] = dev;
        teleStore.write(st);
        // long history: numeric readings become per-day sample rows — the
        // charts (page modal + widget sparklines) aggregate them later
        const nums = {};
        for (const [k, v] of Object.entries(readings)) if (typeof v === 'number') nums[k] = v;
        if (Object.keys(nums).length) {
          const t = new Date(ts).getTime();
          const key = histKey(device, new Date(t).toISOString().slice(0, 10));
          const store = ctx.sqlStore(key);
          const rows = store.get('data') || [];
          rows.push([t, nums]);
          rows.sort((a, b) => a[0] - b[0]);
          store.set('data', rows);
          const known = new Set(ctx.sqlStore('hist-index').get('keys') || []);
          if (!known.has(key)) {
            known.add(key);
            ctx.sqlStore('hist-index').set('keys', [...known]);
          }
        }
        res.json({ ok: true });
      } },
      // latest readings for the page + the agent tool ('readings' action);
      // devices silent for a week prune themselves — no manual clearing
      { method: 'GET', path: '/telemetry', role: 'user', handler: (req, res) => {
        const st = teleStore.read();
        if (pruneDevices(st)) teleStore.write(st);
        res.json({ devices: st.devices || {} });
      } },
      // long-term history for the charts (page modal + widget sparklines) —
      // same response shape as the tuya plugin's history route
      { method: 'GET', path: '/telemetry/:device/history', role: 'user', handler: (req, res) => {
        const device = String(req.params.device || '');
        const now = Date.now();
        const to = Number(req.query.to) || now;
        const from = Number(req.query.from) || to - 7 * 24 * 3600 * 1000;
        const span = to - from;
        const auto = span <= 2 * 86400000 ? 900000 : span <= 8 * 86400000 ? 1800000 : span <= 45 * 86400000 ? 3600000 : span <= 180 * 86400000 ? 6 * 3600000 : 86400000;
        const bucketMs = [300000, 900000, 1800000, 3600000, 6 * 3600000, 86400000, 30 * 86400000].includes(Number(req.query.bucket)) ? Number(req.query.bucket) : auto;
        histPrune(ctx);
        const samples = histSamples(ctx, device, from, to);
        const codes = new Set();
        for (const s of samples) for (const c of Object.keys(s[1])) codes.add(c);
        const code = req.query.code && codes.has(req.query.code) ? req.query.code : [...codes][0];
        if (!code || !codes.has(code)) return res.json({ empty: true, codes: [...codes], bucketMs, samples: samples.length });
        res.json({ code, kind: 'sensor', bucketMs, from, to, sampleCount: samples.length, codes: [...codes], ...histAggregate(samples, code, bucketMs, from) });
      } },
      { method: 'GET', path: '/telemetry/token', role: 'admin', handler: (req, res) => {
        const st = teleStore.read();
        if (!st.token) { st.token = crypto.randomBytes(24).toString('hex'); teleStore.write(st); }
        res.json({ token: st.token });
      } },
      { method: 'POST', path: '/telemetry/token', role: 'admin', handler: (req, res) => {
        const st = teleStore.read();
        st.token = crypto.randomBytes(24).toString('hex');
        teleStore.write(st);
        res.json({ ok: true, token: st.token });
      } },
      { method: 'DELETE', path: '/telemetry', role: 'admin', handler: (req, res) => {
        const st = teleStore.read();
        st.devices = {};
        teleStore.write(st);
        res.json({ ok: true });
      } },
      // per-device aliases for the assistant — any language ("котельная",
      // "boiler"), edited in the Devices panel; a push never drops them
      { method: 'PUT', path: '/telemetry/:device/aliases', role: 'admin', handler: (req, res) => {
        const st = teleStore.read();
        const dev = st.devices?.[req.params.device];
        if (!dev) return res.status(404).json({ error: `device "${req.params.device}" has not reported yet — aliases attach to reporting devices` });
        const raw = Array.isArray(req.body?.aliases) ? req.body.aliases.join(',') : String(req.body?.aliases || '');
        dev.aliases = raw.split(',').map((a) => a.trim()).filter(Boolean).slice(0, 6).map((a) => a.slice(0, 40));
        teleStore.write(st);
        res.json({ ok: true, device: req.params.device, aliases: dev.aliases });
      } },
      { method: 'GET', path: '/configs', role: 'user', handler: (req, res) => {
        const store = this.store.read();
        res.json({
          presets: Object.keys(this.meta).map((id) => ({ id, ...this.meta[id] })),
          custom: store.customs.map((c) => ({ id: c.id, name: c.name, chip: c.chip, description: c.description, updatedAt: c.updatedAt, basedOn: c.basedOn || null })),
        });
      } },
      { method: 'GET', path: '/configs/:id', role: 'user', handler: (req, res) => {
        const c = this.findConfig(req.params.id, loadYaml);
        if (!c) return res.status(404).json({ error: `config "${req.params.id}" not found` });
        res.json(c);
      } },
      // per-config device secrets (Wi-Fi + ingest) — handed to the builder at
      // compile time; the browser page can read/write them (admin only)
      { method: 'GET', path: '/configs/:id/secrets', role: 'admin', handler: (req, res) => {
        const c = this.findConfig(req.params.id, loadYaml);
        if (!c) return res.status(404).json({ error: `config "${req.params.id}" not found` });
        res.json(this.secretsFor(req.params.id) || {});
      } },
      { method: 'PUT', path: '/configs/:id/secrets', role: 'admin', handler: (req, res) => {
        const c = this.findConfig(req.params.id, loadYaml);
        if (!c) return res.status(404).json({ error: `config "${req.params.id}" not found` });
        const cur = { ...(this.secretsFor(req.params.id) || {}) };
        for (const k of SECRET_KEYS) {
          if (req.body?.[k] !== undefined) cur[k] = String(req.body[k] || '').trim();
        }
        // deep sleep (power saving) rides the same dialog and store — the
        // flag and duration are build settings, never esphome secrets
        if (req.body?.deep_sleep !== undefined) cur.deep_sleep = Boolean(req.body.deep_sleep);
        if (req.body?.deep_sleep_minutes !== undefined) {
          const n = Math.round(Number(req.body.deep_sleep_minutes));
          if (!Number.isFinite(n) || n < 1 || n > 240) return res.status(400).json({ error: 'deep_sleep_minutes must be 1..240' });
          cur.deep_sleep_minutes = n;
        }
        // the dialog no longer edits the ingest URL — the address is derived
        // automatically, best source first: an explicit body value (API), the
        // non-local address the dashboard is opened via, the installer-detected
        // HOLAI_LAN_URL env, the previously stored URL, localhost placeholder
        if (req.body?.holai_core_url === undefined) {
          const host = String(req.headers?.host || '');
          const env = this.envOf(ctx);
          if (host && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) {
            cur.holai_core_url = `http://${host}/api/v1/plugins/esphome/telemetry`;
          } else if (env.HOLAI_LAN_URL) {
            cur.holai_core_url = `${String(env.HOLAI_LAN_URL).replace(/\/+$/, '')}/api/v1/plugins/esphome/telemetry`;
          } else if (!cur.holai_core_url) {
            cur.holai_core_url = 'http://localhost:8080/api/v1/plugins/esphome/telemetry';
          }
        }
        secStore.set(`s-${req.params.id}`, cur);
        res.json({ ok: true, id: req.params.id });
      } },
      { method: 'GET', path: '/configs/:id/download', role: 'user', handler: (req, res) => {
        const c = this.findConfig(req.params.id, loadYaml);
        if (!c) return res.status(404).json({ error: `config "${req.params.id}" not found` });
        res.set('content-disposition', `attachment; filename="${c.id}.yaml"`);
        res.type('text/x-yaml').send(c.yaml);
      } },
      // create: a fresh scratch config OR a copy of another (preset/custom)
      { method: 'POST', path: '/configs', role: 'admin', handler: (req, res) => {
        const { name, description = '', yaml, basedOn = null } = req.body || {};
        if (!yaml || !String(yaml).trim()) return res.status(400).json({ error: '"yaml" is required' });
        if (!name || !/^[\w \-\/+().,]{1,64}$/.test(name)) return res.status(400).json({ error: '"name" required (letters, digits, space, _ - / + ( ) . , up to 64 chars)' });
        const store = this.store.read();
        const id = slug(name);
        if (store.customs.some((c) => c.id === id)) return res.status(409).json({ error: `custom config "${id}" already exists` });
        const entry = {
          id, name, description: String(description), yaml: String(yaml),
          chip: basedOn?.family || this.chipFromYaml(yaml) || 'ESP32',
          basedOn: basedOn?.id || null,
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        };
        store.customs.push(entry);
        this.store.write(store);
        res.status(201).json({ id, ...entry, yaml: undefined });
      } },
      { method: 'PUT', path: '/configs/:id', role: 'admin', handler: (req, res) => {
        const store = this.store.read();
        const c = store.customs.find((x) => x.id === req.params.id);
        if (!c) return res.status(404).json({ error: 'custom configs can be edited; presets are read-only (editing a preset creates a copy)' });
        const { name, description, yaml } = req.body || {};
        if (name) c.name = String(name);
        if (description !== undefined) c.description = String(description);
        if (yaml !== undefined) c.yaml = String(yaml);
        c.updatedAt = new Date().toISOString();
        this.store.write(store);
        res.json({ ok: true, id: c.id, name: c.name, updatedAt: c.updatedAt });
      } },
      { method: 'DELETE', path: '/configs/:id', role: 'admin', handler: (req, res) => {
        const store = this.store.read();
        const before = store.customs.length;
        store.customs = store.customs.filter((x) => x.id !== req.params.id);
        if (store.customs.length === before) return res.status(404).json({ error: `custom config "${req.params.id}" not found` });
        this.store.write(store);
        res.json({ ok: true, deleted: req.params.id });
      } },
      // ---- build & flash (direct ESP Web Tools path) ----
      { method: 'POST', path: '/build/:id', role: 'admin', handler: async (req, res) => {
        try {
          const info = await this.build(req.params.id, ctx);
          res.json({ ok: true, ...info });
        } catch (err) {
          res.status(err.status || 502).json({ error: err.message });
        }
      } },
      { method: 'GET', path: '/build/:id/manifest', role: 'user', handler: (req, res) => {
        const info = this.buildInfo(req.params.id);
        if (!info) return res.status(404).json({ error: 'not compiled yet — POST /build/:id first' });
        const base = `/api/v1/plugins/esphome/build/${req.params.id}/parts`;
        // the flash wizard fetches manifest + parts with plain fetch (no auth
        // header) — ride the token in the URL like the <img>/WS pattern does
        const tok = (req.headers.authorization || '').replace(/^Bearer /, '').trim() || req.query.token || '';
        const qs = tok ? `?token=${encodeURIComponent(tok)}` : '';
        res.json(this.manifestFor(info, base, qs));
      } },
      { method: 'GET', path: '/build/:id/parts/:file', role: 'user', handler: (req, res) => {
        const info = this.buildInfo(req.params.id);
        const file = path.basename(String(req.params.file));
        const full = path.join(info?.dir || '', file);
        if (!info || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
          return res.status(404).json({ error: 'build artifact not found' });
        }
        res.type('application/octet-stream').send(fs.readFileSync(full));
      } },
    ];
  }

  /* Runtime dashboard widgets: one readings card per device that has pushed
   * telemetry (the client home dashboard lists them in the "Add widget"
   * picker). Cheap by design — one db row read, no network; devices silent
   * for a week are skipped (GET /telemetry prunes them on read). */
  async widgets(ctx) {
    const st = ctx.sqlStore('telemetry').get('data') || { devices: {} };
    const now = Date.now();
    const cards = [];
    for (const [name, d] of Object.entries(st.devices || {})) {
      if (!d.readings || !Object.keys(d.readings).length) continue;
      if (now - new Date(d.ts).getTime() > TELE_PRUNE_MS) continue;
      cards.push({
        id: `device-${name}`,
        title: (d.aliases && d.aliases[0]) || name,
        entry: `widgets/device.html?dev=${encodeURIComponent(name)}`,
        size: [2, 2],
        min: [2, 1],
        max: [2, 2],
        settings: true,
      });
      if (cards.length >= 12) break;
    }
    return cards;
  }

  /* ---------- helpers ---------- */

  chipFromYaml(yaml) {
    if (/\bESP32-S3\b/.test(yaml)) return 'ESP32-S3';
    if (/\bESP32-C3\b/.test(yaml)) return 'ESP32-C3';
    if (/\bESP32-S2\b/.test(yaml)) return 'ESP32-S2';
    if (/esp8266/.test(yaml)) return 'ESP8266';
    if (/esp32/.test(yaml)) return 'ESP32';
    return null;
  }

  findConfig(id, loadYaml) {
    const preset = this.meta[id];
    if (preset) return { id, ...preset, yaml: loadYaml(id), custom: false };
    const c = this.store.read().customs.find((x) => x.id === id);
    if (c) return { ...c, custom: true };
    return null;
  }

  buildInfo(id) {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.ctxRef.dataDir, `build-${id}.json`), 'utf8'));
    } catch {
      return null;
    }
  }

  /** ESP Web Tools flash manifest (https://esphome.github.io/esp-web-tools).
   *  `qs` rides the auth token on every part path — the flash wizard is a
   *  third-party component and cannot attach our bearer header. */
  manifestFor(info, base, qs = '') {
    const dirFiles = fs.readdirSync(info.dir);
    const family = info.family || 'ESP32';
    // modern esphome ships a MERGED factory image — flash it whole at 0
    if (dirFiles.includes('firmware.factory.bin')) {
      return { name: `holai ${info.device || info.config}`, version: new Date().toISOString().slice(0, 10), builds: [{ chipFamily: family, parts: [{ path: `${base}/firmware.factory.bin${qs}`, offset: 0 }] }] };
    }
    // flash offsets follow the esp-web-tools example manifest / espressif layout
    const parts = [];
    for (const f of dirFiles) {
      let offset = null;
      if (f === 'firmware.bin') offset = family === 'ESP8266' ? 0 : 65536;
      else if (f.startsWith('bootloader') && f.includes('dout') && family === 'ESP32-C3') offset = 0;
      else if (f.startsWith('bootloader')) offset = 4096;
      else if (f === 'partitions.bin') offset = 32768;
      else if (f === 'boot_app0.bin' || f === 'otadata.bin') offset = 57344;
      if (offset !== null) parts.push({ path: `${base}/${f}${qs}`, offset });
    }
    if (!parts.some((p) => p.path.endsWith('firmware.bin'))) {
      throw Object.assign(new Error('no firmware.bin in build output'), { status: 502 });
    }
    // the wizard title prefers the ESPHome device name (from the YAML) — the
    // config id is bookkeeping, the device name is what the user flashed
    return { name: `holai ${info.device || info.config}`, version: new Date().toISOString().slice(0, 10), builds: [{ chipFamily: family, parts }] };
  }

  /* ---------- build & flash ---------- */

  /** Dashboard env store first; fall back to process env (compose wiring). */
  envOf(ctx) {
    return { ESPHOME_URL: process.env.ESPHOME_URL, ESPHOME_CMD: process.env.ESPHOME_CMD, HOLAI_LAN_URL: process.env.HOLAI_LAN_URL, ...ctx.env };
  }

  /* ---------- deep sleep (battery power saving) ---------- */

  /** YAML as handed to the compiler: the stored config stays the user's;
   *  the per-config deep-sleep setting rewrites it at compile time. */
  yamlForBuild(id, baseYaml) {
    const sec = this.secretsFor ? this.secretsFor(id) : null;
    return sec?.deep_sleep ? this.applyDeepSleep(baseYaml, sec.deep_sleep_minutes) : baseYaml;
  }

  /** Rewrite a config for deep-sleep operation. A sleeping ESP32 draws micro-
   *  amps instead of ~80 mA — a battery node lives weeks instead of hours.
   *  The cycle: boot → sensors read within the 30 s wake window → push once
   *  → sleep N minutes (the wake is a reboot, so `interval:` timers restart
   *  every cycle). The patch:
   *    1. caps sensor update_interval at 15 s (slower sensors would never be
   *       ready inside the window — the first reading would never arrive),
   *    2. turns the 60 s push interval into the wake window and ends it with
   *       deep_sleep.enter — always, so a Wi-Fi outage sleeps instead of
   *       draining the battery; the next cycle retries,
   *    3. appends the deep_sleep block with the chosen duration. */
  applyDeepSleep(yaml, minutes = 5) {
    if (/^api:/m.test(yaml)) {
      throw Object.assign(new Error(
        'this config streams live audio (api: — the voice satellite); deep sleep would cut the stream — leave power saving off'
      ), { status: 400 });
    }
    if (!/^sensor:/m.test(yaml)) {
      throw Object.assign(new Error(
        'deep sleep is for battery sensor nodes — a switched device (relay light) must stay awake to react'
      ), { status: 400 });
    }
    const m = Math.max(1, Math.min(240, Math.round(Number(minutes) || 5)));
    const lines = String(yaml).replace(/\r\n/g, '\n').split('\n');

    // strip a previous patch (the setting is re-applied on every compile)
    for (;;) {
      const i = lines.findIndex((l) => l.trim() === 'deep_sleep:');
      if (i === -1) break;
      let j = i + 1;
      while (j < lines.length && (lines[j] === '' || /^ /.test(lines[j]))) j++;
      let start = i;
      if (start > 0 && /^# holai deep sleep/.test(lines[start - 1])) {
        start--;
        if (start > 0 && lines[start - 1] === '') start--;
      }
      lines.splice(start, j - start);
    }

    // 1. sensors slower than the wake window would never report in time
    const capped = lines.map((l) => {
      const mm = l.match(/^(\s*update_interval: )(\d+)(ms|min|[smh])\s*$/);
      if (mm && Number(mm[2]) * { ms: 0.001, s: 1, m: 60, min: 60, h: 3600 }[mm[3]] >= 30) return `${mm[1]}15s`;
      return l;
    });

    // 2. the periodic push becomes the wake window
    let patched = false;
    for (let k = 0; k < capped.length; k++) {
      const mi = capped[k].match(/^(\s*)- interval: (\d+)(ms|min|[smh])\s*$/);
      if (!mi) continue;
      // one past the last line of the interval item: everything after the
      // `- interval:` line that is blank or indented (blank lines inside a
      // block-scalar lambda continue the block, so skip them too)
      const blockEnd = () => {
        let e = k + 1;
        while (e < capped.length && (capped[e] === '' || /^[ \t]/.test(capped[e]))) e++;
        return e;
      };
      const block = capped.slice(k, blockEnd()).join('\n');
      if (!block.includes('http_request.post')) continue;
      patched = true;
      capped[k] = `${mi[1]}- interval: 30s`;
      if (!block.includes('deep_sleep.enter')) {
        const ind = ' '.repeat(mi[1].length + 4); // the then:-children indent
        // the wake steps must run BEFORE the push: deep-sleep boots race the
        // DHCP lease — a push at a fixed tick without the radio would fail
        // every cycle and the device would sleep forever, silent
        const thenRel = block.split('\n').findIndex((l) => /^\s*then:\s*$/.test(l));
        if (thenRel === -1) throw Object.assign(new Error(
          'the periodic push block has no then: list — deep sleep needs the push under interval:/then:'
        ), { status: 400 });
        capped.splice(k + thenRel + 1, 0,
          `${ind}# wake window: wait for the radio before pushing. The AP may reject`,
          `${ind}# the first quick re-auths ('Auth Expired') — give the wifi retry`,
          `${ind}# ladder (2 connects + adapter restart + rescan) time to get through`,
          `${ind}- wait_until:`,
          `${ind}    condition:`,
          `${ind}      wifi.connected:`,
          `${ind}    timeout: 120s`);
        // the flush + sleep go to the block END — recomputed AFTER the wait
        // insert. Fixed offsets broke here once: a str_sprintf lambda whose
        // last line ends the config got the splice INSIDE the lambda, and the
        // remaining args line folded into the deep_sleep.enter id (spaces in
        // an id → esphome refuses to compile).
        let at = blockEnd();
        if (at === capped.length) while (at > k + 1 && capped[at - 1] === '') at--; // don't strand the flush behind trailing file blanks
        capped.splice(at, 0,
          `${ind}# let the HTTP push flush before the radio goes off`,
          `${ind}- delay: 2s`,
          `${ind}# drop the association cleanly — a silent power-off leaves a stale`,
          `${ind}# client entry at the AP, and the next wake's auth gets rejected`,
          `${ind}# ('Auth Expired') until the AP ages the entry out`,
          `${ind}- wifi.disable:`,
          `${ind}- deep_sleep.enter: deep_sleep_ctrl`);
      }
      break;
    }
    if (!patched) {
      throw Object.assign(new Error(
        'no periodic push block (interval: with http_request.post) found — deep sleep needs one to report between sleeps'
      ), { status: 400 });
    }

    // wifi hardening for the wake cycle. The ESP32 default LIGHT power-save
    // naps the radio between activities and makes the post-sleep re-auth flaky
    // ('frequent disconnections from the router' per the wifi docs); and a
    // full scan+probe dance on every wake asks the AP for something it may
    // refuse ('Probe Request Unsuccessful'). fast_connect skips the scan (a
    // failed fast connect still falls back to one); its connection details
    // live in RTC memory, which survives deep sleep, instead of wearing flash.
    const wAt = capped.findIndex((l) => /^wifi:\s*$/.test(l));
    if (wAt !== -1) {
      let we = wAt + 1;
      while (we < capped.length && (capped[we] === '' || /^[ \t]/.test(capped[we]))) we++;
      const wifiBlock = capped.slice(wAt, we).join('\n');
      const add = [];
      if (!/power_save_mode/.test(wifiBlock)) add.push(
        '  # the ESP32 default LIGHT power-save naps the radio — the post-sleep',
        '  # re-auth gets flaky; the node sleeps between pushes anyway, so keep it awake',
        '  power_save_mode: none');
      if (!/fast_connect/.test(wifiBlock)) {
        // RTC storage survives deep sleep and avoids flash wear; every ESP32
        // variant has it except the C2/C61 — those (and other platforms) fall
        // back to the boolean form (platform-default storage)
        const board = ((capped.find((l) => /^\s*board:\s*\S/.test(l)) || '').match(/board:\s*(\S+)/) || [])[1] || '';
        const isEsp32 = capped.some((l) => /^esp32:\s*$/.test(l));
        if (isEsp32 && !/(^|[^a-z])(c2|c61)([^a-z]|$)/i.test(board)) add.push(
          '  # skip the scan+probe dance on wake; a failed fast connect still rescans',
          '  fast_connect:',
          '    enabled: true',
          '    storage: rtc');
        else add.push('  fast_connect: on');
      }
      capped.splice(wAt + 1, 0, ...add);
    }

    // 3. the sleep block itself
    capped.push(
      '',
      `# holai deep sleep: wake → read → push → sleep ${m} min (battery saving)`,
      'deep_sleep:',
      '  id: deep_sleep_ctrl',
      `  sleep_duration: ${m}min`,
      ''
    );
    return capped.join('\n');
  }

  /**
   * Compiles the config server-side so the browser can flash directly
   * (ESP Web Tools). Two optional backends, selected with env variables in
   * the dashboard:
   *   ESPHOME_URL — the lightweight compile-service container
   *                 ("docker compose --profile flash up -d"), preferred
   *   ESPHOME_CMD — a locally installed esphome CLI (pip install esphome)
   * Without either, installing happens via the web.esphome.io flow.
   */
  async build(id, ctx) {
    const env = this.envOf(ctx);
    if (env.ESPHOME_URL) return this.buildRemote(id, ctx, env.ESPHOME_URL);
    if (env.ESPHOME_CMD) return this.buildLocal(id, ctx, env.ESPHOME_CMD);
    throw Object.assign(new Error(
      'no ESPHome compiler configured. For direct browser flashing either start '
      + 'the builder ("docker compose --profile flash up -d") or set the ESPHOME_CMD '
      + 'env variable to a local esphome CLI. Alternatively use "Install via ESPHome Web".'
    ), { status: 501 });
  }

  loadPreset(id) {
    return fs.readFileSync(path.join(__dirname, 'presets', `${id}.yaml`), 'utf8');
  }

  async buildRemote(id, ctx, urlOverride = null) {
    const url = String(urlOverride || this.envOf(ctx).ESPHOME_URL).replace(/\/+$/, '');
    const c = this.findConfig(id, this.loadPreset.bind(this));
    if (!c) throw Object.assign(new Error(`config "${id}" not found`), { status: 404 });

    let res;
    try {
      // clear the previous build so no stale secrets/artifacts linger in the
      // builder's volume (the compile rewrites everything it needs)
      try { await fetch(`${url}/build/${encodeURIComponent(id)}`, { method: 'DELETE', signal: AbortSignal.timeout(10 * 1000) }); } catch { /* best effort */ }
      res = await fetch(`${url}/compile/${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ yaml: this.yamlForBuild(id, c.yaml), secrets: this.secretsFor(id) || undefined }),
        signal: AbortSignal.timeout(30 * 60 * 1000),
      });
    } catch {
      throw Object.assign(new Error(
        `compile service at ${url} is unreachable — start it with "docker compose --profile flash up -d", then try again`
      ), { status: 502 });
    }
    const data = await res.json().catch(() => ({ error: `builder error HTTP ${res.status}` }));
    if (!res.ok) {
      throw Object.assign(new Error(`esphome compile failed: ${data.log ? data.log.split('\n').slice(-8).join('\n') : data.error}`), { status: 502 });
    }

    // copy the artifacts from the builder into the plugin data dir, so the
    // flash manifest + parts are served by the core itself
    const partsDir = path.join(ctx.dataDir, `build-${id}`);
    fs.mkdirSync(partsDir, { recursive: true });
    for (const name of Object.keys(data.files || {})) {
      const bin = await fetch(`${url}/artifact/${encodeURIComponent(id)}/${encodeURIComponent(name)}`, {
        signal: AbortSignal.timeout(5 * 60 * 1000),
      });
      if (!bin.ok) throw Object.assign(new Error(`artifact ${name} missing from builder`), { status: 502 });
      fs.writeFileSync(path.join(partsDir, name), Buffer.from(await bin.arrayBuffer()));
    }
    const info = {
      config: id,
      dir: partsDir,
      family: this.chipFromYaml(c.yaml) || 'ESP32',
      device: data.device || null,
      at: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(ctx.dataDir, `build-${id}.json`), JSON.stringify(info));
    return { config: id, bin: 'firmware.bin', device: data.device };
  }

  async buildLocal(id, ctx, cliOverride = null) {
    const cli = cliOverride || this.envOf(ctx).ESPHOME_CMD;
    const c = this.findConfig(id, this.loadPreset.bind(this));
    if (!c) throw Object.assign(new Error(`config "${id}" not found`), { status: 404 });

    const perConfig = path.join(ctx.dataDir, `build-${id}`);
    fs.mkdirSync(perConfig, { recursive: true });
    fs.writeFileSync(path.join(perConfig, `${id}.yaml`), this.yamlForBuild(id, c.yaml), 'utf8');
    // secrets from the page's 🔒 dialog; a template only when none are set
    const sec = this.secretsFor ? this.secretsFor(id) : null;
    if (sec && SECRET_KEYS.some((k) => sec[k])) {
      fs.writeFileSync(path.join(perConfig, 'secrets.yaml'),
        SECRET_KEYS.filter((k) => sec[k])
          .map((k) => `${k}: "${String(sec[k]).replace(/"/g, '\\"')}"`).join('\n') + '\n', 'utf8');
    } else if (!fs.existsSync(path.join(perConfig, 'secrets.yaml'))) {
      fs.writeFileSync(path.join(perConfig, 'secrets.yaml'), 'wifi_ssid: "your-wifi"\nwifi_password: "your-wifi-password"\napi_key: "GENERATE-YOURS: esphome.io gives one on import"\n');
    }

    console.log(`[plugin:esphome] compiling ${id} with ${cli} …`);
    await new Promise((resolve, reject) => {
      exec(`${cli} compile ${id}.yaml`, { cwd: perConfig, windowsHide: true, timeout: 20 * 60 * 1000 }, (err, out, errOut) => {
        if (err) reject(Object.assign(new Error(`esphome compile failed: ${(errOut || out || err.message).split('\n').slice(-15).join('\n')}`), { status: 502 }));
        else resolve(out);
      });
    });
    const found = walk(perConfig).find((d) => fs.existsSync(path.join(d, 'firmware.bin')) && d.includes('.pioenvs'));
    if (!found) throw Object.assign(new Error('esphome produced no firmware.bin'), { status: 502 });
    // unify the layout with buildRemote: plain ·bin files in build-<id>/
    for (const f of fs.readdirSync(found)) {
      if (f.endsWith('.bin')) fs.copyFileSync(path.join(found, f), path.join(perConfig, f));
    }
    const info = { config: id, dir: perConfig, family: this.chipFromYaml(c.yaml) || 'ESP32', device: path.basename(found), at: new Date().toISOString() };
    fs.writeFileSync(path.join(ctx.dataDir, `build-${id}.json`), JSON.stringify(info));
    return { config: id, bin: 'firmware.bin', device: info.device };
  }

  /* ---------- voice tool part (read-only) ---------- */

  async execute(args, ctx) {
    if (args.action === 'get' && args.id) {
      const all = Object.keys(this.meta).map((id) => ({ id, ...this.meta[id] }));
      const c = all.find((x) => x.id === String(args.id) || x.name.toLowerCase() === String(args.id).toLowerCase());
      if (c) return { success: true, message: `Device configuration ${c.name}`, data: { id: c.id, description: c.description, yaml: fs.readFileSync(path.join(__dirname, 'presets', `${c.id}.yaml`), 'utf8') } };
      return { success: false, error: `unknown configuration "${args.id}"` };
    }
    if (args.action === 'readings') {
      // live device readings pushed by the flashed devices (HTTP ingest)
      const tele = ctx.sqlStore('telemetry');
      const st = tele.get('data') || { devices: {} };
      if (pruneDevices(st)) tele.set('data', st);
      const entries = Object.entries(st.devices || {});
      if (!entries.length) {
        return { success: true, message: 'No device has reported readings yet. Flashed devices push their sensors to holai over HTTP every minute; nothing has arrived so far.', data: { devices: {} } };
      }
      const ago = (ts) => {
        const m = Math.round((Date.now() - new Date(ts).getTime()) / 60000);
        return m < 1 ? 'under a minute' : m < 60 ? `${m} min` : `${Math.round(m / 60)} h`;
      };
      const fmt = ([name, d]) => {
        const vals = Object.entries(d.readings || {}).map(([k, v]) => `${k} ${v}`).join(', ');
        // deep-sleep cadence: pushes arrive minutes apart on purpose — say
        // so, a "last seen 5 min ago" would read like the device died
        const h = d.history || [];
        let nap = '';
        if (h.length >= 2) {
          const gap = (new Date(h[h.length - 1].ts).getTime() - new Date(h[h.length - 2].ts).getTime()) / 60000;
          if (gap >= 4) nap = ' · the device deep-sleeps between pushes, this cadence is normal';
        }
        return `${name}: ${vals} (last seen ${ago(d.ts)} ago)${nap}`;
      };
      let list = entries;
      if (args.device) {
        // small models mangle the filter (paste placeholders, drop hyphens,
        // add spaces) and users speak aliases or inflected forms — compare
        // language-tolerant cores (letters of ANY script), both ways, aliases
        // included, plus a stem rule for case endings ("котельной" matches
        // the alias "котельная")
        const want = coreOf(args.device);
        const hit = (core) => core && (core.includes(want) || want.includes(core)
          || (core.length >= 6 && want.includes(core.slice(0, -2)))
          || (want.length >= 6 && core.includes(want.slice(0, -2))));
        list = entries.filter(([n, d]) => hit(coreOf(n)) || (d.aliases || []).some((a) => hit(coreOf(a))));
        if (!list.length) return { success: false, error: `no readings from a device matching "${args.device}" — reporting: ${entries.map(([n]) => n).join(', ')}` };
      }
      return {
        success: true,
        message: list.map(fmt).join('; '),
        data: { devices: Object.fromEntries(list.map(([n, d]) => [n, { readings: d.readings, ts: d.ts }])) },
      };
    }
    const names = Object.values(this.meta).map((m) => m.name);
    return { success: true, message: `Available device configurations: ${names.join('; ')}. For live sensor readings from the flashed devices use the "readings" action.` };
  }

  async health() {
    return true;
  }
}

function slug(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || `config-${Date.now()}`;
}

/** constant-time string compare via hash (ingest token check). */
function timingSafeEq(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/** devices silent for a week drop out of the list automatically. */
const TELE_PRUNE_MS = 7 * 24 * 3600 * 1000;
function pruneDevices(st) {
  const now = Date.now();
  let changed = false;
  for (const [name, d] of Object.entries(st.devices || {})) {
    if (now - new Date(d.ts).getTime() > TELE_PRUNE_MS) { delete st.devices[name]; changed = true; }
  }
  return changed;
}

/** Language-tolerant matching core: keeps letters and digits of EVERY script
 *  (the assistant may be asked about a device in Russian or German), drops
 *  spaces, punctuation and case — "Котельная" and "kotelnaja" compare fairly. */
function coreOf(s) {
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/* ---------- long history (charts) — same architecture as the tuya plugin:
   every push appends its numeric readings to per-device-day sample rows;
   the history route aggregates them into buckets (auto or requested) ---------- */

const HIST_RETAIN_DAYS = 370; // a year + slack, pruned on history reads

function histKey(devId, day) {
  return `hist-${devId}-${day}`;
}

function histSamples(ctx, device, from, to) {
  const out = [];
  const known = new Set(ctx.sqlStore('hist-index').get('keys') || []);
  const startDay = new Date(from).toISOString().slice(0, 10);
  const endDay = new Date(to - 1).toISOString().slice(0, 10);
  for (
    let d = new Date(`${startDay}T00:00:00Z`).getTime();
    d <= new Date(`${endDay}T00:00:00Z`).getTime();
    d += 24 * 3600 * 1000
  ) {
    const key = histKey(device, new Date(d).toISOString().slice(0, 10));
    if (!known.has(key)) continue; // no samples that day — don't materialize an empty row
    const arr = ctx.sqlStore(key).get('data') || [];
    for (const s of arr) if (s[0] >= from && s[0] < to) out.push(s);
  }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

function histPrune(ctx) {
  // rows are only ever appended; past the cut a row becomes a tombstone
  const cutoff = Date.now() - HIST_RETAIN_DAYS * 24 * 3600 * 1000;
  for (const key of ctx.sqlStore('hist-index').get('keys') || []) {
    const rows = ctx.sqlStore(key).get('data') || [];
    if (rows.length && rows[rows.length - 1][0] < cutoff) ctx.sqlStore(key).set('data', []);
  }
}

/** sensor aggregation: average value per time bucket + summary stats */
function histAggregate(samples, code, bucketMs, from) {
  const buckets = new Map();
  for (const [t, vals] of samples) {
    const v = Number(vals[code]);
    if (!Number.isFinite(v)) continue;
    const k = Math.floor((t - from) / bucketMs);
    if (!buckets.has(k)) buckets.set(k, { sum: 0, n: 0 });
    const b = buckets.get(k);
    b.sum += v;
    b.n += 1;
  }
  const series = [...buckets.entries()].sort((a, b) => a[0] - b[0])
    .map(([k, b]) => [from + (k + 0.5) * bucketMs, Math.round((b.sum / b.n) * 1000) / 1000]);
  const vals = series.map((p) => p[1]);
  return {
    series,
    avg: vals.length ? Math.round((vals.reduce((a, v) => a + v, 0) / vals.length) * 100) / 100 : null,
    min: vals.length ? Math.min(...vals) : null,
    max: vals.length ? Math.max(...vals) : null,
  };
}

/** Simple recursive walk for the build-dir fallback. */function walk(dir) {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      const full = path.join(dir, e.name);
      out.push(full, ...walk(full));
    }
  }
  return out;
}

module.exports = new EsphomePlugin();

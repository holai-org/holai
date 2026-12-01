const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

/**
 * ESPHome device provisioning plugin.
 *
 * - `presets/` — shipped, read-only YAML configurations (code + description).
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
        description: 'Single relay/contactor on GPIO5 working as a binary light — holai manage_light addresses it over the API ("holai-light").',
      },
      'holai-climate-sensor-dht22-esp32': {
        name: 'Climate sensor (ESP32 + DHT22)',
        chip: 'esp32dev',
        family: 'ESP32',
        description: 'AM2302/DHT22 temperature + humidity sensor node that reports to holai every 60 s.',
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
        if (!name || !/^[\w -]{1,48}$/.test(name)) return res.status(400).json({ error: '"name" required (letters, digits, space, _, -)' });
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
        res.json(this.manifestFor(info, base));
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

  /** ESP Web Tools flash manifest (https://esphome.github.io/esp-web-tools). */
  manifestFor(info, base) {
    const dirFiles = fs.readdirSync(info.dir);
    const family = info.family || 'ESP32';
    // flash offsets follow the esp-web-tools example manifest / espressif layout
    const parts = [];
    for (const f of dirFiles) {
      let offset = null;
      if (f === 'firmware.bin') offset = family === 'ESP8266' ? 0 : 65536;
      else if (f.startsWith('bootloader') && f.includes('dout') && family === 'ESP32-C3') offset = 0;
      else if (f.startsWith('bootloader')) offset = 4096;
      else if (f === 'partitions.bin') offset = 32768;
      else if (f === 'boot_app0.bin' || f === 'otadata.bin') offset = 57344;
      if (offset !== null) parts.push({ path: `${base}/${f}`, offset });
    }
    if (!parts.some((p) => p.path.endsWith('firmware.bin'))) {
      throw Object.assign(new Error('no firmware.bin in build output'), { status: 502 });
    }
    return { name: `holai ${info.config}`, version: new Date().toISOString().slice(0, 10), builds: [{ chipFamily: family, parts }] };
  }

  /* ---------- build & flash ---------- */

  /** Dashboard env store first; fall back to process env (compose wiring). */
  envOf(ctx) {
    return { ESPHOME_URL: process.env.ESPHOME_URL, ESPHOME_CMD: process.env.ESPHOME_CMD, ...ctx.env };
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
      res = await fetch(`${url}/compile/${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ yaml: c.yaml }),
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
    fs.writeFileSync(path.join(perConfig, `${id}.yaml`), c.yaml, 'utf8');
    if (!fs.existsSync(path.join(perConfig, 'secrets.yaml'))) {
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
    const names = Object.values(this.meta).map((m) => m.name);
    return { success: true, message: `Available device configurations: ${names.join('; ')}.` };
  }

  async health() {
    return true;
  }
}

function slug(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || `config-${Date.now()}`;
}

/** Simple recursive walk for the build-dir fallback. */
function walk(dir) {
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

const mqtt = require('mqtt');

const DEFAULT_URL = 'mqtt://mosquitto:1883'; // the shipped mosquitto sidecar
const DEFAULT_BASE = 'zigbee2mqtt';
const CACHE_TTL = 0; // device list comes from retained announcements — always fresh in memory
const POLL_MS = 60 * 1000; // warmup tick: keeps the MQTT connection alive + samples history
const SAMPLE_MS = 5 * 60 * 1000; // history sampling interval
const RETAIN_DAYS = 370; // history retention (a year + slack)
const POWER_CODES = ['power']; // instantaneous watts → energy integration
const COUNTER_CODES = ['energy', 'consumption']; // accumulating meters (already kWh in Z2M)
/** sensor families the spoken `value` action answers from, in reply order —
 *  `label` is a PHRASES key, translated at say-time per the pipeline language.
 *  Zigbee2MQTT reports REAL units (°C, %, lx, hPa, V/A/W/kWh) — no scaling. */
const READING_FAMILIES = {
  temperature: { codes: ['temperature', 'local_temperature'], unit: '°', label: 'R_TEMPERATURE' },
  humidity: { codes: ['humidity'], unit: '%', label: 'R_HUMIDITY' },
  illuminance: { codes: ['illuminance', 'illuminance_lux'], unit: ' lx', label: 'R_ILLUMINANCE' },
  pressure: { codes: ['pressure'], unit: ' hPa', label: 'R_PRESSURE' },
  voltage: { codes: ['voltage'], unit: ' V', label: 'R_VOLTAGE' },
  current: { codes: ['current'], unit: ' A', label: 'R_CURRENT' },
  power: { codes: ['power'], unit: ' W', label: 'R_POWER' },
  energy: { codes: ['energy', 'consumption'], unit: ' kWh', label: 'R_ENERGY' },
  battery: { codes: ['battery'], unit: '%', label: 'R_BATTERY' },
};
/** spoken reading kinds in the user languages — «какая влажность», "luftfeuchte",
 *  "humedad" … resolve to the family; the latin family key always works too */
const READING_WORDS = {
  temperature: ['temperature', 'temp', 'градус', 'температура', 'temperatura', 'température', 'temperatuur'],
  humidity: ['humidity', 'влажность', 'humedad', 'luftfeuchtigkeit', 'feuchtigkeit', 'wilgotność', 'humidité', 'luchtvochtigheid', 'vochtigheid'],
  illuminance: ['illuminance', 'люкс', 'освещённость', 'освещенность', 'iluminancia', 'beleuchtungsstärke', 'natężenie oświetlenia', 'éclairement', 'luminosité', 'verlichting'],
  pressure: ['pressure', 'давление', 'док', 'presión', 'druck', 'ciśnienie', 'pression', 'druk'],
  voltage: ['voltage', 'вольт', 'напряжение', 'voltaje', 'tensión', 'spannung', 'napięcie', 'tension', 'spanning'],
  current: ['current', 'ампер', 'ток', 'corriente', 'strom', 'stromstärke', 'prąd', 'courant', 'stroom'],
  power: ['power', 'ватт', 'мощность', 'potencia', 'leistung', 'moc', 'puissance', 'vermogen'],
  energy: ['energy', 'потребление', 'расход', 'счётчик', 'счетчик', 'электричество', 'киловатт', 'energía', 'energia', 'consumption', 'usage', 'verbrauch', 'zähler', 'zużycie', 'licznik', 'énergie', 'consommation', 'compteur', 'verbruik'],
  battery: ['battery', 'батарея', 'батарейка', 'заряд', 'batería', 'batterie', 'bateria', 'batterij'],
};

/** a spoken reading word → its family key (null when unknown) */
function readingFamily(word) {
  const w = norm(word);
  if (!w) return null;
  for (const [fam, words] of Object.entries(READING_WORDS)) {
    for (const syn of words) {
      const s = norm(syn);
      if (s && (w === s || w.startsWith(s) || s.startsWith(w) || w.includes(s) || s.includes(w))) return fam;
    }
  }
  return null;
}

/** THE LOCALIZATION RULE (docs/plugins-api.md): the core injects the pipeline
 *  `language` into every tool call; the spoken framing words quote say() in
 *  it (en is the fallback). Device/scene NAMES stay as the user named them. */
const PHRASES = {
  en: {
    DEVICES_TITLE: 'Zigbee devices: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — done.',
    DEV_IS: '{name} is {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SCENES_TITLE: 'Scenes: ',
    SCENE_RUN: 'Scene "{name}" is running.',
    SET_DONE: '{name}: {code} = {value} — done.',
    PERMIT_ON: 'Joining open for {s} s — press the pairing button on the new device now.',
    R_TEMPERATURE: 'temperature', R_HUMIDITY: 'humidity', R_ILLUMINANCE: 'illuminance',
    R_PRESSURE: 'pressure', R_VOLTAGE: 'voltage', R_CURRENT: 'current',
    R_POWER: 'current power', R_ENERGY: 'energy meter total (kWh)', R_BATTERY: 'battery',
    R_POWER_NOW: 'current power (consumption right now)',
    R_ENERGY_METER: 'energy meter total (not the current draw)',
  },
  ru: {
    DEVICES_TITLE: 'Устройства Zigbee: ', OFFLINE_MARK: ' (офлайн)',
    CMD_DONE: '{name}: {command}{val} — готово.',
    DEV_IS: '{name} {online} ({type}).',
    ONLINE: 'в сети', OFFLINE: 'офлайн',
    SCENES_TITLE: 'Сцены: ',
    SCENE_RUN: 'Сцена «{name}» запущена.',
    SET_DONE: '{name}: {code} = {value} — готово.',
    PERMIT_ON: 'Сеть открыта на {s} с — нажмите кнопку сопряжения на новом устройстве.',
    R_TEMPERATURE: 'температура', R_HUMIDITY: 'влажность', R_ILLUMINANCE: 'освещённость',
    R_PRESSURE: 'давление', R_VOLTAGE: 'напряжение', R_CURRENT: 'ток',
    R_POWER: 'мощность сейчас', R_ENERGY: 'счётчик энергии (кВт·ч)', R_BATTERY: 'батарея',
    R_POWER_NOW: 'мощность сейчас (потребление прямо сейчас)',
    R_ENERGY_METER: 'счётчик энергии (не текущее потребление)',
  },
  es: {
    DEVICES_TITLE: 'Dispositivos Zigbee: ', OFFLINE_MARK: ' (desconectado)',
    CMD_DONE: '{name}: {command}{val} — hecho.',
    DEV_IS: '{name} está {online} ({type}).',
    ONLINE: 'en línea', OFFLINE: 'desconectado',
    SCENES_TITLE: 'Escenas: ',
    SCENE_RUN: 'La escena «{name}» se está ejecutando.',
    SET_DONE: '{name}: {code} = {value} — hecho.',
    PERMIT_ON: 'Red abierta {s} s — pulsa el botón de emparejamiento del dispositivo nuevo.',
    R_TEMPERATURE: 'temperatura', R_HUMIDITY: 'humedad', R_ILLUMINANCE: 'iluminancia',
    R_PRESSURE: 'presión', R_VOLTAGE: 'voltaje', R_CURRENT: 'corriente',
    R_POWER: 'potencia actual', R_ENERGY: 'contador de energía total (kWh)', R_BATTERY: 'batería',
    R_POWER_NOW: 'potencia actual (consumo ahora mismo)',
    R_ENERGY_METER: 'contador de energía (no el consumo actual)',
  },
  de: {
    DEVICES_TITLE: 'Zigbee-Geräte: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — erledigt.',
    DEV_IS: '{name} ist {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SCENES_TITLE: 'Szenen: ',
    SCENE_RUN: 'Szene „{name}“ läuft.',
    SET_DONE: '{name}: {code} = {value} — erledigt.',
    PERMIT_ON: 'Netzwerk {s} s offen — drücke jetzt die Kopplungstaste am neuen Gerät.',
    R_TEMPERATURE: 'Temperatur', R_HUMIDITY: 'Luftfeuchtigkeit', R_ILLUMINANCE: 'Beleuchtungsstärke',
    R_PRESSURE: 'Luftdruck', R_VOLTAGE: 'Spannung', R_CURRENT: 'Strom',
    R_POWER: 'aktuelle Leistung', R_ENERGY: 'Energiezähler gesamt (kWh)', R_BATTERY: 'Batterie',
    R_POWER_NOW: 'aktuelle Leistung (Verbrauch gerade jetzt)',
    R_ENERGY_METER: 'Energiezähler gesamt (nicht der aktuelle Verbrauch)',
  },
  pl: {
    DEVICES_TITLE: 'Urządzenia Zigbee: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — zrobione.',
    DEV_IS: '{name} jest {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SCENES_TITLE: 'Sceny: ',
    SCENE_RUN: 'Scena „{name}” działa.',
    SET_DONE: '{name}: {code} = {value} — zrobione.',
    PERMIT_ON: 'Sieć otwarta na {s} s — naciśnij przycisk parowania na nowym urządzeniu.',
    R_TEMPERATURE: 'temperatura', R_HUMIDITY: 'wilgotność', R_ILLUMINANCE: 'natężenie światła',
    R_PRESSURE: 'ciśnienie', R_VOLTAGE: 'napięcie', R_CURRENT: 'prąd',
    R_POWER: 'moc teraz', R_ENERGY: 'licznik energii (kWh)', R_BATTERY: 'bateria',
    R_POWER_NOW: 'moc teraz (pobór w tej chwili)',
    R_ENERGY_METER: 'licznik energii (nie aktualny pobór)',
  },
  fr: {
    DEVICES_TITLE: 'Appareils Zigbee : ', OFFLINE_MARK: ' (hors ligne)',
    CMD_DONE: '{name} : {command}{val} — fait.',
    DEV_IS: '{name} est {online} ({type}).',
    ONLINE: 'en ligne', OFFLINE: 'hors ligne',
    SCENES_TITLE: 'Scènes : ',
    SCENE_RUN: 'La scène « {name} » est lancée.',
    SET_DONE: '{name} : {code} = {value} — fait.',
    PERMIT_ON: 'Réseau ouvert {s} s — appuyez maintenant sur le bouton d’appairage du nouvel appareil.',
    R_TEMPERATURE: 'température', R_HUMIDITY: 'humidité', R_ILLUMINANCE: 'éclairement',
    R_PRESSURE: 'pression', R_VOLTAGE: 'tension', R_CURRENT: 'courant',
    R_POWER: 'puissance actuelle', R_ENERGY: "compteur d'énergie total (kWh)", R_BATTERY: 'batterie',
    R_POWER_NOW: 'puissance actuelle (consommation en ce moment)',
    R_ENERGY_METER: "compteur d'énergie (pas la consommation actuelle)",
  },
  nl: {
    DEVICES_TITLE: 'Zigbee-apparaten: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — gedaan.',
    DEV_IS: '{name} is {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SCENES_TITLE: 'Scènes: ',
    SCENE_RUN: 'Scène "{name}" draait.',
    SET_DONE: '{name}: {code} = {value} — gedaan.',
    PERMIT_ON: 'Netwerk {s} s open — druk nu op de koppelknop van het nieuwe apparaat.',
    R_TEMPERATURE: 'temperatuur', R_HUMIDITY: 'luchtvochtigheid', R_ILLUMINANCE: 'verlichtingssterkte',
    R_PRESSURE: 'luchtdruk', R_VOLTAGE: 'spanning', R_CURRENT: 'stroom',
    R_POWER: 'huidig vermogen', R_ENERGY: 'energiemeter totaal (kWh)', R_BATTERY: 'batterij',
    R_POWER_NOW: 'huidig vermogen (verbruik op dit moment)',
    R_ENERGY_METER: 'energiemeter totaal (niet het huidige verbruik)',
  },
};

function say(lang, key, vars = {}) {
  let s = (PHRASES[lang] && PHRASES[lang][key]) || PHRASES.en[key] || key;
  for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(v);
  return s;
}

/** language of THIS call: the core injects the pipeline language */
function lg(args) {
  return (args?.language && PHRASES[args.language]) ? args.language : 'en';
}

function mask(secret) {
  if (!secret) return '';
  const s = String(secret);
  return s.length <= 8 ? '••••' : `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function norm(s) {
  // any script: letters/digits stay (Cyrillic device names!), the rest
  // (punctuation, NBSP, zero-width) collapses to single spaces
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function safeJson(v) {
  if (v == null) return null;
  if (typeof v === 'object') return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

function parseColor(value) {
  let parts;
  if (typeof value === 'string') parts = String(value).split(',').map((p) => Number(p.trim()));
  else if (Array.isArray(value)) parts = value.map(Number);
  else if (value && typeof value === 'object') parts = [value.h, value.s, value.v].map(Number);
  if (!Array.isArray(parts) || parts.length < 3 || parts.some((p) => !Number.isFinite(p))) return null;
  const [h, s, v] = parts;
  if (h < 0 || h >= 360 || s < 0 || s > 100 || v < 0 || v > 100) return null;
  return { h, s, v };
}

/** HSV (h 0-360, s/v 0-100) → CIE xy for Zigbee lights (sRGB primaries, gamma-corrected) */
function hsvToXy({ h, s, v }) {
  const hh = (h % 360) / 360;
  const i = Math.floor(hh * 6);
  const f = hh * 6 - i;
  const p = 1 - s / 100;
  const q = 1 - f * (s / 100);
  const t = 1 - (1 - f) * (s / 100);
  let [r, g, b] = [
    [v / 100, p, p], [q, v / 100, p], [p, t, p],
    [p, p, v / 100], [t, p, p], [p, v / 100, q],
  ][i % 6];
  const lin = (c) => (c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92);
  r = lin(r); g = lin(g); b = lin(b);
  const X = 0.4124 * r + 0.3576 * g + 0.1805 * b;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const Z = 0.0193 * r + 0.1192 * g + 0.9505 * b;
  const sum = X + Y + Z;
  return sum <= 0 ? { x: 0.32, y: 0.34 } : { x: Math.round((X / sum) * 10000) / 10000, y: Math.round((Y / sum) * 10000) / 10000 };
}

class ZigbeePlugin {
  constructor() {
    this.timer = null;
    this._client = null;
    this._clientFactory = null; // test hook: (url, opts) -> client; default mqtt.connect
    this._devices = null; // bridge/devices array (retained announcements)
    this._groups = null; // bridge/groups array
    this._info = null; // bridge/info object
    this._state = {}; // friendly_name → live state object (merged)
    this._avail = {}; // friendly_name → boolean (undefined = no availability reporting)
    this._lastSample = 0;
    this._boundMessage = null;
  }

  // ---------- configuration ----------

  cfg(ctx) {
    const stored = ctx.sqlStore('config').get('data') || {};
    const env = {
      url: ctx.env?.ZIGBEE_MQTT_URL || process.env.ZIGBEE_MQTT_URL || '',
      base: ctx.env?.ZIGBEE_MQTT_BASE || process.env.ZIGBEE_MQTT_BASE || '',
      username: ctx.env?.ZIGBEE_MQTT_USERNAME || process.env.ZIGBEE_MQTT_USERNAME || '',
      password: ctx.env?.ZIGBEE_MQTT_PASSWORD || process.env.ZIGBEE_MQTT_PASSWORD || '',
    };
    const cfg = {
      url: stored.url || env.url || DEFAULT_URL,
      base: (stored.base || env.base || DEFAULT_BASE).replace(/\/+$/, ''),
      username: stored.username || env.username || '',
      password: stored.password || env.password || '',
    };
    cfg.ready = Boolean(cfg.url);
    return cfg;
  }

  masks(cfg) {
    return { url: cfg.url, base: cfg.base, username: cfg.username, password: mask(cfg.password) };
  }

  saveConfig(ctx, patch) {
    const store = ctx.sqlStore('config');
    const data = store.get('data') || {};
    for (const key of ['url', 'base', 'username']) {
      if (patch[key] !== undefined) data[key] = String(patch[key] || '').trim();
    }
    if (patch.password) data.password = patch.password; // empty = keep the stored one
    store.set('data', data);
    this.disconnect(); // a new config reconnects with fresh credentials
    return this.cfg(ctx);
  }

  // ---------- MQTT transport ----------

  disconnect() {
    if (this._client) {
      try { this._client.end(true); } catch { /* already gone */ }
      if (this._boundMessage) {
        try { this._client.removeListener('message', this._boundMessage); } catch { /* not connected */ }
      }
      this._client = null;
      this._boundMessage = null;
    }
  }

  /** lazy, auto-reconnecting client; throws a human hint when misconfigured */
  client(ctx) {    const cfg = this.cfg(ctx);
    if (!cfg.ready) throw new Error('the MQTT broker URL is not set — save it on the plugin page');
    if (this._client) return this._client;
    const factory = this._clientFactory || ((url, opts) => mqtt.connect(url, opts));
    const client = factory(cfg.url, {
      username: cfg.username || undefined,
      password: cfg.password || undefined,
      reconnectPeriod: 30 * 1000,
      connectTimeout: 8 * 1000,
      keepalive: 30,
      clean: true,
    });
    this._client = client;
    client.on('connect', () => {
      client.subscribe(`${cfg.base}/#`, { qos: 0 }, (err) => {
        if (err) ctx.logger?.warn?.(`zigbee subscribe: ${err.message}`);
      });
    });
    client.on('error', (err) => ctx.logger?.warn?.(`zigbee MQTT: ${err.message}`));
    client.on('close', () => { /* the mqtt lib auto-reconnects */ });
    this._boundMessage = (topic, payload) => {
      try { this.onMessage(ctx, cfg, topic, payload); } catch (err) {
        ctx.logger?.warn?.(`zigbee message: ${err.message}`);
      }
    };
    client.on('message', this._boundMessage);
    return client;
  }

  /** route one inbound topic into the caches (also the test surface) */
  onMessage(ctx, cfg, topic, payload) {
    const prefix = `${cfg.base}/`;
    if (!topic.startsWith(prefix)) return;
    const rest = topic.slice(prefix.length);
    const parts = rest.split('/');
    // bridge announcements (retained)
    if (parts[0] === 'bridge') {
      if (parts[1] === 'devices') this._devices = safeJson(payload) || null;
      else if (parts[1] === 'groups') this._groups = safeJson(payload) || null;
      else if (parts[1] === 'info') this._info = safeJson(payload) || null;
      return; // request/response/config topics are not cached
    }
    if (['logging', 'responses', 'extensions', 'bridge'].includes(parts[0])) return;
    const last = parts[parts.length - 1];
    // our own published set/get echo — never a state
    if (last === 'set' || last === 'get') return;
    if (last === 'availability') {
      const name = parts.slice(0, -1).join('/');
      const j = safeJson(payload);
      const v = typeof j === 'string' ? j : (j?.state ?? j?.availability);
      this._avail[name] = v === 'online' || v === true || v === 'true';
      return;
    }
    // device state topic — one or several segments (friendly names may carry `/`)
    const name = parts.join('/');
    const j = safeJson(payload);
    if (!j || typeof j !== 'object' || Array.isArray(j)) return;
    this._state[name] = { ...(this._state[name] || {}), ...j, _t: Date.now() };
  }

  /**
   * Wait for the client to be online (a fresh client connects in ~100 ms on
   * a reachable broker; after a config change we reconnect on purpose).
   * Bounded so a dead broker fails with a clear message, never a hang.
   */
  async awaitOnline(ctx, timeoutMs = 5 * 1000) {
    const client = this.client(ctx);
    const t0 = Date.now();
    while (!client.connected && Date.now() - t0 < timeoutMs) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!client.connected) {
      throw new Error('MQTT broker unreachable — check the plugin page config (the client keeps retrying)');
    }
    return client;
  }

  // ---------- devices ----------

  /** the device list: bridge/devices minus the coordinator */
  async devices(ctx) {
    const client = await this.awaitOnline(ctx);
    if (!client.connected) {
      throw new Error('MQTT broker unreachable — check the plugin page config (the client keeps retrying)');
    }
    const list = (this._devices || []).filter((d) => d && d.type !== 'Coordinator' && !d.disabled);
    if (!this._devices) {
      throw new Error('no device announcement from Zigbee2MQTT yet — is it running and publishing under the configured base topic?');
    }
    return list;
  }

  deviceByName(name) {
    return (this._devices || []).find((d) => d.friendly_name === name) || null;
  }

  aliases(ctx) {
    return ctx.sqlStore('aliases').get('data') || {};
  }

  /** display name = alias when set; `orig` keeps the gateway's own name.
   *  Devices are matched on BOTH (id = ieee address, name = friendly name). */
  showName(aliases, d) {
    const a = aliases[d.id];
    return { name: a || d.name, orig: d.name };
  }

  onlineOf(d) {
    // availability feature off → unknown → count as online (never invent offline)
    return this._avail[d.friendly_name] !== false;
  }

  /** capability features of a device, recursively flattened: name → feature */
  featureMap(exposes) {
    const out = {};
    const walk = (arr) => {
      for (const e of arr || []) {
        if (e.name) out[e.name] = e; // named composites (color_xy …) register too
        if (e.features) walk(e.features);
      }
    };
    walk(exposes);
    return out;
  }

  /** the control verbs this device actually supports (same candidates
   *  mapCommand resolves against) — lets editors offer only real actions */
  commandsOf(device) {
    const feats = this.featureMap(device.definition?.exposes);
    const out = [];
    const add = (c) => { if (!out.includes(c)) out.push(c); };
    const lockState = feats.state && Array.isArray(feats.state.values)
      && feats.state.values.includes('LOCK') && feats.state.values.includes('UNLOCK');
    if (lockState) { add('lock'); add('unlock'); }
    else if (feats.state) { add('on'); add('off'); add('toggle'); }
    if (feats.brightness) add('brightness');
    if (feats.color_temp) add('color_temp');
    if (feats.color_xy || feats.color_hs) add('color');
    if (feats.position) { add('position'); add('open'); add('close'); }
    if (feats.fan_mode) add('speed');
    if (feats.current_heating_setpoint) add('temp');
    if (feats.preset) add('mode');
    for (let i = 1; i <= 6; i++) if (feats[`state_l${i}`]) { add('on'); add('off'); break; }
    return out;
  }

  typeOf(device) {
    const roots = new Set((device.definition?.exposes || []).map((e) => e.type));
    if (roots.has('light')) return 'light';
    if (roots.has('cover')) return 'cover';
    if (roots.has('fan')) return 'fan';
    if (roots.has('climate')) return 'climate';
    if (roots.has('lock')) return 'lock';
    if (roots.has('siren')) return 'siren';
    const feats = this.featureMap(device.definition?.exposes);
    let gangs = 0;
    for (let i = 1; i <= 6; i++) if (feats[`state_l${i}`]) gangs += 1;
    if (gangs > 1) return 'strip';
    if (feats.switch || roots.has('switch')) return 'switch';
    if (feats.temperature || feats.humidity || feats.illuminance || feats.pressure
      || feats.occupancy || feats.presence || feats.contact || feats.motion
      || feats.smoke || feats.water_leak || feats.battery) return 'sensor';
    if (feats.power || feats.energy || feats.voltage || feats.current) return 'meter';
    return 'other';
  }

  summarize(ctx, d) {
    const st = this._state[d.friendly_name] || {};
    const { name, orig } = this.showName(this.aliases(ctx), { id: d.ieee_address, name: d.friendly_name });
    const status = { ...st };
    delete status._t;
    return {
      id: d.ieee_address,
      name,
      orig,
      type: this.typeOf(d),
      model: d.definition?.model || null,
      vendor: d.definition?.vendor || null,
      online: this.onlineOf(d),
      status,
      // control verbs the device supports (empty = read-only, e.g. a sensor)
      commands: this.commandsOf(d),
    };
  }

  match(list, name, aliases = {}) {
    const want = norm(name);
    if (!want) return null;
    const label = (d) => norm(aliases[d.ieee_address] || d.friendly_name);
    for (const d of list) if (label(d) === want) return d;
    for (const d of list) {
      const n = label(d);
      if (n.startsWith(want) || want.startsWith(n)) return d;
    }
    for (const d of list) {
      const n = label(d);
      if (n.includes(want) || want.includes(n)) return d;
    }
    const wantTokens = new Set(want.split(' '));
    let best = null;
    let bestScore = 0;
    for (const d of list) {
      const tokens = new Set(label(d).split(' '));
      let score = 0;
      for (const tk of wantTokens) if (tokens.has(tk)) score += 1;
      if (score > bestScore) {
        bestScore = score;
        best = d;
      }
    }
    return best;
  }

  suggestions(list, name, aliases = {}) {
    const wantTokens = norm(name).split(' ');
    const label = (d) => aliases[d.ieee_address] || d.friendly_name;
    const close = list
      .filter((d) => {
        const n = norm(label(d));
        return wantTokens.some((tk) => tk && (n.includes(tk) || tk.includes(n)));
      })
      .map((d) => label(d));
    if (close.length) return close.slice(0, 5);
    return list.slice(0, 5).map((d) => label(d));
  }

  // ---------- DP mapping (control) ----------

  featureRange(f, defMin, defMax) {
    const vmin = Number(f?.value_min ?? f?.color_temp_min ?? NaN);
    const vmax = Number(f?.value_max ?? f?.color_temp_max ?? NaN);
    return {
      min: Number.isFinite(vmin) ? vmin : defMin,
      max: Number.isFinite(vmax) ? vmax : defMax,
    };
  }

  /** maps a voice command to ONE Zigbee2MQTT set payload; null = unsupported */
  mapCommand(device, command, value, outlet) {
    const feats = this.featureMap(device.definition?.exposes);
    const clampPct = (v) => {
      const num = Number(v);
      if (!Number.isFinite(num) || num < 0 || num > 100) return null;
      return num;
    };

    switch (command) {
      case 'on':
      case 'off': {
        const on = command === 'on';
        if (Number(outlet) > 1 || (Number(outlet) === 1 && feats.state_l1)) {
          const key = `state_l${Math.max(1, Math.min(6, Number(outlet) || 1))}`;
          if (!feats[key]) return null;
          return { [key]: on ? 'ON' : 'OFF' };
        }
        if (!feats.state || (feats.state.values || []).includes('LOCK')) return null;
        return { state: on ? 'ON' : 'OFF' };
      }
      case 'toggle': {
        if (!feats.state || (feats.state.values || []).includes('LOCK')) return null;
        return { state: 'TOGGLE' };
      }
      case 'open':
      case 'close': {
        // covers take OPEN/CLOSE directly; position devices fall back to 100/0
        if (feats.state && Array.isArray(feats.state.values) && feats.state.values.includes('OPEN')) {
          return { state: command === 'open' ? 'OPEN' : 'CLOSE' };
        }
        if (feats.position) return { position: command === 'open' ? 100 : 0 };
        return null;
      }
      case 'brightness': {
        if (!feats.brightness) return null;
        const pct = clampPct(value);
        if (pct === null) return null;
        const { min, max } = this.featureRange(feats.brightness, 1, 254);
        return { brightness: Math.round(min + (pct / 100) * (max - min)) };
      }
      case 'color_temp': {
        if (!feats.color_temp) return null;
        const pct = clampPct(value);
        if (pct === null) return null;
        // 0 = coolest (small mireds) … 100 = warmest (large mireds)
        const { min, max } = this.featureRange(feats.color_temp, 154, 500);
        return { color_temp: Math.round(min + (pct / 100) * (max - min)) };
      }
      case 'color': {
        const parsed = parseColor(value);
        if (!parsed || !(feats.color_xy || feats.color_hs)) return null;
        return { color: hsvToXy(parsed) };
      }
      case 'position': {
        if (!feats.position) return null;
        const pct = clampPct(value);
        if (pct === null) return null;
        return { position: Math.round(pct) };
      }
      case 'speed': {
        if (!feats.fan_mode) return null;
        const values = (feats.fan_mode.values || []).filter((v) => v !== 'off');
        if (!values.length) return null;
        if (typeof value === 'string' && values.includes(value.toLowerCase())) {
          return { fan_mode: value.toLowerCase() };
        }
        const num = Number(value);
        if (Number.isFinite(num) && num >= 1 && num <= values.length) {
          return { fan_mode: values[num - 1] };
        }
        const map = { low: 'low', medium: 'medium', high: 'high' };
        const want = map[String(value || '').toLowerCase()];
        if (!want) return null;
        // fall back: pick the enum entry closest to the spoken level
        const idx = want === 'low' ? 0 : want === 'high' ? values.length - 1 : Math.floor((values.length - 1) / 2);
        return { fan_mode: values[idx] };
      }
      case 'temp': {
        if (!feats.current_heating_setpoint) return null;
        const num = Number(value);
        if (!Number.isFinite(num) || num < 5 || num > 40) return null;
        const { min, max } = this.featureRange(feats.current_heating_setpoint, 5, 30);
        return { current_heating_setpoint: Math.max(min, Math.min(max, Math.round(num * 2) / 2)) };
      }
      case 'mode': {
        if (!feats.preset) return null;
        const values = feats.preset.values || [];
        if (typeof value === 'string' && values.includes(value)) return { preset: value };
        return null;
      }
      case 'lock':
      case 'unlock': {
        if (!feats.state) return null;
        return { state: command === 'lock' ? 'LOCK' : 'UNLOCK' };
      }
      default:
        return null;
    }
  }

  /** publish a set payload and wait for the state topic to echo it (Zigbee
   *  devices report asynchronously — hence the bounded re-read) */
  async set(ctx, device, payload) {
    const cfg = this.cfg(ctx);
    const client = await this.awaitOnline(ctx);
    client.publish(`${cfg.base}/${device.friendly_name}/set`, JSON.stringify(payload));
    const keys = Object.keys(payload);
    const applied = () => keys.every((k) => {
      const v = (this._state[device.friendly_name] || {})[k];
      return v === undefined || String(v) === String(payload[k]);
    });
    for (const delay of [800, 1200]) {
      if (applied()) break;
      await new Promise((r) => setTimeout(r, delay));
    }
    return applied();
  }

  // ---------- history (5-minute samples -> per-device-day rows) ----------

  histKey(devId, day) {
    return `hist-${devId}-${day}`;
  }

  dayOf(t) {
    return new Date(t).toISOString().slice(0, 10);
  }

  numericValues(status) {
    const out = {};
    for (const [code, val] of Object.entries(status || {})) {
      if (typeof val !== 'boolean' && !(typeof val === 'object')) {
        const n = typeof val === 'number' ? val : (typeof val === 'string' && val.trim() !== '' && !Number.isNaN(Number(val)) ? Number(val) : null);
        if (n !== null && Number.isFinite(n)) out[code] = n;
      }
    }
    return out;
  }

  /** rows: [{ id, t, status }] — writes one sqlStore row per device+day */
  recordSamples(ctx, rows) {
    const byKey = new Map();
    for (const r of rows) {
      const nums = this.numericValues(r.status);
      if (!Object.keys(nums).length) continue;
      const key = this.histKey(r.id, this.dayOf(r.t));
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push([r.t, nums]);
    }
    const known = new Set(ctx.sqlStore('hist-index').get('keys') || []);
    for (const [key, arr] of byKey) {
      const store = ctx.sqlStore(key);
      const data = store.get('data') || [];
      data.push(...arr);
      data.sort((a, b) => a[0] - b[0]);
      store.set('data', data);
      known.add(key);
    }
    ctx.sqlStore('hist-index').set('keys', [...known]);
  }

  /** samples of one device between [from, to): [[t, {code: value}]] */
  readSamples(ctx, devId, from, to) {
    const out = [];
    const startDay = new Date(from).toISOString().slice(0, 10);
    const endDay = new Date(to - 1).toISOString().slice(0, 10);
    for (
      let d = new Date(`${startDay}T00:00:00Z`).getTime();
      d <= new Date(`${endDay}T00:00:00Z`).getTime();
      d += 24 * 3600 * 1000
    ) {
      const day = new Date(d).toISOString().slice(0, 10);
      const arr = ctx.sqlStore(this.histKey(devId, day)).get('data') || [];
      for (const sample of arr) if (sample[0] >= from && sample[0] < to) out.push(sample);
    }
    out.sort((a, b) => a[0] - b[0]);
    return out;
  }

  async pruneHistory(ctx) {
    // rows are only ever appended; after the cut a row becomes an empty tombstone
    const cutoff = Date.now() - RETAIN_DAYS * 24 * 3600 * 1000;
    for (const key of ctx.sqlStore('hist-index').get('keys') || []) {
      const payload = ctx.sqlStore(key).get('data') || [];
      if (payload.length && payload[payload.length - 1][0] < cutoff) {
        ctx.sqlStore(key).set('data', []);
      }
    }
  }

  kindOf(code) {
    if (POWER_CODES.includes(code)) return 'power';
    if (COUNTER_CODES.includes(code)) return 'counter';
    return 'sensor';
  }

  /** aggregate samples to {kind, series, cumulative, total, min, max, avg} */
  aggregate(samples, code, bucketMs, from, to) {
    const kind = this.kindOf(code);
    // Z2M reports real units — no value scaling here
    let points = samples
      .map((s) => [s[0], s[1][code]])
      .filter((p) => p[1] !== undefined && p[1] !== null && Number.isFinite(Number(p[1])))
      .map((p) => [p[0], Number(p[1])]);
    // meters occasionally reset (device re-pairing) — count only climbs
    if (kind === 'counter') {
      const fixed = [];
      let prev = null;
      for (const [t, v] of points) {
        if (prev === null || v >= prev) {
          fixed.push([t, v]);
          prev = v;
        }
      }
      points = fixed;
    }
    // bucketing
    const buckets = new Map();
    let lastLevel = null;
    for (const [t, v] of points) {
      const key = Math.floor((t - from) / bucketMs);
      if (!buckets.has(key)) buckets.set(key, { sum: 0, n: 0, last: null });
      const b = buckets.get(key);
      b.sum += v;
      b.n += 1;
      b.last = v;
      lastLevel = v;
    }
    const series = [...buckets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([k, b]) => [from + (k + 0.5) * bucketMs, b.sum / b.n]);
    let total = null;
    const cumulative = [];
    if (kind === 'power') {
      // integrate over buckets: avg W × bucket hours → Wh; total in kWh
      let acc = 0;
      for (const [t, v] of series) {
        acc += (v * bucketMs) / (3600 * 1000);
        cumulative.push([t, acc]);
      }
      total = acc / 1000;
    } else if (kind === 'counter') {
      // exact meter accounting: the level at each bucket end vs the first sample
      const first = points.length ? points[0][1] : null;
      for (const [k, b] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
        cumulative.push([from + (k + 0.5) * bucketMs, first === null || b.last === null ? 0 : Math.max(0, b.last - first)]);
      }
      total = first === null || lastLevel === null ? 0 : Math.max(0, lastLevel - first);
    }
    return {
      kind, series, cumulative, total,
      min: series.length ? Math.min(...series.map((s) => s[1])) : null,
      max: series.length ? Math.max(...series.map((s) => s[1])) : null,
      avg: series.length ? series.reduce((a, s) => a + s[1], 0) / series.length : null,
    };
  }

  /** fresh numeric state of every device → history rows */
  async sampleAll(ctx) {
    const list = this._devices || [];
    if (!list.length) return;
    const now = Date.now();
    const rows = [];
    for (const d of list) {
      const st = this._state[d.friendly_name];
      if (st) rows.push({ id: d.ieee_address, t: now, status: st });
    }
    this.recordSamples(ctx, rows);
  }

  // ---------- groups & scenes ----------

  scenes(ctx) {
    const out = [];
    for (const g of this._groups || []) {
      for (const sc of g.scenes || []) {
        out.push({
          id: `${g.friendly_name}#${sc.id}`,
          name: `${g.friendly_name} — ${sc.name || sc.id}`,
          group: g.friendly_name,
          sceneId: sc.id,
          enabled: true,
        });
      }
    }
    return out;
  }

  async runScene(ctx, scene) {
    const cfg = this.cfg(ctx);
    const client = await this.awaitOnline(ctx);
    client.publish(`${cfg.base}/${scene.group}/set`, JSON.stringify({ scene_recall: scene.sceneId }));
    ctx.publish?.('zigbee.scene', { sceneId: scene.id, name: scene.name });
  }

  // ---------- background tick ----------

  warmup(ctx) {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      const cfg = this.cfg(ctx);
      if (!cfg.ready) return; // silent until configured
      try { this.client(ctx); } catch { /* logged by the client itself */ }
      // history sampling every 5 minutes + a daily prune pass
      if (!this._lastSample || Date.now() - this._lastSample >= SAMPLE_MS) {
        this._lastSample = Date.now();
        this.sampleAll(ctx).catch((err) => ctx.logger?.warn?.(`history sample: ${err.message}`));
        this.pruneHistory(ctx).catch((err) => ctx.logger?.warn?.(`history prune: ${err.message}`));
      }
    }, POLL_MS);
    this.timer.unref?.();
  }

  // ---------- the tool ----------

  async execute(args, ctx) {
    try {
      // small models invent synonyms for the device argument (place/room/…)
      // — merge them so the strict core validation never rejects a correct
      // intent; device wins over its aliases
      for (const alias of ['place', 'room', 'location']) {
        if (args?.[alias] && !args?.device) args = { ...args, device: args[alias] };
      }
      // keyword matchers (mock provider) may find the tool but leave `action`
      // empty — infer it from the rest of the args
      if (!args?.action) {
        if (args?.command) args = { ...args, action: 'control' };
        else if (args?.sceneId) args = { ...args, action: 'trigger' };
        else if (args?.dpCode) args = { ...args, action: 'dp' };
        else if (args?.device) args = { ...args, action: 'value' };
        else if (args?.query) args = { ...args, action: 'devices' };
      }
      switch (args?.action) {
        case 'devices': return await this.actDevices(ctx, args);
        case 'value': return await this.actValue(ctx, args);
        case 'control': return await this.actControl(ctx, args);
        case 'status': return await this.actStatus(ctx, args);
        case 'scenes': return await this.actScenes(ctx, args);
        case 'trigger': return await this.actTrigger(ctx, args);
        case 'permit': return await this.actPermit(ctx, args);
        case 'dp': return await this.actDp(ctx, args);
        default:
          return { success: false, error: `unknown action "${args?.action}" — use devices, control, status, scenes, trigger, permit or dp` };
      }
    } catch (err) {
      return { success: false, error: err?.message || String(err) };
    }
  }

  findDevice(ctx, name, list) {
    const d = this.match(list, name, this.aliases(ctx));
    return d || null;
  }

  missError(list, name, aliases) {
    return `no Zigbee device matching "${name}" — closest: ${this.suggestions(list, name, aliases).join(', ')}`;
  }

  /**
   * spoken sensor reading: "Kitchen: temperature 24.7°." — the answer the
   * assistant passes to TTS. Prefers the user's reading kind ("temperature"),
   * exact `dpCode`, else all sensor readings in READING_FAMILIES order.
   */
  async actValue(ctx, args) {
    const name = String(args?.device || '').trim();
    if (!name) return { success: false, error: 'value needs a device or room name' };
    const list = await this.devices(ctx);
    const aliases = this.aliases(ctx);
    const d = this.findDevice(ctx, name, list);
    if (!d) return { success: false, error: this.missError(list, name, aliases) };
    const label = this.showName(aliases, { id: d.ieee_address, name: d.friendly_name }).name;
    if (!this.onlineOf(d)) {
      return { success: false, error: `"${label}" is offline — no reading right now` };
    }
    const st = { ...(this._state[d.friendly_name] || {}) };
    delete st._t;
    const lang = lg(args);
    const readings = [];
    const wanted = String(args?.reading || '').trim().toLowerCase();
    if (args?.dpCode && st[args.dpCode] !== undefined && Number.isFinite(Number(st[args.dpCode]))) {
      const code = args.dpCode;
      const fam = Object.keys(READING_FAMILIES).find((f) => READING_FAMILIES[f].codes.includes(code));
      readings.push({ code, label: fam ? READING_FAMILIES[fam].label : code, value: Number(st[code]), unit: fam ? READING_FAMILIES[fam].unit : '' });
    } else {
      // the asked kind resolves through the multilingual word list — an
      // UNKNOWN word answers nothing (honest) instead of every family
      const famKey = readingFamily(wanted);
      if (!wanted || famKey) {
        const famMatches = (fam) => !famKey || fam === famKey;
        for (const [fam, spec] of Object.entries(READING_FAMILIES)) {
          if (!famMatches(fam)) continue;
          const code = spec.codes.find((c) => st[c] !== undefined && typeof st[c] !== 'boolean' && Number.isFinite(Number(st[c])));
          if (code) readings.push({ code, label: spec.label, value: Number(st[code]), unit: spec.unit });
        }
        // "how much is it consuming right now" on a meter-only device (or the
        // reverse) — walk the related-chain with an honest wording
        let hop = famKey;
        for (let depth = 0; !readings.length && depth < 3; depth++) {
          const next = { energy: 'power', power: 'energy', consumption: 'energy', usage: 'energy' }[hop];
          if (!next) break;
          const spec = READING_FAMILIES[next];
          const code = spec.codes.find((c) => st[c] !== undefined && typeof st[c] !== 'boolean' && Number.isFinite(Number(st[c])));
          if (code) {
            const rlabel = next === 'power' ? 'R_POWER_NOW' : 'R_ENERGY_METER';
            readings.push({ code, label: rlabel, value: Number(st[code]), unit: spec.unit });
          }
          hop = next;
        }
      }
    }
    if (!readings.length) {
      return { success: false, error: `"${label}" reports no sensor reading${wanted ? ` for "${wanted}"` : ''} — its properties: ${Object.keys(st).slice(0, 6).join(', ')}` };
    }
    const parts = readings.map((r) => `${say(lang, r.label)} ${Math.round(r.value * 100) / 100}${r.unit}`);
    ctx.publish?.('zigbee.value', { deviceId: d.ieee_address, name: label, readings });
    return {
      success: true,
      message: `${label}: ${parts.join(', ')}.`,
      data: { device: { id: d.ieee_address, name: label }, readings },
    };
  }

  async actDevices(ctx, args) {
    const list = await this.devices(ctx);
    const aliases = this.aliases(ctx);
    let rows = list.map((d) => this.summarize(ctx, d));
    const raw = String(args?.query || '').trim();
    if (raw) rows = rows.filter((d) => norm(`${d.name} ${d.orig} ${d.type} ${d.model || ''} ${d.vendor || ''}`).includes(norm(raw)));
    if (!rows.length) {
      return { success: false, error: raw ? `no Zigbee device matching "${raw}"` : 'the Zigbee network has no devices yet — pair them in the Zigbee2MQTT frontend' };
    }
    return { success: true, message: `${say(lg(args), 'DEVICES_TITLE')}${rows.map((d) => `${d.name}${d.online ? '' : say(lg(args), 'OFFLINE_MARK')}`).join(', ')}.`, data: { devices: rows } };
  }

  async actControl(ctx, args) {
    const name = String(args?.device || '').trim();
    const command = String(args?.command || '').trim().toLowerCase();
    if (!name) return { success: false, error: 'control needs a device name' };
    if (!command) return { success: false, error: 'control needs a command (on, off, toggle, brightness, color_temp, color, position, speed, temp, mode, lock, unlock, open, close)' };
    const list = await this.devices(ctx);
    const aliases = this.aliases(ctx);
    const d = this.findDevice(ctx, name, list);
    if (!d) return { success: false, error: this.missError(list, name, aliases) };
    // AI permission gate (docs/architecture.md "AI permissions & consent"):
    // actuation on the RESOLVED device asks the user (allow / ask each
    // time / deny, per user + device) — ctx.confirm is absent on cores
    // without the gate and the call then behaves as before. Plugin
    // pseudouser calls (a scenario cascade acting on devices) are the
    // user's own will — they run without the gate (ctx.aiCall is false).
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: d.ieee_address, name: d.friendly_name });
    const summary0 = this.summarize(ctx, d);
    if (!summary0.online && !['open', 'close'].includes(command)) {
      return { success: false, error: `"${summary0.name}" is offline right now` };
    }
    const payload = this.mapCommand(d, command, args?.value, args?.outlet);
    if (!payload) {
      return { success: false, error: `command "${command}" is not available on "${summary0.name}" — the dp action writes raw properties` };
    }
    await this.set(ctx, d, payload);
    const summary = this.summarize(ctx, d);
    ctx.publish?.('zigbee.device', { deviceId: d.ieee_address, name: summary.name, status: summary.status });
    const val = args?.value !== undefined && args?.value !== '' ? ` ${args.value}` : '';
    return { success: true, message: say(lg(args), 'CMD_DONE', { name: summary.name, command, val }), data: { device: summary } };
  }

  async actStatus(ctx, args) {
    const name = String(args?.device || '').trim();
    if (!name) return { success: false, error: 'status needs a device name' };
    const list = await this.devices(ctx);
    const aliases = this.aliases(ctx);
    const d = this.findDevice(ctx, name, list);
    if (!d) return { success: false, error: this.missError(list, name, aliases) };
    const st = { ...(this._state[d.friendly_name] || {}) };
    delete st._t;
    const detail = {
      ...this.summarize(ctx, d),
      dpCodes: this.featureMap(d.definition?.exposes),
    };
    return { success: true, message: say(lg(args), 'DEV_IS', { name: detail.name, online: detail.online ? say(lg(args), 'ONLINE') : say(lg(args), 'OFFLINE'), type: detail.type }), data: { device: detail, status: st } };
  }

  actScenes(ctx, args) {
    const rows = this.scenes(ctx);
    if (!rows.length) return { success: false, error: 'no group scenes found — create scenes in the Zigbee2MQTT frontend or bind a remote' };
    return { success: true, message: `${say(lg(args), 'SCENES_TITLE')}${rows.map((s) => s.name).join(', ')}.`, data: { scenes: rows } };
  }

  async actTrigger(ctx, args) {
    const want = String(args?.sceneId || '').trim();
    if (!want) return { success: false, error: 'trigger needs a sceneId (from the scenes action)' };
    const all = this.scenes(ctx);
    const sc = all.find((s) => s.id === want || String(s.sceneId) === want)
      || all.find((s) => norm(s.name) === norm(want))
      || all.find((s) => norm(s.name).includes(norm(want)));
    if (!sc) {
      return { success: false, error: `no Zigbee scene matching "${want}" — available: ${all.slice(0, 5).map((s) => s.name).join(', ')}` };
    }
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: sc.id, name: sc.name });
    await this.runScene(ctx, sc);
    return { success: true, message: say(lg(args), 'SCENE_RUN', { name: sc.name }), data: { scene: sc } };
  }

  async actPermit(ctx, args) {
    if (!ctx.user || ctx.user.role !== 'admin') {
      return { success: false, error: 'permit join is admin-only' };
    }
    const seconds = Math.max(10, Math.min(254, Number(args?.value) || 60));
    const cfg = this.cfg(ctx);
    const client = await this.awaitOnline(ctx);
    client.publish(`${cfg.base}/bridge/request/permit_join`, JSON.stringify({ time: seconds }));
    ctx.publish?.('zigbee.join', { seconds });
    return { success: true, message: say(lg(args), 'PERMIT_ON', { s: seconds }), data: { seconds } };
  }

  async actDp(ctx, args) {
    if (!ctx.user || ctx.user.role !== 'admin') {
      return { success: false, error: 'raw property writes are admin-only' };
    }
    const name = String(args?.device || '').trim();
    const code = String(args?.dpCode || '').trim();
    if (!name) return { success: false, error: 'dp needs a device name' };
    if (!code) return { success: false, error: 'dp needs a dpCode' };
    if (args?.dpValue === undefined) return { success: false, error: 'dp needs a dpValue' };
    let value = args.dpValue;
    if (typeof value === 'string' && /^(true|false)$/i.test(value.trim())) value = value.trim().toLowerCase() === 'true';
    else if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) value = Number(value);
    const list = await this.devices(ctx);
    const aliases = this.aliases(ctx);
    const d = this.findDevice(ctx, name, list);
    if (!d) return { success: false, error: this.missError(list, name, aliases) };
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: d.ieee_address, name: d.friendly_name });
    await this.set(ctx, d, { [code]: value });
    ctx.publish?.('zigbee.device', { deviceId: d.ieee_address, name: this.showName(aliases, { id: d.ieee_address, name: d.friendly_name }).name, status: this._state[d.friendly_name] || {} });
    return { success: true, message: say(lg(args), 'SET_DONE', { name: this.showName(aliases, { id: d.ieee_address, name: d.friendly_name }).name, code, value: JSON.stringify(value) }), data: { device: d.ieee_address, code, value } };
  }

  // ---------- plugin routes ----------

  /**
   * Runtime dashboard widgets: one chart card per device with sensor
   * readings (merged with the manifest's static `quick-devices` widget by
   * the /dashboard route). Serves the in-memory state — never a network
   * round-trip — so the widget registry stays cheap.
   */
  static SENSOR_CODES =
    /^(temperature|local_temperature|humidity|illuminance|illuminance_lux|pressure|voltage|current|power|energy|consumption|battery)$/;

  async widgets(ctx) {
    if (!this._devices) return [];
    const cards = [];
    for (const d of this._devices) {
      if (d.type === 'Coordinator' || d.disabled) continue;
      let hasReadings = false;
      try {
        const st = this._state[d.friendly_name] || {};
        hasReadings = Object.keys(st).some(
          (k) => ZigbeePlugin.SENSOR_CODES.test(k) && Number.isFinite(Number(st[k]))
        );
      } catch { /* skip the card on a summarize failure */ }
      if (!hasReadings) continue;
      const label = this.showName(this.aliases(ctx), { id: d.ieee_address, name: d.friendly_name }).name;
      cards.push({
        id: `device-${d.ieee_address}`,
        title: label,
        entry: `widgets/device.html?dev=${encodeURIComponent(d.ieee_address)}`,
        size: [2, 2],
        min: [2, 2],
        max: [2, 2],
        settings: true,
      });
      if (cards.length >= 12) break;
    }
    return cards;
  }

  routes(ctx) {
    return [
      { method: 'GET', path: '/config', role: 'admin', handler: async (req, res) => {
        const cfg = this.cfg(ctx);
        const client = this._client;
        res.json({
          ready: cfg.ready,
          config: this.masks(cfg),
          connected: Boolean(client && client.connected),
          info: this._info ? { version: this._info.version, permitJoin: Boolean(this._info.permit_join), network: this._info.network || null } : null,
        });
      } },
      { method: 'PUT', path: '/config', role: 'admin', handler: async (req, res) => {
        const cfg = this.saveConfig(ctx, req.body || {});
        res.json({ ready: cfg.ready, config: this.masks(cfg) });
      } },
      { method: 'DELETE', path: '/config', role: 'admin', handler: async (req, res) => {
        ctx.sqlStore('config').set('data', {});
        this.disconnect();
        this._devices = null;
        this._groups = null;
        this._info = null;
        this._state = {};
        this._avail = {};
        const cfg = this.cfg(ctx);
        res.json({ ready: cfg.ready, config: this.masks(cfg) });
      } },
      { method: 'GET', path: '/test', role: 'admin', handler: async (req, res) => {
        const cfg = this.cfg(ctx);
        if (!cfg.ready) { res.status(400).json({ error: 'the MQTT broker URL is not set — save the config first' }); return; }
        try {
          const client = this.client(ctx);
          // retained announcements arrive right after the SUBACK
          for (let i = 0; i < 60 && !this._devices; i++) await new Promise((r) => setTimeout(r, 100));
          if (!client.connected) throw new Error('the client did not connect — check the broker URL/credentials');
          res.json({
            ok: true,
            connected: true,
            devices: (this._devices || []).filter((d) => d.type !== 'Coordinator' && !d.disabled).length,
            base: cfg.base,
            version: this._info?.version || null,
          });
        } catch (err) {
          res.status(502).json({ ok: false, error: err.message });
        }
      } },
      { method: 'GET', path: '/devices', role: 'user', handler: async (req, res) => {
        try {
          const list = await this.devices(ctx);
          // slim persisted copy for the runtime widget cards — they must
          // survive a restart and stay addable while the broker is offline
          const aliases = this.aliases(ctx);
          ctx.sqlStore('widget-cards').set('devices', list.map((d) => ({
            id: d.ieee_address,
            name: this.showName(aliases, { id: d.ieee_address, name: d.friendly_name }).name,
          })));
          res.json({ devices: list.map((d) => this.summarize(ctx, d)) });
        } catch (err) {
          res.status(502).json({
            error: err.message,
            lastKnown: ctx.sqlStore('widget-cards').get('devices') || [],
          });
        }
      } },
      { method: 'GET', path: '/device/:id', role: 'user', handler: async (req, res) => {
        try {
          const d = (this._devices || []).find((x) => x.ieee_address === req.params.id);
          if (!d) { res.status(404).json({ error: `no device "${req.params.id}" on the Zigbee network` }); return; }
          const st = { ...(this._state[d.friendly_name] || {}) };
          delete st._t;
          res.json({ device: { ...this.summarize(ctx, d), properties: this.featureMap(d.definition?.exposes) }, status: st });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'GET', path: '/device/:id/history', role: 'user', handler: async (req, res) => {
        try {
          const id = req.params.id;
          const now = Date.now();
          const to = Number(req.query.to) || now;
          const from = Number(req.query.from) || to - 7 * 24 * 3600 * 1000;
          const span = to - from;
          const bucket = Number(req.query.bucket);
          const auto = span <= 2 * 86400000 ? 900000 : span <= 8 * 86400000 ? 1800000 : span <= 45 * 86400000 ? 3600000 : span <= 180 * 86400000 ? 6 * 3600000 : 86400000;
          const bucketMs = [300000, 900000, 1800000, 3600000, 6 * 3600000, 86400000, 30 * 86400000].includes(bucket) ? bucket : auto;
          const samples = this.readSamples(ctx, id, from, to);
          const codes = new Set();
          for (const s of samples) for (const c of Object.keys(s[1])) codes.add(c);
          const code = req.query.code && codes.has(req.query.code)
            ? req.query.code
            : ([...codes].find((c) => c === 'power') || [...codes][0]);
          if (!code || !codes.has(code)) {
            res.json({ empty: true, codes: [...codes], bucketMs, samples: samples.length });
            return;
          }
          const agg = this.aggregate(samples, code, bucketMs, from, to);
          res.json({ code, ...agg, bucketMs, from, to, sampleCount: samples.length, codes: [...codes] });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/control', role: 'user', handler: async (req, res) => {
        try {
          const r = await this.actControl(ctx, req.body || {});
          if (!r.success) { res.status(400).json({ error: r.error }); return; }
          res.json({ ok: true, message: r.message, device: r.data?.device });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'PUT', path: '/device/:id/name', role: 'user', handler: async (req, res) => {
        try {
          const name = String(req.body?.name || '').trim();
          if (name.length > 60) { res.status(400).json({ error: 'name too long (max 60 characters)' }); return; }
          const store = ctx.sqlStore('aliases');
          const data = store.get('data') || {};
          if (name) data[req.params.id] = name;
          else delete data[req.params.id]; // empty = back to the gateway's own name
          store.set('data', data);
          res.json({ ok: true, name: name || null });
        } catch (err) {
          res.status(500).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/refresh', role: 'user', handler: async (req, res) => {
        try {
          this.disconnect();
          const client = this.client(ctx);
          for (let i = 0; i < 60 && !this._devices; i++) await new Promise((r) => setTimeout(r, 100));
          if (!client.connected) throw new Error('the client did not connect — check the broker URL/credentials');
          res.json({ ok: true, devices: (this._devices || []).filter((d) => d.type !== 'Coordinator').length });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/permit', role: 'admin', handler: async (req, res) => {
        try {
          const r = await this.actPermit(ctx, { value: req.body?.seconds, language: req.body?.language });
          if (!r.success) { res.status(400).json({ error: r.error }); return; }
          res.json({ ok: true, message: r.message, seconds: r.data.seconds });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'GET', path: '/groups', role: 'user', handler: async (req, res) => {
        try {
          if (!this._groups) { res.json({ groups: [] }); return; }
          res.json({ groups: this._groups.map((g) => ({ id: g.id, name: g.friendly_name, scenes: g.scenes || [] })) });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/trigger', role: 'user', handler: async (req, res) => {
        try {
          const r = await this.actTrigger(ctx, req.body || {});
          if (!r.success) { res.status(400).json({ error: r.error }); return; }
          res.json({ ok: true, message: r.message });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/device/:id/commands', role: 'admin', handler: async (req, res) => {
        try {
          const d = (this._devices || []).find((x) => x.ieee_address === req.params.id);
          if (!d) { res.status(404).json({ error: `no device "${req.params.id}" on the Zigbee network` }); return; }
          const payload = req.body?.payload;
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            res.status(400).json({ error: 'body needs "payload": {property: value}' });
            return;
          }
          await this.set(ctx, d, payload);
          res.json({ ok: true, status: this._state[d.friendly_name] || {} });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
    ];
  }
}

module.exports = new ZigbeePlugin();

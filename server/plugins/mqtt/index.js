const mqtt = require('mqtt');

const DEFAULT_URL = 'mqtt://mosquitto:1883'; // the shipped mosquitto sidecar
const POLL_MS = 60 * 1000; // warmup tick: keeps the MQTT connection alive + samples history
const SAMPLE_MS = 5 * 60 * 1000; // history sampling interval
const RETAIN_DAYS = 370; // history retention (a year + slack)
const CANDIDATE_CAP = 50; // discovery buffer size (most recent topics win)
const POWER_CODES = ['power']; // instantaneous watts → energy integration
const COUNTER_CODES = ['energy', 'consumption']; // accumulating meters (already kWh)

/** write-channel suffixes — a command topic (ours or a firmware's), never a state */
const WRITE_SUFFIXES = new Set(['set', 'get', 'cmd', 'command']);
/** JSON keys that mark a payload as device state for the discovery —
 *  everything else on the broker is noise (apps, bridges, debug feeds) */
const KNOWN_KEYS = new Set([
  'state', 'brightness', 'position', 'color', 'color_temp', 'fan_mode', 'preset',
  'temperature', 'local_temperature', 'humidity', 'illuminance', 'illuminance_lux',
  'pressure', 'voltage', 'current', 'power', 'energy', 'consumption', 'battery',
  'contact', 'motion', 'occupancy', 'smoke', 'water_leak', 'co2', 'pm25',
  'soil_moisture', 'target_temperature',
]);
/** default JSON keys of a device payload (per device overridable) */
const DEFAULT_KEYS = {
  state: 'state',
  brightness: 'brightness',
  position: 'position',
  color: 'color',
  color_temp: 'color_temp',
  setpoint: 'target_temperature',
};
const KEY_FIELDS = Object.keys(DEFAULT_KEYS);

/** sensor families the spoken `value` action answers from, in reply order —
 *  `label` is a PHRASES key, translated at say-time per the pipeline language.
 *  MQTT devices report REAL units (°C, %, lx, hPa, V/A/W/kWh) — no scaling. */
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
 *  it (en is the fallback). Device NAMES stay as the user named them. */
const PHRASES = {
  en: {
    DEVICES_TITLE: 'MQTT devices: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — done.',
    DEV_IS: '{name} is {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    PUBLISH_DONE: '{topic}: {payload} — published.',
    LEARN_TITLE: 'Discovered MQTT topics: ',
    R_TEMPERATURE: 'temperature', R_HUMIDITY: 'humidity', R_ILLUMINANCE: 'illuminance',
    R_PRESSURE: 'pressure', R_VOLTAGE: 'voltage', R_CURRENT: 'current',
    R_POWER: 'current power', R_ENERGY: 'energy meter total (kWh)', R_BATTERY: 'battery',
    R_POWER_NOW: 'current power (consumption right now)',
    R_ENERGY_METER: 'energy meter total (not the current draw)',
  },
  ru: {
    DEVICES_TITLE: 'MQTT-устройства: ', OFFLINE_MARK: ' (офлайн)',
    CMD_DONE: '{name}: {command}{val} — готово.',
    DEV_IS: '{name} {online} ({type}).',
    ONLINE: 'в сети', OFFLINE: 'офлайн',
    PUBLISH_DONE: '{topic}: {payload} — опубликовано.',
    LEARN_TITLE: 'Найденные MQTT-топики: ',
    R_TEMPERATURE: 'температура', R_HUMIDITY: 'влажность', R_ILLUMINANCE: 'освещённость',
    R_PRESSURE: 'давление', R_VOLTAGE: 'напряжение', R_CURRENT: 'ток',
    R_POWER: 'мощность сейчас', R_ENERGY: 'счётчик энергии (кВт·ч)', R_BATTERY: 'батарея',
    R_POWER_NOW: 'мощность сейчас (потребление прямо сейчас)',
    R_ENERGY_METER: 'счётчик энергии (не текущее потребление)',
  },
  es: {
    DEVICES_TITLE: 'Dispositivos MQTT: ', OFFLINE_MARK: ' (desconectado)',
    CMD_DONE: '{name}: {command}{val} — hecho.',
    DEV_IS: '{name} está {online} ({type}).',
    ONLINE: 'en línea', OFFLINE: 'desconectado',
    PUBLISH_DONE: '{topic}: {payload} — publicado.',
    LEARN_TITLE: 'Temas MQTT descubiertos: ',
    R_TEMPERATURE: 'temperatura', R_HUMIDITY: 'humedad', R_ILLUMINANCE: 'iluminancia',
    R_PRESSURE: 'presión', R_VOLTAGE: 'voltaje', R_CURRENT: 'corriente',
    R_POWER: 'potencia actual', R_ENERGY: 'contador de energía total (kWh)', R_BATTERY: 'batería',
    R_POWER_NOW: 'potencia actual (consumo ahora mismo)',
    R_ENERGY_METER: 'contador de energía (no el consumo actual)',
  },
  de: {
    DEVICES_TITLE: 'MQTT-Geräte: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — erledigt.',
    DEV_IS: '{name} ist {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    PUBLISH_DONE: '{topic}: {payload} — veröffentlicht.',
    LEARN_TITLE: 'Gefundene MQTT-Topics: ',
    R_TEMPERATURE: 'Temperatur', R_HUMIDITY: 'Luftfeuchtigkeit', R_ILLUMINANCE: 'Beleuchtungsstärke',
    R_PRESSURE: 'Luftdruck', R_VOLTAGE: 'Spannung', R_CURRENT: 'Strom',
    R_POWER: 'aktuelle Leistung', R_ENERGY: 'Energiezähler gesamt (kWh)', R_BATTERY: 'Batterie',
    R_POWER_NOW: 'aktuelle Leistung (Verbrauch gerade jetzt)',
    R_ENERGY_METER: 'Energiezähler gesamt (nicht der aktuelle Verbrauch)',
  },
  pl: {
    DEVICES_TITLE: 'Urządzenia MQTT: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — zrobione.',
    DEV_IS: '{name} jest {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    PUBLISH_DONE: '{topic}: {payload} — opublikowano.',
    LEARN_TITLE: 'Odkryte tematy MQTT: ',
    R_TEMPERATURE: 'temperatura', R_HUMIDITY: 'wilgotność', R_ILLUMINANCE: 'natężenie światła',
    R_PRESSURE: 'ciśnienie', R_VOLTAGE: 'napięcie', R_CURRENT: 'prąd',
    R_POWER: 'moc teraz', R_ENERGY: 'licznik energii (kWh)', R_BATTERY: 'bateria',
    R_POWER_NOW: 'moc teraz (pobór w tej chwili)',
    R_ENERGY_METER: 'licznik energii (nie aktualny pobór)',
  },
  fr: {
    DEVICES_TITLE: 'Appareils MQTT : ', OFFLINE_MARK: ' (hors ligne)',
    CMD_DONE: '{name} : {command}{val} — fait.',
    DEV_IS: '{name} est {online} ({type}).',
    ONLINE: 'en ligne', OFFLINE: 'hors ligne',
    PUBLISH_DONE: '{topic} : {payload} — publié.',
    LEARN_TITLE: 'Topics MQTT découverts : ',
    R_TEMPERATURE: 'température', R_HUMIDITY: 'humidité', R_ILLUMINANCE: 'éclairement',
    R_PRESSURE: 'pression', R_VOLTAGE: 'tension', R_CURRENT: 'courant',
    R_POWER: 'puissance actuelle', R_ENERGY: "compteur d'énergie total (kWh)", R_BATTERY: 'batterie',
    R_POWER_NOW: 'puissance actuelle (consommation en ce moment)',
    R_ENERGY_METER: "compteur d'énergie (pas la consommation actuelle)",
  },
  nl: {
    DEVICES_TITLE: 'MQTT-apparaten: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — gedaan.',
    DEV_IS: '{name} is {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    PUBLISH_DONE: '{topic}: {payload} — gepubliceerd.',
    LEARN_TITLE: 'Gevonden MQTT-topics: ',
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

function slugify(name) {
  const s = norm(name).replace(/ /g, '-');
  return s.replace(/[^a-z0-9-]/g, '').slice(0, 60);
}

class MqttPlugin {
  constructor() {
    this.timer = null;
    this._client = null;
    this._clientFactory = null; // test hook: (url, opts) -> client; default mqtt.connect
    this._defs = null; // device definitions (db-backed cache)
    this._state = {}; // device id → live state object (merged)
    this._avail = {}; // device id → boolean (only devices with an availTopic)
    this._candidates = {}; // topic → { topic, sample, keys, seen, last }
    this._lastSample = 0;
    this._boundMessage = null;
  }

  // ---------- configuration ----------

  cfg(ctx) {
    const stored = ctx.sqlStore('config').get('data') || {};
    const env = {
      url: ctx.env?.MQTT_URL || process.env.MQTT_URL || '',
      username: ctx.env?.MQTT_USERNAME || process.env.MQTT_USERNAME || '',
      password: ctx.env?.MQTT_PASSWORD || process.env.MQTT_PASSWORD || '',
    };
    const cfg = {
      url: stored.url || env.url || DEFAULT_URL,
      username: stored.username || env.username || '',
      password: stored.password || env.password || '',
    };
    cfg.ready = Boolean(cfg.url);
    return cfg;
  }

  masks(cfg) {
    return { url: cfg.url, username: cfg.username, password: mask(cfg.password) };
  }

  saveConfig(ctx, patch) {
    const store = ctx.sqlStore('config');
    const data = store.get('data') || {};
    for (const key of ['url', 'username']) {
      if (patch[key] !== undefined) data[key] = String(patch[key] || '').trim();
    }
    if (patch.password) data.password = patch.password; // empty = keep the stored one
    store.set('data', data);
    this.disconnect(); // a new config reconnects with fresh credentials
    return this.cfg(ctx);
  }

  // ---------- device definitions (the local registry) ----------

  /** There is no gateway announcing devices on a raw broker: the registry is
   *  the db. Reads never touch the network, so the device list survives a
   *  dead broker and answers instantly. */
  definitions(ctx) {
    if (!this._defs) this._defs = ctx.sqlStore('devices').get('data') || [];
    return this._defs;
  }

  saveDefinitions(ctx, list) {
    this._defs = list;
    ctx.sqlStore('devices').set('data', list);
  }

  /** validate + add one definition; returns the stored device */
  addDefinition(ctx, body) {
    const list = [...this.definitions(ctx)];
    const def = this.validateDefinition(body, list, null);
    list.push(def);
    this.saveDefinitions(ctx, list);
    return def;
  }

  updateDefinition(ctx, id, body) {
    const list = this.definitions(ctx);
    const idx = list.findIndex((d) => d.id === id);
    if (idx < 0) throw new Error(`no device "${id}" in the registry`);
    const merged = this.validateDefinition({ ...list[idx], ...body }, list, id);
    list[idx] = merged;
    this.saveDefinitions(ctx, list);
    return merged;
  }

  removeDefinition(ctx, id) {
    const list = this.definitions(ctx);
    const idx = list.findIndex((d) => d.id === id);
    if (idx < 0) throw new Error(`no device "${id}" in the registry`);
    list.splice(idx, 1);
    this.saveDefinitions(ctx, list);
    delete this._state[id];
    delete this._avail[id];
    return true;
  }

  /** shape/validate one definition; `selfId` is excluded from uniqueness checks */
  validateDefinition(body, list, selfId) {
    const name = String(body?.name || '').trim();
    if (!name) throw new Error('a device needs a name');
    if (name.length > 60) throw new Error('name too long (max 60 characters)');
    const stateTopic = String(body?.stateTopic || '').trim();
    if (!stateTopic) throw new Error('a device needs a state topic (where it publishes its state)');
    for (const t of [stateTopic, body?.commandTopic, body?.availTopic]) {
      if (t && /[+#]/.test(String(t))) throw new Error('topics must not contain wildcards (+/#)');
    }
    const format = body?.format === 'plain' ? 'plain' : 'json';
    let id = String(body?.id || '').trim().toLowerCase() || slugify(name);
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
      throw new Error('id must be a short slug: letters, digits, - and _ (it is generated from the name when empty)');
    }
    if (list.some((d) => d.id === id && d.id !== selfId)) {
      // make it unique instead of failing — the slug derives from the name
      let n = 2;
      while (list.some((d) => d.id === `${id}-${n}` && d.id !== selfId)) n += 1;
      id = `${id}-${n}`;
    }
    const def = {
      id,
      name,
      stateTopic,
      format,
    };
    const commandTopic = String(body?.commandTopic || '').trim();
    if (commandTopic) def.commandTopic = commandTopic; // optional: read-only sensors need none
    const availTopic = String(body?.availTopic || '').trim();
    if (availTopic) def.availTopic = availTopic;
    if (body?.keys && typeof body.keys === 'object' && !Array.isArray(body.keys)) {
      const keys = {};
      for (const f of KEY_FIELDS) {
        const v = String(body.keys[f] || '').trim();
        if (v) keys[f] = v;
      }
      if (Object.keys(keys).length) def.keys = keys;
    }
    if (body?.onPayload !== undefined && String(body.onPayload) !== '') def.onPayload = String(body.onPayload);
    if (body?.offPayload !== undefined && String(body.offPayload) !== '') def.offPayload = String(body.offPayload);
    const bmax = Number(body?.brightnessMax);
    if (Number.isFinite(bmax) && bmax > 0) def.brightnessMax = bmax;
    if (Array.isArray(body?.colorTempRange) && body.colorTempRange.length === 2
      && body.colorTempRange.every((x) => Number.isFinite(Number(x)))) {
      const [mn, mx] = body.colorTempRange.map(Number);
      if (mx > mn) def.colorTempRange = [mn, mx];
    }
    return def;
  }

  keysOf(d) {
    return { ...DEFAULT_KEYS, ...(d.keys || {}) };
  }

  deviceById(id) {
    return this._defs?.find((d) => d.id === id) || null;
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
  client(ctx) {
    const cfg = this.cfg(ctx);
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
      // the whole broker: device topics can live anywhere on the tree
      client.subscribe('#', { qos: 0 }, (err) => {
        if (err) ctx.logger?.warn?.(`mqtt subscribe: ${err.message}`);
      });
    });
    client.on('error', (err) => ctx.logger?.warn?.(`mqtt MQTT: ${err.message}`));
    client.on('close', () => { /* the mqtt lib auto-reconnects */ });
    this._boundMessage = (topic, payload) => {
      try { this.onMessage(ctx, this.cfg(ctx), topic, payload); } catch (err) {
        ctx.logger?.warn?.(`mqtt message: ${err.message}`);
      }
    };
    client.on('message', this._boundMessage);
    return client;
  }

  /** route one inbound topic into the caches (also the test surface) */
  onMessage(ctx, cfg, topic, payload) {
    if (!topic || topic.startsWith('$')) return; // $SYS and friends are broker internals
    const s = String(payload);
    let known = false;
    for (const d of this.definitions(ctx)) {
      if (d.availTopic && topic === d.availTopic) {
        this._avail[d.id] = MqttPlugin.parseAvail(s);
        known = true;
      }
      if (topic === d.stateTopic) {
        this.applyState(d, s);
        known = true;
      }
    }
    if (!known) this.noteCandidate(topic, s);
  }

  static parseAvail(s) {
    let v = s;
    try {
      const j = JSON.parse(s);
      v = typeof j === 'string' ? j : (j?.state ?? j?.availability);
    } catch { /* plain string stays as-is */ }
    return v === 'online' || v === true || v === 'true';
  }

  /** merge one state payload into the device's live state */
  applyState(d, s) {
    if (d.format === 'plain') {
      let v = s;
      const n = Number(s);
      if (String(s).trim() !== '' && !Number.isNaN(n)) v = n;
      this._state[d.id] = { ...(this._state[d.id] || {}), value: v, _t: Date.now() };
      return;
    }
    let j = safeJson(s);
    if (typeof j === 'boolean' || typeof j === 'number') j = { [this.keysOf(d).state]: j }; // bare scalar → the state key
    if (!j || typeof j !== 'object' || Array.isArray(j)) return;
    this._state[d.id] = { ...(this._state[d.id] || {}), ...j, _t: Date.now() };
  }

  /** an unregistered topic with recognizable device state → discovery candidate */
  noteCandidate(topic, s) {
    const lastSeg = topic.split('/').pop().toLowerCase();
    if (WRITE_SUFFIXES.has(lastSeg)) return;
    const j = safeJson(s);
    if (!j || typeof j !== 'object' || Array.isArray(j)) return;
    const keys = Object.keys(j);
    if (!keys.some((k) => KNOWN_KEYS.has(k))) return;
    const prev = this._candidates[topic];
    this._candidates[topic] = {
      topic,
      sample: s.length > 200 ? `${s.slice(0, 200)}…` : s,
      keys,
      seen: prev?.seen || Date.now(),
      last: Date.now(),
    };
    // keep the most recent topics only
    const topics = Object.keys(this._candidates);
    if (topics.length > CANDIDATE_CAP) {
      topics.sort((a, b) => this._candidates[a].last - this._candidates[b].last);
      for (const t of topics.slice(0, topics.length - CANDIDATE_CAP)) delete this._candidates[t];
    }
  }

  /** suggested human name + command topic for a discovered state topic */
  static suggestFor(topic) {
    const parts = topic.split('/');
    const lastSeg = parts[parts.length - 1].toLowerCase();
    const nameSeg = ['state', 'status', 'tele', 'data', 'attrs'].includes(lastSeg) && parts.length > 1
      ? parts[parts.length - 2]
      : parts[parts.length - 1];
    const commandTopic = /\/(state|status)$/.test(topic)
      ? `${topic.replace(/\/(state|status)$/, '')}/set`
      : `${topic}/set`;
    return { name: nameSeg, stateTopic: topic, commandTopic };
  }

  candidates() {
    return Object.values(this._candidates).sort((a, b) => b.last - a.last);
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

  aliases(ctx) {
    return ctx.sqlStore('aliases').get('data') || {};
  }

  /** display name = alias when set; `orig` keeps the registry name */
  showName(aliases, d) {
    const a = aliases[d.id];
    return { name: a || d.name, orig: d.name };
  }

  onlineOf(d) {
    // no availTopic → unknown → count as online (never invent offline)
    return d.availTopic ? this._avail[d.id] !== false : true;
  }

  statusOf(d) {
    const st = { ...(this._state[d.id] || {}) };
    delete st._t;
    return st;
  }

  /** the control verbs this device actually supports — derived from the
   *  LAST SEEN STATE: an unknown device reports no commands yet (honest);
   *  on/off need the state key, the other verbs their own key */
  commandsOf(d) {
    if (d.format === 'plain') return ['on', 'off'];
    const st = this._state[d.id] || {};
    const K = this.keysOf(d);
    const out = [];
    const sv = st[K.state];
    if (sv !== undefined) {
      const sStr = String(sv).toUpperCase();
      if (sStr === 'LOCK' || sStr === 'UNLOCK') {
        out.push('lock', 'unlock');
      } else {
        out.push('on', 'off', 'toggle');
        if (sStr === 'OPEN' || sStr === 'CLOSE') { out.push('open'); out.push('close'); }
      }
    }
    if (st[K.brightness] !== undefined) out.push('brightness');
    if (st[K.color_temp] !== undefined) out.push('color_temp');
    if (st[K.color] !== undefined) out.push('color');
    if (st[K.position] !== undefined) {
      out.push('position');
      if (!out.includes('open')) { out.push('open'); out.push('close'); }
    }
    if (st[K.setpoint] !== undefined) out.push('temp');
    return out;
  }

  typeOf(d) {
    if (d.format === 'plain') return 'switch';
    const st = this._state[d.id] || {};
    const K = this.keysOf(d);
    const sStr = String(st[K.state] ?? '').toUpperCase();
    if (st[K.position] !== undefined) return 'cover';
    if (st[K.setpoint] !== undefined) return 'climate';
    if (sStr === 'LOCK' || sStr === 'UNLOCK') return 'lock';
    if (st[K.brightness] !== undefined || st[K.color] !== undefined) return 'light';
    if (st[K.state] !== undefined) return 'switch';
    for (const fam of Object.values(READING_FAMILIES)) {
      if (fam.codes.some((c) => st[c] !== undefined)) return 'sensor';
    }
    return 'other';
  }

  summarize(ctx, d) {
    return {
      id: d.id,
      name: this.showName(this.aliases(ctx), d).name,
      orig: d.name,
      type: this.typeOf(d),
      online: this.onlineOf(d),
      status: this.statusOf(d),
      // control verbs the device supports (empty = not seen / read-only)
      commands: this.commandsOf(d),
    };
  }

  match(list, name, aliases = {}) {
    const want = norm(name);
    if (!want) return null;
    const label = (d) => norm(aliases[d.id] || d.name);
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
    const label = (d) => aliases[d.id] || d.name;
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

  /** the on/off values a device expects, derived from its last seen state
   *  ('ON'/'OFF' strings, booleans, 1/0); fallback 'ON'/'OFF' */
  static stateValue(sv, on) {
    if (typeof sv === 'boolean') return on;
    if (typeof sv === 'number') return on ? 1 : 0;
    const s = String(sv).trim();
    const up = s.toUpperCase();
    if (up === 'ON' || up === 'OFF') return on ? 'ON' : 'OFF';
    if (s === '1' || s === '0') return on ? 1 : 0;
    return on ? 'ON' : 'OFF';
  }

  clampPct(v) {
    const num = Number(v);
    if (!Number.isFinite(num) || num < 0 || num > 100) return null;
    return num;
  }

  /** maps a voice command to ONE publish payload; null = unsupported */
  mapCommand(d, command, value) {
    const st = this._state[d.id] || {};
    const K = this.keysOf(d);

    if (d.format === 'plain') {
      switch (command) {
        case 'on': return d.onPayload ?? 'ON';
        case 'off': return d.offPayload ?? 'OFF';
        default: return null;
      }
    }

    const sv = st[K.state];
    const sStr = String(sv ?? '').toUpperCase();
    const lockish = sStr === 'LOCK' || sStr === 'UNLOCK';

    switch (command) {
      case 'on':
      case 'off':
        if (sv === undefined || lockish) return null; // no state seen → no reliable payload
        return { [K.state]: MqttPlugin.stateValue(sv, command === 'on') };
      case 'toggle':
        if (lockish) return null;
        return { [K.state]: 'TOGGLE' };
      case 'lock':
      case 'unlock':
        if (!lockish) return null;
        return { [K.state]: command === 'lock' ? 'LOCK' : 'UNLOCK' };
      case 'open':
      case 'close': {
        // covers that speak OPEN/CLOSE directly; position devices fall back
        if (sStr === 'OPEN' || sStr === 'CLOSE') {
          return { [K.state]: command === 'open' ? 'OPEN' : 'CLOSE' };
        }
        if (st[K.position] !== undefined) return { [K.position]: command === 'open' ? 100 : 0 };
        return null;
      }
      case 'brightness': {
        if (st[K.brightness] === undefined) return null;
        const pct = this.clampPct(value);
        if (pct === null) return null;
        const max = Number(d.brightnessMax) || 255;
        // percent devices (max ≤ 100) take the percent as-is
        return { [K.brightness]: max <= 100 ? Math.round(pct) : Math.max(1, Math.round((pct / 100) * max)) };
      }
      case 'color_temp': {
        if (st[K.color_temp] === undefined) return null;
        const pct = this.clampPct(value);
        if (pct === null) return null;
        if (d.colorTempRange) {
          const [min, max] = d.colorTempRange;
          return { [K.color_temp]: Math.round(min + (pct / 100) * (max - min)) };
        }
        const seen = Number(st[K.color_temp]);
        // mireds devices (values > 100): 0 = coolest … 100 = warmest
        if (seen > 100) return { [K.color_temp]: Math.round(153 + (pct / 100) * (500 - 153)) };
        return { [K.color_temp]: Math.round(pct) }; // percent device
      }
      case 'color': {
        if (st[K.color] === undefined) return null;
        const parsed = parseColor(value);
        if (!parsed) return null;
        return { [K.color]: parsed };
      }
      case 'position': {
        if (st[K.position] === undefined) return null;
        const pct = this.clampPct(value);
        if (pct === null) return null;
        return { [K.position]: Math.round(pct) };
      }
      case 'temp': {
        if (st[K.setpoint] === undefined) return null;
        const num = Number(value);
        if (!Number.isFinite(num) || num < 5 || num > 40) return null;
        return { [K.setpoint]: Math.max(5, Math.min(40, Math.round(num * 2) / 2)) };
      }
      default:
        return null;
    }
  }

  /** publish a command payload and wait for the state topic to echo it
   *  (devices report asynchronously — hence the bounded re-read) */
  async set(ctx, d, payload) {
    if (!d.commandTopic) {
      throw new Error(`"${d.name}" has no command topic configured — edit the device on the plugin page`);
    }
    const client = await this.awaitOnline(ctx);
    client.publish(d.commandTopic, typeof payload === 'string' ? payload : JSON.stringify(payload));
    const isObj = payload && typeof payload === 'object';
    const keys = isObj ? Object.keys(payload) : (d.format === 'plain' ? ['value'] : []);
    const applied = () => keys.every((k) => {
      const v = (this._state[d.id] || {})[k];
      const want = isObj ? payload[k] : payload;
      return v === undefined || String(v) === String(want);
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
    // devices report real units — no value scaling here
    let points = samples
      .map((s) => [s[0], s[1][code]])
      .filter((p) => p[1] !== undefined && p[1] !== null && Number.isFinite(Number(p[1])))
      .map((p) => [p[0], Number(p[1])]);
    // meters occasionally reset (device reboot) — count only climbs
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
  sampleAll(ctx) {
    const list = this.definitions(ctx);
    if (!list.length) return;
    const now = Date.now();
    const rows = [];
    for (const d of list) {
      const st = this._state[d.id];
      if (st) rows.push({ id: d.id, t: now, status: st });
    }
    this.recordSamples(ctx, rows);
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
        try { this.sampleAll(ctx); } catch (err) { ctx.logger?.warn?.(`history sample: ${err.message}`); }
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
        else if (args?.topic) args = { ...args, action: 'publish' };
        else if (args?.device) args = { ...args, action: 'value' };
        else if (args?.query) args = { ...args, action: 'devices' };
      }
      switch (args?.action) {
        case 'devices': return await this.actDevices(ctx, args);
        case 'value': return await this.actValue(ctx, args);
        case 'control': return await this.actControl(ctx, args);
        case 'status': return await this.actStatus(ctx, args);
        case 'learn': return await this.actLearn(ctx, args);
        case 'publish': return await this.actPublish(ctx, args);
        default:
          return { success: false, error: `unknown action "${args?.action}" — use devices, control, status, learn or publish` };
      }
    } catch (err) {
      return { success: false, error: err?.message || String(err) };
    }
  }

  findDevice(ctx, name, list) {
    return this.match(list, name, this.aliases(ctx));
  }

  missError(list, name, aliases) {
    return `no MQTT device matching "${name}" — closest: ${this.suggestions(list, name, aliases).join(', ')}`;
  }

  async actDevices(ctx, args) {
    const list = this.definitions(ctx);
    const aliases = this.aliases(ctx);
    let rows = list.map((d) => this.summarize(ctx, d));
    const raw = String(args?.query || '').trim();
    if (raw) rows = rows.filter((d) => norm(`${d.name} ${d.orig} ${d.type}`).includes(norm(raw)));
    if (!rows.length) {
      return { success: false, error: raw ? `no MQTT device matching "${raw}"` : 'no MQTT devices are defined yet — add them on the plugin page (or check the discovered topics there)' };
    }
    return { success: true, message: `${say(lg(args), 'DEVICES_TITLE')}${rows.map((d) => `${d.name}${d.online ? '' : say(lg(args), 'OFFLINE_MARK')}`).join(', ')}.`, data: { devices: rows } };
  }

  /**
   * spoken sensor reading: "Kitchen: temperature 24.7°." — the answer the
   * assistant passes to TTS. Prefers the user's reading kind ("temperature"),
   * exact `dpCode`, else all sensor readings in READING_FAMILIES order.
   */
  async actValue(ctx, args) {
    const name = String(args?.device || '').trim();
    if (!name) return { success: false, error: 'value needs a device or room name' };
    const list = this.definitions(ctx);
    const aliases = this.aliases(ctx);
    const d = this.findDevice(ctx, name, list);
    if (!d) return { success: false, error: this.missError(list, name, aliases) };
    const label = this.showName(aliases, d).name;
    if (!this.onlineOf(d)) {
      return { success: false, error: `"${label}" is offline — no reading right now` };
    }
    const st = this.statusOf(d);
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
    ctx.publish?.('mqtt.value', { deviceId: d.id, name: label, readings });
    return {
      success: true,
      message: `${label}: ${parts.join(', ')}.`,
      data: { device: { id: d.id, name: label }, readings },
    };
  }

  async actControl(ctx, args) {
    const name = String(args?.device || '').trim();
    const command = String(args?.command || '').trim().toLowerCase();
    if (!name) return { success: false, error: 'control needs a device name' };
    if (!command) return { success: false, error: 'control needs a command (on, off, toggle, brightness, color_temp, color, position, temp, lock, unlock, open, close)' };
    const list = this.definitions(ctx);
    const aliases = this.aliases(ctx);
    const d = this.findDevice(ctx, name, list);
    if (!d) return { success: false, error: this.missError(list, name, aliases) };
    // AI permission gate (docs/architecture.md "AI permissions & consent"):
    // actuation on the RESOLVED device asks the user (allow / ask each
    // time / deny, per user + device) — ctx.confirm is absent on cores
    // without the gate and the call then behaves as before. Plugin
    // pseudouser calls (a scenario cascade acting on devices) are the
    // user's own will — they run without the gate (ctx.aiCall is false).
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: d.id, name: d.name });
    const summary0 = this.summarize(ctx, d);
    if (!summary0.online && !['open', 'close'].includes(command)) {
      return { success: false, error: `"${summary0.name}" is offline right now` };
    }
    const payload = this.mapCommand(d, command, args?.value);
    if (!payload) {
      const hint = summary0.commands.length
        ? `command "${command}" is not available on "${summary0.name}" — the publish action writes any raw topic`
        : `"${summary0.name}" has not reported state yet — no reliable payload for "${command}" (the publish action writes any raw topic)`;
      return { success: false, error: hint };
    }
    await this.set(ctx, d, payload);
    const summary = this.summarize(ctx, d);
    ctx.publish?.('mqtt.device', { deviceId: d.id, name: summary.name, status: summary.status });
    const val = args?.value !== undefined && args?.value !== '' ? ` ${args.value}` : '';
    return { success: true, message: say(lg(args), 'CMD_DONE', { name: summary.name, command, val }), data: { device: summary } };
  }

  async actStatus(ctx, args) {
    const name = String(args?.device || '').trim();
    if (!name) return { success: false, error: 'status needs a device name' };
    const list = this.definitions(ctx);
    const aliases = this.aliases(ctx);
    const d = this.findDevice(ctx, name, list);
    if (!d) return { success: false, error: this.missError(list, name, aliases) };
    const detail = {
      ...this.summarize(ctx, d),
      format: d.format,
      topics: { state: d.stateTopic, command: d.commandTopic || null, avail: d.availTopic || null },
      keys: this.keysOf(d),
      brightnessMax: d.brightnessMax || null,
      colorTempRange: d.colorTempRange || null,
    };
    return { success: true, message: say(lg(args), 'DEV_IS', { name: detail.name, online: detail.online ? say(lg(args), 'ONLINE') : say(lg(args), 'OFFLINE'), type: detail.type }), data: { device: detail, status: this.statusOf(d) } };
  }

  /** admin: the discovery buffer — topics that look like device state but
   *  are not registered as devices yet */
  async actLearn(ctx) {
    if (!ctx.user || ctx.user.role !== 'admin') {
      return { success: false, error: 'discovered topics are admin-only' };
    }
    const rows = this.candidates();
    if (!rows.length) {
      return { success: false, error: 'no unknown device topics seen yet — a device shows up here after it publishes recognized state (state/brightness/temperature/… keys) on the broker' };
    }
    ctx.publish?.('mqtt.learn', { count: rows.length });
    return { success: true, message: `${say(lg(ctx), 'LEARN_TITLE')}${rows.map((c) => c.topic).join(', ')}.`, data: { candidates: rows } };
  }

  /** admin: raw publish — the escape hatch for everything the mapper
   *  does not know (firmware-specific payloads, restart commands, …) */
  async actPublish(ctx, args) {
    if (!ctx.user || ctx.user.role !== 'admin') {
      return { success: false, error: 'raw publishes are admin-only' };
    }
    const topic = String(args?.topic || '').trim();
    if (!topic) return { success: false, error: 'publish needs a topic' };
    if (/[+#]/.test(topic)) return { success: false, error: 'publish needs a concrete topic (no wildcards)' };
    if (args?.payload === undefined) return { success: false, error: 'publish needs a payload' };
    let payload = args.payload;
    if (typeof payload === 'string' && /^(true|false)$/i.test(payload.trim())) payload = payload.trim().toLowerCase() === 'true';
    else if (typeof payload === 'string' && payload.trim() !== '' && !Number.isNaN(Number(payload))) payload = Number(payload);
    const client = await this.awaitOnline(ctx);
    client.publish(topic, typeof payload === 'string' ? payload : JSON.stringify(payload));
    ctx.publish?.('mqtt.publish', { topic, payload });
    return {
      success: true,
      message: say(lg(args), 'PUBLISH_DONE', { topic, payload: typeof payload === 'string' ? payload : JSON.stringify(payload) }),
      data: { topic, payload },
    };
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
    const list = this.definitions(ctx);
    const cards = [];
    for (const d of list) {
      let hasReadings = false;
      try {
        const st = this._state[d.id] || {};
        hasReadings = Object.keys(st).some(
          (k) => MqttPlugin.SENSOR_CODES.test(k) && Number.isFinite(Number(st[k]))
        );
      } catch { /* skip the card on a summarize failure */ }
      if (!hasReadings) continue;
      const label = this.showName(this.aliases(ctx), d).name;
      cards.push({
        id: `device-${d.id}`,
        title: label,
        entry: `widgets/device.html?dev=${encodeURIComponent(d.id)}`,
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
          devices: this.definitions(ctx).length,
          candidates: this.candidates().length,
        });
      } },
      { method: 'PUT', path: '/config', role: 'admin', handler: async (req, res) => {
        const cfg = this.saveConfig(ctx, req.body || {});
        res.json({ ready: cfg.ready, config: this.masks(cfg) });
      } },
      { method: 'DELETE', path: '/config', role: 'admin', handler: async (req, res) => {
        ctx.sqlStore('config').set('data', {});
        this.disconnect();
        this._candidates = {};
        const cfg = this.cfg(ctx);
        res.json({ ready: cfg.ready, config: this.masks(cfg) });
      } },
      { method: 'GET', path: '/test', role: 'admin', handler: async (req, res) => {
        const cfg = this.cfg(ctx);
        if (!cfg.ready) { res.status(400).json({ error: 'the MQTT broker URL is not set — save the config first' }); return; }
        try {
          const client = this.client(ctx);
          // give the (fresh) client a moment to come online
          for (let i = 0; i < 60 && !client.connected; i++) await new Promise((r) => setTimeout(r, 100));
          if (!client.connected) throw new Error('the client did not connect — check the broker URL/credentials');
          res.json({
            ok: true,
            connected: true,
            devices: this.definitions(ctx).length,
          });
        } catch (err) {
          res.status(502).json({ ok: false, error: err.message });
        }
      } },
      { method: 'GET', path: '/discover', role: 'admin', handler: async (req, res) => {
        res.json({ candidates: this.candidates() });
      } },
      { method: 'DELETE', path: '/discover', role: 'admin', handler: async (req, res) => {
        this._candidates = {};
        res.json({ ok: true, candidates: [] });
      } },
      { method: 'GET', path: '/devices', role: 'user', handler: async (req, res) => {
        // the registry is local — this works even with the broker down
        const list = this.definitions(ctx);
        const aliases = this.aliases(ctx);
        // slim persisted copy for the runtime widget cards — they must
        // survive a restart and stay addable while the broker is offline
        ctx.sqlStore('widget-cards').set('devices', list.map((d) => ({
          id: d.id,
          name: this.showName(aliases, d).name,
        })));
        res.json({ devices: list.map((d) => this.summarize(ctx, d)) });
      } },
      { method: 'POST', path: '/device', role: 'admin', handler: async (req, res) => {
        try {
          const def = this.addDefinition(ctx, req.body || {});
          res.json({ ok: true, device: def });
        } catch (err) {
          res.status(400).json({ error: err.message });
        }
      } },
      { method: 'PUT', path: '/device/:id', role: 'admin', handler: async (req, res) => {
        try {
          const def = this.updateDefinition(ctx, req.params.id, req.body || {});
          res.json({ ok: true, device: def });
        } catch (err) {
          res.status(400).json({ error: err.message });
        }
      } },
      { method: 'DELETE', path: '/device/:id', role: 'admin', handler: async (req, res) => {
        try {
          this.removeDefinition(ctx, req.params.id);
          res.json({ ok: true });
        } catch (err) {
          res.status(404).json({ error: err.message });
        }
      } },
      { method: 'GET', path: '/device/:id', role: 'user', handler: async (req, res) => {
        const d = this.deviceById(req.params.id);
        if (!d) { res.status(404).json({ error: `no device "${req.params.id}" in the registry` }); return; }
        res.json({ device: this.summarize(ctx, d), topics: { state: d.stateTopic, command: d.commandTopic || null, avail: d.availTopic || null }, format: d.format, def: d });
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
          else delete data[req.params.id]; // empty = back to the registry name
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
          for (let i = 0; i < 60 && !client.connected; i++) await new Promise((r) => setTimeout(r, 100));
          if (!client.connected) throw new Error('the client did not connect — check the broker URL/credentials');
          res.json({ ok: true, devices: this.definitions(ctx).length });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/publish', role: 'admin', handler: async (req, res) => {
        try {
          const r = await this.actPublish(ctx, req.body || {});
          if (!r.success) { res.status(400).json({ error: r.error }); return; }
          res.json({ ok: true, message: r.message, data: r.data });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
    ];
  }
}

module.exports = new MqttPlugin();

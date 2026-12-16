const WebSocket = require('ws');

const DEFAULT_URL = 'ws://host.docker.internal:5580/ws'; // the shipped controller sidecar (Docker Desktop resolves the host)
const POLL_MS = 60 * 1000; // warmup tick: keeps the WS alive + samples history
const SAMPLE_MS = 5 * 60 * 1000; // history sampling interval
const RETAIN_DAYS = 370; // history retention (a year + slack)
const CMD_TIMEOUT = 8 * 1000; // normal API call
const PAIR_TIMEOUT = 180 * 1000; // commissioning can take a while

/** the Matter clusters the plugin understands (official numeric ids) */
const CC = {
  DESCRIPTOR: 29,
  BASIC: 40,
  BRIDGED_BASIC: 57,
  POWER_SOURCE: 47,
  ONOFF: 6,
  LEVEL: 8,
  COLOR: 768,
  THERMOSTAT: 513,
  FAN: 514,
  DOORLOCK: 257,
  COVER: 258,
  TEMP: 1026,
  HUMIDITY: 1029,
  PRESSURE: 1027,
  ILLUMINANCE: 1024,
  FLOW: 1028,
  BOOLEAN_STATE: 69,
  ELEC_POWER: 144,
  ELEC_ENERGY: 145,
};

/** device types that are containers, not devices (RootNode, Aggregator,
 *  BridgedNode, PowerSource, OTA requestor/provider, secondary NIC) */
const CONTAINER_TYPES = new Set([22, 14, 19, 17, 18, 20, 25]);

/** attribute paths → semantic status keys. Everything numeric is
 *  converted to REAL units at arrival — the voice surface and the UI
 *  never see Matter's raw scales (×100 °C, log10 lux, mW, mWh, 0–200 %). */
const ATTR_MAP = [
  { cc: CC.ONOFF, attr: 0, key: 'onOff' },
  { cc: CC.LEVEL, attr: 0, key: 'level' },
  { cc: CC.COLOR, attr: 0, key: 'hue' },
  { cc: CC.COLOR, attr: 1, key: 'saturation' },
  { cc: CC.COLOR, attr: 7, key: 'colorTempMireds' },
  { cc: CC.COLOR, attr: 8, key: 'colorMode' },
  { cc: CC.COVER, attr: 14, key: 'lift100' }, // 0–10000, closed = 10000
  { cc: CC.COVER, attr: 8, key: 'liftPct' }, // 0–100, closed = 100 (fallback)
  { cc: CC.THERMOSTAT, attr: 0, key: 'localTemperature', scale: 0.01 },
  { cc: CC.THERMOSTAT, attr: 18, key: 'heatSetpoint', scale: 0.01 },
  { cc: CC.THERMOSTAT, attr: 17, key: 'coolSetpoint', scale: 0.01 },
  { cc: CC.THERMOSTAT, attr: 28, key: 'systemMode' },
  { cc: CC.DOORLOCK, attr: 0, key: 'lockState' },
  { cc: CC.FAN, attr: 3, key: 'fanPercent' },
  { cc: CC.FAN, attr: 2, key: 'fanPercentSetting' },
  { cc: CC.TEMP, attr: 0, key: 'temperature', scale: 0.01 },
  { cc: CC.HUMIDITY, attr: 0, key: 'humidity', scale: 0.01 },
  { cc: CC.PRESSURE, attr: 0, key: 'pressure' }, // kPa × 10 === hPa already
  { cc: CC.ILLUMINANCE, attr: 0, key: 'illuminance', convert: lux },
  { cc: CC.FLOW, attr: 0, key: 'flow', scale: 0.1 },
  { cc: CC.ELEC_POWER, attr: 8, key: 'power', scale: 0.001 },
  { cc: CC.ELEC_POWER, attr: 11, key: 'voltage', scale: 0.001 },
  { cc: CC.ELEC_POWER, attr: 12, key: 'current', scale: 0.001 },
  { cc: CC.ELEC_ENERGY, attr: 1, key: 'energy', convert: kwh },
  { cc: CC.POWER_SOURCE, attr: 12, key: 'battery', scale: 0.5 },
  { cc: CC.BOOLEAN_STATE, attr: 0, key: 'contact' },
];

/** status keys that count as spoken sensor families, in reply order */
const STATUS_FAMILY = {
  temperature: 'temperature',
  localTemperature: 'temperature',
  humidity: 'humidity',
  illuminance: 'illuminance',
  pressure: 'pressure',
  voltage: 'voltage',
  current: 'current',
  power: 'power',
  energy: 'energy',
  battery: 'battery',
};

const READING_FAMILIES = {
  temperature: { unit: '°', label: 'R_TEMPERATURE' },
  humidity: { unit: '%', label: 'R_HUMIDITY' },
  illuminance: { unit: ' lx', label: 'R_ILLUMINANCE' },
  pressure: { unit: ' hPa', label: 'R_PRESSURE' },
  voltage: { unit: ' V', label: 'R_VOLTAGE' },
  current: { unit: ' A', label: 'R_CURRENT' },
  power: { unit: ' W', label: 'R_POWER' },
  energy: { unit: ' kWh', label: 'R_ENERGY' },
  battery: { unit: '%', label: 'R_BATTERY' },
};

/** spoken reading kinds in the user languages — «какая влажность»,
 *  "luftfeuchte", "humedad" … resolve to the family; the latin family
 *  key always works too */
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
    DEVICES_TITLE: 'Matter devices: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — done.',
    DEV_IS: '{name} is {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SET_DONE: '{name}: {code} = {value} — done.',
    PAIR_OK: '{name} joined the fabric — its devices are in the grid.',
    PAIR_FAIL: 'commissioning failed: {error}',
    R_TEMPERATURE: 'temperature', R_HUMIDITY: 'humidity', R_ILLUMINANCE: 'illuminance',
    R_PRESSURE: 'pressure', R_VOLTAGE: 'voltage', R_CURRENT: 'current',
    R_POWER: 'current power', R_ENERGY: 'energy meter total (kWh)', R_BATTERY: 'battery',
  },
  ru: {
    DEVICES_TITLE: 'Устройства Matter: ', OFFLINE_MARK: ' (офлайн)',
    CMD_DONE: '{name}: {command}{val} — готово.',
    DEV_IS: '{name} {online} ({type}).',
    ONLINE: 'в сети', OFFLINE: 'офлайн',
    SET_DONE: '{name}: {code} = {value} — готово.',
    PAIR_OK: '{name} подключено к ткани — его устройства в сетке.',
    PAIR_FAIL: 'не удалось подключить: {error}',
    R_TEMPERATURE: 'температура', R_HUMIDITY: 'влажность', R_ILLUMINANCE: 'освещённость',
    R_PRESSURE: 'давление', R_VOLTAGE: 'напряжение', R_CURRENT: 'ток',
    R_POWER: 'мощность сейчас', R_ENERGY: 'счётчик энергии (кВт·ч)', R_BATTERY: 'батарея',
  },
  es: {
    DEVICES_TITLE: 'Dispositivos Matter: ', OFFLINE_MARK: ' (desconectado)',
    CMD_DONE: '{name}: {command}{val} — hecho.',
    DEV_IS: '{name} está {online} ({type}).',
    ONLINE: 'en línea', OFFLINE: 'desconectado',
    SET_DONE: '{name}: {code} = {value} — hecho.',
    PAIR_OK: '{name} se unió al tejido — sus dispositivos están en la rejilla.',
    PAIR_FAIL: 'el emparejamiento falló: {error}',
    R_TEMPERATURE: 'temperatura', R_HUMIDITY: 'humedad', R_ILLUMINANCE: 'iluminancia',
    R_PRESSURE: 'presión', R_VOLTAGE: 'voltaje', R_CURRENT: 'corriente',
    R_POWER: 'potencia actual', R_ENERGY: 'contador de energía total (kWh)', R_BATTERY: 'batería',
  },
  de: {
    DEVICES_TITLE: 'Matter-Geräte: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — erledigt.',
    DEV_IS: '{name} ist {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SET_DONE: '{name}: {code} = {value} — erledigt.',
    PAIR_OK: '{name} ist dem Fabric beigetreten — seine Geräte sind im Raster.',
    PAIR_FAIL: 'Aufnahme fehlgeschlagen: {error}',
    R_TEMPERATURE: 'Temperatur', R_HUMIDITY: 'Luftfeuchtigkeit', R_ILLUMINANCE: 'Beleuchtungsstärke',
    R_PRESSURE: 'Luftdruck', R_VOLTAGE: 'Spannung', R_CURRENT: 'Strom',
    R_POWER: 'aktuelle Leistung', R_ENERGY: 'Energiezähler gesamt (kWh)', R_BATTERY: 'Batterie',
  },
  pl: {
    DEVICES_TITLE: 'Urządzenia Matter: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — zrobione.',
    DEV_IS: '{name} jest {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SET_DONE: '{name}: {code} = {value} — zrobione.',
    PAIR_OK: '{name} dołączyło do tkaniny — jego urządzenia są w siatce.',
    PAIR_FAIL: 'parowanie nie powiodło się: {error}',
    R_TEMPERATURE: 'temperatura', R_HUMIDITY: 'wilgotność', R_ILLUMINANCE: 'natężenie światła',
    R_PRESSURE: 'ciśnienie', R_VOLTAGE: 'napięcie', R_CURRENT: 'prąd',
    R_POWER: 'moc teraz', R_ENERGY: 'licznik energii (kWh)', R_BATTERY: 'bateria',
  },
  fr: {
    DEVICES_TITLE: 'Appareils Matter : ', OFFLINE_MARK: ' (hors ligne)',
    CMD_DONE: '{name} : {command}{val} — fait.',
    DEV_IS: '{name} est {online} ({type}).',
    ONLINE: 'en ligne', OFFLINE: 'hors ligne',
    SET_DONE: '{name} : {code} = {value} — fait.',
    PAIR_OK: '{name} a rejoint le tissu — ses appareils sont dans la grille.',
    PAIR_FAIL: 'l’appairage a échoué : {error}',
    R_TEMPERATURE: 'température', R_HUMIDITY: 'humidité', R_ILLUMINANCE: 'éclairement',
    R_PRESSURE: 'pression', R_VOLTAGE: 'tension', R_CURRENT: 'courant',
    R_POWER: 'puissance actuelle', R_ENERGY: "compteur d'énergie total (kWh)", R_BATTERY: 'batterie',
  },
  nl: {
    DEVICES_TITLE: 'Matter-apparaten: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — gedaan.',
    DEV_IS: '{name} is {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SET_DONE: '{name}: {code} = {value} — gedaan.',
    PAIR_OK: '{name} is toegetreden tot het fabric — zijn apparaten staan in het raster.',
    PAIR_FAIL: 'opname mislukt: {error}',
    R_TEMPERATURE: 'temperatuur', R_HUMIDITY: 'luchtvochtigheid', R_ILLUMINANCE: 'verlichtingssterkte',
    R_PRESSURE: 'luchtdruk', R_VOLTAGE: 'spanning', R_CURRENT: 'stroom',
    R_POWER: 'huidig vermogen', R_ENERGY: 'energiemeter totaal (kWh)', R_BATTERY: 'batterij',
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

/** Matter encodes illuminance as 10000 × log10(lux) + 1 */
function lux(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.pow(10, (n - 1) / 10000);
}

/** Matter reports cumulative energy as a struct with mWh */
function kwh(v) {
  const mwh = Number(typeof v === 'object' && v !== null ? (v.energy ?? v.Energy) : v);
  return Number.isFinite(mwh) ? mwh / 1e6 : null;
}

/** applied % (0–100 "open") of a cover: Matter counts 0 = OPEN,
 *  100(00) = CLOSED — the plugin speaks "percent open" */
function coverOpen(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, 100 - n / 100));
}

function pctToLevel(pct) {
  return Math.max(0, Math.min(254, Math.round((Math.max(0, Math.min(100, pct)) / 100) * 254)));
}

class MatterPlugin {
  constructor() {
    this.timer = null;
    this._client = null;
    this._clientFactory = null; // test hook: (url) -> ws client; default WebSocket
    this._nodes = {}; // nodeId → MatterNodeData (the controller's fabric dump)
    this._info = null; // ServerInfoMessage (fabric id, schema, sdk version)
    this._devices = []; // endpoint model: [{ id, nodeId, ep, name, orig, type, ... }]
    this._pathKey = {}; // deviceId → { "ep/cc/attr" → status key }
    this._state = {}; // deviceId → flat status (semantic key → live value)
    this._raw = {}; // deviceId → { "ep/cc/attr" → raw value } (detail route + dp)
    this._pending = {}; // messageId → { resolve, reject, timer }
    this._lastSample = 0;
    this._msgId = 0;
    this._dumped = false; // a full fabric dump has been loaded at least once
    this._needDump = false;
    this._boundMessage = null;
    this._pingTimer = null;
    this._reconnectTimer = null;
  }

  // ---------- configuration ----------

  cfg(ctx) {
    const stored = ctx.sqlStore('config').get('data') || {};
    const env = ctx.env?.MATTER_SERVER_URL || process.env.MATTER_SERVER_URL || '';
    const url = String(stored.url || env || DEFAULT_URL).trim();
    return { url, ready: Boolean(url) };
  }

  masks(cfg) {
    return { url: cfg.url };
  }

  saveConfig(ctx, patch) {
    const store = ctx.sqlStore('config');
    const data = store.get('data') || {};
    if (patch.url !== undefined) data.url = String(patch.url || '').trim();
    store.set('data', data);
    this.disconnect(); // a new config reconnects with fresh settings
    return this.cfg(ctx);
  }

  // ---------- WebSocket transport ----------

  disconnect() {
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = null; }
    if (this._pingTimer) { clearInterval(this._pingTimer); this._pingTimer = null; }
    for (const { timer, reject } of Object.values(this._pending)) {
      clearTimeout(timer);
      reject(new Error('connection closed'));
    }
    this._pending = {};
    if (this._client) {
      if (this._boundMessage) {
        try { this._client.removeListener('message', this._boundMessage); } catch { /* not connected */ }
      }
      try { this._client.close(); } catch { /* already gone */ }
      this._client = null;
      this._boundMessage = null;
    }
  }

  /** lazy, reconnecting client; throws a human hint when misconfigured */
  client(ctx) {
    const cfg = this.cfg(ctx);
    if (!cfg.ready) throw new Error('the controller URL is not set — save it on the plugin page');
    if (this._client) return this._client;
    const factory = this._clientFactory || ((url) => new WebSocket(url));
    const ws = factory(cfg.url);
    this._client = ws;
    this._needDump = true; // the first ServerInfoMessage triggers the node dump
    ws.on('open', () => {
      // the controller sends its ServerInfoMessage as the very first
      // message; start_listening goes out as soon as it arrived
      if (this._pingTimer) clearInterval(this._pingTimer);
      this._pingTimer = setInterval(() => {
        try { ws.ping?.(); } catch { /* closed already */ }
      }, 30 * 1000);
    });
    ws.on('error', (err) => ctx.logger?.warn?.(`matter WS: ${err.message}`));
    ws.on('close', () => {
      if (this._pingTimer) { clearInterval(this._pingTimer); this._pingTimer = null; }
      for (const { timer, reject } of Object.values(this._pending)) {
        clearTimeout(timer);
        reject(new Error('connection closed'));
      }
      this._pending = {};
      if (this._client === ws) this._client = null;
      // auto-reconnect: the warmup tick keeps trying until configured off
      if (cfg.ready && !this._reconnectTimer) {
        this._reconnectTimer = setTimeout(() => {
          this._reconnectTimer = null;
          try { this.client(ctx); } catch { /* logged above */ }
        }, 30 * 1000);
        this._reconnectTimer.unref?.();
      }
    });
    this._boundMessage = (chunk) => {
      const msg = safeJson(String(chunk));
      if (!msg) return;
      try { this.onMessage(ctx, msg); } catch (err) {
        ctx.logger?.warn?.(`matter message: ${err.message}`);
      }
    };
    ws.on('message', this._boundMessage);
    return ws;
  }

  /**
   * Wait for the client to be open (a fresh client connects in ~100 ms
   * on a reachable controller; after a config change we reconnect on
   * purpose). Bounded so a dead controller fails with a clear message,
   * never a hang.
   */
  async awaitOnline(ctx, timeoutMs = 5 * 1000) {
    const client = this.client(ctx);
    const t0 = Date.now();
    while (client.readyState !== 1 && Date.now() - t0 < timeoutMs) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (client.readyState !== 1) {
      throw new Error('controller unreachable — check the plugin page config (the client keeps retrying)');
    }
    return client;
  }

  // ---------- controller API (request/response over WS) ----------

  /** send one API command: `{message_id, command, args}` → resolved with
   *  the `{message_id, result}` answer (rejected on the error shape) */
  async apiCall(ctx, command, args = {}, timeoutMs = CMD_TIMEOUT) {
    const client = await this.awaitOnline(ctx);
    const id = String(++this._msgId);
    client.send(JSON.stringify({ message_id: id, command, args }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        delete this._pending[id];
        reject(new Error(`the controller did not answer the ${command} call — is the Matter Server reachable on ${this.cfg(ctx).url}?`));
      }, timeoutMs);
      this._pending[id] = { resolve, reject, timer };
    });
  }

  /** route one inbound message into the caches (also the test surface) */
  onMessage(ctx, msg) {
    if (msg.event !== undefined) {
      this.onEvent(ctx, msg);
      return;
    }
    if (msg.error_code !== undefined) {
      const waiter = this._pending[msg.message_id];
      if (waiter) {
        clearTimeout(waiter.timer);
        delete this._pending[msg.message_id];
        waiter.reject(new Error(msg.details || `controller error ${msg.error_code}`));
      }
      return;
    }
    if (msg.result !== undefined) {
      const waiter = this._pending[msg.message_id];
      if (waiter) {
        clearTimeout(waiter.timer);
        delete this._pending[msg.message_id];
        waiter.resolve(msg.result);
      }
      return;
    }
    if (msg.sdk_version !== undefined) {
      // ServerInfoMessage — arrives unannounced as the very first message
      this._info = msg;
      // right after the handshake: grab the full node dump once, the
      // event stream keeps the live state from here on
      if (this._needDump) {
        this._needDump = false;
        this.apiCall(ctx, 'start_listening', {}, 15 * 1000).then((nodes) => {
          if (Array.isArray(nodes)) {
            this._nodes = {};
            for (const node of nodes) {
              if (node && Number.isFinite(Number(node.node_id))) this._nodes[node.node_id] = node;
            }
            this._dumped = true;
            this.rebuild();
          }
        }).catch((err) => ctx.logger?.warn?.(`matter start_listening: ${err.message}`));
      }
      return;
    }
    if (msg.command === 'start_listening') {
      // a server→client command; nothing to answer
      return;
    }
    // unknown shape — ignore silently
  }

  /** the controller's event stream (node dumps + attribute changes) */
  onEvent(ctx, msg) {
    switch (msg.event) {
      case 'attribute_updated': {
        // data = [nodeId, "ep/cc/attr", value]
        const [nodeId, path, value] = msg.data || [];
        if (Number.isFinite(Number(nodeId)) && path) this.applyPath(Number(nodeId), String(path), value);
        return;
      }
      case 'node_added':
      case 'node_updated': {
        const node = msg.data;
        if (node && Number.isFinite(Number(node.node_id))) {
          this._nodes[node.node_id] = node;
          this.rebuild();
        }
        return;
      }
      case 'node_removed': {
        const nodeId = Number(msg.data);
        if (Number.isFinite(nodeId)) {
          delete this._nodes[nodeId];
          this.rebuild();
        }
        return;
      }
      case 'endpoint_removed': {
        const { node_id: nodeId, endpoint_id: ep } = msg.data || {};
        if (Number.isFinite(Number(nodeId)) && Number.isFinite(Number(ep))) {
          const devId = `${nodeId}:${ep}`;
          delete this._state[devId];
          delete this._raw[devId];
          delete this._pathKey[devId];
          this.rebuild();
        }
        return;
      }
      case 'server_info_updated':
        this._info = msg.data || this._info;
        return;
      default:
        return; // node_event and friends — nothing to cache
    }
  }

  /** live write of one attribute into the flat status caches */
  applyPath(nodeId, path, value) {
    const devId = Object.keys(this._pathKey).find((id) => id.startsWith(`${nodeId}:`)
      && this._pathKey[id][path] !== undefined);
    if (!devId) return; // root/utility attributes are not modelled
    const key = this._pathKey[devId][path];
    if (!this._state[devId]) this._state[devId] = {};
    if (!this._raw[devId]) this._raw[devId] = {};
    this._raw[devId][path] = value;
    const converted = this.convertValue(key, value);
    if (converted !== undefined) {
      this._state[devId][key] = converted;
      this._state[devId]._t = Date.now();
    }
  }

  /** Matter raw value → real-unit status value (per status key) */
  convertValue(key, value) {
    const num = Number(typeof value === 'object' && value !== null ? null : value);
    switch (key) {
      case 'temperature':
      case 'localTemperature':
      case 'heatSetpoint':
      case 'coolSetpoint':
      case 'humidity':
        return Number.isFinite(num) ? num / 100 : undefined;
      case 'pressure':
        return Number.isFinite(num) ? num : undefined;
      case 'illuminance':
        return lux(value);
      case 'flow':
        return Number.isFinite(num) ? num / 10 : undefined;
      case 'power':
      case 'voltage':
      case 'current':
        return Number.isFinite(num) ? num / 1000 : undefined;
      case 'energy':
        return kwh(value);
      case 'battery':
        return Number.isFinite(num) ? num / 2 : undefined;
      case 'lift100':
        return coverOpen(value);
      case 'liftPct':
        return Number.isFinite(num) ? Math.max(0, Math.min(100, 100 - num)) : undefined;
      default:
        return value === undefined ? undefined : (typeof value === 'object' ? undefined : value);
    }
  }

  // ---------- device model (the fabric dump → endpoints) ----------

  /** the authoritative node dump: names, product info, every attribute */
  async pullNodes(ctx) {
    const nodes = await this.apiCall(ctx, 'get_nodes');
    if (Array.isArray(nodes)) {
      this._nodes = {};
      for (const node of nodes) {
        if (node && Number.isFinite(Number(node.node_id))) this._nodes[node.node_id] = node;
      }
      this._dumped = true;
      this.rebuild();
    }
    return Object.values(this._nodes);
  }

  /** device types of one endpoint (Descriptor.DeviceTypeList) */
  typesOf(node, ep) {
    const list = node?.attributes?.[`${ep}/${CC.DESCRIPTOR}/0`];
    const out = new Set();
    for (const entry of Array.isArray(list) ? list : []) {
      const t = Number(entry?.device_type ?? entry?.type);
      if (Number.isFinite(t)) out.add(t);
    }
    return out;
  }

  /** the device list: every endpoint with a real device type */
  rebuild() {
    const devices = [];
    const pathKey = {};
    const raw = {};
    const state = {};
    for (const node of Object.values(this._nodes)) {
      const nodeId = Number(node.node_id);
      if (!Number.isFinite(nodeId)) continue;
      const nodeAttrs = node.attributes || {};
      const rootName = nodeAttrs[`0/${CC.BASIC}/5`] || nodeAttrs[`0/${CC.BASIC}/3`] || `node ${nodeId}`;
      const eps = [...new Set(Object.keys(nodeAttrs)
        .map((p) => Number(p.split('/')[0]))
        .filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
      for (const ep of eps) {
        const types = this.typesOf(node, ep);
        const container = types.size
          ? [...types].every((t) => CONTAINER_TYPES.has(t))
          : !(this.hasCC(nodeAttrs, ep, CC.ONOFF) || this.hasCC(nodeAttrs, ep, CC.LEVEL)
            || this.hasCC(nodeAttrs, ep, CC.COLOR) || this.hasCC(nodeAttrs, ep, CC.THERMOSTAT)
            || this.hasCC(nodeAttrs, ep, CC.DOORLOCK) || this.hasCC(nodeAttrs, ep, CC.COVER)
            || this.hasCC(nodeAttrs, ep, CC.FAN) || this.hasCC(nodeAttrs, ep, CC.ELEC_POWER)
            || this.hasCC(nodeAttrs, ep, CC.ELEC_ENERGY) || this.hasCC(nodeAttrs, ep, CC.TEMP)
            || this.hasCC(nodeAttrs, ep, CC.HUMIDITY) || this.hasCC(nodeAttrs, ep, CC.PRESSURE)
            || this.hasCC(nodeAttrs, ep, CC.ILLUMINANCE) || this.hasCC(nodeAttrs, ep, CC.FLOW)
            || this.hasCC(nodeAttrs, ep, CC.BOOLEAN_STATE));
        if (container) continue;
        const devId = `${nodeId}:${ep}`;
        const devPathKey = {};
        const devState = {};
        const devRaw = {};
        for (const m of ATTR_MAP) {
          const p = `${ep}/${m.cc}/${m.attr}`;
          if (!(p in nodeAttrs)) continue;
          const value = nodeAttrs[p];
          devRaw[p] = value;
          devPathKey[p] = m.key;
          // position: prefer the 100ths lift, fall back to the percent lift
          if (m.key === 'lift100' || m.key === 'liftPct') {
            if (devState.position === undefined) devState.position = this.convertValue(m.key, value);
          } else {
            const converted = this.convertValue(m.key, value);
            if (converted !== undefined) devState[m.key] = converted;
          }
        }
        devices.push({
          id: devId,
          nodeId,
          ep,
          name: this.deviceName(node, ep, rootName),
          orig: this.deviceName(node, ep, rootName),
          type: this.typeOf(nodeAttrs, ep, types),
          model: nodeAttrs[`${ep}/${CC.BRIDGED_BASIC}/3`] || nodeAttrs[`${ep}/${CC.BASIC}/3`]
            || nodeAttrs[`0/${CC.BASIC}/3`] || null,
          vendor: nodeAttrs[`${ep}/${CC.BRIDGED_BASIC}/1`] || nodeAttrs[`${ep}/${CC.BASIC}/1`]
            || nodeAttrs[`0/${CC.BASIC}/1`] || null,
          online: node.available !== false,
        });
        pathKey[devId] = devPathKey;
        raw[devId] = devRaw;
        // live state survives a rebuild (only dumped values seed it)
        state[devId] = { ...(this._state[devId] || {}), ...devState, _t: (this._state[devId] || {})._t };
      }
    }
    this._devices = devices;
    this._pathKey = pathKey;
    this._raw = raw;
    this._state = state;
  }

  hasCC(attrs, ep, cc) {
    return Object.keys(attrs).some((p) => p.startsWith(`${ep}/${cc}/`));
  }

  /** display name: endpoint nodeLabel (bridged or basic) → for standalone
   *  nodes the root's own label/product → endpoint product → root + ep */
  deviceName(node, ep, rootName) {
    const attrs = node.attributes || {};
    const isBridge = node.is_bridge === true;
    const lbl = attrs[`${ep}/${CC.BRIDGED_BASIC}/5`] || attrs[`${ep}/${CC.BASIC}/5`];
    if (lbl) return String(lbl);
    const rootLbl = attrs[`0/${CC.BASIC}/5`];
    const rootProduct = attrs[`0/${CC.BASIC}/3`];
    if (!isBridge && ep === 1) return String(rootLbl || rootProduct || rootName);
    const product = attrs[`${ep}/${CC.BRIDGED_BASIC}/3`] || attrs[`${ep}/${CC.BASIC}/3`];
    if (product) return `${product} ${ep}`;
    return `${rootName} ${ep}`;
  }

  deviceById(id) {
    return this._devices.find((d) => d.id === String(id)) || null;
  }

  aliases(ctx) {
    return ctx.sqlStore('aliases').get('data') || {};
  }

  /** display name = alias when set; `orig` keeps the fabric's own name */
  showName(aliases, dev) {
    const a = aliases[dev.id];
    return { name: a || dev.name, orig: dev.name };
  }

  onlineOf(dev) {
    // nodes without an availability signal count as online (never invent offline)
    return dev.online !== false;
  }

  typeOf(attrs, ep, types) {
    const has = (cc, attr) => attr === undefined
      ? this.hasCC(attrs, ep, cc)
      : `${ep}/${cc}/${attr}` in attrs;
    if (has(CC.DOORLOCK) || types.has(10)) return 'lock';
    if (has(CC.COVER) || types.has(514)) return 'cover';
    if (has(CC.THERMOSTAT) || types.has(769)) return 'climate';
    if (has(CC.COLOR) || [256, 257, 268, 269].some((t) => types.has(t))) return 'light';
    if (has(CC.FAN) || types.has(43)) return 'fan';
    if (has(CC.ONOFF) || [266, 267, 259, 260, 261, 15, 2128].some((t) => types.has(t))) return 'switch';
    if (has(CC.ELEC_POWER) || has(CC.ELEC_ENERGY) || types.has(1296)) return 'meter';
    if (has(CC.TEMP) || has(CC.HUMIDITY) || has(CC.PRESSURE) || has(CC.ILLUMINANCE)
      || has(CC.FLOW) || has(CC.BOOLEAN_STATE) || has(CC.POWER_SOURCE)
      || [770, 771, 772, 773, 774, 775, 21, 262, 263, 44, 65, 66, 67, 68, 118].some((t) => types.has(t))) return 'sensor';
    return 'other';
  }

  summarize(ctx, dev) {
    const st = { ...(this._state[dev.id] || {}) };
    delete st._t;
    const { name, orig } = this.showName(this.aliases(ctx), dev);
    return {
      id: dev.id,
      name,
      orig,
      type: dev.type,
      model: dev.model,
      vendor: dev.vendor,
      online: this.onlineOf(dev),
      status: st,
      // control verbs the device supports (empty = read-only, e.g. a sensor)
      commands: this.commandsOf(dev),
    };
  }

  /** the control verbs this device actually supports (the candidates
   *  mapCommand resolves against) — lets editors offer only real actions */
  commandsOf(dev) {
    const out = [];
    const add = (c) => { if (!out.includes(c)) out.push(c); };
    const has = (cc, attr) => this.hasAttr(dev, cc, attr);
    if (has(CC.DOORLOCK, 0)) { add('lock'); add('unlock'); }
    else if (has(CC.ONOFF, 0) || has(CC.LEVEL, 0)) { add('on'); add('off'); add('toggle'); }
    if (has(CC.COVER, 0)) { add('position'); add('open'); add('close'); }
    if (has(CC.LEVEL, 0)) add('brightness');
    if (has(CC.COLOR, 0)) add('color');
    if (has(CC.COLOR, 7)) add('color_temp');
    if (has(CC.FAN, 2) || has(CC.FAN, 0)) add('speed');
    if (has(CC.THERMOSTAT, 0)) { add('temp'); add('mode'); }
    return out;
  }

  hasAttr(dev, cc, attr) {
    const attrs = (this._nodes[dev.nodeId] || {}).attributes || {};
    return `${dev.ep}/${cc}/${attr}` in attrs;
  }

  match(list, name, aliases = {}) {
    const want = norm(name);
    if (!want) return null;
    const label = (d) => norm(aliases[d.id] || d.name);
    for (const d of list) if (label(d) === want) return d;
    for (const d of list) {
      const l = label(d);
      if (l.startsWith(want) || want.startsWith(l)) return d;
    }
    for (const d of list) {
      const l = label(d);
      if (l.includes(want) || want.includes(l)) return d;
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
        const l = norm(label(d));
        return wantTokens.some((tk) => tk && (l.includes(tk) || tk.includes(l)));
      })
      .map((d) => label(d));
    if (close.length) return close.slice(0, 5);
    return list.slice(0, 5).map((d) => label(d));
  }

  // ---------- command mapping (control) ----------

  /** maps a voice command to write(s); null = unsupported */
  mapCommand(dev, command, value) {
    const ep = dev.ep;
    const has = (cc, attr) => this.hasAttr(dev, cc, attr);
    const num = Number(value);
    switch (command) {
      case 'on':
      case 'off':
      case 'toggle': {
        if (has(CC.DOORLOCK, 0)) return null; // locks are not switches
        if (has(CC.ONOFF, 0)) {
          return { writes: [{ kind: 'command', cluster: CC.ONOFF, name: command === 'on' ? 'On' : command === 'off' ? 'Off' : 'Toggle', payload: {}, echoPath: `${ep}/${CC.ONOFF}/0` }] };
        }
        if (has(CC.LEVEL, 0)) {
          const on = command !== 'off';
          return {
            writes: [{
              kind: 'command', cluster: CC.LEVEL, name: 'MoveToLevelWithOnOff',
              payload: { level: on ? 254 : 0, transitionTime: 0 }, echoPath: `${ep}/${CC.LEVEL}/0`,
            }],
          };
        }
        return null;
      }
      case 'brightness': {
        if (!has(CC.LEVEL, 0)) return null;
        if (!Number.isFinite(num) || num < 0 || num > 100) return null;
        return {
          writes: [{
            kind: 'command', cluster: CC.LEVEL, name: 'MoveToLevelWithOnOff',
            payload: { level: pctToLevel(num), transitionTime: 0 }, echoPath: `${ep}/${CC.LEVEL}/0`,
          }],
        };
      }
      case 'color': {
        if (!has(CC.COLOR, 0)) return null;
        const parsed = parseColor(value);
        if (!parsed) return null;
        const writes = [{
          kind: 'command', cluster: CC.COLOR, name: 'MoveToHueAndSaturation',
          payload: {
            hue: Math.round((parsed.h / 360) * 254),
            saturation: Math.round((parsed.s / 100) * 254),
            transitionTime: 0,
          },
          echoPath: `${ep}/${CC.COLOR}/0`,
        }];
        if (parsed.v < 100 && has(CC.LEVEL, 0)) {
          writes.push({
            kind: 'command', cluster: CC.LEVEL, name: 'MoveToLevelWithOnOff',
            payload: { level: pctToLevel(parsed.v), transitionTime: 0 }, echoPath: `${ep}/${CC.LEVEL}/0`,
          });
        }
        return { writes };
      }
      case 'color_temp': {
        if (!has(CC.COLOR, 7)) return null;
        if (!Number.isFinite(num) || num < 500 || num > 20000) return null;
        // kelvin → mireds, bounded by the bulb's physical range
        let mireds = Math.round(1e6 / num);
        const min = Number((this._nodes[dev.nodeId]?.attributes || {})[`${ep}/${CC.COLOR}/16395`]);
        const max = Number((this._nodes[dev.nodeId]?.attributes || {})[`${ep}/${CC.COLOR}/16396`]);
        if (Number.isFinite(min)) mireds = Math.max(mireds, min);
        if (Number.isFinite(max)) mireds = Math.min(mireds, max);
        return {
          writes: [{
            kind: 'command', cluster: CC.COLOR, name: 'MoveToColorTemperature',
            payload: { colorTemperatureMireds: mireds, transitionTime: 0 }, echoPath: `${ep}/${CC.COLOR}/7`,
          }],
        };
      }
      case 'position': {
        if (!has(CC.COVER, 0)) return null;
        if (!Number.isFinite(num) || num < 0 || num > 100) return null;
        // spoken percent open → Matter percent CLOSED in hundredths
        return {
          writes: [{
            kind: 'write', path: `${ep}/${CC.COVER}/11`,
            value: Math.round((100 - num) * 100), echoPath: `${ep}/${CC.COVER}/14`,
          }],
        };
      }
      case 'open':
      case 'close': {
        if (!has(CC.COVER, 0)) return null;
        return {
          writes: [{
            kind: 'command', cluster: CC.COVER, name: command === 'open' ? 'UpOrOpen' : 'DownOrClose',
            payload: {}, echoPath: `${ep}/${CC.COVER}/14`,
          }],
        };
      }
      case 'speed': {
        if (has(CC.FAN, 2)) {
          let pct;
          if (typeof value === 'string' && !Number.isFinite(Number(value))) {
            const map = { low: 33, medium: 66, high: 100 };
            pct = map[String(value || '').toLowerCase()] ?? null;
          } else pct = Number(value);
          if (pct === null || !Number.isFinite(pct) || pct < 0 || pct > 100) return null;
          return {
            writes: [{
              kind: 'write', path: `${ep}/${CC.FAN}/2`, value: Math.round(pct),
              echoPath: `${ep}/${CC.FAN}/2`,
            }],
          };
        }
        if (has(CC.FAN, 0)) {
          const map = { off: 0, auto: 1, low: 2, medium: 3, high: 4, on: 5 };
          const mode = map[String(value || '').toLowerCase()];
          if (mode === undefined) return null;
          return { writes: [{ kind: 'write', path: `${ep}/${CC.FAN}/0`, value: mode, echoPath: `${ep}/${CC.FAN}/0` }] };
        }
        if (has(CC.LEVEL, 0)) {
          // fan drivers ride LevelControl as well — speed speaks percentages
          let pct;
          if (typeof value === 'string' && !Number.isFinite(Number(value))) {
            const m2 = { low: 33, medium: 66, high: 100 };
            pct = m2[String(value || '').toLowerCase()] ?? null;
          } else pct = Number(value);
          if (pct === null || !Number.isFinite(pct) || pct < 0 || pct > 100) return null;
          return {
            writes: [{
              kind: 'command', cluster: CC.LEVEL, name: 'MoveToLevelWithOnOff',
              payload: { level: pctToLevel(pct), transitionTime: 0 }, echoPath: `${ep}/${CC.LEVEL}/0`,
            }],
          };
        }
        return null;
      }
      case 'temp': {
        if (!has(CC.THERMOSTAT, 0)) return null;
        if (!Number.isFinite(num) || num < 5 || num > 35) return null;
        // pick the setpoint by the thermostat's current SystemMode
        const mode = Number((this._state[dev.id] || {}).systemMode);
        let attrId;
        if (mode === 3 || mode === 6) attrId = 17; // Cool / Precooling
        else if (this._raw[dev.id]?.[`${ep}/${CC.THERMOSTAT}/18`] !== undefined) attrId = 18; // heating / default
        else attrId = 17;
        const c = Math.max(5, Math.min(35, num));
        return {
          writes: [{
            kind: 'write', path: `${ep}/${CC.THERMOSTAT}/${attrId}`,
            value: Math.round(c * 2) / 2 * 100, // °C × 100, half-degree steps
            echoPath: `${ep}/${CC.THERMOSTAT}/${attrId}`,
          }],
        };
      }
      case 'mode': {
        if (has(CC.THERMOSTAT, 28)) {
          const map = { off: 0, auto: 1, cool: 3, heat: 4, emergencyheat: 5, precooling: 6, fanonly: 7, fan: 7, dry: 8, sleep: 9 };
          const w = norm(value);
          const mode = map[w.replace(/\s+/g, '')];
          if (mode === undefined) return null;
          return { writes: [{ kind: 'write', path: `${ep}/${CC.THERMOSTAT}/28`, value: mode, echoPath: `${ep}/${CC.THERMOSTAT}/28` }] };
        }
        if (has(CC.FAN, 0)) {
          const map = { off: 0, auto: 1, low: 2, medium: 3, high: 4, on: 5 };
          const mode = map[String(value || '').toLowerCase()];
          if (mode === undefined) return null;
          return { writes: [{ kind: 'write', path: `${ep}/${CC.FAN}/0`, value: mode, echoPath: `${ep}/${CC.FAN}/0` }] };
        }
        return null;
      }
      case 'lock':
      case 'unlock': {
        if (!has(CC.DOORLOCK, 0)) return null;
        return {
          writes: [{
            kind: 'command', cluster: CC.DOORLOCK, name: command === 'lock' ? 'Lock' : 'Unlock',
            payload: {}, echoPath: `${ep}/${CC.DOORLOCK}/0`,
          }],
        };
      }
      default:
        return null;
    }
  }

  /** execute the mapped writes; devices report asynchronously — wait a
   *  bounded while for the reported attribute echo before answering */
  async set(ctx, dev, writes) {
    const client = await this.awaitOnline(ctx);
    const st = this._state[dev.id] || {};
    for (const w of writes) {
      if (w.kind === 'command') {
        await this.apiCall(ctx, 'device_command', {
          node_id: dev.nodeId,
          endpoint_id: dev.ep,
          cluster_id: w.cluster,
          command_name: w.name,
          payload: w.payload,
        });
      } else {
        await this.apiCall(ctx, 'write_attribute', {
          node_id: dev.nodeId,
          attribute_path: w.path,
          value: w.value,
        });
      }
    }
    const echoPaths = [...new Set(writes.map((w) => w.echoPath).filter(Boolean))];
    const before = echoPaths.map((p) => st[this.pathKeyOf(dev, p)]);
    const applied = () => echoPaths.some((p, i) => {
      const cur = (this._state[dev.id] || {})[this.pathKeyOf(dev, p)];
      if (cur === undefined || before[i] === undefined) return true; // nothing to compare
      return String(cur) !== String(before[i]);
    });
    for (const delay of [800, 1200]) {
      if (applied()) break;
      await new Promise((r) => setTimeout(r, delay));
    }
    return applied();
  }

  /** status key of a raw attribute path on this device */
  pathKeyOf(dev, path) {
    return (this._pathKey[dev.id] || {})[path] || path;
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
    const c = String(code).toLowerCase();
    if (/kwh|energy|consumed|consumption/.test(c)) return 'counter';
    if (/power|watt/.test(c)) return 'power';
    return 'sensor';
  }

  /** aggregate samples to {kind, series, cumulative, total, min, max, avg} */
  aggregate(samples, code, bucketMs, from, to) {
    let kind = this.kindOf(code);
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
    const list = this._devices;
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
        else if (args?.code) args = { ...args, action: 'pair' };
        else if (args?.dpCode) args = { ...args, action: 'dp' };
        else if (args?.device) args = { ...args, action: 'value' };
        else if (args?.query) args = { ...args, action: 'devices' };
      }
      switch (args?.action) {
        case 'devices': return await this.actDevices(ctx, args);
        case 'value': return await this.actValue(ctx, args);
        case 'control': return await this.actControl(ctx, args);
        case 'status': return await this.actStatus(ctx, args);
        case 'pair': return await this.actPair(ctx, args);
        case 'dp': return await this.actDp(ctx, args);
        default:
          return { success: false, error: `unknown action "${args?.action}" — use devices, control, status, pair or dp` };
      }
    } catch (err) {
      return { success: false, error: err?.message || String(err) };
    }
  }

  findDevice(ctx, name, list) {
    return this.match(list, name, this.aliases(ctx));
  }

  missError(list, name, aliases) {
    return `no Matter device matching "${name}" — closest: ${this.suggestions(list, name, aliases).join(', ')}`;
  }

  /** family readings of one device's status, in family order — the
   *  measured key wins over a target (a thermostat's room temperature
   *  answers "temperature", not its setpoint) */
  readingsOf(dev) {
    const st = this._state[dev.id] || {};
    const out = [];
    const used = new Set();
    for (const [fam] of Object.entries(READING_FAMILIES)) {
      for (const key of Object.keys(STATUS_FAMILY)) {
        if (STATUS_FAMILY[key] !== fam || used.has(key)) continue;
        const val = Number(st[key]);
        if (!Number.isFinite(val)) continue;
        used.add(key);
        out.push({ code: key, fam, value: val });
        break; // one reading per family
      }
    }
    return out;
  }

  /** live reading of one family value from the status cache */
  readingByKey(dev, key) {
    const st = this._state[dev.id] || {};
    const n = Number(st[key]);
    return Number.isFinite(n) ? n : null;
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
    const dev = this.findDevice(ctx, name, list);
    if (!dev) return { success: false, error: this.missError(list, name, aliases) };
    const label = this.showName(aliases, dev).name;
    if (!this.onlineOf(dev)) {
      return { success: false, error: `"${label}" is offline — no reading right now` };
    }
    const lang = lg(args);
    const readings = [];
    const wanted = String(args?.reading || '').trim().toLowerCase();
    let famKey = null;
    if (args?.dpCode) {
      // exact status key, or a raw attribute path (with or without the endpoint)
      const given = String(args.dpCode);
      const path = given.includes('/')
        ? (given.split('/').length === 2 ? `${dev.ep}/${given}` : given)
        : null;
      const stKey = path ? this.pathKeyOf(dev, path) : given;
      const val = this.readingByKey(dev, stKey);
      if (val !== null) {
        readings.push({ code: stKey, label: this.statusLabel(stKey), value: val, unit: this.statusUnit(stKey) });
      }
    } else {
      // the asked kind resolves through the multilingual word list — an
      // UNKNOWN word answers nothing (honest) instead of every family
      famKey = readingFamily(wanted);
      if (!wanted || famKey) {
        for (const r of this.readingsOf(dev)) {
          if (famKey && r.fam !== famKey) continue;
          readings.push({ code: r.code, label: READING_FAMILIES[r.fam].label, value: r.value, unit: READING_FAMILIES[r.fam].unit });
        }
      }
    }
    if (!readings.length) {
      return { success: false, error: `"${label}" reports no sensor reading${wanted ? ` for "${wanted}"` : ''}` };
    }
    const parts = readings.map((r) => `${say(lang, r.label)} ${Math.round(r.value * 100) / 100}${r.unit}`);
    ctx.publish?.('matter.value', { deviceId: dev.id, name: label, readings });
    return {
      success: true,
      message: `${label}: ${parts.join(', ')}.`,
      data: { device: { id: dev.id, name: label }, readings },
    };
  }

  statusUnit(key) {
    const fam = STATUS_FAMILY[key];
    if (fam) return READING_FAMILIES[fam].unit;
    if (/setpoint|localTemperature/.test(key)) return '°';
    if (/position/.test(key)) return '%';
    return '';
  }

  statusLabel(key) {
    const fam = STATUS_FAMILY[key];
    if (fam) return READING_FAMILIES[fam].label;
    return key;
  }

  async actDevices(ctx, args) {
    const list = await this.devices(ctx);
    const aliases = this.aliases(ctx);
    let rows = list.map((d) => this.summarize(ctx, d));
    const raw = String(args?.query || '').trim();
    if (raw) rows = rows.filter((d) => norm(`${d.name} ${d.orig} ${d.type} ${d.model || ''} ${d.vendor || ''}`).includes(norm(raw)));
    if (!rows.length) {
      return { success: false, error: raw ? `no Matter device matching "${raw}"` : 'the fabric has no devices yet — pair them with a pairing code' };
    }
    return { success: true, message: `${say(lg(args), 'DEVICES_TITLE')}${rows.map((d) => `${d.name}${d.online ? '' : say(lg(args), 'OFFLINE_MARK')}`).join(', ')}.`, data: { devices: rows } };
  }

  async actControl(ctx, args) {
    const name = String(args?.device || '').trim();
    const command = String(args?.command || '').trim().toLowerCase();
    if (!name) return { success: false, error: 'control needs a device name' };
    if (!command) return { success: false, error: 'control needs a command (on, off, toggle, brightness, color, color_temp, position, speed, temp, mode, lock, unlock, open, close)' };
    const list = await this.devices(ctx);
    const aliases = this.aliases(ctx);
    const dev = this.findDevice(ctx, name, list);
    if (!dev) return { success: false, error: this.missError(list, name, aliases) };
    // AI permission gate (docs/architecture.md "AI permissions & consent"):
    // actuation on the RESOLVED device asks the user (allow / ask each
    // time / deny, per user + device) — ctx.confirm is absent on cores
    // without the gate and the call then behaves as before. Plugin
    // pseudouser calls (a scenario cascade acting on devices) are the
    // user's own will — they run without the gate (ctx.aiCall is false).
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: dev.id, name: dev.name });
    const summary0 = this.summarize(ctx, dev);
    if (!summary0.online) {
      return { success: false, error: `"${summary0.name}" is offline right now` };
    }
    const write = this.mapCommand(dev, command, args?.value);
    if (!write) {
      return { success: false, error: `command "${command}" is not available on "${summary0.name}" — the dp action writes raw attributes` };
    }
    await this.set(ctx, dev, write.writes);
    const summary = this.summarize(ctx, dev);
    ctx.publish?.('matter.device', { deviceId: dev.id, name: summary.name, status: summary.status });
    const val = args?.value !== undefined && args?.value !== '' ? ` ${args.value}` : '';
    return { success: true, message: say(lg(args), 'CMD_DONE', { name: summary.name, command, val }), data: { device: summary } };
  }

  async actStatus(ctx, args) {
    const name = String(args?.device || '').trim();
    if (!name) return { success: false, error: 'status needs a device name' };
    const list = await this.devices(ctx);
    const aliases = this.aliases(ctx);
    const dev = this.findDevice(ctx, name, list);
    if (!dev) return { success: false, error: this.missError(list, name, aliases) };
    const st = { ...(this._state[dev.id] || {}) };
    delete st._t;
    const detail = {
      ...this.summarize(ctx, dev),
      dpCodes: Object.entries(this._raw[dev.id] || {}).map(([path, value]) => {
        const [ep, cc, attr] = path.split('/');
        return { path, endpoint: Number(ep), cluster: Number(cc), attribute: Number(attr), value };
      }),
    };
    return { success: true, message: say(lg(args), 'DEV_IS', { name: detail.name, online: detail.online ? say(lg(args), 'ONLINE') : say(lg(args), 'OFFLINE'), type: detail.type }), data: { device: detail, status: st } };
  }

  /** commission a device from its pairing code (admin only) */
  async actPair(ctx, args) {
    if (!ctx.user || ctx.user.role !== 'admin') {
      return { success: false, error: 'commissioning is admin-only' };
    }
    const code = String(args?.code ?? args?.value ?? '').trim();
    if (!code) return { success: false, error: 'pair needs a pairing code (the MT:… QR string or the manual code the device shows)' };
    let node;
    try {
      // network-only discovery: the sidecar has no Bluetooth
      node = await this.apiCall(ctx, 'commission_with_code', { code, network_only: true }, PAIR_TIMEOUT);
    } catch (err) {
      return { success: false, error: say(lg(args), 'PAIR_FAIL', { error: err.message }) };
    }
    if (node && Number.isFinite(Number(node.node_id))) {
      this._nodes[node.node_id] = node;
      this.rebuild();
    }
    const dev = this._devices.find((d) => d.nodeId === Number(node?.node_id));
    const name = (dev && this.showName(this.aliases(ctx), dev).name)
      || String(node?.attributes?.[`0/${CC.BASIC}/5`] || `node ${node?.node_id ?? '?'}`);
    ctx.publish?.('matter.join', { nodeId: node?.node_id, name });
    return { success: true, message: say(lg(args), 'PAIR_OK', { name }), data: { nodeId: node?.node_id, name } };
  }

  async actDp(ctx, args) {
    if (!ctx.user || ctx.user.role !== 'admin') {
      return { success: false, error: 'raw attribute writes are admin-only' };
    }
    const name = String(args?.device || '').trim();
    const code = String(args?.dpCode || '').trim();
    if (!name) return { success: false, error: 'dp needs a device name' };
    if (!code) return { success: false, error: 'dp needs a dpCode (an attribute path "endpoint/cluster/attribute" or "cluster/attribute")' };
    if (args?.dpValue === undefined) return { success: false, error: 'dp needs a dpValue' };
    let value = args.dpValue;
    if (typeof value === 'string' && /^(true|false)$/i.test(value.trim())) value = value.trim().toLowerCase() === 'true';
    else if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) value = Number(value);
    const list = await this.devices(ctx);
    const aliases = this.aliases(ctx);
    const dev = this.findDevice(ctx, name, list);
    if (!dev) return { success: false, error: this.missError(list, name, aliases) };
    const parts = code.split('/').map((p) => Number(p));
    let path;
    if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) path = code;
    else if (parts.length === 2 && parts.every((n) => Number.isFinite(n))) path = `${dev.ep}/${code}`;
    else return { success: false, error: 'dpCode must be an attribute path "cluster/attribute" or "endpoint/cluster/attribute"' };
    const attrs = (this._nodes[dev.nodeId] || {}).attributes || {};
    if (!(path in attrs)) {
      const names = Object.keys(attrs).filter((p) => p.startsWith(`${dev.ep}/`)).slice(0, 8).join(', ');
      return { success: false, error: `"${dev.name}" has no attribute "${path}" — its attributes: ${names}` };
    }
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: dev.id, name: dev.name });
    await this.set(ctx, dev, [{ kind: 'write', path, value, echoPath: path }]);
    ctx.publish?.('matter.device', { deviceId: dev.id, name: dev.name, status: this._state[dev.id] || {} });
    return { success: true, message: say(lg(args), 'SET_DONE', { name: dev.name, code: path, value: JSON.stringify(value) }), data: { device: dev.id, code: path, value } };
  }

  // ---------- devices ----------

  /** the device list (from the fabric dump); a missing dump fails with a hint */
  async devices(ctx) {
    await this.awaitOnline(ctx);
    if (!this._dumped || !Object.keys(this._nodes).length) {
      throw new Error('no fabric dump from the controller yet — press Refresh (or Test) so the plugin loads it with start_listening');
    }
    return this._devices;
  }

  // ---------- plugin routes ----------

  /**
   * Runtime dashboard widgets: one chart card per device with sensor
   * readings (merged with the manifest's static `quick-devices` widget by
   * the /dashboard route). Serves the in-memory state — never a network
   * round-trip — so the widget registry stays cheap.
   */
  async widgets(ctx) {
    if (!this._devices || !this._devices.length) return [];
    const cards = [];
    for (const dev of this._devices) {
      let hasReadings = false;
      try {
        for (const r of this.readingsOf(dev)) {
          if (this.readingByKey(dev, r.code) === null) continue;
          hasReadings = true;
          break;
        }
      } catch { /* skip the card on a summarize failure */ }
      if (!hasReadings) continue;
      const lbl = this.showName(this.aliases(ctx), dev).name;
      cards.push({
        id: `device-${dev.id.replace(/[^A-Za-z0-9_-]/g, '_')}`,
        title: lbl,
        entry: `widgets/device.html?dev=${encodeURIComponent(dev.id)}`,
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
          connected: Boolean(client && client.readyState === 1),
          info: this._info ? { fabricId: this._info.fabric_id ?? null, compressedFabricId: this._info.compressed_fabric_id ?? null } : null,
          version: this._info?.sdk_version ?? null,
        });
      } },
      { method: 'PUT', path: '/config', role: 'admin', handler: async (req, res) => {
        const cfg = this.saveConfig(ctx, req.body || {});
        res.json({ ready: cfg.ready, config: this.masks(cfg) });
      } },
      { method: 'DELETE', path: '/config', role: 'admin', handler: async (req, res) => {
        ctx.sqlStore('config').set('data', {});
        this.disconnect();
        this._nodes = {};
        this._info = null;
        this._devices = [];
        this._state = {};
        this._raw = {};
        this._pathKey = {};
        this._dumped = false;
        const cfg = this.cfg(ctx);
        res.json({ ready: cfg.ready, config: this.masks(cfg) });
      } },
      { method: 'GET', path: '/test', role: 'admin', handler: async (req, res) => {
        const cfg = this.cfg(ctx);
        if (!cfg.ready) { res.status(400).json({ error: 'the controller URL is not set — save the config first' }); return; }
        try {
          const client = this.client(ctx);
          await this.awaitOnline(ctx);
          await this.pullNodes(ctx);
          res.json({
            ok: true,
            connected: client.readyState === 1,
            devices: this._devices.length,
            fabric: this._info?.fabric_id ?? null,
            version: this._info?.sdk_version ?? null,
          });
        } catch (err) {
          res.status(502).json({ ok: false, error: err.message });
        }
      } },
      { method: 'GET', path: '/devices', role: 'user', handler: async (req, res) => {
        try {
          const list = await this.devices(ctx);
          // slim persisted copy for the runtime widget cards — they must
          // survive a restart and stay addable while the controller is offline
          const aliases = this.aliases(ctx);
          ctx.sqlStore('widget-cards').set('devices', list.map((d) => ({
            id: d.id,
            name: this.showName(aliases, d).name,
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
          const dev = this.deviceById(req.params.id);
          if (!dev) { res.status(404).json({ error: `no device "${req.params.id}" in the fabric` }); return; }
          const st = { ...(this._state[dev.id] || {}) };
          delete st._t;
          res.json({
            device: {
              ...this.summarize(ctx, dev),
              dpCodes: Object.entries(this._raw[dev.id] || {}).map(([path, value]) => {
                const [ep, cc, attr] = path.split('/');
                return { path, endpoint: Number(ep), cluster: Number(cc), attribute: Number(attr), value };
              }),
            },
            status: st,
          });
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
            : ([...codes].find((c) => /power/i.test(c)) || [...codes][0]);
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
          else delete data[req.params.id]; // empty = back to the fabric's own name
          store.set('data', data);
          res.json({ ok: true, name: name || null });
        } catch (err) {
          res.status(500).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/refresh', role: 'user', handler: async (req, res) => {
        try {
          this.disconnect();
          this.client(ctx);
          await this.pullNodes(ctx);
          res.json({ ok: true, devices: this._devices.length });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/pair', role: 'admin', handler: async (req, res) => {
        try {
          const r = await this.actPair(ctx, { code: req.body?.code, language: req.body?.language });
          if (!r.success) { res.status(400).json({ error: r.error }); return; }
          res.json({ ok: true, message: r.message, nodeId: r.data?.nodeId });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/device/:id/commands', role: 'admin', handler: async (req, res) => {
        try {
          const dev = this.deviceById(req.params.id);
          if (!dev) { res.status(404).json({ error: `no device "${req.params.id}" in the fabric` }); return; }
          let path = String(req.body?.path || '').trim();
          if (!path) { res.status(400).json({ error: 'body needs "path" (attribute path "cluster/attribute" or "endpoint/cluster/attribute")' }); return; }
          if (req.body.value === undefined) { res.status(400).json({ error: 'body needs "value"' }); return; }
          let value = req.body.value;
          if (typeof value === 'string' && /^(true|false)$/i.test(value.trim())) value = value.trim().toLowerCase() === 'true';
          else if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) value = Number(value);
          const parts = path.split('/');
          if (parts.length === 2) path = `${dev.ep}/${path}`;
          const attrs = (this._nodes[dev.nodeId] || {}).attributes || {};
          if (!(path in attrs)) { res.status(400).json({ error: `no attribute "${path}" on this device` }); return; }
          await this.set(ctx, dev, [{ kind: 'write', path, value, echoPath: path }]);
          res.json({ ok: true, status: this._state[dev.id] || {} });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
    ];
  }
}

module.exports = new MatterPlugin();

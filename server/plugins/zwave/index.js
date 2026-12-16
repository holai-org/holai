const mqtt = require('mqtt');

const DEFAULT_URL = 'mqtt://mosquitto:1883'; // the shipped mosquitto sidecar
const DEFAULT_BASE = 'zwave';
const DEFAULT_NAME = 'zwave-js-ui'; // the gateway's default MQTT "name"
const POLL_MS = 60 * 1000; // warmup tick: keeps the MQTT connection alive + samples history
const SAMPLE_MS = 5 * 60 * 1000; // history sampling interval
const RETAIN_DAYS = 370; // history retention (a year + slack)
const NODE_PREFIX = 'node-'; // gateway fallback name for unnamed nodes
/** zwave-js command classes the mapper understands (numeric ids of the
 *  standard Z-Wave spec, mirrored with the gateway's own names) */
const CC = {
  SENSOR_MULTILEVEL: 49,
  METER: 50,
  BINARY_SWITCH: 37,
  MULTILEVEL_SWITCH: 38,
  ALL_SWITCH: 39,
  COLOR_SWITCH: 51,
  THERMOSTAT: 64,
  WINDOW_COVERING: 138,
  DOOR_LOCK: 98,
  BATTERY: 128,
};
/** sensor families the spoken `value` action answers from, in reply order —
 *  `label` is a PHRASES key, translated at say-time per the pipeline language.
 *  `test` classifies a valueId: real Z-Wave units (°C, %, lx, hPa, V/A/W/kWh)
 *  win over the name words because Z-Wave property labels vary widely. */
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
/** units (as Z-Wave JS reports them) that pin a valueId to a family */
const FAMILY_UNITS = {
  temperature: ['°C', 'C', '°F', 'F'],
  humidity: ['%', 'RH'],
  illuminance: ['lx', 'lux'],
  pressure: ['hPa', 'mbar', 'kPa', 'Pascal'],
  voltage: ['V', 'Volt'],
  current: ['A', 'Ampere'],
  power: ['W', 'Watt'],
  energy: ['kWh'],
  battery: ['%'],
};
/** family words found in property/command-class names (unit check comes first) */
const FAMILY_WORDS = {
  temperature: ['temperature', 'temp', 'градус', 'температура', 'temperatura', 'température', 'temperatuur'],
  humidity: ['humidity', 'влажность', 'humedad', 'luftfeuchtigkeit', 'feuchtigkeit', 'wilgotność', 'humidité', 'luchtvochtigheid', 'vochtigheid'],
  illuminance: ['illuminance', 'люкс', 'освещённость', 'освещенность', 'iluminancia', 'beleuchtungsstärke', 'natężenie oświetlenia', 'éclairement', 'luminosité', 'verlichting'],
  pressure: ['pressure', 'давление', 'presión', 'druck', 'ciśnienie', 'pression', 'druk'],
  voltage: ['voltage', 'вольт', 'напряжение', 'voltaje', 'tensión', 'spannung', 'napięcie', 'tension', 'spanning'],
  current: ['current', 'ампер', 'ток', 'corriente', 'stromstärke', 'prąd', 'courant', 'stroom'],
  power: ['power', 'ватт', 'мощность', 'potencia', 'leistung', 'moc', 'puissance', 'vermogen', 'electric_consumed'],
  energy: ['energy', 'потребление', 'расход', 'счётчик', 'счетчик', 'киловатт', 'consumed', 'consumption', 'usage', 'verbrauch', 'zużycie', 'licznik', 'consommation', 'compteur', 'verbruik'],
  battery: ['battery', 'батарея', 'батарейка', 'заряд', 'batería', 'batterie', 'bateria', 'batterij'],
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
    DEVICES_TITLE: 'Z-Wave devices: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — done.',
    DEV_IS: '{name} is {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SCENES_TITLE: 'Scenes: ',
    SCENE_RUN: 'Scene "{name}" is running.',
    SET_DONE: '{name}: {code} = {value} — done.',
    PERMIT_ON: 'Network open for {s} s — press the pairing button on the new device now (secure devices ask for a key in the gateway frontend).',
    R_TEMPERATURE: 'temperature', R_HUMIDITY: 'humidity', R_ILLUMINANCE: 'illuminance',
    R_PRESSURE: 'pressure', R_VOLTAGE: 'voltage', R_CURRENT: 'current',
    R_POWER: 'current power', R_ENERGY: 'energy meter total (kWh)', R_BATTERY: 'battery',
    R_POWER_NOW: 'current power (consumption right now)',
    R_ENERGY_METER: 'energy meter total (not the current draw)',
  },
  ru: {
    DEVICES_TITLE: 'Устройства Z-Wave: ', OFFLINE_MARK: ' (офлайн)',
    CMD_DONE: '{name}: {command}{val} — готово.',
    DEV_IS: '{name} {online} ({type}).',
    ONLINE: 'в сети', OFFLINE: 'офлайн',
    SCENES_TITLE: 'Сцены: ',
    SCENE_RUN: 'Сцена «{name}» запущена.',
    SET_DONE: '{name}: {code} = {value} — готово.',
    PERMIT_ON: 'Сеть открыта на {s} с — нажмите кнопку сопряжения на новом устройстве (безопасным устройствам нужен ключ в веб-интерфейсе шлюза).',
    R_TEMPERATURE: 'температура', R_HUMIDITY: 'влажность', R_ILLUMINANCE: 'освещённость',
    R_PRESSURE: 'давление', R_VOLTAGE: 'напряжение', R_CURRENT: 'ток',
    R_POWER: 'мощность сейчас', R_ENERGY: 'счётчик энергии (кВт·ч)', R_BATTERY: 'батарея',
    R_POWER_NOW: 'мощность сейчас (потребление прямо сейчас)',
    R_ENERGY_METER: 'счётчик энергии (не текущее потребление)',
  },
  es: {
    DEVICES_TITLE: 'Dispositivos Z-Wave: ', OFFLINE_MARK: ' (desconectado)',
    CMD_DONE: '{name}: {command}{val} — hecho.',
    DEV_IS: '{name} está {online} ({type}).',
    ONLINE: 'en línea', OFFLINE: 'desconectado',
    SCENES_TITLE: 'Escenas: ',
    SCENE_RUN: 'La escena «{name}» se está ejecutando.',
    SET_DONE: '{name}: {code} = {value} — hecho.',
    PERMIT_ON: 'Red abierta {s} s — pulsa el botón de emparejamiento del dispositivo nuevo (los dispositivos seguros piden una clave en el frontend del gateway).',
    R_TEMPERATURE: 'temperatura', R_HUMIDITY: 'humedad', R_ILLUMINANCE: 'iluminancia',
    R_PRESSURE: 'presión', R_VOLTAGE: 'voltaje', R_CURRENT: 'corriente',
    R_POWER: 'potencia actual', R_ENERGY: 'contador de energía total (kWh)', R_BATTERY: 'batería',
    R_POWER_NOW: 'potencia actual (consumo ahora mismo)',
    R_ENERGY_METER: 'contador de energía (no el consumo actual)',
  },
  de: {
    DEVICES_TITLE: 'Z-Wave-Geräte: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — erledigt.',
    DEV_IS: '{name} ist {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SCENES_TITLE: 'Szenen: ',
    SCENE_RUN: 'Szene „{name}“ läuft.',
    SET_DONE: '{name}: {code} = {value} — erledigt.',
    PERMIT_ON: 'Netzwerk {s} s offen — drücke jetzt die Kopplungstaste am neuen Gerät (sichere Geräte brauchen einen Schlüssel im Gateway-Frontend).',
    R_TEMPERATURE: 'Temperatur', R_HUMIDITY: 'Luftfeuchtigkeit', R_ILLUMINANCE: 'Beleuchtungsstärke',
    R_PRESSURE: 'Luftdruck', R_VOLTAGE: 'Spannung', R_CURRENT: 'Strom',
    R_POWER: 'aktuelle Leistung', R_ENERGY: 'Energiezähler gesamt (kWh)', R_BATTERY: 'Batterie',
    R_POWER_NOW: 'aktuelle Leistung (Verbrauch gerade jetzt)',
    R_ENERGY_METER: 'Energiezähler gesamt (nicht der aktuelle Verbrauch)',
  },
  pl: {
    DEVICES_TITLE: 'Urządzenia Z-Wave: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — zrobione.',
    DEV_IS: '{name} jest {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SCENES_TITLE: 'Sceny: ',
    SCENE_RUN: 'Scena „{name}” działa.',
    SET_DONE: '{name}: {code} = {value} — zrobione.',
    PERMIT_ON: 'Sieć otwarta na {s} s — naciśnij przycisk parowania na nowym urządzeniu (urządzenia bezpieczne wymagają klucza w frontendzie bramy).',
    R_TEMPERATURE: 'temperatura', R_HUMIDITY: 'wilgotność', R_ILLUMINANCE: 'natężenie światła',
    R_PRESSURE: 'ciśnienie', R_VOLTAGE: 'napięcie', R_CURRENT: 'prąd',
    R_POWER: 'moc teraz', R_ENERGY: 'licznik energii (kWh)', R_BATTERY: 'bateria',
    R_POWER_NOW: 'moc teraz (pobór w tej chwili)',
    R_ENERGY_METER: 'licznik energii (nie aktualny pobór)',
  },
  fr: {
    DEVICES_TITLE: 'Appareils Z-Wave : ', OFFLINE_MARK: ' (hors ligne)',
    CMD_DONE: '{name} : {command}{val} — fait.',
    DEV_IS: '{name} est {online} ({type}).',
    ONLINE: 'en ligne', OFFLINE: 'hors ligne',
    SCENES_TITLE: 'Scènes : ',
    SCENE_RUN: 'La scène « {name} » est lancée.',
    SET_DONE: '{name} : {code} = {value} — fait.',
    PERMIT_ON: 'Réseau ouvert {s} s — appuyez maintenant sur le bouton d’appairage du nouvel appareil (les appareils sécurisés demandent une clé dans le frontend du gateway).',
    R_TEMPERATURE: 'température', R_HUMIDITY: 'humidité', R_ILLUMINANCE: 'éclairement',
    R_PRESSURE: 'pression', R_VOLTAGE: 'tension', R_CURRENT: 'courant',
    R_POWER: 'puissance actuelle', R_ENERGY: "compteur d'énergie total (kWh)", R_BATTERY: 'batterie',
    R_POWER_NOW: 'puissance actuelle (consommation en ce moment)',
    R_ENERGY_METER: "compteur d'énergie (pas la consommation actuelle)",
  },
  nl: {
    DEVICES_TITLE: 'Z-Wave-apparaten: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — gedaan.',
    DEV_IS: '{name} is {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SCENES_TITLE: 'Scènes: ',
    SCENE_RUN: 'Scène "{name}" draait.',
    SET_DONE: '{name}: {code} = {value} — gedaan.',
    PERMIT_ON: 'Netwerk {s} s open — druk nu op de koppelknop van het nieuwe apparaat (beveiligde apparaten vragen een sleutel in de gateway-frontend).',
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

/** the gateway's own topic sanitizer: spaces → _, special chars dropped
 *  (letters incl. accented latin, digits, dash, underscore survive) */
function sanitizeTopic(s) {
  let str = String(s ?? '');
  if (!str) return '';
  str = str.replace(/\s/g, '_');
  return str.replace(/[^A-Za-z0-9-_À-ÖØ-öø-ÿ]/g, '');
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

/** HSV (h 0-360, s/v 0-100) → "#rrggbb" for Z-Wave color bulbs (sRGB primaries,
 *  gamma-corrected, then clamped to full brightness so a dark speakable color
 *  still visibly lights the lamp) */
function hsvToRgb({ h, s, v }) {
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
  // scale to max channel = 1: hue keeps its tone at full lamp brightness
  const mx = Math.max(r, g, b) || 1;
  r /= mx; g /= mx; b /= mx;
  const hx = (c) => Math.round(c * 255).toString(16).padStart(2, '0');
  return `#${hx(r)}${hx(g)}${hx(b)}`;
}

class ZwavePlugin {
  constructor() {
    this.timer = null;
    this._client = null;
    this._clientFactory = null; // test hook: (url, opts) -> client; default mqtt.connect
    this._nodes = []; // node list (the getNodes API answer)
    this._info = null; // getInfo answer
    this._version = null; // app version from the gateway's version topic
    this._gateway = null; // discovered gateway client name (ZWAVE_GATEWAY-…)
    this._state = {}; // nodeId → flat status (property name → live value)
    this._keys = {}; // nodeId → { valueId.id → status key } (built with the node list)
    this._topics = {}; // topic tail (after base) → { nodeId, valueId }
    this._nodeTopics = {}; // node topic head (after base) → nodeId (status/nodeinfo)
    this._avail = {}; // nodeId → boolean (undefined = no status reporting)
    this._pending = {}; // apiName → { resolve, timer } awaiting the response topic
    this._lastSample = 0;
    this._boundMessage = null;
    this._permitTimer = null;
  }

  // ---------- configuration ----------

  cfg(ctx) {
    const stored = ctx.sqlStore('config').get('data') || {};
    const env = {
      url: ctx.env?.ZWAVE_MQTT_URL || process.env.ZWAVE_MQTT_URL || '',
      base: ctx.env?.ZWAVE_MQTT_BASE || process.env.ZWAVE_MQTT_BASE || '',
      name: ctx.env?.ZWAVE_MQTT_NAME || process.env.ZWAVE_MQTT_NAME || '',
      username: ctx.env?.ZWAVE_MQTT_USERNAME || process.env.ZWAVE_MQTT_USERNAME || '',
      password: ctx.env?.ZWAVE_MQTT_PASSWORD || process.env.ZWAVE_MQTT_PASSWORD || '',
    };
    const cfg = {
      url: stored.url || env.url || DEFAULT_URL,
      base: (stored.base || env.base || DEFAULT_BASE).replace(/\/+$/, ''),
      name: (stored.name || env.name || DEFAULT_NAME).trim(),
      username: stored.username || env.username || '',
      password: stored.password || env.password || '',
    };
    cfg.ready = Boolean(cfg.url);
    return cfg;
  }

  masks(cfg) {
    return { url: cfg.url, base: cfg.base, name: cfg.name, username: cfg.username, password: mask(cfg.password) };
  }

  saveConfig(ctx, patch) {
    const store = ctx.sqlStore('config');
    const data = store.get('data') || {};
    for (const key of ['url', 'base', 'name', 'username']) {
      if (patch[key] !== undefined) data[key] = String(patch[key] || '').trim();
    }
    if (patch.password) data.password = patch.password; // empty = keep the stored one
    store.set('data', data);
    this.disconnect(); // a new config reconnects with fresh credentials
    return this.cfg(ctx);
  }

  // ---------- MQTT transport ----------

  disconnect() {
    if (this._permitTimer) { clearTimeout(this._permitTimer); this._permitTimer = null; }
    for (const { timer } of Object.values(this._pending)) clearTimeout(timer);
    this._pending = {};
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
      client.subscribe(`${cfg.base}/#`, { qos: 0 }, (err) => {
        if (err) ctx.logger?.warn?.(`zwave subscribe: ${err.message}`);
      });
      // retained value topics fill the state on their own; the node LIST
      // (names, capabilities) only comes from the gateway's getNodes API
      this.pullNodes(ctx).catch((err) => ctx.logger?.warn?.(`zwave getNodes: ${err.message}`));
    });
    client.on('error', (err) => ctx.logger?.warn?.(`zwave MQTT: ${err.message}`));
    client.on('close', () => { /* the mqtt lib auto-reconnects */ });
    this._boundMessage = (topic, payload) => {
      try { this.onMessage(ctx, cfg, topic, payload); } catch (err) {
        ctx.logger?.warn?.(`zwave message: ${err.message}`);
      }
    };
    client.on('message', this._boundMessage);
    return client;
  }

  /** route one inbound topic into the caches (also the test surface) */
  onMessage(ctx, cfg, topic, payload) {
    const prefix = `${cfg.base}/`;
    if (!topic.startsWith(prefix)) return;
    const tail = topic.slice(prefix.length);
    if (!tail) return;
    const parts = tail.split('/');
    // gateway-internal topics: api answers, client status, version, events
    if (parts[0] === '_CLIENTS') {
      const m = /^ZWAVE_GATEWAY-(.+)$/.exec(parts[1] || '');
      if (m) this._gateway = m[1];
      if (parts[2] === 'api' && parts[3]) {
        const waiter = this._pending[parts[3]];
        if (waiter) {
          clearTimeout(waiter.timer);
          delete this._pending[parts[3]];
          waiter.resolve(safeJson(payload));
        }
        return;
      }
      if (parts[2] === 'version') {
        // time-value payload: the value field carries the app version string
        const j = safeJson(payload);
        this._version = (j && typeof j === 'object' ? j.value : j) ?? null;
      }
      return;
    }
    if (parts[0] === '_EVENTS_') return;
    // node status / nodeinfo topics end with a literal suffix; the head is
    // the gateway's dash-joined node name (location-name)
    const last = parts[parts.length - 1];
    if (last === 'set') return; // our own published write echo — never a state
    if (last === 'status') {
      const nodeId = this._nodeTopics[parts.slice(0, -1).join('/')];
      if (nodeId !== undefined) {
        const j = safeJson(payload);
        const v = typeof j === 'object' && j !== null ? j.value : safeJson(payload);
        this._avail[nodeId] = v === true || v === 'true';
      }
      return;
    }
    if (last === 'nodeinfo') {
      const j = safeJson(payload);
      if (j && typeof j === 'object' && Number.isFinite(Number(j.id))) this.mergeNodeInfo(Number(j.id), j);
      return;
    }
    if (last === 'lastActive') return;
    // value topic — attributed through the topic index built from the node list
    const ref = this._topics[tail];
    if (!ref) return; // unknown node/property before the first getNodes — ignore
    const j = safeJson(payload);
    const value = (j && typeof j === 'object' && !Array.isArray(j) && Object.prototype.hasOwnProperty.call(j, 'value'))
      ? j.value
      : j;
    this.setState(ref.nodeId, ref.valueId, value);
  }

  /** live write of one value into the flat status cache */
  setState(nodeId, valueId, value) {
    const key = (this._keys[nodeId] || {})[valueId.id];
    if (!key) return;
    if (!this._state[nodeId]) this._state[nodeId] = {};
    this._state[nodeId][key] = value;
    this._state[nodeId]._t = Date.now();
  }

  /** merge a nodeinfo payload into the cached node (id/name/loc may change) */
  mergeNodeInfo(nodeId, info) {
    const node = (this._nodes || []).find((n) => n.id === nodeId);
    if (node) {
      for (const k of ['name', 'loc', 'manufacturer', 'productLabel', 'productDescription', 'ready', 'available', 'status', 'failed']) {
        if (info[k] !== undefined) node[k] = info[k];
      }
      this.rebuildIndexes();
    }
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

  // ---------- gateway API over MQTT (request/response) ----------

  /** call one gateway API: publish `{"args":[…]}` to …/api/<name>/set and
   *  resolve with the answer published on the same topic without /set.
   *  Same-name calls are serialized — the connect-time getNodes and a
   *  user-triggered one must never race on the pending response. */
  async apiCall(ctx, name, args = [], timeoutMs = 6000) {
    const cfg = this.cfg(ctx);
    const client = await this.awaitOnline(ctx);
    const gw = this._gateway || cfg.name;
    this._chain = this._chain || {};
    const prev = this._chain[name] || Promise.resolve();
    const run = prev.catch(() => {}).then(async () => {
      client.publish(`${cfg.base}/_CLIENTS/ZWAVE_GATEWAY-${sanitizeTopic(gw)}/api/${name}/set`, JSON.stringify({ args }));
      const answer = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          delete this._pending[name];
          reject(new Error(`the gateway did not answer the ${name} API call — enable the MQTT gateway in the Z-Wave JS UI settings (Settings → MQTT)`));
        }, timeoutMs);
        this._pending[name] = { resolve, timer };
      });
      if (!answer || typeof answer !== 'object' || answer.success === false) {
        throw new Error(answer?.message || `the ${name} API call failed`);
      }
      return answer.result;
    });
    this._chain[name] = run.catch(() => {});
    return run;
  }

  /** the authoritative node list: names, product info, capabilities */
  async pullNodes(ctx) {
    const nodes = await this.apiCall(ctx, 'getNodes');
    if (Array.isArray(nodes)) {
      this._nodes = nodes;
      this.rebuildIndexes();
    }
    return this._nodes;
  }

  // ---------- topic index (the gateway's own topic rules) ----------

  /** status keys of a node's values: property name, disambiguated with the
   *  endpoint or the property key when a name occurs twice (multi-gang
   *  switches, meters with several registers). Meters and the battery CC
   *  get their semantic family as the key ("power", "energy", "battery") —
   *  their raw property/propertyKey names are meaningless numbers. */
  statusKeys(node) {
    const counts = {};
    const list = this.valuesOf(node);
    for (const v of list) counts[v.propertyName] = (counts[v.propertyName] || 0) + 1;
    const used = new Set();
    const out = {};
    for (const v of list) {
      const fam = this.familyOf(v);
      let key;
      if ((v.commandClass === CC.METER || v.commandClass === CC.BATTERY) && fam) {
        key = fam;
      } else {
        key = v.propertyName;
        if ((counts[v.propertyName] || 0) > 1) {
          key += v.propertyKey !== undefined && v.propertyKey !== null ? `_${String(v.propertyKey)}` : `_e${v.endpoint || 0}`;
        }
      }
      if (used.has(key)) {
        key = v.propertyKey !== undefined && v.propertyKey !== null ? `${v.propertyName}_${String(v.propertyKey)}` : `${v.propertyName}_e${v.endpoint || 0}`;
      }
      used.add(key);
      out[v.id] = key;
    }
    return out;
  }

  /** the node's valueIds as an array (the gateway ships them as a record) */
  valuesOf(node) {
    const v = node.values;
    if (Array.isArray(v)) return v.filter(Boolean);
    if (v && typeof v === 'object') return Object.values(v);
    return [];
  }

  /** the topic head of a node: [loc/]name — the value topic form */
  nodeHead(node, { joinLoc = false } = {}) {
    const name = node.name ? sanitizeTopic(node.name) : `${NODE_PREFIX}${node.id}`;
    const loc = node.loc ? sanitizeTopic(node.loc) : '';
    if (joinLoc) return loc ? `${loc}-${name}` : name;
    return loc ? `${loc}/${name}` : name;
  }

  /** rebuild the topic → valueId / node → id indexes from the node list;
   *  the gateway has TWO topic modes (named and valueId topics) and both
   *  locations may be joined or split — all variants are registered */
  rebuildIndexes() {
    const topics = {};
    const nodeTopics = {};
    for (const node of this._nodes || []) {
      const heads = [this.nodeHead(node), this.nodeHead(node, { joinLoc: true }), String(node.id), `${NODE_PREFIX}${node.id}`];
      for (const h of new Set(heads)) nodeTopics[h] = node.id;
      for (const v of this.valuesOf(node)) {
        const prop = sanitizeTopic(v.propertyName);
        const key = v.propertyKey !== undefined && v.propertyKey !== null ? sanitizeTopic(String(v.propertyKey)) : null;
        const ccName = sanitizeTopic(v.commandClassName || '');
        const tails = [];
        if (ccName) tails.push(`${ccName}/endpoint_${v.endpoint || 0}/${prop}`);
        tails.push(`${v.commandClass}/${v.endpoint || 0}/${sanitizeTopic(String(v.property))}`);
        const ref = { nodeId: node.id, valueId: v };
        const headVariants = [
          this.nodeHead(node),
          this.nodeHead(node, { joinLoc: true }),
          String(node.id),
          ...(node.loc ? [`${sanitizeTopic(node.loc)}/${node.id}`] : []),
          node.name ? sanitizeTopic(node.name) : `${NODE_PREFIX}${node.id}`,
        ];
        for (const head of headVariants) {
          for (const tail of tails) {
            topics[`${head}/${tail}${key ? `/${key}` : ''}`] = ref;
          }
        }
      }
    }
    this._topics = topics;
    this._nodeTopics = nodeTopics;
    this._keys = {};
    for (const node of this._nodes || []) this._keys[node.id] = this.statusKeys(node);
  }

  // ---------- devices ----------

  /** the device list: every node except the controller (id 1) */
  async devices(ctx) {
    await this.awaitOnline(ctx);
    if (!this._nodes || !this._nodes.length) {
      throw new Error('no node list from the gateway yet — press Refresh (or Test) so the plugin loads it with the getNodes call');
    }
    return this._nodes.filter((n) => n && Number.isFinite(Number(n.id)) && Number(n.id) !== 1);
  }

  nodeById(id) {
    return (this._nodes || []).find((n) => Number(n.id) === Number(id)) || null;
  }

  aliases(ctx) {
    return ctx.sqlStore('aliases').get('data') || {};
  }

  /** display name = alias when set; `orig` keeps the gateway's own name.
   *  Devices are matched on BOTH (id = node id, name = node name). */
  showName(aliases, node) {
    const a = aliases[node.id];
    return { name: a || node.name || `${NODE_PREFIX}${node.id}`, orig: node.name || `${NODE_PREFIX}${node.id}` };
  }

  onlineOf(node) {
    // nodes without status reporting count as online (never invent offline)
    return this._avail[node.id] !== false;
  }

  /** the control verbs this device actually supports (the candidates
   *  mapCommand resolves against) — lets editors offer only real actions */
  commandsOf(node) {
    const out = [];
    const add = (c) => { if (!out.includes(c)) out.push(c); };
    const writeable = (cc, prop) => this.valuesOf(node).some((v) => v.commandClass === cc && v.property === prop && v.writeable);
    const has = (cc) => this.valuesOf(node).some((v) => v.commandClass === cc);
    if (writeable(CC.DOOR_LOCK, 'targetMode')) { add('lock'); add('unlock'); }
    else if (writeable(CC.BINARY_SWITCH, 'targetValue') || writeable(CC.ALL_SWITCH, 'targetValue')) { add('on'); add('off'); add('toggle'); }
    if (writeable(CC.MULTILEVEL_SWITCH, 'targetValue')) {
      if (has(CC.WINDOW_COVERING)) { add('position'); add('open'); add('close'); }
      else {
        // a dimmer is switched by driving Multilevel to its max/min
        add('on'); add('off'); add('toggle');
        add('brightness');
        // fan drivers ride Multilevel as well — 'speed' speaks percentages
        add('speed');
      }
    }
    if (writeable(CC.COLOR_SWITCH, 'targetColor')) add('color');
    if (writeable(CC.THERMOSTAT, 'setpoint')) add('temp');
    if (writeable(CC.THERMOSTAT, 'mode')) add('mode');
    return out;
  }

  typeOf(node) {
    const has = (cc) => this.valuesOf(node).some((v) => v.commandClass === cc);
    if (has(CC.DOOR_LOCK)) return 'lock';
    if (has(CC.WINDOW_COVERING)) return 'cover';
    if (has(CC.THERMOSTAT)) return 'climate';
    if (has(CC.COLOR_SWITCH)) return 'light';
    const dc = node.deviceClass || {};
    const n = norm(`${dc.generic?.label || ''} ${dc.specific?.label || ''}`);
    if (n.includes('thermostat')) return 'climate';
    if (n.includes('fan')) return 'fan';
    if (has(CC.MULTILEVEL_SWITCH)) {
      if (n.includes('motor') || n.includes('cover') || n.includes('blind')) return 'cover';
      return 'light';
    }
    if (n.includes('switch')) return 'switch';
    if (n.includes('sensor') || has(CC.SENSOR_MULTILEVEL) || has(CC.BATTERY)) return 'sensor';
    if (has(CC.METER)) return 'meter';
    return 'other';
  }

  summarize(ctx, node) {
    const st = this._state[node.id] || {};
    const status = { ...st };
    delete status._t;
    const { name, orig } = this.showName(this.aliases(ctx), node);
    return {
      id: node.id,
      name,
      orig,
      type: this.typeOf(node),
      model: node.productLabel || null,
      vendor: node.manufacturer || null,
      online: this.onlineOf(node),
      status,
      // control verbs the device supports (empty = read-only, e.g. a sensor)
      commands: this.commandsOf(node),
    };
  }

  match(list, name, aliases = {}) {
    const want = norm(name);
    if (!want) return null;
    const label = (n) => norm(aliases[n.id] || n.name || `${NODE_PREFIX}${n.id}`);
    for (const n of list) if (label(n) === want) return n;
    for (const n of list) {
      const l = label(n);
      if (l.startsWith(want) || want.startsWith(l)) return n;
    }
    for (const n of list) {
      const l = label(n);
      if (l.includes(want) || want.includes(l)) return n;
    }
    const wantTokens = new Set(want.split(' '));
    let best = null;
    let bestScore = 0;
    for (const n of list) {
      const tokens = new Set(label(n).split(' '));
      let score = 0;
      for (const tk of wantTokens) if (tokens.has(tk)) score += 1;
      if (score > bestScore) {
        bestScore = score;
        best = n;
      }
    }
    return best;
  }

  suggestions(list, name, aliases = {}) {
    const wantTokens = norm(name).split(' ');
    const label = (n) => aliases[n.id] || n.name || `${NODE_PREFIX}${n.id}`;
    const close = list
      .filter((n) => {
        const l = norm(label(n));
        return wantTokens.some((tk) => tk && (l.includes(tk) || tk.includes(l)));
      })
      .map((n) => label(n));
    if (close.length) return close.slice(0, 5);
    return list.slice(0, 5).map((n) => label(n));
  }

  // ---------- DP mapping (control) ----------

  /** writeable valueId of a node by command class + property (optional endpoint) */
  pickValue(node, cc, property, endpoint = null) {
    const cands = this.valuesOf(node).filter((v) => v.commandClass === cc && v.property === property && v.writeable);
    if (!cands.length) return null;
    if (endpoint !== null && Number.isFinite(Number(endpoint)) && Number(endpoint) > 0) {
      return cands.find((v) => (v.endpoint || 0) === Number(endpoint)) || null;
    }
    return cands.find((v) => (v.endpoint || 0) === 0) || cands[0];
  }

  featureRange(v, defMin, defMax) {
    const min = Number.isFinite(Number(v?.min)) ? Number(v.min) : defMin;
    const max = Number.isFinite(Number(v?.max)) ? Number(v.max) : defMax;
    return { min, max };
  }

  /** maps a voice command to ONE write (valueId + value); null = unsupported */
  mapCommand(node, command, value, outlet) {
    const clampPct = (v) => {
      const num = Number(v);
      if (!Number.isFinite(num) || num < 0 || num > 100) return null;
      return num;
    };
    const ep = outlet !== undefined && Number(outlet) > 0 ? Number(outlet) : null;

    switch (command) {
      case 'on':
      case 'off':
      case 'toggle': {
        let v = this.pickValue(node, CC.BINARY_SWITCH, 'targetValue', ep)
          || this.pickValue(node, CC.ALL_SWITCH, 'targetValue', ep);
        if (!v && ep === null) v = this.pickValue(node, CC.BINARY_SWITCH, 'targetValue', 1);
        if (!v && ep === null) v = this.pickValue(node, CC.MULTILEVEL_SWITCH, 'targetValue', null);
        if (!v) return null;
        if (v.commandClass === CC.MULTILEVEL_SWITCH) {
          // dimmers/sockets without a binary switch: drive the level to
          // max/min instead of a boolean state
          const { min, max } = this.featureRange(v, 0, 99);
          let on = command === 'on';
          if (command === 'toggle') {
            const curV = this.valuesOf(node).find((x) => x.commandClass === CC.MULTILEVEL_SWITCH
              && x.property === 'currentValue' && (x.endpoint || 0) === (v.endpoint || 0));
            const cur = curV ? (this._state[node.id] || {})[(this._keys[node.id] || {})[curV.id]] : undefined;
            on = !((Number(cur) || 0) > 0);
          }
          return { valueId: v, value: on ? max : min };
        }
        let on = command === 'on';
        if (command === 'toggle') {
          // toggle reads the CURRENT state value of the same endpoint
          const curV = this.valuesOf(node).find((x) => x.commandClass === v.commandClass
            && x.property === 'currentValue' && (x.endpoint || 0) === (v.endpoint || 0));
          const cur = curV ? (this._state[node.id] || {})[(this._keys[node.id] || {})[curV.id]] : undefined;
          on = !(cur === true || cur === 'true' || cur === 255 || cur === 'ON');
        }
        return { valueId: v, value: on };
      }
      case 'brightness':
      case 'position':
      case 'speed': {
        const v = this.pickValue(node, CC.MULTILEVEL_SWITCH, 'targetValue', ep);
        if (!v) return null;
        const { min, max } = this.featureRange(v, 0, 99);
        let pct;
        if (command === 'speed') {
          if (typeof value === 'string' && !Number.isFinite(Number(value))) {
            const map = { low: 33, medium: 66, high: 100 };
            pct = map[String(value || '').toLowerCase()] ?? null;
          } else pct = clampPct(value);
        } else pct = clampPct(value);
        if (pct === null) return null;
        return { valueId: v, value: Math.round(min + (pct / 100) * (max - min)) };
      }
      case 'open':
      case 'close': {
        if (!this.valuesOf(node).some((x) => x.commandClass === CC.WINDOW_COVERING || x.commandClass === CC.MULTILEVEL_SWITCH)) return null;
        const v = this.pickValue(node, CC.MULTILEVEL_SWITCH, 'targetValue', ep);
        if (!v) return null;
        const { min, max } = this.featureRange(v, 0, 99);
        return { valueId: v, value: command === 'open' ? max : min };
      }
      case 'color': {
        const v = this.pickValue(node, CC.COLOR_SWITCH, 'targetColor', ep);
        if (!v) return null;
        const parsed = parseColor(value);
        if (!parsed) return null;
        return { valueId: v, value: hsvToRgb(parsed) };
      }
      case 'temp': {
        const v = this.pickValue(node, CC.THERMOSTAT, 'setpoint', ep);
        if (!v) return null;
        const num = Number(value);
        if (!Number.isFinite(num) || num < 5 || num > 40) return null;
        const { min, max } = this.featureRange(v, 5, 30);
        return { valueId: v, value: Math.max(min, Math.min(max, Math.round(num * 2) / 2)) };
      }
      case 'mode': {
        const v = this.pickValue(node, CC.THERMOSTAT, 'mode', ep);
        if (!v) return null;
        const states = Array.isArray(v.states) ? v.states : [];
        const want = norm(value);
        if (!want) return null;
        const hit = states.find((s) => norm(s?.text) === want)
          || states.find((s) => norm(s?.text).startsWith(want) || want.startsWith(norm(s?.text)));
        if (!hit) return null;
        return { valueId: v, value: hit.value };
      }
      case 'lock':
      case 'unlock': {
        const v = this.pickValue(node, CC.DOOR_LOCK, 'targetMode', ep);
        if (!v) return null;
        return { valueId: v, value: command === 'lock' };
      }
      default:
        return null;
    }
  }

  /** write topic of a valueId (the same builder the gateway uses) */
  topicOf(node, valueId) {
    const head = this.nodeHead(node);
    const prop = sanitizeTopic(valueId.propertyName);
    const key = valueId.propertyKey !== undefined && valueId.propertyKey !== null ? sanitizeTopic(String(valueId.propertyKey)) : null;
    const ccName = sanitizeTopic(valueId.commandClassName || '');
    return `${head}/${ccName || String(valueId.commandClass)}/endpoint_${valueId.endpoint || 0}/${prop}${key ? `/${key}` : ''}`;
  }

  /** publish a write and wait for the value topic to echo it (Z-Wave
   *  devices report asynchronously — hence the bounded re-read). The
   *  device's own report lands on currentValue/currentColor, so the wait
   *  keys off the reported value, not the written target. */
  async set(ctx, node, valueId, value) {
    const cfg = this.cfg(ctx);
    const client = await this.awaitOnline(ctx);
    const tail = this.topicOf(node, valueId);
    client.publish(`${cfg.base}/${tail}/set`, JSON.stringify({ value }));
    const keys = this._keys[node.id] || {};
    const reported = valueId.property.startsWith('target')
      ? { 37: 'currentValue', 38: 'currentValue', 39: 'currentValue', 51: 'currentColor', 98: 'currentValue' }[valueId.commandClass]
      : null;
    const echoV = reported
      ? this.valuesOf(node).find((x) => x.commandClass === valueId.commandClass
        && x.property === reported && (x.endpoint || 0) === (valueId.endpoint || 0))
      : null;
    const echoKey = (echoV && keys[echoV.id]) || keys[valueId.id];
    const applied = () => {
      const cur = (this._state[node.id] || {})[echoKey];
      return cur === undefined || String(cur) === String(value);
    };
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
    const c = String(code).toLowerCase();
    if (/kwh|energy|consumed|consumption/.test(c)) return 'counter';
    if (/power|watt/.test(c)) return 'power';
    return 'sensor';
  }

  /** aggregate samples to {kind, series, cumulative, total, min, max, avg} */
  aggregate(samples, code, bucketMs, from, to) {
    let kind = this.kindOf(code);
    // energy meters accumulate (kWh) — never integrate their level
    if (kind === 'counter') kind = 'counter';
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

  /** fresh numeric state of every node → history rows */
  async sampleAll(ctx) {
    const list = this._nodes || [];
    if (!list.length) return;
    const now = Date.now();
    const rows = [];
    for (const n of list) {
      const st = this._state[n.id];
      if (st) rows.push({ id: n.id, t: now, status: st });
    }
    this.recordSamples(ctx, rows);
  }

  // ---------- scenes (the gateway's own scene store) ----------

  async scenes(ctx) {
    const rows = await this.apiCall(ctx, '_getScenes');
    return (Array.isArray(rows) ? rows : []).map((s) => ({
      id: String(s.id),
      name: s.label || `scene ${s.id}`,
      sceneId: String(s.id),
      enabled: true,
    }));
  }

  async runScene(ctx, scene) {
    await this.apiCall(ctx, '_activateScene', [Number(scene.sceneId)]);
    ctx.publish?.('zwave.scene', { sceneId: scene.id, name: scene.name });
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

  findNode(ctx, name, list) {
    const n = this.match(list, name, this.aliases(ctx));
    return n || null;
  }

  missError(list, name, aliases) {
    return `no Z-Wave device matching "${name}" — closest: ${this.suggestions(list, name, aliases).join(', ')}`;
  }

  /** sensor families of one node's values, classified by unit first and
   *  name words second — Z-Wave property labels vary too much for names alone */
  familyOf(v) {
    if (v.commandClass === CC.BATTERY) return 'battery';
    if (v.commandClass === CC.METER) {
      const unit = String(v.unit || '').trim().toLowerCase();
      if (unit === 'w' || unit === 'watt') return 'power';
      if (unit === 'kwh') return 'energy';
    }
    const unit = String(v.unit || '').trim().toLowerCase();
    for (const [fam, units] of Object.entries(FAMILY_UNITS)) {
      if (units.some((u) => u.toLowerCase() === unit)) return fam;
    }
    const words = norm(`${v.propertyName || ''} ${v.propertyKey ?? ''} ${v.commandClassName || ''}`);
    for (const [fam, list] of Object.entries(FAMILY_WORDS)) {
      if (list.some((w) => words.includes(norm(w)))) return fam;
    }
    return null;
  }

  /** live reading of one family value: the exact value from the status
   *  cache, falling back to the valueId snapshot the getNodes answer
   *  carried (the gateway keeps nodes' live values in it) */
  readingOf(node, v) {
    const key = (this._keys[node.id] || {})[v.id];
    const raw = (this._state[node.id] || {})[key];
    const n = Number(raw !== undefined ? raw : v.value);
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
    const node = this.findNode(ctx, name, list);
    if (!node) return { success: false, error: this.missError(list, name, aliases) };
    const label = this.showName(aliases, node).name;
    if (!this.onlineOf(node)) {
      return { success: false, error: `"${label}" is offline — no reading right now` };
    }
    const lang = lg(args);
    const readings = [];
    const wanted = String(args?.reading || '').trim().toLowerCase();
    let famKey = null;
    if (args?.dpCode) {
      const v = this.valuesOf(node).find((x) => (x.propertyName === args.dpCode || x.property === args.dpCode)
        && Number.isFinite(Number(this.readingOf(node, x))));
      if (v) {
        const fam = this.familyOf(v);
        readings.push({ code: v.propertyName, label: fam ? READING_FAMILIES[fam].label : v.propertyName, value: Number(this.readingOf(node, v)), unit: fam ? READING_FAMILIES[fam].unit : (v.unit || '') });
      }
    } else {
      // the asked kind resolves through the multilingual word list — an
      // UNKNOWN word answers nothing (honest) instead of every family
      famKey = readingFamily(wanted);
      if (!wanted || famKey) {
        for (const v of this.valuesOf(node)) {
          if (v.readable === false || typeof v.value === 'boolean') continue;
          const fam = this.familyOf(v);
          if (!fam || (famKey && fam !== famKey)) continue;
          const val = this.readingOf(node, v);
          if (val === null) continue;
          const key = (this._keys[node.id] || {})[v.id] || v.propertyName;
          if (readings.some((r) => r.code === key)) continue; // one reading per status key
          readings.push({ code: key, label: READING_FAMILIES[fam].label, value: val, unit: READING_FAMILIES[fam].unit });
        }
      }
    }
    if (!readings.length) {
      return { success: false, error: `"${label}" reports no sensor reading${wanted ? ` for "${wanted}"` : ''}` };
    }
    const parts = readings.map((r) => `${say(lang, r.label)} ${Math.round(r.value * 100) / 100}${r.unit}`);
    ctx.publish?.('zwave.value', { deviceId: node.id, name: label, readings });
    return {
      success: true,
      message: `${label}: ${parts.join(', ')}.`,
      data: { device: { id: node.id, name: label }, readings },
    };
  }

  async actDevices(ctx, args) {
    const list = await this.devices(ctx);
    const aliases = this.aliases(ctx);
    let rows = list.map((n) => this.summarize(ctx, n));
    const raw = String(args?.query || '').trim();
    if (raw) rows = rows.filter((d) => norm(`${d.name} ${d.orig} ${d.type} ${d.model || ''} ${d.vendor || ''}`).includes(norm(raw)));
    if (!rows.length) {
      return { success: false, error: raw ? `no Z-Wave device matching "${raw}"` : 'the Z-Wave network has no devices yet — include them in the gateway frontend' };
    }
    return { success: true, message: `${say(lg(args), 'DEVICES_TITLE')}${rows.map((d) => `${d.name}${d.online ? '' : say(lg(args), 'OFFLINE_MARK')}`).join(', ')}.`, data: { devices: rows } };
  }

  async actControl(ctx, args) {
    const name = String(args?.device || '').trim();
    const command = String(args?.command || '').trim().toLowerCase();
    if (!name) return { success: false, error: 'control needs a device name' };
    if (!command) return { success: false, error: 'control needs a command (on, off, toggle, brightness, color, position, speed, temp, mode, lock, unlock, open, close)' };
    const list = await this.devices(ctx);
    const aliases = this.aliases(ctx);
    const node = this.findNode(ctx, name, list);
    if (!node) return { success: false, error: this.missError(list, name, aliases) };
    // AI permission gate (docs/architecture.md "AI permissions & consent"):
    // actuation on the RESOLVED device asks the user (allow / ask each
    // time / deny, per user + device) — ctx.confirm is absent on cores
    // without the gate and the call then behaves as before. Plugin
    // pseudouser calls (a scenario cascade acting on devices) are the
    // user's own will — they run without the gate (ctx.aiCall is false).
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: node.id, name: node.name || `${NODE_PREFIX}${node.id}` });
    const summary0 = this.summarize(ctx, node);
    if (!summary0.online) {
      return { success: false, error: `"${summary0.name}" is offline right now` };
    }
    const write = this.mapCommand(node, command, args?.value, args?.outlet);
    if (!write) {
      return { success: false, error: `command "${command}" is not available on "${summary0.name}" — the dp action writes raw properties` };
    }
    await this.set(ctx, node, write.valueId, write.value);
    const summary = this.summarize(ctx, node);
    ctx.publish?.('zwave.device', { deviceId: node.id, name: summary.name, status: summary.status });
    const val = args?.value !== undefined && args?.value !== '' ? ` ${args.value}` : '';
    return { success: true, message: say(lg(args), 'CMD_DONE', { name: summary.name, command, val }), data: { device: summary } };
  }

  async actStatus(ctx, args) {
    const name = String(args?.device || '').trim();
    if (!name) return { success: false, error: 'status needs a device name' };
    const list = await this.devices(ctx);
    const aliases = this.aliases(ctx);
    const node = this.findNode(ctx, name, list);
    if (!node) return { success: false, error: this.missError(list, name, aliases) };
    const st = { ...(this._state[node.id] || {}) };
    delete st._t;
    const detail = {
      ...this.summarize(ctx, node),
      dpCodes: this.valuesOf(node).map((v) => ({
        id: v.id,
        property: v.propertyName,
        propertyKey: v.propertyKey ?? null,
        commandClass: v.commandClassName || v.commandClass,
        endpoint: v.endpoint || 0,
        type: v.type,
        unit: v.unit || null,
        readable: v.readable !== false,
        writeable: Boolean(v.writeable),
      })),
    };
    return { success: true, message: say(lg(args), 'DEV_IS', { name: detail.name, online: detail.online ? say(lg(args), 'ONLINE') : say(lg(args), 'OFFLINE'), type: detail.type }), data: { device: detail, status: st } };
  }

  async actScenes(ctx, args) {
    const rows = await this.scenes(ctx);
    if (!rows.length) return { success: false, error: 'no scenes found — create scenes in the gateway frontend' };
    return { success: true, message: `${say(lg(args), 'SCENES_TITLE')}${rows.map((s) => s.name).join(', ')}.`, data: { scenes: rows } };
  }

  async actTrigger(ctx, args) {
    const want = String(args?.sceneId || '').trim();
    if (!want) return { success: false, error: 'trigger needs a sceneId (from the scenes action)' };
    const all = await this.scenes(ctx);
    const sc = all.find((s) => s.id === want || String(s.sceneId) === want)
      || all.find((s) => norm(s.name) === norm(want))
      || all.find((s) => norm(s.name).includes(norm(want)));
    if (!sc) {
      return { success: false, error: `no scene matching "${want}" — available: ${all.slice(0, 5).map((s) => s.name).join(', ')}` };
    }
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: sc.id, name: sc.name });
    await this.runScene(ctx, sc);
    return { success: true, message: say(lg(args), 'SCENE_RUN', { name: sc.name }), data: { scene: sc } };
  }

  async actPermit(ctx, args) {
    if (!ctx.user || ctx.user.role !== 'admin') {
      return { success: false, error: 'inclusion is admin-only' };
    }
    const seconds = Math.max(10, Math.min(300, Number(args?.value) || 60));
    await this.apiCall(ctx, 'startInclusion', [0, {}]); // strategy 0 = the node decides its security level
    ctx.publish?.('zwave.join', { seconds });
    // the window closes itself: a second press stops it right away
    if (this._permitTimer) clearTimeout(this._permitTimer);
    const client = this._client;
    const cfg = this.cfg(ctx);
    const gw = this._gateway || cfg.name;
    this._permitTimer = setTimeout(() => {
      this._permitTimer = null;
      try {
        if (client && client.connected) {
          client.publish(`${cfg.base}/_CLIENTS/ZWAVE_GATEWAY-${sanitizeTopic(gw)}/api/stopInclusion/set`, JSON.stringify({ args: [] }));
        }
      } catch { /* the client is gone — inclusion times out on its own */ }
    }, seconds * 1000);
    this._permitTimer.unref?.();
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
    const node = this.findNode(ctx, name, list);
    if (!node) return { success: false, error: this.missError(list, name, aliases) };
    const cands = this.valuesOf(node).filter((v) => v.propertyName === code || v.property === code);
    if (!cands.length) {
      const names = [...new Set(this.valuesOf(node).map((v) => v.propertyName))].slice(0, 6).join(', ');
      return { success: false, error: `"${label(node)}" has no property "${code}" — its properties: ${names}` };
    }
    const writeable = cands.find((v) => v.writeable) || cands[0];
    const ep = args?.outlet !== undefined && Number(args.outlet) > 0 ? Number(args.outlet) : null;
    const v = (ep !== null && cands.length > 1 && cands.find((x) => (x.endpoint || 0) === ep)) || writeable;
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: node.id, name: node.name || `${NODE_PREFIX}${node.id}` });
    await this.set(ctx, node, v, value);
    ctx.publish?.('zwave.device', { deviceId: node.id, name: label(node), status: this._state[node.id] || {} });
    return { success: true, message: say(lg(args), 'SET_DONE', { name: label(node), code, value: JSON.stringify(value) }), data: { device: node.id, code, value } };
  }

  // ---------- plugin routes ----------

  /**
   * Runtime dashboard widgets: one chart card per device with sensor
   * readings (merged with the manifest's static `quick-devices` widget by
   * the /dashboard route). Serves the in-memory state — never a network
   * round-trip — so the widget registry stays cheap.
   */
  async widgets(ctx) {
    if (!this._nodes || !this._nodes.length) return [];
    const cards = [];
    for (const node of this._nodes) {
      if (Number(node.id) === 1) continue;
      let hasReadings = false;
      try {
        for (const v of this.valuesOf(node)) {
          if (v.readable === false || typeof v.value === 'boolean') continue;
          const key = String((this._keys[node.id] || {})[v.id] || '');
          if (/^currentValue|^targetValue/.test(key)) continue; // actuator states, not readings
          if (!this.familyOf(v)) continue; // only real sensor families get a card
          if (this.readingOf(node, v) === null) continue; // live state or the getNodes snapshot
          hasReadings = true;
          break;
        }
      } catch { /* skip the card on a summarize failure */ }
      if (!hasReadings) continue;
      const lbl = this.showName(this.aliases(ctx), node).name;
      cards.push({
        id: `device-${node.id}`,
        title: lbl,
        entry: `widgets/device.html?dev=${encodeURIComponent(node.id)}`,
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
          info: this._info ? { homeId: this._info.homeId ?? null, status: this._info.status ?? null } : null,
          version: this._version,
        });
      } },
      { method: 'PUT', path: '/config', role: 'admin', handler: async (req, res) => {
        const cfg = this.saveConfig(ctx, req.body || {});
        res.json({ ready: cfg.ready, config: this.masks(cfg) });
      } },
      { method: 'DELETE', path: '/config', role: 'admin', handler: async (req, res) => {
        ctx.sqlStore('config').set('data', {});
        this.disconnect();
        this._nodes = [];
        this._info = null;
        this._version = null;
        this._gateway = null;
        this._state = {};
        this._avail = {};
        this._topics = {};
        this._nodeTopics = {};
        const cfg = this.cfg(ctx);
        res.json({ ready: cfg.ready, config: this.masks(cfg) });
      } },
      { method: 'GET', path: '/test', role: 'admin', handler: async (req, res) => {
        const cfg = this.cfg(ctx);
        if (!cfg.ready) { res.status(400).json({ error: 'the MQTT broker URL is not set — save the config first' }); return; }
        try {
          const client = this.client(ctx);
          await this.awaitOnline(ctx);
          await this.pullNodes(ctx);
          try { this._info = await this.apiCall(ctx, 'getInfo'); } catch { /* optional */ }
          res.json({
            ok: true,
            connected: client.connected,
            devices: this._nodes.filter((n) => Number(n.id) !== 1).length,
            base: cfg.base,
            gateway: this._gateway || cfg.name,
            version: this._version,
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
          ctx.sqlStore('widget-cards').set('devices', list.map((n) => ({
            id: n.id,
            name: this.showName(aliases, n).name,
          })));
          res.json({ devices: list.map((n) => this.summarize(ctx, n)) });
        } catch (err) {
          res.status(502).json({
            error: err.message,
            lastKnown: ctx.sqlStore('widget-cards').get('devices') || [],
          });
        }
      } },
      { method: 'GET', path: '/device/:id', role: 'user', handler: async (req, res) => {
        try {
          const node = this.nodeById(req.params.id);
          if (!node) { res.status(404).json({ error: `no device "${req.params.id}" on the Z-Wave network` }); return; }
          const st = { ...(this._state[node.id] || {}) };
          delete st._t;
          res.json({ device: { ...this.summarize(ctx, node), dpCodes: this.valuesOf(node) }, status: st });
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
          this.client(ctx);
          await this.pullNodes(ctx);
          res.json({ ok: true, devices: this._nodes.filter((n) => Number(n.id) !== 1).length });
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
      { method: 'GET', path: '/scenes', role: 'user', handler: async (req, res) => {
        try {
          res.json({ scenes: await this.scenes(ctx) });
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
          const node = this.nodeById(req.params.id);
          if (!node) { res.status(404).json({ error: `no device "${req.params.id}" on the Z-Wave network` }); return; }
          const property = String(req.body?.property || '').trim();
          if (!property) { res.status(400).json({ error: 'body needs "property"' }); return; }
          if (req.body.value === undefined) { res.status(400).json({ error: 'body needs "value"' }); return; }
          let value = req.body.value;
          if (typeof value === 'string' && /^(true|false)$/i.test(value.trim())) value = value.trim().toLowerCase() === 'true';
          else if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) value = Number(value);
          const cands = this.valuesOf(node).filter((v) => (v.propertyName === property || v.property === property) && v.writeable);
          if (!cands.length) { res.status(400).json({ error: `no writeable property "${property}"` }); return; }
          const v = (Number(req.body?.endpoint) > 0 && cands.find((x) => (x.endpoint || 0) === Number(req.body.endpoint))) || cands[0];
          await this.set(ctx, node, v, value);
          res.json({ ok: true, status: this._state[node.id] || {} });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
    ];
  }
}

/** display label helper for error paths (no alias resolution needed) */
function label(node) {
  return node.name || `${NODE_PREFIX}${node.id}`;
}

module.exports = new ZwavePlugin();

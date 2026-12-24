const crypto = require('crypto');
const local = require('./local');

const REGIONS = {
  cn: 'https://openapi.tuyacn.com',
  us: 'https://openapi.tuyaus.com',
  eu: 'https://openapi.tuyaeu.com',
  in: 'https://openapi.tuyain.com',
};
// Tuya's shared app login channel for the QR bind (user code -> QR token ->
// app scan -> sharing token info, plain REST). The built-in client id/schema
// pair is the channel Tuya provisions for integrations; override both via env
// (TUYA_QR_CLIENT_ID / TUYA_QR_SCHEMA) once this home ships its own.
const QR_CLIENT_ID = process.env.TUYA_QR_CLIENT_ID || 'HA_3y9q4ak7g4ephrvke';
const QR_SCHEMA = process.env.TUYA_QR_SCHEMA || 'haauthorize';
const QR_BASE = 'https://apigw.iotbing.com';
const CACHE_TTL = 30 * 1000;
const POLL_MS = 60 * 1000; // warmup tick: keeps the token warm + refreshes the device cache
const SAMPLE_MS = 5 * 60 * 1000; // history sampling interval
const RETAIN_DAYS = 370; // history retention (a year + slack)
const POWER_CODES = ['power', 'power_w']; // instantaneous watts → energy integration
const COUNTER_CODES = ['add_ele', 'electricity', 'add_electric', 'add_electrical_energy', 'add_ele_cm']; // accumulating meters
/** sensor families the spoken `value` action answers from, in reply order —
 *  `label` is a PHRASES key, translated at say-time per the pipeline language */
const READING_FAMILIES = {
  temperature: { codes: ['va_temperature', 'temp_current', 'temp_current_external', 'temperature', 'temp_current_c'], unit: '°', label: 'R_TEMPERATURE' },
  humidity: { codes: ['va_humidity', 'humidity_value', 'humidity'], unit: '%', label: 'R_HUMIDITY' },
  voltage: { codes: ['cur_voltage', 'voltage', 'voltage_a', 'voltage_b', 'voltage_c'], unit: ' V', label: 'R_VOLTAGE' },
  current: { codes: ['cur_current', 'current'], unit: ' A', label: 'R_CURRENT' },
  power: { codes: ['cur_power', 'power'], unit: ' W', label: 'R_POWER' },
  energy: { codes: ['add_ele', 'electricity', 'add_electric', 'add_electrical_energy'], unit: '', label: 'R_ENERGY' },
  illuminance: { codes: ['illuminance_value'], unit: ' lx', label: 'R_ILLUMINANCE' },
  battery: { codes: ['battery_percentage', 'battery'], unit: '%', label: 'R_BATTERY' },
};
/** "consumption now" ↔ meter total: when the asked family is absent the
 *  related one answers with an honest wording */
const READING_RELATED = { energy: 'power', power: 'energy', consumption: 'energy', usage: 'energy' };
/** spoken reading kinds in the user languages — «какая влажность», "luftfeuchte",
 *  "humedad" … resolve to the family; the latin family key always works too */
const READING_WORDS = {
  temperature: ['temperature', 'temp', 'градус', 'температура', 'temperatura', 'température', 'temperatuur'],
  humidity: ['humidity', 'влажность', 'humedad', 'luftfeuchtigkeit', 'feuchtigkeit', 'wilgotność', 'humidité', 'luchtvochtigheid', 'vochtigheid'],
  voltage: ['voltage', 'вольт', 'напряжение', 'voltaje', 'tensión', 'spannung', 'napięcie', 'tension', 'spanning'],
  current: ['current', 'ампер', 'ток', 'corriente', 'strom', 'stromstärke', 'prąd', 'courant', 'stroom'],
  power: ['power', 'ватт', 'мощность', 'potencia', 'leistung', 'moc', 'puissance', 'vermogen'],
  energy: ['energy', 'потребление', 'расход', 'счётчик', 'счетчик', 'электричество', 'киловатт', 'energía', 'energia', 'consumption', 'usage', 'verbrauch', 'zähler', 'zużycie', 'licznik', 'énergie', 'consommation', 'compteur', 'verbruik'],
  illuminance: ['illuminance', 'люкс', 'освещённость', 'освещенность', 'iluminancia', 'beleuchtungsstärke', 'natężenie oświetlenia', 'éclairement', 'luminosité', 'verlichting'],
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
    DEVICES_TITLE: 'Tuya devices: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — done.',
    DEV_IS: '{name} is {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SCENES_TITLE: 'Scenes: ',
    SCENE_RUN: 'Scene "{name}" is running.',
    SET_DONE: '{name}: {code} = {value} — done.',
    R_TEMPERATURE: 'temperature', R_HUMIDITY: 'humidity', R_VOLTAGE: 'voltage', R_CURRENT: 'current',
    R_POWER: 'current power', R_ENERGY: 'energy meter total (accumulated, raw counter)',
    R_ILLUMINANCE: 'illuminance', R_BATTERY: 'battery',
    R_POWER_NOW: 'current power (consumption right now)',
    R_ENERGY_METER: 'energy meter total (not the current draw)',
  },
  ru: {
    DEVICES_TITLE: 'Устройства Tuya: ', OFFLINE_MARK: ' (офлайн)',
    CMD_DONE: '{name}: {command}{val} — готово.',
    DEV_IS: '{name} {online} ({type}).',
    ONLINE: 'в сети', OFFLINE: 'офлайн',
    SCENES_TITLE: 'Сцены: ',
    SCENE_RUN: 'Сцена «{name}» запущена.',
    SET_DONE: '{name}: {code} = {value} — готово.',
    R_TEMPERATURE: 'температура', R_HUMIDITY: 'влажность', R_VOLTAGE: 'напряжение', R_CURRENT: 'ток',
    R_POWER: 'мощность сейчас', R_ENERGY: 'счётчик энергии (накопленный, счёт)',
    R_ILLUMINANCE: 'освещённость', R_BATTERY: 'батарея',
    R_POWER_NOW: 'мощность сейчас (потребление прямо сейчас)',
    R_ENERGY_METER: 'счётчик энергии (не текущее потребление)',
  },
  es: {
    DEVICES_TITLE: 'Dispositivos Tuya: ', OFFLINE_MARK: ' (desconectado)',
    CMD_DONE: '{name}: {command}{val} — hecho.',
    DEV_IS: '{name} está {online} ({type}).',
    ONLINE: 'en línea', OFFLINE: 'desconectado',
    SCENES_TITLE: 'Escenas: ',
    SCENE_RUN: 'La escena «{name}» se está ejecutando.',
    SET_DONE: '{name}: {code} = {value} — hecho.',
    R_TEMPERATURE: 'temperatura', R_HUMIDITY: 'humedad', R_VOLTAGE: 'voltaje', R_CURRENT: 'corriente',
    R_POWER: 'potencia actual', R_ENERGY: 'contador de energía total (acumulado, contador bruto)',
    R_ILLUMINANCE: 'iluminancia', R_BATTERY: 'batería',
    R_POWER_NOW: 'potencia actual (consumo ahora mismo)',
    R_ENERGY_METER: 'contador de energía (no el consumo actual)',
  },
  de: {
    DEVICES_TITLE: 'Tuya-Geräte: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — erledigt.',
    DEV_IS: '{name} ist {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SCENES_TITLE: 'Szenen: ',
    SCENE_RUN: 'Szene „{name}“ läuft.',
    SET_DONE: '{name}: {code} = {value} — erledigt.',
    R_TEMPERATURE: 'Temperatur', R_HUMIDITY: 'Luftfeuchtigkeit', R_VOLTAGE: 'Spannung', R_CURRENT: 'Strom',
    R_POWER: 'aktuelle Leistung', R_ENERGY: 'Energiezähler gesamt (aufsummiert, Rohzähler)',
    R_ILLUMINANCE: 'Beleuchtungsstärke', R_BATTERY: 'Batterie',
    R_POWER_NOW: 'aktuelle Leistung (Verbrauch gerade jetzt)',
    R_ENERGY_METER: 'Energiezähler gesamt (nicht der aktuelle Verbrauch)',
  },
  pl: {
    DEVICES_TITLE: 'Urządzenia Tuya: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — zrobione.',
    DEV_IS: '{name} jest {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SCENES_TITLE: 'Sceny: ',
    SCENE_RUN: 'Scena „{name}” działa.',
    SET_DONE: '{name}: {code} = {value} — zrobione.',
    R_TEMPERATURE: 'temperatura', R_HUMIDITY: 'wilgotność', R_VOLTAGE: 'napięcie', R_CURRENT: 'prąd',
    R_POWER: 'moc teraz', R_ENERGY: 'licznik energii (zbiorczy, surowy licznik)',
    R_ILLUMINANCE: 'natężenie światła', R_BATTERY: 'bateria',
    R_POWER_NOW: 'moc teraz (pobór w tej chwili)',
    R_ENERGY_METER: 'licznik energii (nie aktualny pobór)',
  },
  fr: {
    DEVICES_TITLE: 'Appareils Tuya : ', OFFLINE_MARK: ' (hors ligne)',
    CMD_DONE: '{name} : {command}{val} — fait.',
    DEV_IS: '{name} est {online} ({type}).',
    ONLINE: 'en ligne', OFFLINE: 'hors ligne',
    SCENES_TITLE: 'Scènes : ',
    SCENE_RUN: 'La scène « {name} » est lancée.',
    SET_DONE: '{name} : {code} = {value} — fait.',
    R_TEMPERATURE: 'température', R_HUMIDITY: 'humidité', R_VOLTAGE: 'tension', R_CURRENT: 'courant',
    R_POWER: 'puissance actuelle', R_ENERGY: "compteur d'énergie total (cumulé, compteur brut)",
    R_ILLUMINANCE: 'éclairement', R_BATTERY: 'batterie',
    R_POWER_NOW: 'puissance actuelle (consommation en ce moment)',
    R_ENERGY_METER: "compteur d'énergie (pas la consommation actuelle)",
  },
  nl: {
    DEVICES_TITLE: 'Tuya-apparaten: ', OFFLINE_MARK: ' (offline)',
    CMD_DONE: '{name}: {command}{val} — gedaan.',
    DEV_IS: '{name} is {online} ({type}).',
    ONLINE: 'online', OFFLINE: 'offline',
    SCENES_TITLE: 'Scènes: ',
    SCENE_RUN: 'Scène "{name}" draait.',
    SET_DONE: '{name}: {code} = {value} — gedaan.',
    R_TEMPERATURE: 'temperatuur', R_HUMIDITY: 'luchtvochtigheid', R_VOLTAGE: 'spanning', R_CURRENT: 'stroom',
    R_POWER: 'huidig vermogen', R_ENERGY: 'energiemeter totaal (opgeteld, ruwe teller)',
    R_ILLUMINANCE: 'verlichtingssterkte', R_BATTERY: 'batterij',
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

/** HMAC-SHA256 over client_id (+token) + t (+ md5 of the body for POST/PUT) */
function hmacSec(secret, input) {
  return crypto.createHmac('sha256', secret).update(input).digest('hex').toUpperCase();
}

function md5Upper(input) {
  return crypto.createHash('md5').update(input).digest('hex').toUpperCase();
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

/** colour_data(_v2) wire format: HHHHSSSSVVVV hex (v2 ranges 0-1000) */
function hsvHex({ h, s, v }) {
  const hs = Math.round((h % 360) * (1000 / 360)) % 1000;
  const ss = Math.round(s * 10);
  const vs = Math.round(v * 10);
  return `${String(hs).padStart(4, '0')}${String(ss).padStart(4, '0')}${String(vs).padStart(4, '0')}`;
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

class TuyaPlugin {
  constructor() {
    this.timer = null;
    this._token = null; // { token, refresh, expire }
    this._cache = null; // { at, devices }
    this._pendingQr = null; // { qrcode, userCode, at }
    this._specCache = {}; // devId -> { at, functions } (lazy specifications in QR mode)
    this._refreshing = false;
  }

  // ---------- history (5-minute DP samples -> per-device-day rows) ----------

  histKey(devId, day) {
    return `hist-${devId}-${day}`;
  }

  dayOf(t) {
    return new Date(t).toISOString().slice(0, 10);
  }

  numericValues(status) {
    const out = {};
    for (const [code, val] of Object.entries(status || {})) {
      const n = typeof val === 'number' ? val : (typeof val === 'string' && val.trim() !== '' && !Number.isNaN(Number(val)) ? Number(val) : null);
      if (n !== null && Number.isFinite(n)) out[code] = n;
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

  /** aggregate samples to {code, kind, unit, bucketMs, series, cumulative, total} */
  aggregate(samples, code, bucketMs, from, to, scale = 0) {
    const kind = this.kindOf(code);
    let counterAcc = null; // counter kind: per-point counted deltas (raw units)
    // collect value points (spec/temperature scaling → real units)
    let points = samples
      .map((s) => [s[0], s[1][code]])
      .filter((p) => p[1] !== undefined && p[1] !== null && Number.isFinite(Number(p[1])))
      .map((p) => [p[0], Number(p[1])]);
    if (kind === 'counter') {
      // Tuya meters wrap at 100 raw units. Accounting SUMS CLAMPED DELTAS:
      // a drop near the wrap range is a wrap (the missing <100 counted),
      // an abrupt drop from far above it is a device RESET (counts nothing
      // — the new meter base carries on), small drift down is noise
      // (adds 0). A level-difference would silently swallow everything
      // accumulated before a reset.
      const unwrapped = [];
      const accPts = []; // [t, counted-so-far] — raw units, parallel to unwrapped
      let prev = null, carry = null, acc = 0, afterWrap = false, catchDown = false;
      for (const [t, v] of points) {
        if (prev === null) { prev = v; carry = v; unwrapped.push([t, v]); accPts.push([t, 0]); continue; }
        const d0 = v - prev;
        let counted, carryNext;
        if (catchDown) {
          counted = 0; carryNext = v; catchDown = false; afterWrap = false;
        } else if (d0 < 0) {
          if (prev > 150) { counted = 0; carryNext = v; } // RESET — far above any wrap range
          else if (d0 < -50 && prev > 50) { counted = d0 + 100; carryNext = carry + counted; afterWrap = true; } // WRAP
          else { counted = d0; carryNext = carry + d0; afterWrap = false; } // small drift down — noise
        } else if (afterWrap && d0 > 50) {
          counted = 0; carryNext = carry; catchDown = true; // jump back to the pinned total right after a wrap
        } else {
          counted = d0; carryNext = carry + d0; afterWrap = false;
        }
        acc += Math.max(0, counted);
        prev = v;
        carry = carryNext;
        unwrapped.push([t, carry]);
        accPts.push([t, acc]);
      }
      points = unwrapped;
      counterAcc = accPts;
    }
    points = points.map((p) => [p[0], scale ? p[1] / (10 ** scale) : scaleVal(code, p[1])]);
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
      // the counted acc at each bucket's last sample, scaled like the
      // points (counter scaling is a linear 10**scale — deltas scale with it)
      const accByBucket = new Map();
      for (const [t, a] of counterAcc) accByBucket.set(Math.floor((t - from) / bucketMs), a);
      for (const [k, b] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
        cumulative.push([from + (k + 0.5) * bucketMs, (accByBucket.get(k) ?? 0) / (10 ** scale)]);
      }
      total = counterAcc.length ? counterAcc[counterAcc.length - 1][1] / (10 ** scale) : 0;
    }
    return { kind, series, cumulative, total, min: series.length ? Math.min(...series.map((s) => s[1])) : null, max: series.length ? Math.max(...series.map((s) => s[1])) : null, avg: series.length ? series.reduce((a, s) => a + s[1], 0) / series.length : null };
  }

  // ---------- QR app linking (Tuya's shared app login channel) ----------

  qrBase(ctx) {
    return ctx.env?.TUYA_QR_BASE || process.env.TUYA_QR_BASE || QR_BASE;
  }

  sharingState(ctx) {
    return ctx.sqlStore('sharing').get('state') || null;
  }

  mode(ctx) {
    return this.sharingState(ctx) ? 'qr' : 'project';
  }

  async qrCreate(ctx, userCode) {
    const code = String(userCode || '').trim();
    if (!code) throw new Error('the Tuya app user code is required (in the app: Me → gear icon → Account and Security → User Code)');
    const base = this.qrBase(ctx);
    const url = `${base}/v1.0/m/life/home-assistant/qrcode/tokens?clientid=${encodeURIComponent(QR_CLIENT_ID)}&usercode=${encodeURIComponent(code)}&schema=${encodeURIComponent(QR_SCHEMA)}`;
    let j;
    try {
      j = await (await fetch(url, { method: 'POST' })).json();
    } catch (err) {
      throw new Error(`QR login channel unreachable (${base}): ${err.message}`);
    }
    if (!j.success) throw new TuyaError(j.code ?? 0, j.msg || 'QR token failed');
    this._pendingQr = { qrcode: j.result?.qrcode || j.result?.qr_code, userCode: code, at: Date.now() };
    return this._pendingQr;
  }

  /** polls the pending QR token; null = nothing pending */
  async qrCheck(ctx) {
    const p = this._pendingQr;
    if (!p) return { pending: false, bound: Boolean(this.sharingState(ctx)) };
    const base = this.qrBase(ctx);
    const url = `${base}/v1.0/m/life/home-assistant/qrcode/tokens/${encodeURIComponent(p.qrcode)}?clientid=${encodeURIComponent(QR_CLIENT_ID)}&usercode=${encodeURIComponent(p.userCode)}`;
    let j;
    try {
      j = JSON.parse(await (await fetch(url)).text());
    } catch (err) {
      return { pending: true, bound: false, error: err.message };
    }
    if (!j.success) return { pending: true, bound: false, msg: j.msg || '', code: j.code };
    const r = j.result || {};
    const state = {
      t: j.t ?? Date.now(),
      uid: r.uid,
      expireTime: (j.t ?? Date.now()) + (Number(r.expire_time) || 3600) * 1000,
      access_token: r.access_token || '',
      refresh_token: r.refresh_token || '',
      terminalId: r.terminal_id || '',
      endpoint: r.endpoint || '',
      username: r.username || '',
      userCode: p.userCode,
    };
    ctx.sqlStore('sharing').set('state', state);
    this._pendingQr = null;
    this._token = null;
    this._cache = null;
    this._specCache = {};
    return { pending: false, bound: true, state };
  }

  async qrUnlink(ctx) {
    const st = this.sharingState(ctx);
    if (st) {
      try { await this.sapi(ctx, 'POST', '/v1.0/m/token/terminal/expire', { body: { accessToken: st.access_token, terminalId: st.terminalId } }); } catch (err) { ctx.logger?.warn?.(`unlink: ${err.message}`); }
    }
    ctx.sqlStore('sharing').set('state', null);
    this._token = null;
    this._cache = null;
    this._specCache = {};
  }

  /** the sharing transport: AES-GCM envelope + HMAC header sign (Tuya sharing SDK protocol) */
  _secretGen(rid, sid, hashKey) {
    let message = hashKey;
    const mod = 16;
    if (sid) {
      let ecode = '';
      const len = Math.min(sid.length, mod);
      for (let i = 0; i < len; i++) ecode += sid[sid.charCodeAt(i) % mod];
      message += `_${ecode}`;
    }
    const mac = crypto.createHmac('sha256', Buffer.from(rid, 'utf8')).update(Buffer.from(message, 'utf8')).digest('hex');
    return mac.slice(0, 16);
  }

  _gcmEnc(raw, secret) {
    const alphabet = 'ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678';
    let nonce = '';
    for (let i = 0; i < 12; i++) nonce += alphabet[Math.floor(Math.random() * alphabet.length)];
    const ci = crypto.createCipheriv('aes-128-gcm', Buffer.from(secret, 'utf8'), Buffer.from(nonce, 'utf8'));
    const ct = Buffer.concat([ci.update(Buffer.from(raw, 'utf8')), ci.final(), ci.getAuthTag()]);
    return Buffer.from(nonce, 'utf8').toString('base64') + ct.toString('base64');
  }

  _gcmDec(cipherData, secret) {
    const s = String(cipherData);
    const nonce = Buffer.from(s.slice(0, 16), 'base64');
    const tail = s.slice(16).replace(/=+$/, '');
    const pad = (4 - (tail.length % 4)) % 4;
    const ct = Buffer.from(tail + '='.repeat(pad), 'base64');
    const tag = ct.subarray(ct.length - 16);
    const enc = ct.subarray(0, ct.length - 16);
    const di = crypto.createDecipheriv('aes-128-gcm', Buffer.from(secret, 'utf8'), nonce);
    di.setAuthTag(tag);
    return Buffer.concat([di.update(enc), di.final()]).toString('utf8');
  }

  async srefTokenIfNeeded(ctx) {
    const st = this.sharingState(ctx);
    if (!st || this._refreshing) return;
    if ((Number(st.expireTime) || 0) - 60 * 1000 > Date.now()) return;
    this._refreshing = true;
    try {
      const resp = await this.srequest(ctx, 'GET', `/v1.0/m/token/${st.refresh_token}`);
      if (resp?.success && resp.result?.accessToken) {
        const r = resp.result;
        const next = { ...st, t: resp.t ?? st.t, expireTime: (resp.t ?? Date.now()) + (Number(r.expireTime) || 0) * 1000, access_token: r.accessToken, refresh_token: r.refreshToken };
        ctx.sqlStore('sharing').set('state', next);
      }
    } catch (err) {
      ctx.logger?.warn?.(`sharing token refresh: ${err.message}`);
    } finally {
      this._refreshing = false;
    }
  }

  async srequest(ctx, method, path, { params, body } = {}) {
    const st = this.sharingState(ctx);
    if (!st) throw new Error('Tuya QR link is not active — bind the app account with a QR code scan first');
    if (!st.endpoint) throw new Error('the QR link is incomplete (no endpoint) — repeat the QR bind');
    const rid = crypto.randomUUID();
    const hashKey = crypto.createHash('md5').update(rid + st.refresh_token).digest('hex');
    const secret = this._secretGen(rid, '', hashKey);
    let queryEnc = '';
    let bodyEnc = '';
    if (params && Object.keys(params).length) {
      queryEnc = this._gcmEnc(JSON.stringify(params), secret);
    }
    if (body && Object.keys(body).length) {
      bodyEnc = this._gcmEnc(JSON.stringify(body), secret);
    }
    const headers = {
      'X-appKey': QR_CLIENT_ID,
      'X-requestId': rid,
      'X-time': String(Date.now()),
    };
    if (st.access_token) headers['X-token'] = st.access_token;
    const parts = [];
    for (const k of ['X-appKey', 'X-requestId', 'X-sid', 'X-time', 'X-token']) {
      if (headers[k] !== '' && headers[k] !== undefined) parts.push(`${k}=${headers[k]}`);
    }
    let signStr = parts.join('||');
    if (queryEnc) signStr += queryEnc;
    if (bodyEnc) signStr += bodyEnc;
    headers['X-sign'] = crypto.createHmac('sha256', Buffer.from(hashKey, 'utf8')).update(Buffer.from(signStr, 'utf8')).digest('hex');
    const query = queryEnc ? `?encdata=${encodeURIComponent(queryEnc)}` : '';
    let res;
    try {
      res = await fetch(`${st.endpoint}${path}${query}`, {
        method,
        headers,
        body: bodyEnc ? JSON.stringify({ encdata: bodyEnc }) : undefined,
      });
    } catch (err) {
      throw new Error(`Tuya sharing endpoint unreachable (${st.endpoint}): ${err.message}`);
    }
    let j;
    try {
      j = await res.json();
    } catch {
      throw new Error(`Tuya sharing request failed (HTTP ${res.status}, non-JSON answer)`);
    }
    if (!j.success) throw new TuyaError(j.code ?? res.status, j.msg || 'sharing request failed');
    const decoded = this._gcmDec(j.result, secret);
    try {
      j.result = JSON.parse(decoded);
    } catch {
      j.result = decoded;
    }
    return j;
  }

  async sapi(ctx, method, path, opts = {}) {
    await this.srefTokenIfNeeded(ctx);
    return this.srequest(ctx, method, path, opts);
  }

  async qrHomes(ctx) {
    const r = await this.sapi(ctx, 'GET', '/v1.0/m/life/users/homes');
    return r.result || [];
  }

  async qrDevicesRaw(ctx) {
    const homes = await this.qrHomes(ctx);
    const out = [];
    const seen = new Set();
    for (const h of homes) {
      const homeId = String(h.ownerId ?? h.homeId ?? h.id ?? '');
      if (!homeId) continue;
      const r = await this.sapi(ctx, 'GET', '/v1.0/m/life/ha/home/devices', { params: { homeId } });
      for (const d of r.result || []) if (d?.id && !seen.has(d.id)) { seen.add(d.id); out.push(d); }
    }
    return out;
  }

  async qrSpec(ctx, id) {
    this._specCache = this._specCache || {};
    if (this._specCache[id] && Date.now() - this._specCache[id].at < 60 * 60 * 1000) return this._specCache[id].functions;
    const r = await this.sapi(ctx, 'GET', `/v1.1/m/life/${encodeURIComponent(id)}/specifications`);
    const functions = (r.result && r.result.functions) || [];
    this._specCache[id] = { at: Date.now(), functions };
    return functions;
  }

  async withSpecs(ctx, d) {
    if (this.mode(ctx) === 'qr' && !(d.functions || []).length) {
      try {
        d.functions = this.normalizeFunctions(await this.qrSpec(ctx, d.id));
      } catch {
        d.functions = d.functions || [];
      }
    }
    return d;
  }

  /** sharing specifications come with `values` as dict; project mode as JSON string — funnel both */
  normalizeFunctions(functions) {
    return (functions || []).map((f) => {
      const v = typeof f.values === 'string' ? safeJson(f.values) : f.values;
      return { ...f, values: v ?? f.values };
    });
  }

  // ---------- configuration ----------

  cfg(ctx) {
    const stored = ctx.sqlStore('config').get('data') || {};
    const env = {
      accessId: ctx.env?.TUYA_ACCESS_ID || process.env.TUYA_ACCESS_ID || '',
      accessSecret: ctx.env?.TUYA_ACCESS_SECRET || process.env.TUYA_ACCESS_SECRET || '',
      uid: ctx.env?.TUYA_USER_ID || process.env.TUYA_USER_ID || '',
      region: ctx.env?.TUYA_REGION || process.env.TUYA_REGION || '',
    };
    const region = stored.region || env.region || 'eu';
    const cfg = {
      accessId: stored.accessId || env.accessId || '',
      accessSecret: stored.accessSecret || env.accessSecret || '',
      uid: stored.uid || env.uid || '',
      region,
      // precedence: stored baseUrl > TUYA_BASE_URL env > region map
      baseUrl: stored.baseUrl || regEnv(ctx) || REGIONS[region] || REGIONS.eu,
      homeId: stored.homeId || '',
    };
    cfg.ready = Boolean(cfg.accessId && cfg.accessSecret && cfg.uid);
    return cfg;
  }

  masks(cfg) {
    return {
      accessId: cfg.accessId,
      accessSecret: mask(cfg.accessSecret),
      uid: cfg.uid,
      region: cfg.region,
      baseUrl: cfg.baseUrl,
      homeId: cfg.homeId || null,
    };
  }

  saveConfig(ctx, patch) {
    const store = ctx.sqlStore('config');
    const data = store.get('data') || {};
    for (const key of ['accessId', 'uid', 'region', 'homeId']) {
      if (patch[key] !== undefined) data[key] = patch[key];
    }
    if (patch.accessSecret) data.accessSecret = patch.accessSecret; // empty = keep the stored one
    if (patch.baseUrl !== undefined) data.baseUrl = patch.baseUrl;
    this._token = null;
    this._cache = null;
    store.set('data', data);
    return this.cfg(ctx);
  }

  // ---------- signed OpenAPI client ----------

  sign(cfg, token, t, method, body) {
    let plain = `${cfg.accessId}${token}${t}`;
    if (body && (method === 'POST' || method === 'PUT')) {
      plain += md5Upper(JSON.stringify(body));
    }
    return hmacSec(cfg.accessSecret, plain);
  }

  async request(ctx, method, path, body = null, { retry = true } = {}) {
    const cfg = this.cfg(ctx);
    if (!cfg.ready) {
      throw new Error('Tuya is not set up yet — bind the app with a QR code scan on the plugin page (experts: save the project credentials)');
    }
    const base = cfg.baseUrl.startsWith('http') ? cfg.baseUrl : `https://${cfg.baseUrl}`;
    const token = await this.getToken(ctx, cfg);
    const t = String(Date.now());
    const headers = {
      client_id: cfg.accessId,
      sign_method: 'HMAC-SHA256',
      t,
      access_token: token,
      sign: this.sign(cfg, token, t, method, body),
    };
    if (method !== 'GET') headers['content-type'] = 'application/json';
    let res;
    try {
      res = await fetch(base + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw new Error(`Tuya endpoint unreachable (${cfg.baseUrl}): ${err.message}`);
    }
    if (res.status === 401 && retry) {
      this._token = null;
      return this.request(ctx, method, path, body, { retry: false });
    }
    let json;
    try {
      json = await res.json();
    } catch {
      throw new Error(`Tuya request failed (HTTP ${res.status}, non-JSON answer from ${cfg.baseUrl})`);
    }
    if (!json.success) throw new TuyaError(json.code ?? res.status, json.msg || 'request failed');
    return json.result;
  }

  async rawToken(ctx, grantType, refreshToken) {
    const cfg = this.cfg(ctx);
    if (!cfg.ready) {
      throw new Error('Tuya is not set up yet — bind the app with a QR code scan on the plugin page (experts: save the project credentials)');
    }
    const base = cfg.baseUrl.startsWith('http') ? cfg.baseUrl : `https://${cfg.baseUrl}`;
    const t = String(Date.now());
    // token endpoints sign with an EMPTY access token (client_id + t only)
    const headers = {
      client_id: cfg.accessId,
      sign_method: 'HMAC-SHA256',
      t,
      access_token: '',
      sign: hmacSec(cfg.accessSecret, `${cfg.accessId}${t}`),
    };
    const query = grantType === 3 && refreshToken
      ? `grant_type=3&refresh_token=${encodeURIComponent(refreshToken)}`
      : 'grant_type=1';
    let res;
    try {
      res = await fetch(`${base}/v1.0/token?${query}`, { method: 'GET', headers });
    } catch (err) {
      throw new Error(`Tuya endpoint unreachable (${cfg.baseUrl}): ${err.message}`);
    }
    let json;
    try {
      json = await res.json();
    } catch {
      throw new Error(`Tuya token request failed (HTTP ${res.status}, non-JSON answer)`);
    }
    if (!json.success) throw new TuyaError(json.code ?? res.status, json.msg || 'token failed');
    const expire = Date.now() + (Number(json.result.expire_time) || 3600) * 1000;
    this._token = {
      token: json.result.access_token,
      refresh: json.result.refresh_token || null,
      expire: expire - 5 * 60 * 1000,
    };
    return this._token;
  }

  async getToken(ctx, cfg) {
    const cached = this._token;
    if (cached && cached.expire > Date.now()) return cached.token;
    if (cached?.refresh) {
      try {
        await this.rawToken(ctx, 3, cached.refresh);
        return this._token.token;
      } catch (err) {
        ctx.logger?.warn?.(`token refresh failed (${err.message}) — requesting a fresh token`);
        this._token = null;
      }
    }
    await this.rawToken(ctx, 1, null);
    return this._token.token;
  }

  // ---------- devices ----------

  async rawDevices(ctx) {
    const cfg = this.cfg(ctx);
    const list = await this.request(ctx, 'GET', `/v1.0/users/${encodeURIComponent(cfg.uid)}/devices`);
    if (!Array.isArray(list)) throw new Error('Tuya device list came back malformed');
    return list;
  }

  async cache(ctx, { refresh = false } = {}) {
    if (!refresh && this._cache && Date.now() - this._cache.at < CACHE_TTL) return this._cache.devices;
    try {
      const list = this.mode(ctx) === 'qr' ? await this.qrDevicesRaw(ctx) : await this.rawDevices(ctx);
      this._cache = { at: Date.now(), devices: list };
      return list;
    } catch (err) {
      // availability: an unreachable cloud must not disable already-stored
      // devices — the last good list keeps local-mode control working offline
      if (this._cache && !refresh) throw err;
      if (this._cache) {
        ctx.logger?.warn?.(`Tuya cloud unreachable (${err.message}) — serving the last known device list`);
        return this._cache.devices;
      }
      throw err;
    }
  }

  // ---------- local LAN mode (tinytuya-style, no cloud) ----------

  localCfgs(ctx) {
    return ctx.sqlStore('local').get('devices') || {};
  }

  localCfg(ctx, id) {
    return this.localCfgs(ctx)[id] || null;
  }

  saveLocalCfg(ctx, id, patch) {
    const store = ctx.sqlStore('local');
    const all = store.get('devices') || {};
    all[id] = { ...(all[id] || {}), ...patch };
    store.set('devices', all);
    return all[id];
  }

  delLocalCfg(ctx, id) {
    const store = ctx.sqlStore('local');
    const all = store.get('devices') || {};
    delete all[id];
    store.set('devices', all);
  }

  /** cloud device list entries carry the local_key (project mode; the QR
   *  sharing list usually does not) */
  localCandidates(ctx) {
    return (this._cache?.devices || [])
      .filter((d) => d.local_key)
      .map((d) => ({ id: d.id, name: d.name, key: String(d.local_key), online: Boolean(d.online) }));
  }

  /** UI/state metadata for one device */
  localField(ctx, id) {
    const lc = this.localCfg(ctx, id);
    if (!lc) return null;
    return {
      enabled: Boolean(lc.enabled),
      ip: lc.ip || null,
      version: lc.version ?? null,
      testedAt: lc.testedAt || null,
      source: lc.source || null,
      commands: Object.keys(lc.dpMap || {}),
      hasKey: Boolean(lc.localKey),
    };
  }

  aliases(ctx) {
    return ctx.sqlStore('aliases').get('data') || {};
  }

  /** display name = alias when set; `orig` keeps the app's own name */
  showName(aliases, d) {
    const a = aliases[d.id];
    return { name: a || d.name, orig: d.name };
  }

  /** the control verbs this device actually supports (same candidates
   *  mapCommand resolves against) — lets editors offer only real actions */
  commandsOf(device) {
    const codes = this.functionCodes(device);
    const out = [];
    const add = (c) => { if (!out.includes(c)) out.push(c); };
    if (this.pickCode(codes, ['switch_led', 'switch', 'power', 'switch_startup', 'switch_use', 'switch_fan'])
      || [...codes].some((c) => /^switch_\d+$/.test(c))) { add('on'); add('off'); add('toggle'); }
    if ([...codes].some((c) => c.startsWith('brightness_value'))) add('brightness');
    if ([...codes].some((c) => c.startsWith('colour_temp_value'))) add('color_temp');
    if ([...codes].some((c) => c.startsWith('colour_data'))) add('color');
    if (codes.has('position')) { add('open'); add('close'); add('position'); }
    if (this.pickCode(codes, ['control', 'switch_control', 'switch_controller'])) { add('open'); add('close'); }
    if (this.pickCode(codes, ['fan_speed', 'speed_value', 'speed'])) add('speed');
    if (this.pickCode(codes, ['temp_set', 'target_temperature'])) add('temp');
    if (this.pickCode(codes, ['mode', 'work_mode', 'fan_mode'])) add('mode');
    if (this.pickCode(codes, ['lock', 'lock_1', 'switch_lock'])) { add('lock'); add('unlock'); }
    return out;
  }

  summarize(ctx, device) {
    const status = flattenStatus(device.status);
    const { name, orig } = this.showName(this.aliases(ctx), device);
    // spec scales first; environment sensors missing a spec scale fall back
    // to the same reading heuristic actValue uses (raw 239 → 23.9°)
    const scales = {};
    for (const f of device.functions || []) {
      const s = fnScale(device, f.code);
      if (s) scales[f.code] = s;
    }
    for (const [code, v] of Object.entries(status)) {
      if (scales[code] !== undefined || !Number.isFinite(Number(v))) continue;
      const s = TH_CODES.has(code) ? thScale(Number(v)) : heuristicScale(code, v);
      if (Number.isFinite(s) && s > 0) scales[code] = s;
    }
    // metering family (0.1 W / mA / 0.01 kWh) — only codes the spec didn't scale
    for (const [code, s] of Object.entries(energyFamilyScales(status))) {
      if (scales[code] === undefined) scales[code] = s;
    }
    return {
      id: device.id,
      name,
      orig,
      type: typeFromCategory(device.category, device.status, device.functions),
      category: device.category || null,
      model: device.model || device.product_name || null,
      online: isTruthy(device.online),
      status,
      // control verbs the device supports (empty = read-only, e.g. a sensor)
      commands: this.commandsOf(device),
      // spec scales for the real-unit display (cur_voltage etc.)
      scales,
      // local LAN mode state (null = cloud only)
      local: this.localField(ctx, device.id),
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

  functionCodes(device) {
    const out = new Set();
    for (const fn of device.functions || []) if (fn.code) out.add(fn.code);
    for (const st of device.status || []) if (st.code) out.add(st.code);
    return out;
  }

  pickCode(codes, candidates) {
    for (const c of candidates) if (codes.has(c)) return c;
    return null;
  }

  fnRange(device, code, fallbackMin = 0, fallbackMax = 1000) {
    const fn = (device.functions || []).find((f) => f.code === code);
    const vals = fn && fn.values ? safeJson(fn.values) : null;
    if (vals && Number.isFinite(vals.min) && Number.isFinite(vals.max)) return { min: vals.min, max: vals.max };
    return { min: fallbackMin, max: fallbackMax };
  }

  /** maps a voice command to Tuya DP writes; null = unsupported */
  mapCommand(device, command, value, outlet) {
    const codes = this.functionCodes(device);
    const status = Object.fromEntries((device.status || []).map((s) => [s.code, s.value]));
    const one = (w) => [{ device_id: device.id, ...w }];

    switch (command) {
      case 'on':
      case 'off': {
        const on = command === 'on';
        if (codes.has('switch_1')) {
          const n = Math.max(1, Math.min(6, Number(outlet) || 1));
          const code = `switch_${n}`;
          if (!codes.has(code)) return null;
          return one({ code, value: on });
        }
        const code = this.pickCode(codes, ['switch_led', 'switch', 'power', 'switch_startup', 'switch_use', 'switch_fan']);
        if (!code) return null;
        return one({ code, value: on });
      }
      case 'toggle': {
        const code = this.pickCode(codes, ['switch_led', 'switch', 'power']);
        if (!code) return null;
        return one({ code, value: !status[code] });
      }
      case 'open':
      case 'close': {
        const code = this.pickCode(codes, ['control', 'switch_control', 'switch_controller']);
        if (code) {
          const opts = safeJson((device.functions || []).find((f) => f.code === code)?.values)?.range || [];
          const want = command === 'open' ? 'open' : 'close';
          if (opts.includes(want)) return one({ code, value: want });
          return one({ code, value: command === 'open' ? 1 : 2 });
        }
        if (codes.has('position')) return one({ code: 'position', value: command === 'open' ? 100 : 0 });
        return null;
      }
      case 'brightness':
      case 'color_temp': {
        const num = Number(value);
        if (!Number.isFinite(num) || num < 0 || num > 100) return null;
        const prefix = command === 'brightness' ? 'brightness_value' : 'colour_temp_value';
        for (const sfx of ['_v3', '_v2', '']) {
          const code = prefix + sfx;
          if (!codes.has(code)) continue;
          const { min, max } = this.fnRange(device, code, 0, 1000);
          const scaled = Math.round(min + (num / 100) * (max - min));
          return one({ code, value: Math.max(min, Math.min(max, scaled)) });
        }
        return null;
      }
      case 'color': {
        const parsed = parseColor(value);
        if (!parsed) return null;
        const code = this.pickCode(codes, ['colour_data_v2', 'colour_data']);
        if (!code) return null;
        return one({ code, value: hsvHex(parsed) });
      }
      case 'position': {
        if (!codes.has('position')) return null;
        const num = Number(value);
        if (!Number.isFinite(num) || num < 0 || num > 100) return null;
        const { min, max } = this.fnRange(device, 'position', 0, 100);
        return one({ code: 'position', value: Math.round(min + (num / 100) * (max - min)) });
      }
      case 'speed': {
        const code = this.pickCode(codes, ['fan_speed', 'speed_value', 'speed']);
        if (!code) return null;
        const fn = (device.functions || []).find((f) => f.code === code);
        const opts = safeJson(fn?.values)?.range || safeJson(fn?.values)?.values || null;
        if (Array.isArray(opts) && opts.length && opts.every((o) => typeof o === 'string')) {
          const map = { low: 0, medium: Math.floor((opts.length - 1) / 2), high: opts.length - 1 };
          const idx = typeof value === 'string' ? map[String(value).toLowerCase()] : Number(value) - 1;
          if (idx === undefined || idx === null || !opts[idx]) return null;
          return one({ code, value: opts[idx] });
        }
        if (Array.isArray(opts) && opts.length && opts.every((o) => Number.isFinite(o))) {
          const map = { low: opts[0], medium: opts[Math.floor((opts.length - 1) / 2)], high: opts[opts.length - 1] };
          const pick = typeof value === 'string' ? map[String(value).toLowerCase()] : Number(value);
          if (pick === undefined || pick === null || !opts.includes(pick)) return null;
          return one({ code, value: pick });
        }
        return null;
      }
      case 'temp': {
        const num = Math.round(Number(value));
        if (!Number.isFinite(num) || num < 0 || num > 40) return null;
        const code = this.pickCode(codes, ['temp_set', 'target_temperature']);
        if (!code) return null;
        const { min, max } = this.fnRange(device, code, 0, 40);
        return one({ code, value: Math.max(min, Math.min(max, num)) });
      }
      case 'mode': {
        const code = this.pickCode(codes, ['mode', 'work_mode', 'fan_mode']);
        if (!code) return null;
        const opts = safeJson((device.functions || []).find((f) => f.code === code)?.values)?.range || [];
        if (typeof value === 'string' && opts.includes(value)) return one({ code, value });
        return null;
      }
      case 'lock':
      case 'unlock': {
        const code = this.pickCode(codes, ['lock', 'lock_1', 'switch_lock']);
        if (!code) return null;
        return one({ code, value: command === 'lock' });
      }
      default:
        return null;
    }
  }

  async write(ctx, device, commands) {
    const lc = this.localCfg(ctx, device.id);
    if (lc?.enabled && lc.localKey && lc.ip && lc.dpMap) {
      const dps = {};
      let mapped = true;
      for (const c of commands) {
        const dp = lc.dpMap[c.code];
        if (!dp) { mapped = false; break; }
        dps[dp] = c.value;
      }
      if (mapped) {
        try {
          await new local.LocalDevice({ id: device.id, ip: lc.ip, key: lc.localKey, version: lc.version, timeoutMs: 2500 }).setOnce(dps);
          return { local: true };
        } catch (err) {
          ctx.logger?.warn?.(`local control failed for ${device.id} (${err.message}) — cloud fallback`);
        }
      }
    }
    if (this.mode(ctx) === 'qr') {
      await this.sapi(ctx, 'POST', `/v1.1/m/thing/${encodeURIComponent(device.id)}/commands`, { body: { commands } });
    } else {
      await this.request(ctx, 'POST', `/v1.0/devices/${encodeURIComponent(device.id)}/commands`, { commands });
    }
    this._cache = null;
    return { local: false };
  }

  async localStatus(ctx, lc) {
    const dps = await new local.LocalDevice({ id: '', ip: lc.ip, key: lc.localKey, version: lc.version, timeoutMs: 2500 }).statusOnce();
    // dps ids → cloud codes via the stored reverse mapping; codes without a
    // mapped dp simply stay absent (partial local mapping is possible)
    const out = [];
    for (const [dpId, v] of Object.entries(dps)) {
      const code = Object.keys(lc.dpMap || {}).find((c) => lc.dpMap[c] === String(dpId));
      if (code) out.push({ code, value: v });
    }
    return out;
  }

  async refreshStatus(ctx, d) {
    const lc = this.localCfg(ctx, d.id);
    if (lc?.enabled && lc.localKey && lc.ip && lc.dpMap) {
      try {
        const out = await this.localStatus(ctx, lc);
        if (out.length) return out;
      } catch (err) {
        ctx.logger?.warn?.(`local status failed for ${d.id} (${err.message}) — cloud fallback`);
      }
    }
    try {
      if (this.mode(ctx) === 'qr') {
        const r = await this.sapi(ctx, 'GET', '/v1.0/m/life/ha/devices/detail', { params: { devIds: d.id } });
        const arr = (r.result || []).filter((x) => x?.id === d.id);
        return (arr[0] && arr[0].status) || [];
      }
      const st = await this.request(ctx, 'GET', `/v1.0/devices/${encodeURIComponent(d.id)}/status`);
      return Array.isArray(st) ? st : [];
    } catch {
      return d.status || [];
    }
  }

  // ---------- scenes ----------

  async homeIds(ctx) {
    if (this.mode(ctx) === 'qr') {
      const homes = await this.qrHomes(ctx);
      return homes.map((h) => String(h.ownerId ?? h.homeId ?? h.id ?? '')).filter(Boolean);
    }
    const cfg = this.cfg(ctx);
    if (cfg.homeId) return [cfg.homeId];
    const homes = await this.request(ctx, 'GET', `/v1.0/users/${encodeURIComponent(cfg.uid)}/homes`);
    return (Array.isArray(homes) ? homes : []).map((h) => h.home_id).filter(Boolean);
  }

  async scenes(ctx) {
    const out = [];
    for (const gid of await this.homeIds(ctx)) {
      let list;
      if (this.mode(ctx) === 'qr') {
        const r = await this.sapi(ctx, 'GET', '/v1.0/m/scene/ha/home/scenes', { params: { homeId: gid } });
        list = r.result || [];
      } else {
        list = (await this.request(ctx, 'GET', `/v1.0/homes/${encodeURIComponent(gid)}/scenes`)) || [];
      }
      for (const sc of list) {
        out.push({
          id: sc.id,
          name: sc.name || sc.dispName || sc.previewName || '',
          homeId: gid,
          enabled: sc.enabled !== false,
          actions: (sc.actions || sc.actionsList || []).length,
        });
      }
    }
    return out;
  }

  async runScene(ctx, scene) {
    if (this.mode(ctx) === 'qr') {
      await this.sapi(ctx, 'POST', '/v1.0/m/scene/ha/trigger', { body: { homeId: scene.homeId, sceneId: scene.id } });
    } else {
      await this.request(ctx, 'POST', `/v1.0/homes/${encodeURIComponent(scene.homeId)}/scenes/${encodeURIComponent(scene.id)}/trigger`, {});
    }
    ctx.publish?.('tuya.scene', { sceneId: scene.id, name: scene.name });
  }

  // ---------- background tick ----------

  warmup(ctx) {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (!this.cfg(ctx).ready && this.mode(ctx) !== 'qr') return; // silent until configured
      this.cache(ctx, { refresh: true }).catch((err) => {
        // keep the last good cache — local-mode control must survive outages
        ctx.logger?.warn?.(`status poll: ${err.message}`);
      });
      // history sampling every 5 minutes + a daily prune pass
      if (!this._lastSample || Date.now() - this._lastSample >= SAMPLE_MS) {
        this._lastSample = Date.now();
        this.sampleAll(ctx).catch((err) => ctx.logger?.warn?.(`history sample: ${err.message}`));
        this.pruneHistory(ctx).catch((err) => ctx.logger?.warn?.(`history prune: ${err.message}`));
      }
    }, POLL_MS);
    this.timer.unref?.();
  }

  /** fresh numeric status of every online device → history rows */
  async sampleAll(ctx) {
    const list = await this.cache(ctx, { refresh: true });
    const online = list.filter((d) => d.online);
    if (!online.length) return;
    const now = Date.now();
    const rows = [];
    for (const d of online) {
      try {
        const st = await this.refreshStatus(ctx, d);
        rows.push({ id: d.id, t: now, status: flattenStatus(st) });
      } catch {
        rows.push({ id: d.id, t: now, status: flattenStatus(d.status || []) });
      }
    }
    this.recordSamples(ctx, rows);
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
        case 'dp': return await this.actDp(ctx, args);
        default:
          return { success: false, error: `unknown action "${args?.action}" — use devices, control, status, scenes, trigger or dp` };
      }
    } catch (err) {
      return { success: false, error: err?.message || String(err) };
    }
  }

  async findDevice(ctx, name, list) {
    const d = this.match(list, name, this.aliases(ctx));
    return d || null;
  }

  missError(ctx, list, name) {
    return `no Tuya device matching "${name}" — closest: ${this.suggestions(list, name, this.aliases(ctx)).join(', ')}`;
  }

/**
 * spoken sensor reading: "Kitchen: temperature 24.7°." — the answer the
 * assistant passes to TTS. Prefers the user's reading kind ("temperature"),
 * exact `dpCode`, else all sensor readings in READING_FAMILIES order.
 */
async actValue(ctx, args) {
    const name = String(args?.device || '').trim();
    if (!name) return { success: false, error: 'value needs a device or room name' };
    const list = await this.cache(ctx);
    const d = await this.findDevice(ctx, name, list);
    if (!d) return { success: false, error: this.missError(ctx, list, name) };
    if (!d.online && !this.localCfg(ctx, d.id)?.enabled) {
      return { success: false, error: `"${this.showName(this.aliases(ctx), d).name}" is offline — no reading right now` };
    }
    const st = flattenStatus(await this.refreshStatus(ctx, d));
    const label = this.showName(this.aliases(ctx), d).name;
    const lang = lg(args);
    const famScales = energyFamilyScales(st);
    const scaleFor = (code) => fnScale(d, code) ?? famScales[code] ?? (TH_CODES.has(code) ? thScale(st[code]) : heuristicScale(code, st[code]));
    const fmt = (code, v) => {
      const s = scaleFor(code);
      return Math.round((s ? v / (10 ** s) : v) * 10) / 10;
    };
    const readings = [];
    const wanted = String(args?.reading || '').trim().toLowerCase();
    if (args?.dpCode && st[args.dpCode] !== undefined && Number.isFinite(Number(st[args.dpCode]))) {
      const code = args.dpCode;
      const fam = Object.keys(READING_FAMILIES).find((f) => READING_FAMILIES[f].codes.includes(code));
      readings.push({ code, label: fam ? READING_FAMILIES[fam].label : code, value: fmt(code, Number(st[code])), unit: fam ? READING_FAMILIES[fam].unit : '' });
    } else {
      // the asked kind resolves through the multilingual word list — an
      // UNKNOWN word answers nothing (honest) instead of every family
      const famKey = readingFamily(wanted);
      if (!wanted || famKey) {
        const famMatches = (fam) => !famKey || fam === famKey;
        for (const [fam, spec] of Object.entries(READING_FAMILIES)) {
          if (!famMatches(fam)) continue;
          const code = spec.codes.find((c) => st[c] !== undefined && typeof st[c] !== 'boolean' && Number.isFinite(Number(st[c])));
          if (code) readings.push({ code, label: spec.label, value: fmt(code, Number(st[code])), unit: spec.unit });
        }
        // "how much is it consuming right now" on a meter-only device (or the
        // reverse) — walk the related-chain with an honest wording
        let hop = famKey;
        for (let depth = 0; !readings.length && depth < 3; depth++) {
          const next = READING_RELATED[hop];
          if (!next) break;
          const spec = READING_FAMILIES[next];
          const code = spec.codes.find((c) => st[c] !== undefined && typeof st[c] !== 'boolean' && Number.isFinite(Number(st[c])));
          if (code) {
            const label = next === 'power' ? 'R_POWER_NOW' : 'R_ENERGY_METER';
            readings.push({ code, label, value: fmt(code, Number(st[code])), unit: spec.unit });
          }
          hop = next;
        }
      }
    }
    if (!readings.length) {
      return { success: false, error: `"${label}" reports no sensor reading${wanted ? ` for "${wanted}"` : ''} — its codes: ${Object.keys(st).slice(0, 6).join(', ')}` };
    }
    const parts = readings.map((r) => `${say(lang, r.label)} ${r.value}${r.unit}`);
    ctx.publish?.('tuya.value', { deviceId: d.id, name: label, readings });
    return {
      success: true,
      message: `${label}: ${parts.join(', ')}.`,
      data: { device: { id: d.id, name: label }, readings },
    };
  }

  async actDevices(ctx, args) {    const list = await this.cache(ctx);
    const aliases = this.aliases(ctx);
    let rows = list.map((d) => this.summarize(ctx, d));
    const raw = String(args?.query || '').trim();
    if (raw) rows = rows.filter((d) => norm(`${d.name} ${d.orig} ${d.type} ${d.category || ''}`).includes(norm(raw)));
    if (!rows.length) {
      return { success: false, error: raw ? `no Tuya device matching "${raw}"` : 'the linked Tuya account has no devices yet — check the plugin page' };
    }
    return { success: true, message: `${say(lg(args), 'DEVICES_TITLE')}${rows.map((d) => `${d.name}${d.online ? '' : say(lg(args), 'OFFLINE_MARK')}`).join(', ')}.`, data: { devices: rows } };
  }

  async actControl(ctx, args) {
    const name = String(args?.device || '').trim();
    const command = String(args?.command || '').trim().toLowerCase();
    if (!name) return { success: false, error: 'control needs a device name' };
    if (!command) return { success: false, error: 'control needs a command (on, off, toggle, brightness, color_temp, color, position, speed, temp, mode, lock, unlock, open, close)' };
    const list = await this.cache(ctx);
    const d = await this.findDevice(ctx, name, list);
    if (!d) return { success: false, error: this.missError(ctx, list, name) };
    // AI permission gate (docs/architecture.md "AI permissions & consent"):
    // actuation on the RESOLVED device asks the user (allow / ask each
    // time / deny, per user + device) — ctx.confirm is absent on cores
    // without the gate and the call then behaves as before. Plugin
    // pseudouser calls (a scenario cascade acting on devices) are the
    // user's own will — they run without the gate (ctx.aiCall is false).
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: d.id, name: d.name });
    await this.withSpecs(ctx, d);
    const localOn = Boolean(this.localCfg(ctx, d.id)?.enabled);
    if (!d.online && !localOn && !['open', 'close'].includes(command)) {
      return { success: false, error: `"${d.name}" is offline right now` };
    }
    const mapped = this.mapCommand(d, command, args?.value, args?.outlet);
    if (!mapped) {
      return { success: false, error: `command "${command}" is not available on "${d.name}" — the dp action writes raw DP codes` };
    }
    const wr = await this.write(ctx, d, mapped);
    // Tuya devices report DP changes ASYNCHRONOUSLY — a status read right
    // after the write often still returns the OLD state, which made the
    // dashboard toggle snap back (and the agent report a stale status).
    // Re-read until the written values are visible (≤ ~3.2 s extra).
    let fresh = await this.refreshStatus(ctx, d);
    const applied = (st) => mapped.every((c) => {
      const s = Array.isArray(st) ? st.find((x) => x && x.code === c.code) : st?.[c.code];
      return s === undefined || String(s.value ?? s) === String(c.value);
    });
    for (const delay of [1200, 2000]) {
      if (applied(fresh)) break;
      await new Promise((r) => setTimeout(r, delay));
      fresh = await this.refreshStatus(ctx, d);
    }
    const summary = this.summarize(ctx, { ...d, status: fresh });
    ctx.publish?.('tuya.device', { deviceId: d.id, name: summary.name, status: summary.status, local: wr.local });
    const val = args?.value !== undefined && args?.value !== '' ? ` ${args.value}` : '';
    return { success: true, message: say(lg(args), 'CMD_DONE', { name: summary.name, command, val }), data: { device: summary } };
  }

  async actStatus(ctx, args) {
    const name = String(args?.device || '').trim();
    if (!name) return { success: false, error: 'status needs a device name' };
    const list = await this.cache(ctx);
    const d = await this.findDevice(ctx, name, list);
    if (!d) return { success: false, error: this.missError(ctx, list, name) };
    await this.withSpecs(ctx, d);
    const fresh = await this.refreshStatus(ctx, d);
    const detail = {
      ...this.summarize(ctx, { ...d, status: fresh }),
      dpCodes: (d.functions || []).map((f) => ({ code: f.code, values: safeJson(f.values) || f.values || null })),
    };
    return { success: true, message: say(lg(args), 'DEV_IS', { name: detail.name, online: detail.online ? say(lg(args), 'ONLINE') : say(lg(args), 'OFFLINE'), type: detail.type }), data: { device: detail } };
  }

  async actScenes(ctx, args) {
    const rows = await this.scenes(ctx);
    if (!rows.length) return { success: false, error: 'no scene links found for the configured home' };
    return { success: true, message: `${say(lg(args), 'SCENES_TITLE')}${rows.map((s) => s.name).join(', ')}.`, data: { scenes: rows } };
  }

  async actTrigger(ctx, args) {
    const want = String(args?.sceneId || '').trim();
    if (!want) return { success: false, error: 'trigger needs a sceneId (from the scenes action)' };
    const all = await this.scenes(ctx);
    const sc = all.find((s) => s.id === want)
      || all.find((s) => norm(s.name) === norm(want))
      || all.find((s) => norm(s.name).includes(norm(want)));
    if (!sc) {
      return { success: false, error: `no Tuya scene matching "${want}" — available: ${all.slice(0, 5).map((s) => s.name).join(', ')}` };
    }
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: sc.id, name: sc.name });
    await this.runScene(ctx, sc);
    return { success: true, message: say(lg(args), 'SCENE_RUN', { name: sc.name }), data: { scene: sc } };
  }

  async actDp(ctx, args) {
    if (!ctx.user || ctx.user.role !== 'admin') {
      return { success: false, error: 'raw DP writes are admin-only' };
    }
    const name = String(args?.device || '').trim();
    const code = String(args?.dpCode || '').trim();
    if (!name) return { success: false, error: 'dp needs a device name' };
    if (!code) return { success: false, error: 'dp needs a dpCode' };
    if (args?.dpValue === undefined) return { success: false, error: 'dp needs a dpValue' };
    let value = args.dpValue;
    if (typeof value === 'string' && /^(true|false)$/i.test(value.trim())) value = value.trim().toLowerCase() === 'true';
    else if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) value = Number(value);
    const list = await this.cache(ctx);
    const d = await this.findDevice(ctx, name, list);
    if (!d) return { success: false, error: this.missError(ctx, list, name) };
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'device', key: d.id, name: d.name });
    await this.withSpecs(ctx, d);
    await this.write(ctx, d, [{ code, value }]);
    const fresh = await this.refreshStatus(ctx, d);
    ctx.publish?.('tuya.device', { deviceId: d.id, name: this.showName(this.aliases(ctx), d).name, status: this.summarize(ctx, { ...d, status: fresh }).status });
    return { success: true, message: say(lg(args), 'SET_DONE', { name: this.showName(this.aliases(ctx), d).name, code, value: JSON.stringify(value) }), data: { device: d.id, code, value } };
  }

  // ---------- plugin routes ----------

  /**
   * Runtime dashboard widgets: one chart card per device (merged with the
   * manifest's static `quick-devices` widget by the /dashboard route).
   * Serves the CACHED device list — never a cloud round-trip — so the
   * widget registry stays cheap; an offline cloud just yields no extra
   * cards until the cache is warm.
   */
  // a chart card only makes sense for devices that actually report
  // sensor readings — plugs and hubs get none (their toggles live in the
  // overview widget). Same families the device-card widget charts.
  static SENSOR_CODES =
    /^(va_temperature|temp_current(_external)?|temperature|temp_current_c|va_humidity|humidity_value|humidity|cur_voltage|voltage(_[abc])?|cur_current|current|cur_power|power|add_ele|electricity|add_electric(ity|al_energy)?|illuminance_value|battery_percentage|battery)$/;

  async widgets(ctx) {
    let list = null;
    try {
      list = await this.cache(ctx);
    } catch {
      // cloud offline / fresh start — fall back to the persisted slim list
      // (the card itself degrades: readings need a live device endpoint)
      list = ctx.sqlStore('widget-cards').get('devices') || [];
    }
    const cards = [];
    for (const d of list) {
      let hasReadings = false;
      try {
        const st = this.summarize(ctx, d).status || {};
        hasReadings = Object.keys(st).some(
          (k) => TuyaPlugin.SENSOR_CODES.test(k) && Number.isFinite(Number(st[k]))
        );
      } catch { /* skip the card on a summarize failure */ }
      if (!hasReadings) continue;
      cards.push({
        id: `device-${d.id}`,
        title: d.name || this.showName(this.aliases(ctx), d).name,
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
        const st = this.sharingState(ctx);
        res.json({
          ready: this.cfg(ctx).ready,
          config: this.masks(this.cfg(ctx)),
          mode: this.mode(ctx),
          qr: st ? { username: st.username, uid: st.uid, endpoint: st.endpoint } : null,
        });
      } },
      { method: 'PUT', path: '/config', role: 'admin', handler: async (req, res) => {
        const cfg = this.saveConfig(ctx, req.body || {});
        res.json({ ready: cfg.ready, config: this.masks(cfg) });
      } },
      { method: 'DELETE', path: '/config', role: 'admin', handler: async (req, res) => {
        ctx.sqlStore('config').set('data', {});
        this._token = null;
        this._cache = null;
        const cfg = this.cfg(ctx);
        res.json({ ready: cfg.ready, config: this.masks(cfg) });
      } },
      { method: 'POST', path: '/qr-link', role: 'admin', handler: async (req, res) => {
        try {
          const p = await this.qrCreate(ctx, req.body?.userCode);
          res.json({ qrcode: p.qrcode, userCode: p.userCode });
        } catch (err) {
          res.status(400).json({ error: err.message });
        }
      } },
      { method: 'GET', path: '/qr-svg', role: 'admin', handler: async (req, res) => {
        if (!this._pendingQr?.qrcode) { res.status(404).json({ error: 'no QR bind pending — create one first' }); return; }
        try {
          const text = `tuyaSmart--qrLogin?token=${this._pendingQr.qrcode}`;
          const QR = require('qrcode-generator');
          // type 0 = automatic matrix size (the login token can be a long string);
          // on overflow the library throws a plain string, never an Error
          const qr = QR(0, 'Q');
          qr.addData(text, 'Byte');
          qr.make();
          res.json({ qrcode: this._pendingQr.qrcode, svg: qr.createSvgTag({ cellSize: 4, margin: 2 }) });
        } catch (err) {
          const msg = (err && (err.message || String(err))) || 'unknown QR error';
          res.status(500).json({ error: `QR rendering unavailable: ${msg}` });
        }
      } },
      { method: 'GET', path: '/qr-status', role: 'admin', handler: async (req, res) => {
        try {
          const check = await this.qrCheck(ctx);
          const st = this.sharingState(ctx);
          res.json({
            pending: Boolean(check.pending),
            bound: Boolean(st || check.bound),
            username: st?.username || check.state?.username || '',
            uid: st?.uid || check.state?.uid || '',
            endpoint: st?.endpoint || check.state?.endpoint || '',
            msg: check.msg || check.error || '',
          });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'DELETE', path: '/qr-link', role: 'admin', handler: async (req, res) => {
        try {
          await this.qrUnlink(ctx);
          res.json({ ok: true, bound: false });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'GET', path: '/test', role: 'admin', handler: async (req, res) => {
        const cfg = this.cfg(ctx);
        if (!cfg.ready) { res.status(400).json({ error: 'Tuya is not configured — save the credentials first' }); return; }
        try {
          await this.rawToken(ctx, 1, null);
          const list = await this.rawDevices(ctx);
          res.json({ ok: true, devices: list.length, uid: cfg.uid, baseUrl: cfg.baseUrl, region: cfg.region });
        } catch (err) {
          res.status(502).json({ ok: false, error: err.message });
        }
      } },
      { method: 'GET', path: '/devices', role: 'user', handler: async (req, res) => {
        try {
          const list = await this.cache(ctx, { refresh: true });
          // slim persisted copy for the runtime widget cards — they must
          // survive a restart and stay addable while the cloud is offline
          ctx.sqlStore('widget-cards').set('devices', list.map((d) => ({
            id: d.id,
            name: this.showName(this.aliases(ctx), d).name,
          })));
          res.json({ devices: list.map((d) => this.summarize(ctx, d)) });
        } catch (err) {
          // cloud unreachable is NOT "no devices": attach the persisted
          // last-known list so the UI can show what it knows honestly
          res.status(502).json({
            error: err.message,
            lastKnown: ctx.sqlStore('widget-cards').get('devices') || [],
          });
        }
      } },
      { method: 'PUT', path: '/device/:id/name', role: 'user', handler: async (req, res) => {
        try {
          const name = String(req.body?.name || '').trim();
          if (name.length > 60) { res.status(400).json({ error: 'name too long (max 60 characters)' }); return; }
          const store = ctx.sqlStore('aliases');
          const data = store.get('data') || {};
          if (name) data[req.params.id] = name;
          else delete data[req.params.id]; // empty = back to the app's own name
          store.set('data', data);
          res.json({ ok: true, name: name || null });
        } catch (err) {
          res.status(500).json({ error: err.message });
        }
      } },
      { method: 'GET', path: '/device/:id', role: 'user', handler: async (req, res) => {
        try {
          // QR-sharing homes have no project credentials — the raw project
          // request would 502 with "not set up"; go through the mode-aware
          // path (cache + specs + refreshStatus) that both modes share
          const list = await this.cache(ctx);
          const d = list.find((x) => x.id === req.params.id);
          if (!d) { res.status(404).json({ error: `no device "${req.params.id}" in the Tuya home` }); return; }
          await this.withSpecs(ctx, d);
          const st = await this.refreshStatus(ctx, d);
          const summary = this.summarize(ctx, { ...d, status: st });
          // the FLATTENED status map goes out (widgets read status[code]);
          // functions ride along for the spec scales
          res.json({ device: { ...summary, functions: d.functions || [] } });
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
          // spec-driven value scale (Tuya "values.scale"), heuristic voltage fallback
          const list = await this.cache(ctx);
          const dfound = list.find((x) => x.id === id);
          if (dfound) await this.withSpecs(ctx, dfound);
          const famScales = energyFamilyScales(dfound?.status || []);
          const scale = fnScale(dfound, code)
            ?? famScales[code]
            ?? heuristicScale(code, samples.reduce((a, s) => a + Math.abs(Number(s[1][code]) || 0), 0) / Math.max(1, samples.length));
          const agg = this.aggregate(samples, code, bucketMs, from, to, scale);
          res.json({ code, scale, ...agg, bucketMs, from, to, sampleCount: samples.length, codes: [...codes] });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/refresh', role: 'user', handler: async (req, res) => {        this._token = null;
        this._cache = null;
        try {
          await this.cache(ctx, { refresh: true });
          res.json({ ok: true });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/device/:id/commands', role: 'admin', handler: async (req, res) => {
        const cmds = req.body?.commands;
        if (!Array.isArray(cmds) || !cmds.length) { res.status(400).json({ error: 'body needs "commands": [{code, value}]' }); return; }
        try {
          await this.request(ctx, 'POST', `/v1.0/devices/${encodeURIComponent(req.params.id)}/commands`, { commands: cmds });
          this._cache = null;
          const st = await this.request(ctx, 'GET', `/v1.0/devices/${encodeURIComponent(req.params.id)}/status`);
          res.json({ ok: true, status: st });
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
      { method: 'POST', path: '/scene/:id/trigger', role: 'user', handler: async (req, res) => {
        try {
          const all = await this.scenes(ctx);
          const sc = all.find((s) => s.id === req.params.id);
          if (!sc) { res.status(404).json({ error: `unknown scene "${req.params.id}"` }); return; }
          await this.runScene(ctx, sc);
          res.json({ ok: true });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },

      // ---------- local LAN mode (no cloud) ----------

      { method: 'GET', path: '/local', role: 'admin', handler: async (req, res) => {
        try {
          const list = await this.cache(ctx);
          const cfgs = this.localCfgs(ctx);
          const devices = list.map((d) => ({
            id: d.id,
            name: d.name,
            online: isTruthy(d.online),
            local: this.localField(ctx, d.id),
          }));
          res.json({ devices, subnets: local.localSubnets() });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/local/scan', role: 'admin', handler: async (req, res) => {
        try {
          const list = await this.cache(ctx);
          const cands = list.filter((d) => d.local_key).map((d) => ({ id: d.id, name: d.name, key: String(d.local_key) }));
          if (!cands.length) { res.status(400).json({ error: 'the cloud device list has no local_key entries — local mode needs project credentials (or test devices by hand after storing their local_key)' }); return; }
          const r = await local.discover({ subnet: req.body?.subnet, candidates: cands });
          for (const [id, f] of Object.entries(r.found)) {
            const prev = this.localCfg(ctx, id) || {};
            const src = list.find((x) => x.id === id);
            this.saveLocalCfg(ctx, id, {
              ip: f.ip,
              version: f.version ?? prev.version ?? null,
              localKey: prev.localKey || String(src?.local_key || ''),
              dpMap: prev.dpMap,
              source: f.source,
            });
          }
          res.json({
            found: Object.entries(r.found).map(([id, f]) => ({ id, name: list.find((x) => x.id === id)?.name || id, ip: f.ip, version: f.version, source: f.source })),
            unresolved: list.filter((d) => d.local_key && !r.found[d.id]).map((d) => d.name),
            subnet: r.subnet,
            broadcastPackets: r.broadcast,
          });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'POST', path: '/local/test', role: 'admin', handler: async (req, res) => {
        try {
          const id = String(req.body?.id || '');
          const ip = String(req.body?.ip || '').trim();
          const list = await this.cache(ctx);
          const d = list.find((x) => x.id === id);
          if (!d) { res.status(404).json({ error: `unknown device "${id}"` }); return; }
          const cfg = this.localCfg(ctx, id) || {};
          const key = String(d.local_key || cfg.localKey || '');
          if (!key) { res.status(400).json({ error: 'this device has no local_key in the cloud list — local mode is not available for it' }); return; }
          let useIp = ip || cfg.ip || null;
          let version = cfg.version ?? null;
          if (!useIp) {
            const r = await local.discover({ candidates: [{ id, name: d.name, key }], subnet: req.body?.subnet });
            const f = r.found[id];
            if (!f) {
              res.status(502).json({ error: `device not found on the LAN${r.subnet ? ` (swept ${r.subnet})` : ''} — make sure it is online, on the same network as the server, and has LAN control enabled in the app` });
              return;
            }
            useIp = f.ip;
            version = f.version;
          }
          const probe = await local.probeVersion(useIp, Buffer.from(key, 'utf8'), { timeoutMs: 1500 });
          version = probe.version;
          let dpMap = {};
          let mapping = 'values';
          try {
            const spec = this.mode(ctx) === 'qr'
              ? (await this.sapi(ctx, 'GET', `/v1.1/m/life/${encodeURIComponent(id)}/specifications`)).result || {}
              : await this.request(ctx, 'GET', `/v1.1/devices/${encodeURIComponent(id)}/specifications`);
            dpMap = local.buildDpMapFromSpec(spec);
            if (Object.keys(dpMap).length) mapping = 'spec';
          } catch { /* spec unavailable — fall back to value matching */ }
          if (!Object.keys(dpMap).length) {
            const cloudStatus = Object.fromEntries((d.status || []).map((s) => [s.code, s.value]));
            dpMap = local.buildDpMapByValues(cloudStatus, probe.dps);
          }
          const saved = this.saveLocalCfg(ctx, id, {
            ip: useIp,
            version,
            localKey: key,
            dpMap,
            dps: probe.dps,
            testedAt: Date.now(),
            enabled: cfg.enabled === true,
          });
          res.json({ ok: true, version, ip: useIp, mapping, dpMap, dps: probe.dps, commands: Object.keys(dpMap), enabled: saved.enabled });
        } catch (err) {
          res.status(502).json({ error: err.message });
        }
      } },
      { method: 'PUT', path: '/local/:id', role: 'admin', handler: async (req, res) => {
        const enabled = Boolean(req.body?.enabled);
        const cfg = this.localCfg(ctx, req.params.id);
        if (!cfg || !cfg.localKey || !cfg.ip) { res.status(400).json({ error: 'no local configuration for this device — run the local test first' }); return; }
        if (enabled) {
          try {
            await local.probeVersion(cfg.ip, Buffer.from(cfg.localKey, 'utf8'), { timeoutMs: 1500 });
          } catch (err) {
            res.status(502).json({ error: `device is not reachable on the LAN (${err.message}) — stayed in cloud mode` });
            return;
          }
        }
        this.saveLocalCfg(ctx, req.params.id, { enabled });
        res.json({ ok: true, local: this.localField(ctx, req.params.id) });
      } },
      { method: 'DELETE', path: '/local/:id', role: 'admin', handler: async (req, res) => {
        this.delLocalCfg(ctx, req.params.id);
        res.json({ ok: true, local: null });
      } },
    ];
  }
}

/** many Tuya environment sensors report °C/%RH as scaled integers (247 → 24.7, 2476 → 24.76) */
const TH_CODES = new Set([
  'va_temperature', 'temp_current', 'temp_current_c', 'temp_current_external',
  'temperature', 'temp_set', 'target_temperature',
  'va_humidity', 'humidity', 'humidity_value',
]);
function scaleVal(code, v) {
  if (!TH_CODES.has(code)) return v;
  const a = Math.abs(v);
  if (a >= 1000) return v / 100;
  if (a >= 100) return v / 10;
  return v;
}

/** spec "values.scale" multiplier: real = raw / 10**scale */
function fnScale(device, code) {
  const fn = (device?.functions || []).find((f) => f.code === code);
  const s = fn && fn.values ? (typeof fn.values === 'object' ? fn.values : safeJson(fn.values))?.scale : null;
  return Number.isFinite(Number(s)) && Number(s) > 0 ? Number(s) : null;
}

/**
 * Tuya's metering DP family (cz plugs, znjdq breakers …) reports 0.1 W
 * power, mA current and 0.01 kWh energy, but the firmware spec usually
 * omits `values.scale` — so the readings come out raw (1153 A!). Derive
 * the scales from the readings themselves: with voltage in 0.1 V the
 * power factor P / (U·I) must land near 1 — that pins the power/current
 * unit ratio, and among the consistent pairs the family standard wins.
 */
function energyFamilyScales(status) {
  const flat = status && !Array.isArray(status) ? status : flattenStatus(status || []);
  const P = Number(flat.cur_power ?? flat.power);
  const I = Number(flat.cur_current ?? flat.current);
  const V = Number(flat.cur_voltage ?? flat.voltage);
  const out = {};
  if (Number.isFinite(P)) out.cur_power = 1; // 0.1 W
  if (Number.isFinite(I)) out.cur_current = 3; // mA
  for (const code of ['add_ele', 'electricity', 'add_electric', 'add_electrical_energy']) {
    if (Number.isFinite(Number(flat[code]))) out[code] = 2; // 0.01 kWh
  }
  if (!(P > 0) || !(I > 0) || !(V > 0)) return out;
  // power factor under candidate unit pairs (real = raw / 10**scale)
  const pf = (sp, si) => (P / 10 ** sp) / ((I / 10 ** si) * (V / 10));
  const cand = [];
  for (let sp = 0; sp <= 2; sp++) {
    for (let si = 0; si <= 4; si++) {
      const f = pf(sp, si);
      if (f >= 0.45 && f <= 1.15) cand.push([sp, si, Math.abs(sp - 1) + Math.abs(si - 3)]);
    }
  }
  if (cand.length) {
    cand.sort((a, b) => (a[2] - b[2]) || (a[1] - b[1]) || (a[0] - b[0]));
    out.cur_power = cand[0][0];
    out.cur_current = cand[0][1];
  }
  return out;
}

/** heuristic fallback for voltage-family codes when the spec has no scale (raw ~10× over mains) */
function heuristicScale(code, v) {
  if (!/^cur_voltage$|^voltage(_[abc])?$/.test(String(code))) return null;
  const a = Math.abs(v);
    if (a >= 5000) return 2;
    if (a >= 500) return 1;
    return null;
  }

  /** temperature/humidity scale heuristic (247 → tenths, 2476 → hundredths) as a factor */
  function thScale(v) {
    const a = Math.abs(Number(v) || 0);
    if (a >= 1000) return 2;
    if (a >= 100) return 1;
    return 0;
  }

class TuyaError extends Error {
  constructor(code, msg) {
    super(`Tuya error (code ${code}): ${msg}`);
    this.name = 'TuyaError';
  }
}

function isTruthy(v) {
  return v === true || v === 'true' || v === 1;
}

function flattenStatus(raw) {
  return (raw || []).reduce((acc, item) => (item?.code !== undefined ? { ...acc, [item.code]: item.value } : acc), {});
}

/** SmartHomeInterpreter-style device typing from the category prefix + present codes */
function typeFromCategory(category, status, functions) {
  const cat = String(category || '').toLowerCase();
  const codes = new Set(
    [...(functions || []), ...(status || [])]
      .map((x) => x?.code)
      .filter(Boolean)
  );
  if (cat.startsWith('dj') || codes.has('colour_data_v2') || codes.has('colour_data') || (codes.has('brightness_value') && codes.has('switch_led'))) return 'light';
  if (cat.startsWith('cl') || (codes.has('control') && codes.has('position'))) return 'cover';
  if (cat.startsWith('fs') || codes.has('fan_speed')) return 'fan';
  if (cat.startsWith('kj') || cat.startsWith('kt') || (codes.has('temp_set') && (codes.has('mode') || codes.has('work_mode')))) return 'climate';
  if (cat.startsWith('mc') || cat.startsWith('lock') || codes.has('lock') || codes.has('switch_lock')) return 'lock';
  if (codes.has('siren')) return 'siren';
  if (codes.has('switch_2') || codes.has('switch_3') || codes.has('switch_4') || codes.has('switch_5') || codes.has('switch_6')) return 'strip';
  if (cat.startsWith('kg') || cat.startsWith('cz') || codes.has('switch') || codes.has('switch_1') || codes.has('power')) return 'switch';
  return 'other';
}

function regEnv(ctx) {
  const v = ctx.env?.TUYA_BASE_URL || process.env.TUYA_BASE_URL;
  return v ? String(v) : '';
}

module.exports = new TuyaPlugin();

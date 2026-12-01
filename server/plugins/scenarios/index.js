/** scenarios — home automations from device conditions (docs/plugins/scenarios.md).
 *
 *  A scenario watches input data — device readings from the device plugins
 *  (the provider convention: tool action `devices` → `data.devices[]` rows
 *  with `id`/`name`/`status`, tool action `control` → `{device, command,
 *  value, outlet}`) and the wall clock — and runs an action cascade when
 *  its conditions hold. Triggers: device-condition transitions, daily /
 *  interval schedules, manual (voice phrase / dashboard button). The
 *  engine is an in-process timer tick (the orbit scheduler pattern); all
 *  persistent state lives in ctx.sqlStore.
 */

const crypto = require('crypto');

const OPS = ['>', '<', '>=', '<=', '==', '!='];
const MAX_ACTIONS = 20;
const MAX_CONDITIONS = 10;
const MAX_WAIT_S = 300;
const MAX_FOR_S = 3600;
const MAX_COOLDOWN_S = 86400;
const MAX_CHAIN_DEPTH = 3;
const PROVIDER_TTL_MS = 60 * 1000;

/** sensor attribute families — the well-known DP code sets, so scenarios
 *  can say "temperature" while the device reports `va_temperature` */
const ATTR_FAMILIES = {
  temperature: ['va_temperature', 'temp_current', 'temp_current_external', 'temperature', 'temp_current_c'],
  humidity: ['va_humidity', 'humidity_value', 'humidity'],
  voltage: ['cur_voltage', 'voltage'],
  current: ['cur_current', 'current'],
  power: ['cur_power', 'power'],
  energy: ['add_ele', 'electricity', 'add_electric'],
  illuminance: ['illuminance_value', 'illuminance'],
  battery: ['battery_percentage', 'battery'],
};

/** THE LOCALIZATION RULE (docs/plugins-api.md): the core injects the pipeline
 *  `language` into every tool call; the spoken framing words quote say() in
 *  it (en is the fallback). Scenario and device NAMES stay as the user
 *  named them. */
const PHRASES = {
  en: {
    LIST_TITLE: 'Scenarios: ',
    NO_SCENARIOS: 'There are no scenarios yet — describe one to me and I will create it.',
    DISABLED_MARK: ' (off)',
    SCENARIO_CREATED: 'Scenario "{name}" is saved and {state}.',
    ENABLED: 'enabled', DISABLED: 'disabled',
    SCENARIO_ENABLED: 'Scenario "{name}" is now enabled.',
    SCENARIO_DISABLED: 'Scenario "{name}" is now disabled.',
    SCENARIO_DELETED: 'Scenario "{name}" is deleted.',
    SCENARIO_RUNNING: 'Scenario "{name}" is running.',
    NO_MATCH: 'No scenario matching "{q}" — available: {list}.',
    DEVICES_TITLE: 'Devices available for scenarios: ',
    NO_DEVICES: 'No devices are reachable through the configured providers ({providers}) — check the device plugins.',
    DEVICE_ROW: '{name} ({provider})',
    OFFLINE_MARK: ' (offline)',
    CREATE_BAD_NAME: 'a scenario needs a name',
    CREATE_DUP: 'a scenario named "{name}" already exists',
    CREATE_BAD_TRIGGER: 'the trigger is missing or unknown — use a condition, a daily/interval schedule or manual',
    CREATE_BAD_CONDITION: 'a condition trigger needs {device, attribute, op, value} — op is one of {ops}',
    CREATE_BAD_OP: 'op "{op}" is not one of {ops}',
    CREATE_BAD_SCHEDULE_TIME: 'a daily schedule needs a time like "22:00"',
    CREATE_BAD_WEEKDAYS: 'weekdays must be numbers 1 (Monday) .. 7 (Sunday)',
    CREATE_BAD_INTERVAL: 'an interval schedule needs minutes between 1 and 1440',
    CREATE_BAD_ACTIONS: 'the cascade needs at least one action (max {max})',
    CREATE_BAD_ACTION: 'action #{n} is malformed — device/wait/notify/tool steps only',
    CREATE_BAD_WINDOW: 'a window guard needs start and end like "22:00"',
    CREATE_DEVICE_MISS: 'device "{name}" is not known to provider "{provider}" — closest: {list}',
    CREATE_ATTR_MISS: 'device "{device}" reports no "{attr}" — it has: {codes}',
    CREATE_PROVIDER_QUIET: 'provider "{provider}" answered nothing — the scenario is saved, but the device could not be verified',
    FIRE_PUSH: 'Scenario "{name}" fired',
    INVALID_TIME: 'invalid time "{t}" (use HH:MM)',
  },
  ru: {
    LIST_TITLE: 'Сценарии: ',
    NO_SCENARIOS: 'Сценариев пока нет — опишите мне один, и я его создам.',
    DISABLED_MARK: ' (выкл)',
    SCENARIO_CREATED: 'Сценарий «{name}» сохранён и {state}.',
    ENABLED: 'включён', DISABLED: 'выключен',
    SCENARIO_ENABLED: 'Сценарий «{name}» включён.',
    SCENARIO_DISABLED: 'Сценарий «{name}» выключен.',
    SCENARIO_DELETED: 'Сценарий «{name}» удалён.',
    SCENARIO_RUNNING: 'Сценарий «{name}» запущен.',
    NO_MATCH: 'Нет сценария по запросу «{q}» — есть: {list}.',
    DEVICES_TITLE: 'Устройства для сценариев: ',
    NO_DEVICES: 'Устройства недоступны через настроенные провайдеры ({providers}) — проверьте плагины устройств.',
    DEVICE_ROW: '{name} ({provider})',
    OFFLINE_MARK: ' (не в сети)',
    CREATE_BAD_NAME: 'сценарию нужно имя',
    CREATE_DUP: 'сценарий «{name}» уже есть',
    CREATE_BAD_TRIGGER: 'нужен триггер — условие, ежедневный/интервальный таймер или ручной запуск',
    CREATE_BAD_CONDITION: 'условию нужны {device, attribute, op, value} — op из {ops}',
    CREATE_BAD_OP: 'op «{op}» — не из {ops}',
    CREATE_BAD_SCHEDULE_TIME: 'ежедневному таймеру нужно время вида «22:00»',
    CREATE_BAD_WEEKDAYS: 'дни недели — числа от 1 (понедельник) до 7 (воскресенье)',
    CREATE_BAD_INTERVAL: 'интервальному таймеру нужно минуты от 1 до 1440',
    CREATE_BAD_ACTIONS: 'каскаду нужен хотя бы один шаг (максимум {max})',
    CREATE_BAD_ACTION: 'шаг №{n} некорректен — только device/wait/notify/tool',
    CREATE_BAD_WINDOW: 'времени окна нужны start и end вида «22:00»',
    CREATE_DEVICE_MISS: 'устройство «{name}» провайдеру «{provider}» неизвестно — похожие: {list}',
    CREATE_ATTR_MISS: 'у «{device}» нет показателя «{attr}» — есть: {codes}',
    CREATE_PROVIDER_QUIET: 'провайдер «{provider}» ничего не ответил — сценарий сохранён, но устройство проверить не удалось',
    FIRE_PUSH: 'Сработал сценарий «{name}»',
    INVALID_TIME: 'неверное время «{t}» (формат ЧЧ:ММ)',
  },
  es: {
    LIST_TITLE: 'Escenarios: ',
    NO_SCENARIOS: 'Aún no hay escenarios — descríbeme uno y lo creo.',
    DISABLED_MARK: ' (apagado)',
    SCENARIO_CREATED: 'Escenario «{name}» guardado y {state}.',
    ENABLED: 'activado', DISABLED: 'desactivado',
    SCENARIO_ENABLED: 'Escenario «{name}» activado.',
    SCENARIO_DISABLED: 'Escenario «{name}» desactivado.',
    SCENARIO_DELETED: 'Escenario «{name}» eliminado.',
    SCENARIO_RUNNING: 'Escenario «{name}» en marcha.',
    NO_MATCH: 'Ningún escenario coincide con «{q}» — disponibles: {list}.',
    DEVICES_TITLE: 'Dispositivos disponibles para escenarios: ',
    NO_DEVICES: 'No hay dispositivos por los proveedores configurados ({providers}) — revisa los plugins de dispositivos.',
    DEVICE_ROW: '{name} ({provider})',
    OFFLINE_MARK: ' (desconectado)',
    CREATE_BAD_NAME: 'un escenario necesita nombre',
    CREATE_DUP: 'ya existe un escenario «{name}»',
    CREATE_BAD_TRIGGER: 'falta el disparador — condición, horario diario/por intervalo o manual',
    CREATE_BAD_CONDITION: 'una condición necesita {device, attribute, op, value} — op de {ops}',
    CREATE_BAD_OP: 'op «{op}» no es de {ops}',
    CREATE_BAD_SCHEDULE_TIME: 'un horario diario necesita una hora tipo «22:00»',
    CREATE_BAD_WEEKDAYS: 'los días deben ser números 1 (lunes) .. 7 (domingo)',
    CREATE_BAD_INTERVAL: 'un horario por intervalo necesita minutos entre 1 y 1440',
    CREATE_BAD_ACTIONS: 'la cascada necesita al menos un paso (máx {max})',
    CREATE_BAD_ACTION: 'el paso #{n} es inválido — solo device/wait/notify/tool',
    CREATE_BAD_WINDOW: 'una ventana necesita start y end tipo «22:00»',
    CREATE_DEVICE_MISS: 'el dispositivo «{name}» no es conocido por «{provider}» — más cercanos: {list}',
    CREATE_ATTR_MISS: '«{device}» no reporta «{attr}» — tiene: {codes}',
    CREATE_PROVIDER_QUIET: 'el proveedor «{provider}» no respondió — el escenario se guardó, pero el dispositivo no se pudo verificar',
    FIRE_PUSH: 'Se activó el escenario «{name}»',
    INVALID_TIME: 'hora inválida «{t}» (usa HH:MM)',
  },
  de: {
    LIST_TITLE: 'Szenarien: ',
    NO_SCENARIOS: 'Noch keine Szenarien — beschreibe mir eines, und ich lege es an.',
    DISABLED_MARK: ' (aus)',
    SCENARIO_CREATED: 'Szenario „{name}" gespeichert und {state}.',
    ENABLED: 'aktiviert', DISABLED: 'deaktiviert',
    SCENARIO_ENABLED: 'Szenario „{name}" ist jetzt aktiviert.',
    SCENARIO_DISABLED: 'Szenario „{name}" ist jetzt deaktiviert.',
    SCENARIO_DELETED: 'Szenario „{name}" ist gelöscht.',
    SCENARIO_RUNNING: 'Szenario „{name}" läuft.',
    NO_MATCH: 'Kein Szenario passt zu „{q}" — vorhanden: {list}.',
    DEVICES_TITLE: 'Für Szenarien verfügbare Geräte: ',
    NO_DEVICES: 'Keine Geräte über die konfigurierten Provider ({providers}) erreichbar — prüfe die Geräte-Plugins.',
    DEVICE_ROW: '{name} ({provider})',
    OFFLINE_MARK: ' (offline)',
    CREATE_BAD_NAME: 'ein Szenario braucht einen Namen',
    CREATE_DUP: 'ein Szenario „{name}" existiert schon',
    CREATE_BAD_TRIGGER: 'der Auslöser fehlt oder ist unbekannt — Bedingung, tägliches/Intervall-Zeitplan oder manuell',
    CREATE_BAD_CONDITION: 'eine Bedingung braucht {device, attribute, op, value} — op aus {ops}',
    CREATE_BAD_OP: 'op „{op}" gehört nicht zu {ops}',
    CREATE_BAD_SCHEDULE_TIME: 'ein täglicher Zeitplan braucht eine Zeit wie „22:00"',
    CREATE_BAD_WEEKDAYS: 'Wochentage müssen Zahlen 1 (Montag) .. 7 (Sonntag) sein',
    CREATE_BAD_INTERVAL: 'ein Intervall-Zeitplan braucht Minuten zwischen 1 und 1440',
    CREATE_BAD_ACTIONS: 'die Kaskade braucht mindestens einen Schritt (max {max})',
    CREATE_BAD_ACTION: 'Schritt #{n} ist fehlerhaft — nur device/wait/notify/tool',
    CREATE_BAD_WINDOW: 'ein Zeitfenster braucht start und end wie „22:00"',
    CREATE_DEVICE_MISS: 'Gerät „{name}" ist dem Provider „{provider}" unbekannt — am nächsten: {list}',
    CREATE_ATTR_MISS: '„{device}" meldet kein „{attr}" — vorhanden: {codes}',
    CREATE_PROVIDER_QUIET: 'Provider „{provider}" antwortete nicht — das Szenario ist gespeichert, aber das Gerät konnte nicht geprüft werden',
    FIRE_PUSH: 'Szenario „{name}" hat ausgelöst',
    INVALID_TIME: 'ungültige Zeit „{t}" (HH:MM)',
  },
  pl: {
    LIST_TITLE: 'Scenariusze: ',
    NO_SCENARIOS: 'Nie ma jeszcze scenariuszy — opisz mi jeden, a go utworzę.',
    DISABLED_MARK: ' (wył.)',
    SCENARIO_CREATED: 'Scenariusz „{name}" zapisany i {state}.',
    ENABLED: 'włączony', DISABLED: 'wyłączony',
    SCENARIO_ENABLED: 'Scenariusz „{name}" jest teraz włączony.',
    SCENARIO_DISABLED: 'Scenariusz „{name}" jest teraz wyłączony.',
    SCENARIO_DELETED: 'Scenariusz „{name}" usunięty.',
    SCENARIO_RUNNING: 'Scenariusz „{name}" wystartował.',
    NO_MATCH: 'Żaden scenariusz nie pasuje do „{q}" — dostępne: {list}.',
    DEVICES_TITLE: 'Urządzenia dostępne dla scenariuszy: ',
    NO_DEVICES: 'Brak urządzeń przez skonfigurowanych dostawców ({providers}) — sprawdź wtyczki urządzeń.',
    DEVICE_ROW: '{name} ({provider})',
    OFFLINE_MARK: ' (offline)',
    CREATE_BAD_NAME: 'scenariusz potrzebuje nazwy',
    CREATE_DUP: 'scenariusz „{name}" już istnieje',
    CREATE_BAD_TRIGGER: 'brak wyzwalacza lub jest nieznany — warunek, harmonogram dzienny/interwałowy albo ręczny',
    CREATE_BAD_CONDITION: 'warunek potrzebuje {device, attribute, op, value} — op z {ops}',
    CREATE_BAD_OP: 'op „{op}" nie należy do {ops}',
    CREATE_BAD_SCHEDULE_TIME: 'harmonogram dzienny potrzebuje godziny typu „22:00"',
    CREATE_BAD_WEEKDAYS: 'dni tygodnia to liczby 1 (poniedziałek) .. 7 (niedziela)',
    CREATE_BAD_INTERVAL: 'harmonogram interwałowy potrzebuje minut od 1 do 1440',
    CREATE_BAD_ACTIONS: 'kaskada potrzebuje co najmniej jednego kroku (maks. {max})',
    CREATE_BAD_ACTION: 'krok #{n} jest błędny — tylko device/wait/notify/tool',
    CREATE_BAD_WINDOW: 'okno czasu potrzebuje start i end typu „22:00"',
    CREATE_DEVICE_MISS: 'urządzenie „{name}" jest nieznane dostawcy „{provider}" — najbliższe: {list}',
    CREATE_ATTR_MISS: '„{device}" nie raportuje „{attr}" — ma: {codes}',
    CREATE_PROVIDER_QUIET: 'dostawca „{provider}" nie odpowiedział — scenariusz zapisano, ale urządzenia nie udało się zweryfikować',
    FIRE_PUSH: 'Scenariusz „{name}" zadziałał',
    INVALID_TIME: 'błędna godzina „{t}" (użyj HH:MM)',
  },
  fr: {
    LIST_TITLE: 'Scénarios : ',
    NO_SCENARIOS: 'Il n\'y a pas encore de scénarios — décrivez-moi en un, je le crée.',
    DISABLED_MARK: ' (arrêté)',
    SCENARIO_CREATED: 'Scénario « {name} » enregistré et {state}.',
    ENABLED: 'activé', DISABLED: 'désactivé',
    SCENARIO_ENABLED: 'Le scénario « {name} » est maintenant activé.',
    SCENARIO_DISABLED: 'Le scénario « {name} » est maintenant désactivé.',
    SCENARIO_DELETED: 'Le scénario « {name} » est supprimé.',
    SCENARIO_RUNNING: 'Le scénario « {name} » démarre.',
    NO_MATCH: 'Aucun scénario ne correspond à « {q} » — disponibles : {list}.',
    DEVICES_TITLE: 'Appareils disponibles pour les scénarios : ',
    NO_DEVICES: 'Aucun appareil via les fournisseurs configurés ({providers}) — vérifiez les plugins d\'appareils.',
    DEVICE_ROW: '{name} ({provider})',
    OFFLINE_MARK: ' (hors ligne)',
    CREATE_BAD_NAME: 'un scénario a besoin d\'un nom',
    CREATE_DUP: 'un scénario « {name} » existe déjà',
    CREATE_BAD_TRIGGER: 'le déclencheur manque ou est inconnu — condition, horaire quotidien/par intervalle ou manuel',
    CREATE_BAD_CONDITION: 'une condition a besoin de {device, attribute, op, value} — op parmi {ops}',
    CREATE_BAD_OP: 'op « {op} » ne fait pas partie de {ops}',
    CREATE_BAD_SCHEDULE_TIME: 'un horaire quotidien a besoin d\'une heure du type « 22:00 »',
    CREATE_BAD_WEEKDAYS: 'les jours de la semaine sont des nombres 1 (lundi) .. 7 (dimanche)',
    CREATE_BAD_INTERVAL: 'un horaire par intervalle a besoin de minutes entre 1 et 1440',
    CREATE_BAD_ACTIONS: 'la cascade a besoin d\'au moins une action (max {max})',
    CREATE_BAD_ACTION: 'l\'étape #{n} est invalide — seulement device/wait/notify/tool',
    CREATE_BAD_WINDOW: 'une fenêtre horaire a besoin de start et end du type « 22:00 »',
    CREATE_DEVICE_MISS: 'l\'appareil « {name} » est inconnu du fournisseur « {provider} » — les plus proches : {list}',
    CREATE_ATTR_MISS: '« {device} » ne rapporte pas « {attr} » — il a : {codes}',
    CREATE_PROVIDER_QUIET: 'le fournisseur « {provider} » n\'a rien répondu — le scénario est enregistré, mais l\'appareil n\'a pas pu être vérifié',
    FIRE_PUSH: 'Le scénario « {name} » s\'est déclenché',
    INVALID_TIME: 'heure invalide « {t} » (utilisez HH:MM)',
  },
  nl: {
    LIST_TITLE: 'Scenario\'s: ',
    NO_SCENARIOS: 'Nog geen scenario\'s — omschrijf er een, dan maak ik het aan.',
    DISABLED_MARK: ' (uit)',
    SCENARIO_CREATED: 'Scenario „{name}" opgeslagen en {state}.',
    ENABLED: 'ingeschakeld', DISABLED: 'uitgeschakeld',
    SCENARIO_ENABLED: 'Scenario „{name}" is nu ingeschakeld.',
    SCENARIO_DISABLED: 'Scenario „{name}" is nu uitgeschakeld.',
    SCENARIO_DELETED: 'Scenario „{name}" is verwijderd.',
    SCENARIO_RUNNING: 'Scenario „{name}" draait.',
    NO_MATCH: 'Geen scenario past bij „{q}" — beschikbaar: {list}.',
    DEVICES_TITLE: 'Apparaten beschikbaar voor scenario\'s: ',
    NO_DEVICES: 'Geen apparaten via de geconfigureerde providers ({providers}) — controleer de apparaat-plugins.',
    DEVICE_ROW: '{name} ({provider})',
    OFFLINE_MARK: ' (offline)',
    CREATE_BAD_NAME: 'een scenario heeft een naam nodig',
    CREATE_DUP: 'er bestaat al een scenario „{name}"',
    CREATE_BAD_TRIGGER: 'de trigger ontbreekt of is onbekend — voorwaarde, dagelijks/intervalplanning of handmatig',
    CREATE_BAD_CONDITION: 'een voorwaarde heeft {device, attribute, op, value} nodig — op uit {ops}',
    CREATE_BAD_OP: 'op „{op}" hoort niet bij {ops}',
    CREATE_BAD_SCHEDULE_TIME: 'een dagelijkse planning heeft een tijd als „22:00" nodig',
    CREATE_BAD_WEEKDAYS: 'weekdagen zijn getallen 1 (maandag) .. 7 (zondag)',
    CREATE_BAD_INTERVAL: 'een intervalplanning heeft minuten tussen 1 en 1440 nodig',
    CREATE_BAD_ACTIONS: 'de cascade heeft minstens één stap nodig (max {max})',
    CREATE_BAD_ACTION: 'stap #{n} is ongeldig — alleen device/wait/notify/tool',
    CREATE_BAD_WINDOW: 'een tijdvenster heeft start en end als „22:00" nodig',
    CREATE_DEVICE_MISS: 'apparaat „{name}" is onbekend bij provider „{provider}" — het dichtstbij: {list}',
    CREATE_ATTR_MISS: '„{device}" rapporteert geen „{attr}" — het heeft: {codes}',
    CREATE_PROVIDER_QUIET: 'provider „{provider}" antwoordde niets — het scenario is opgeslagen, maar het apparaat kon niet gecontroleerd worden',
    FIRE_PUSH: 'Scenario „{name}" is afgegaan',
    INVALID_TIME: 'ongeldige tijd „{t}" (gebruik HH:MM)',
  },
};

function say(lang, key, vars = {}) {
  let s = (PHRASES[lang] && PHRASES[lang][key]) || PHRASES.en[key] || key;
  for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е')
  .replace(/[^a-zа-я0-9\s]/gi, ' ').replace(/\s+/g, ' ').trim();
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const isTime = (t) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(t || '').trim());
const cooldownOf = (v) => (v === undefined || v === null || v === ''
  ? 300 : clamp(Number(v) || 0, 0, MAX_COOLDOWN_S));
const pad2 = (n) => String(n).padStart(2, '0');

class ScenariosPlugin {
  constructor() {
    this.timer = null;
    this.snapshot = { at: 0, rows: [], providers: [], empty: true };
    this.armed = new Map();   // scenario id → armedSince ms (condition holds since)
    this.running = new Set(); // scenario ids with a cascade in flight
    this.inflight = new Set(); // fire() promises — awaitable in tests
    this._now = () => Date.now();
    this._sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  }

  /** fire in the background, tracked so tests (and a shutdown) can wait */
  spawn(ctx, s, reason) {
    const p = this.fire(ctx, s, reason)
      .catch((err) => ctx.logger.warn(`scenarios: fire "${s.name}": ${err.message}`));
    this.inflight.add(p);
    p.finally(() => this.inflight.delete(p));
  }

  async settle() {
    while (this.inflight.size) await Promise.all([...this.inflight]);
  }

  /* ---------------- persistent state (ctx.sqlStore) ---------------- */

  load(ctx) {
    const d = ctx.sqlStore('scenarios').get('data') || {};
    return Array.isArray(d.scenarios) ? d.scenarios : [];
  }

  save(ctx, list) {
    ctx.sqlStore('scenarios').set('data', { scenarios: list });
  }

  settings(ctx) {
    const d = ctx.sqlStore('settings').get('data') || {};
    const providers = Array.isArray(d.providers) && d.providers.length
      ? d.providers.map((p) => String(p).trim()).filter(Boolean)
      : ['tuya'];
    return { providers, checkSeconds: clamp(Number(d.checkSeconds) || 20, 10, 300) };
  }

  saveSettings(ctx, patch) {
    const cur = this.settings(ctx);
    const next = {
      providers: Array.isArray(patch.providers) && patch.providers.length
        ? patch.providers.map((p) => String(p).trim()).filter(Boolean)
        : cur.providers,
      checkSeconds: clamp(Number(patch.checkSeconds) || cur.checkSeconds, 10, 300),
    };
    ctx.sqlStore('settings').set('data', next);
    // a changed interval takes effect immediately
    if (this.timer) { clearInterval(this.timer); this.timer = null; this.start(ctx); }
    return next;
  }

  /* ---------------- lifecycle ---------------- */

  warmup(ctx) {
    this.start(ctx);
  }

  start(ctx) {
    if (this.timer) return;
    const ms = this.settings(ctx).checkSeconds * 1000;
    this.timer = setInterval(() => {
      this.tick(ctx).catch((err) => ctx.logger.warn(`scenarios tick: ${err.message}`));
    }, ms);
    this.timer.unref?.();
    ctx.logger.info(`scenarios: engine started (check every ${ms / 1000} s)`);
  }

  /* ---------------- device registry (provider snapshots) ---------------- */

  /** One call per provider tool (`devices` action) — cached for a minute so
   *  a quiet home costs one provider round per tick. */
  async registry(ctx, { force = false } = {}) {
    if (!force && this.snapshot.rows.length && this._now() - this.snapshot.at < PROVIDER_TTL_MS) {
      return this.snapshot;
    }
    const { providers } = this.settings(ctx);
    const rows = [];
    const live = [];
    const failed = [];
    for (const p of providers) {
      try {
        const res = await ctx.callTool(p, { action: 'devices' });
        const list = res?.success === false ? [] : (res?.data?.devices || res?.data?.players || []);
        if (!Array.isArray(list) || !list.length) { failed.push(p); continue; }
        live.push(p);
        for (const d of list) rows.push({
          provider: p,
          id: d.id ?? null,
          name: String(d.name || d.player_name || d.nickname || 'unknown'),
          type: d.type ?? null,
          online: d.online !== false,
          status: (d.status && typeof d.status === 'object') ? d.status : {},
          // control verbs the device supports (undefined = provider did not
          // declare them; an empty list means a read-only device like a sensor)
          commands: Array.isArray(d.commands) ? d.commands.map(String) : null,
          // provider unit scales (e.g. tuya reports temperature ×10) — the
          // comparison uses REAL units, so the reading is rescaled first
          scales: (d.scales && typeof d.scales === 'object') ? d.scales : {},
        });
      } catch {
        failed.push(p);
      }
    }
    // a provider that answered nothing keeps its previous (stale) rows — a
    // transient cloud hiccup must not make every scenario "device not found"
    const stale = this.snapshot.rows.filter((r) => failed.includes(r.provider));
    const merged = [...rows, ...stale];
    this.snapshot = { at: this._now(), rows: merged, providers: [...live, ...failed], empty: !merged.length };
    return this.snapshot;
  }

  /** `exact` (creation-time verification): id, name, prefix or containment —
   *  no token-overlap guessing, an automation must bind the right device.
   *  Fuzzy token overlap stays for runtime/voice paths. */
  findRow(rows, provider, nameOrId, exact = false) {
    const want = norm(nameOrId);
    if (!want) return null;
    const pool = rows.filter((r) => !provider || r.provider === provider);
    for (const r of pool) if (String(r.id) === String(nameOrId) || norm(r.name) === want) return r;
    for (const r of pool) {
      const n = norm(r.name);
      if (n.startsWith(want) || want.startsWith(n)) return r;
    }
    for (const r of pool) {
      const n = norm(r.name);
      if (n.includes(want) || want.includes(n)) return r;
    }
    if (exact) return null;
    let best = null;
    let bestScore = 0;
    const wantTokens = new Set(want.split(' '));
    for (const r of pool) {
      const tokens = new Set(norm(r.name).split(' '));
      let score = 0;
      for (const t of wantTokens) if (tokens.has(t)) score += 1;
      if (score > bestScore) { bestScore = score; best = r; }
    }
    return best;
  }

  /** the value a device reports for an attribute: the exact status code,
   *  else the attribute's family codes, else a normalized substring.
   *  Returns {code, value} — numeric readings are RESCALED to real units
   *  (raw sensor ints like temperature ×10 must not compare against °C). */
  readAttr(row, attribute) {
    const st = row.status || {};
    const attr = String(attribute || '').trim();
    if (!attr) return undefined;
    const pick = (code) => {
      let value = st[code];
      const scale = Number(row.scales?.[code]);
      if (Number.isFinite(scale) && scale > 0 && typeof value !== 'boolean'
          && Number.isFinite(Number(value))) {
        value = Number(value) / (10 ** scale);
      }
      return { code, value };
    };
    if (st[attr] !== undefined) return pick(attr);
    const fam = ATTR_FAMILIES[norm(attr)];
    if (fam) for (const c of fam) if (st[c] !== undefined) return pick(c);
    const want = norm(attr);
    const hit = Object.keys(st).find((c) => norm(c).includes(want) || want.includes(norm(c)));
    return hit !== undefined ? pick(hit) : undefined;
  }

  /** a comparison of a device reading: {ok, actual?, error?} */
  evalDeviceCond(cond, rows) {
    // the stored reference is canonical (id + exact name from creation);
    // the fuzzy fallback covers renamed/refreshed registries
    const row = (cond.deviceId && this.findRow(rows, cond.provider, cond.deviceId, true))
      || this.findRow(rows, cond.provider, cond.device, false);
    if (!row) {
      return { ok: false, error: `device "${cond.device}" (${cond.provider || 'tuya'}) not found` };
    }
    if (!row.online) return { ok: false, error: `device "${row.name}" is offline` };
    const read = this.readAttr(row, cond.attribute);
    if (!read) {
      return { ok: false, error: `device "${row.name}" reports no "${cond.attribute}"` };
    }
    return { ok: this.compare(read.value, cond.op, cond.value), actual: read.value, code: read.code, row };
  }

  compare(raw, op, want) {
    let a = raw;
    let b = want;
    const na = typeof a === 'string' && a.trim() !== '' && Number.isFinite(Number(a)) ? Number(a) : a;
    if (typeof na === 'number') a = na;
    if (typeof b === 'string' && b.trim() !== '' && Number.isFinite(Number(b)) && typeof a === 'number') b = Number(b);
    if (typeof a === 'boolean' || typeof b === 'boolean') {
      a = a === true || a === 'true' || a === 1 || a === '1';
      b = b === true || b === 'true' || b === 1 || b === '1';
    }
    switch (op) {
      case '>': return Number(a) > Number(b);
      case '<': return Number(a) < Number(b);
      case '>=': return Number(a) >= Number(b);
      case '<=': return Number(a) <= Number(b);
      case '==': return a === b || String(a) === String(b);
      case '!=': return !(a === b || String(a) === String(b));
      default: return false;
    }
  }

  /** a guard: device comparison or a time window; {ok, actual?, error?} */
  evalGuard(cond, rows, now) {
    if (cond.window) {
      const t = now || new Date(this._now());
      const cur = `${pad2(t.getHours())}:${pad2(t.getMinutes())}`;
      const { start, end } = cond.window;
      if (!isTime(start) || !isTime(end)) return { ok: false, error: 'window needs start/end like "22:00"' };
      const inWindow = start <= end
        ? cur >= start && cur < end
        : cur >= start || cur < end; // overnight wraps midnight
      return { ok: inWindow, actual: cur };
    }
    return this.evalDeviceCond(cond, rows);
  }

  /* ---------------- the engine tick ---------------- */

  async tick(ctx) {
    const list = this.load(ctx).filter((s) => s.enabled !== false);
    if (!list.length) return;
    const needsDevices = list.some((s) =>
      s.trigger?.type === 'condition' || (s.conditions || []).some((c) => !c.window));
    let rows = [];
    if (needsDevices) {
      try {
        const reg = await this.registry(ctx);
        rows = reg.rows;
      } catch { /* no snapshot this tick — conditions read nothing, honest */ }
    }
    const now = new Date(this._now());
    for (const s of list) {
      try {
        if (s.trigger?.type === 'condition') await this.evalConditionScenario(ctx, s, rows, now);
        else if (s.trigger?.type === 'schedule') this.evalScheduleScenario(ctx, s, now);
      } catch (err) {
        ctx.logger.warn(`scenarios: "${s.name}" check failed: ${err.message}`);
      }
    }
  }

  /** condition triggers fire on the TRANSITION into the threshold zone:
   *  the reading must leave and re-enter before the next fire; forSeconds
   *  requires the condition to hold that long continuously */
  async evalConditionScenario(ctx, s, rows, now) {
    const trig = s.trigger;
    const ev = this.evalDeviceCond(trig, rows);
    if (!ev.ok) {
      this.armed.delete(s.id);
      return;
    }
    if (!this.armed.has(s.id)) this.armed.set(s.id, this._now());
    const heldMs = this._now() - this.armed.get(s.id);
    const needMs = clamp(Number(trig.forSeconds) || 0, 0, MAX_FOR_S) * 1000;
    if (heldMs < needMs) return;
    for (const c of s.conditions || []) {
      const g = this.evalGuard(c, rows, now);
      if (!g.ok) return; // a guard blocks this tick; the arming stays
    }
    const cooldown = clamp(Number(s.cooldownSeconds) ?? 300, 0, MAX_COOLDOWN_S) * 1000;
    if (s.lastFiredAt && this._now() - Date.parse(s.lastFiredAt) < cooldown) return;
    this.armed.delete(s.id); // must leave the zone to fire again
    const reason = `${trig.attribute} ${trig.op} ${trig.value} (now ${ev.actual})`;
    this.spawn(ctx, s, reason);
  }

  evalScheduleScenario(ctx, s, now) {
    const trig = s.trigger;
    if (trig.kind === 'daily') {
      const day = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
      const minute = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
      if (minute !== trig.time) return;
      if (Array.isArray(trig.weekdays) && trig.weekdays.length) {
        // ISO: 1 = Monday
        const iso = now.getDay() === 0 ? 7 : now.getDay();
        if (!trig.weekdays.map(Number).includes(iso)) return;
      }
      if (s.lastFiredDay === day) return;
      s.lastFiredDay = day;
      this.persistFired(ctx, s);
      this.fire(ctx, s, `daily at ${trig.time}`).catch(() => {});
      return;
    }
    if (trig.kind === 'interval') {
      const minutes = clamp(Number(trig.minutes) || 0, 1, 1440);
      const last = s.lastFiredAt ? Date.parse(s.lastFiredAt) : 0;
      if (last && this._now() - last < minutes * 60 * 1000) return;
      s.lastFiredAt = new Date(this._now()).toISOString();
      this.persistFired(ctx, s);
      this.fire(ctx, s, `every ${minutes} min`).catch(() => {});
    }
  }

  persistFired(ctx, s) {
    const all = this.load(ctx);
    const cur = all.find((x) => x.id === s.id);
    if (!cur) return;
    cur.lastFiredDay = s.lastFiredDay;
    cur.lastFiredAt = s.lastFiredAt;
    this.save(ctx, all);
  }

  /* ---------------- the cascade ---------------- */

  /** Runs the action list in order; a failed step is logged and the cascade
   *  continues. Concurrent runs of the same scenario are folded. `depth`
   *  bounds scenario-runs-scenario chains (A → B → A must terminate);
   *  `dry` reports each step without executing anything and touches no
   *  bookkeeping. */
  async fire(ctx, s, reason = 'manual run', depth = 0, { dry = false } = {}) {
    if (!dry && this.running.has(s.id)) return [];
    if (!dry) this.running.add(s.id);
    const results = [];
    try {
      for (let i = 0; i < (s.actions || []).length; i++) {
        const a = s.actions[i];
        try {
          if (a.type === 'wait') {
            const sec = clamp(Number(a.seconds) || 0, 0, MAX_WAIT_S);
            if (sec > 0 && !dry) await this._sleep(sec * 1000);
            results.push({ step: i, type: 'wait', seconds: sec, ...(dry ? { dry: true } : {}) });
          } else if (a.type === 'device') {
            if (dry) {
              results.push({ step: i, type: 'device', device: a.device, command: a.command, value: a.value, dry: true });
              continue;
            }
            const res = await ctx.callTool(a.provider || 'tuya', {
              action: 'control',
              device: a.device,
              command: a.command,
              ...(a.value !== undefined ? { value: a.value } : {}),
              ...(a.outlet !== undefined ? { outlet: a.outlet } : {}),
            });
            results.push({ step: i, type: 'device', device: a.device, command: a.command, ok: res?.success !== false, error: res?.success === false ? res.error : undefined });
          } else if (a.type === 'notify') {
            if (dry) { results.push({ step: i, type: 'notify', text: String(a.text || '').slice(0, 500), dry: true }); continue; }
            ctx.publish('notify', { message: String(a.text || '').slice(0, 500), source: ctx.plugin, kind: 'scenario' });
            results.push({ step: i, type: 'notify' });
          } else if (a.type === 'tool') {
            if (dry) { results.push({ step: i, type: 'tool', plugin: a.plugin, args: a.args || {}, dry: true }); continue; }
            const res = await ctx.callTool(String(a.plugin || '').trim(), { ...(a.args || {}) });
            results.push({ step: i, type: 'tool', plugin: a.plugin, ok: res?.success !== false, error: res?.success === false ? res.error : undefined });
          } else if (a.type === 'scenario') {
            const all = this.load(ctx);
            const target = all.find((x) => x.id === a.name || norm(x.name) === norm(a.name));
            if (!target) { results.push({ step: i, type: 'scenario', name: a.name, error: `no scenario "${a.name}"` }); continue; }
            if (target.id === s.id) { results.push({ step: i, type: 'scenario', name: target.name, error: 'a scenario cannot run itself' }); continue; }
            if (dry) {
              results.push({ step: i, type: 'scenario', name: target.name, dry: true });
              continue;
            }
            if (depth >= MAX_CHAIN_DEPTH) {
              results.push({ step: i, type: 'scenario', error: `scenario chain deeper than ${MAX_CHAIN_DEPTH}` });
            } else {
              await this.fire(ctx, target, `chain from "${s.name}"`, depth + 1);
              results.push({ step: i, type: 'scenario', name: target.name });
            }
          } else {
            results.push({ step: i, error: `unknown action type "${a.type}"` });
          }
        } catch (err) {
          results.push({ step: i, type: a.type, error: err.message });
        }
      }
    } finally {
      if (!dry) this.running.delete(s.id);
    }
    if (dry) return results;
    const failedStep = results.find((r) => r.error);
    // bookkeeping on the PERSISTED copy (the passed object may be stale)
    const all = this.load(ctx);
    const cur = all.find((x) => x.id === s.id);
    if (cur) {
      cur.lastFiredAt = new Date(this._now()).toISOString();
      cur.firedCount = (cur.firedCount || 0) + 1;
      cur.lastError = failedStep ? failedStep.error : null;
      cur.lastReason = reason;
      this.save(ctx, all);
    }
    ctx.publish('scenarios.fired', { id: s.id, name: s.name, reason, ok: !failedStep, results });
    ctx.audit?.append?.({
      userId: null,
      username: `plugin-${ctx.plugin}`,
      role: 'admin',
      tool: ctx.plugin,
      args: { action: 'fire', scenario: s.name, reason, ok: !failedStep },
      success: !failedStep,
      durationMs: 0,
    });
    return results;
  }

  /** debug/dry-run: what the trigger would do right now, which guards hold,
   *  what the actions would do — nothing is executed, nothing is recorded */
  async dryReport(ctx, s) {
    const now = new Date(this._now());
    let rows = [];
    let regError = null;
    try { rows = (await this.registry(ctx)).rows; } catch (e) { regError = e.message; }
    const trig = s.trigger || { type: 'manual' };
    const report = {
      dry: true,
      trigger: {
        type: trig.type,
        text: trig.type === 'condition'
          ? `${trig.device || '?'} · ${trig.attribute || '?'} ${trig.op || '?'} ${trig.value ?? ''}${Number(trig.forSeconds) > 0 ? ` (hold ${trig.forSeconds}s)` : ''}`
          : trig.type === 'schedule'
            ? (trig.kind === 'daily'
              ? `${trig.time || '?'}${Array.isArray(trig.weekdays) && trig.weekdays.length ? ` (${trig.weekdays.join(',')})` : ''}`
              : `every ${trig.minutes || '?'} min`)
            : 'manual',
      },
      guards: (s.conditions || []).map((c) => {
        const g = this.evalGuard(c, rows, now);
        return c.window
          ? { kind: 'window', start: c.window.start, end: c.window.end, ok: g.ok, actual: g.actual, error: g.error }
          : { kind: 'device', device: c.device, attribute: c.attribute, op: c.op, value: c.value, ok: g.ok, actual: g.actual, code: g.code, error: g.error };
      }),
    };
    if (trig.type === 'condition') {
      const ev = this.evalDeviceCond(trig, rows);
      const armedMs = this.armed.has(s.id) ? this._now() - this.armed.get(s.id) : 0;
      const cooldown = clamp(Number(s.cooldownSeconds) ?? 300, 0, MAX_COOLDOWN_S) * 1000;
      const leftS = s.lastFiredAt
        ? Math.max(0, Math.ceil((cooldown - (this._now() - Date.parse(s.lastFiredAt))) / 1000))
        : 0;
      Object.assign(report.trigger, {
        ok: ev.ok,
        actual: ev.actual ?? null,
        code: ev.code || null,
        error: ev.error || null,
        armedMs,
        cooldownLeftS: leftS,
        regError,
      });
    } else if (trig.type === 'schedule') {
      Object.assign(report.trigger, { lastFiredAt: s.lastFiredAt || null, lastFiredDay: s.lastFiredDay || null });
    }
    report.actions = await this.fire(ctx, s, 'debug dry-run', 0, { dry: true });
    report.ok = !report.actions.some((r) => r.error)
      && (report.trigger.ok !== false)
      && report.guards.every((g) => g.ok);
    return report;
  }

  /* ---------------- fuzzy scenario matching (voice) ---------------- */

  matchScenario(list, q) {
    const want = norm(q);
    if (!want) return null;
    const phraseOf = (s) => [s.name, ...(s.phrases || [])];
    for (const s of list) for (const p of phraseOf(s)) if (norm(p) === want) return s;
    for (const s of list) for (const p of phraseOf(s)) {
      const n = norm(p);
      if (n.startsWith(want) || want.startsWith(n)) return s;
    }
    let best = null;
    let bestScore = 0;
    const wantTokens = new Set(want.split(' '));
    for (const s of list) for (const p of phraseOf(s)) {
      const tokens = new Set(norm(p).split(' '));
      let score = 0;
      for (const t of wantTokens) if (tokens.has(t)) score += 1;
      if (score > bestScore) { bestScore = score; best = s; }
    }
    return best;
  }

  findByName(list, nameOrId) {
    return list.find((s) => s.id === nameOrId)
      || list.find((s) => norm(s.name) === norm(nameOrId))
      || this.matchScenario(list, nameOrId);
  }

  /* ---------------- validation ---------------- */

  validateScenario(body, ctx, { forCreate }) {
    const errors = [];
    const warnings = [];
    const name = String(body.name || '').trim().slice(0, 80);
    if (!name) errors.push(say(body.language, 'CREATE_BAD_NAME'));
    const existing = this.load(ctx);
    if (forCreate && name && existing.some((s) => norm(s.name) === norm(name))) {
      errors.push(say(body.language, 'CREATE_DUP', { name }));
    }
    const trig = body.trigger && typeof body.trigger === 'object' ? body.trigger : null;
    if (!trig || !['condition', 'schedule', 'manual'].includes(trig.type)) {
      errors.push(say(body.language, 'CREATE_BAD_TRIGGER'));
    } else if (trig.type === 'condition') {
      if (!trig.device || !trig.attribute || trig.op === undefined || !OPS.includes(trig.op)
          || trig.value === undefined) {
        errors.push(say(body.language, 'CREATE_BAD_CONDITION', { ops: OPS.join(' ') }));
      }
    } else if (trig.type === 'schedule') {
      if (trig.kind === 'daily') {
        if (!isTime(trig.time)) errors.push(say(body.language, 'CREATE_BAD_SCHEDULE_TIME'));
        if (trig.weekdays !== undefined && (!Array.isArray(trig.weekdays)
            || !trig.weekdays.length
            || !trig.weekdays.every((d) => Number.isInteger(Number(d)) && Number(d) >= 1 && Number(d) <= 7))) {
          errors.push(say(body.language, 'CREATE_BAD_WEEKDAYS'));
        }
      } else if (trig.kind === 'interval') {
        const m = Number(trig.minutes);
        if (!Number.isFinite(m) || m < 1 || m > 1440) errors.push(say(body.language, 'CREATE_BAD_INTERVAL'));
      } else {
        errors.push(say(body.language, 'CREATE_BAD_TRIGGER'));
      }
    }
    const actions = Array.isArray(body.actions) ? body.actions : [];
    if (!actions.length || actions.length > MAX_ACTIONS) {
      errors.push(say(body.language, 'CREATE_BAD_ACTIONS', { max: MAX_ACTIONS }));
    }
    actions.forEach((a, i) => {
      const ok = a && (
        (a.type === 'device' && a.device && a.command)
        || (a.type === 'wait' && a.seconds !== undefined)
        || (a.type === 'notify' && a.text)
        || (a.type === 'tool' && a.plugin)
        || (a.type === 'scenario' && a.name)
      );
      if (!ok) errors.push(say(body.language, 'CREATE_BAD_ACTION', { n: i + 1 }));
    });
    const conditions = Array.isArray(body.conditions) ? body.conditions : [];
    if (conditions.length > MAX_CONDITIONS) errors.push('too many conditions');
    conditions.forEach((c, i) => {
      if (c?.window) {
        if (!isTime(c.window.start) || !isTime(c.window.end)) {
          errors.push(say(body.language, 'CREATE_BAD_WINDOW'));
        }
      } else if (!c?.device || !c?.attribute || !OPS.includes(c.op) || c.value === undefined) {
        errors.push(`condition #${i + 1} is malformed`);
      }
    });
    return { name, errors, warnings, actions, conditions, trig, existing };
  }

  /** verifies device/attribute/scenario references; adds errors (closest
   *  names) or warnings (provider answered nothing) */
  async verifyRefs(body, ctx) {
    const out = { errors: [], warnings: [] };
    // scenario chains bind against the stored list (exact name/id) — the
    // scenario being edited itself is excluded (no self-run)
    const known = this.load(ctx).filter((x) => x.id !== body.id);
    for (const a of (body.actions || []).filter((x) => x?.type === 'scenario')) {
      const hit = known.find((x) => x.id === a.name || norm(x.name) === norm(a.name));
      if (!hit) {
        const close = known.map((x) => x.name).slice(0, 5).join(', ') || '—';
        out.errors.push(`no scenario "${a.name}" to run — existing: ${close}`);
      } else {
        a.name = hit.name;
      }
    }
    const needRows = [body.trigger, ...(body.conditions || [])].filter(
      (c) => c && typeof c === 'object' && c.device && !c.window,
    );
    const deviceActions = (body.actions || []).filter((a) => a?.type === 'device');
    if (!needRows.length && !deviceActions.length) return out;
    let reg;
    try {
      reg = await this.registry(ctx, { force: true });
    } catch {
      out.warnings.push('the device registry is unreachable — references were not verified');
      return out;
    }
    for (const cond of needRows) {
      const provider = cond.provider || 'tuya';
      // id first: a device RENAMED since the scenario was saved still has
      // its id — the old stored name must not block saving (the stored
      // name canonicalizes to the current one below)
      const row = (cond.deviceId && this.findRow(reg.rows, provider, cond.deviceId, true))
        || this.findRow(reg.rows, provider, cond.device, true);
      if (!row) {
        const close = reg.rows.filter((r) => r.provider === provider).slice(0, 5).map((r) => r.name);
        if (!close.length) {
          out.warnings.push(say(body.language, 'CREATE_PROVIDER_QUIET', { provider }));
        } else {
          out.errors.push(say(body.language, 'CREATE_DEVICE_MISS', { name: cond.device, provider, list: close.join(', ') }));
        }
        continue;
      }
      // canonicalize the stored reference: the registry's exact name + id,
      // so the runtime evaluation matches precisely
      cond.device = row.name;
      cond.deviceId = row.id;
      if (!this.readAttr(row, cond.attribute)) {
        out.errors.push(say(body.language, 'CREATE_ATTR_MISS', {
          device: row.name,
          attr: cond.attribute,
          codes: Object.keys(row.status).slice(0, 8).join(', ') || '(none)',
        }));
      }
    }
    for (const a of deviceActions) {
      const provider = a.provider || 'tuya';
      // id first — same rename tolerance as the conditions above
      const row = (a.deviceId && this.findRow(reg.rows, provider, a.deviceId, true))
        || this.findRow(reg.rows, provider, a.device, true);
      if (!row) {
        const close = reg.rows.filter((r) => r.provider === provider).slice(0, 5).map((r) => r.name);
        if (close.length) {
          out.errors.push(say(body.language, 'CREATE_DEVICE_MISS', { name: a.device, provider, list: close.join(', ') }));
        } else {
          out.warnings.push(say(body.language, 'CREATE_PROVIDER_QUIET', { provider }));
        }
        continue;
      }
      a.device = row.name;
      a.deviceId = row.id;
    }
    return out;
  }

  /* ---------------- the tool ---------------- */

  async execute(args, ctx) {
    const lang = (args?.language && PHRASES[args.language]) ? args.language : 'en';
    try {
      switch (args?.action) {
        case 'list': return await this.actList(ctx, lang);
        case 'devices': return await this.actDevices(ctx, lang);
        case 'create': return await this.actCreate(args, ctx, lang);
        case 'run': return await this.actRun(args, ctx, lang);
        case 'enable': return this.actToggle(args, ctx, lang, true);
        case 'disable': return this.actToggle(args, ctx, lang, false);
        case 'delete': return await this.actDelete(args, ctx, lang);
        default: return { success: false, error: `unknown action "${args?.action}"` };
      }
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  actList(ctx, lang) {
    const list = this.load(ctx);
    if (!list.length) return { success: true, message: say(lang, 'NO_SCENARIOS'), data: { scenarios: [] } };
    const names = list.map((s) => `${s.name}${s.enabled === false ? say(lang, 'DISABLED_MARK') : ''}`);
    return {
      success: true,
      message: `${say(lang, 'LIST_TITLE')}${names.join(', ')}.`,
      data: { scenarios: list },
    };
  }

  async actDevices(ctx, lang) {
    const reg = await this.registry(ctx, { force: true });
    if (!reg.rows.length) {
      return {
        success: false,
        error: say(lang, 'NO_DEVICES', { providers: this.settings(ctx).providers.join(', ') }),
      };
    }
    const names = reg.rows.map((r) => `${r.name}${r.online ? '' : say(lang, 'OFFLINE_MARK')}`);
    return {
      success: true,
      message: `${say(lang, 'DEVICES_TITLE')}${names.join(', ')}.`,
      data: { providers: reg.providers, devices: reg.rows },
    };
  }

  async actCreate(args, ctx, lang) {
    const v = this.validateScenario({ ...args, language: lang }, ctx, { forCreate: true });
    if (v.errors.length) return { success: false, error: v.errors[0] };
    const refs = await this.verifyRefs({ ...args, language: lang }, ctx);
    if (refs.errors.length) return { success: false, error: refs.errors[0] };
    const scenario = {
      id: `sc-${crypto.randomBytes(6).toString('hex')}`,
      name: v.name,
      phrases: (Array.isArray(args.phrases) ? args.phrases : []).map((p) => String(p).trim()).filter(Boolean).slice(0, 10),
      enabled: args.enabled !== false,
      trigger: v.trig,
      conditions: v.conditions,
      actions: v.actions.map((a) => this.cleanAction(a)),
      cooldownSeconds: cooldownOf(args.cooldownSeconds),
      createdAt: new Date(this._now()).toISOString(),
      lastFiredAt: null,
      lastFiredDay: null,
      firedCount: 0,
      lastError: null,
    };
    const list = this.load(ctx);
    list.push(scenario);
    this.save(ctx, list);
    const note = refs.warnings.length ? ` ${refs.warnings[0]}` : '';
    return {
      success: true,
      message: say(lang, 'SCENARIO_CREATED', {
        name: scenario.name,
        state: scenario.enabled ? say(lang, 'ENABLED') : say(lang, 'DISABLED'),
      }) + note,
      data: { scenario },
    };
  }

  cleanAction(a) {
    if (a.type === 'device') {
      return {
        type: 'device',
        provider: a.provider || 'tuya',
        device: String(a.device).slice(0, 80),
        ...(a.deviceId !== undefined ? { deviceId: a.deviceId } : {}),
        command: String(a.command).slice(0, 40),
        ...(a.value !== undefined ? { value: a.value } : {}),
        ...(a.outlet !== undefined ? { outlet: a.outlet } : {}),
      };
    }
    if (a.type === 'wait') return { type: 'wait', seconds: clamp(Number(a.seconds) || 0, 0, MAX_WAIT_S) };
    if (a.type === 'notify') return { type: 'notify', text: String(a.text).slice(0, 500) };
    if (a.type === 'scenario') return { type: 'scenario', name: String(a.name || '').slice(0, 80) };
    return { type: 'tool', plugin: String(a.plugin).slice(0, 40), args: (a.args && typeof a.args === 'object') ? a.args : {} };
  }

  async actRun(args, ctx, lang) {
    const q = String(args.query || args.name || '').trim();
    const list = this.load(ctx);
    const s = this.findByName(list, q);
    if (!s) {
      const names = list.map((x) => x.name).slice(0, 8).join(', ') || '—';
      return { success: false, error: say(lang, 'NO_MATCH', { q, list: names }) };
    }
    // AI permission gate (docs/architecture.md "AI permissions & consent"):
    // an AI-triggered run of a concrete scenario asks the user (allow /
    // ask each time / deny, per user + scenario). Scenario AUTO-fires
    // (event, condition, schedule, chained step) bypass this — user-
    // authored logic is the user's own will, not the AI's; the core marks
    // plugin pseudouser calls with ctx.aiCall = false for exactly this.
    if (ctx.confirm && ctx.aiCall !== false) await ctx.confirm({ kind: 'scenario', key: s.id, name: s.name });
    // the cascade runs in the background — the voice answer is instant and
    // waits-with-steps never hold a tool call past its timeout
    this.spawn(ctx, s, 'voice/dashboard run');
    return { success: true, message: say(lang, 'SCENARIO_RUNNING', { name: s.name }), data: { id: s.id, name: s.name } };
  }

  actToggle(args, ctx, lang, on) {
    const q = String(args.name || '').trim();
    const list = this.load(ctx);
    const s = this.findByName(list, q);
    if (!s) {
      const names = list.map((x) => x.name).slice(0, 8).join(', ') || '—';
      return { success: false, error: say(lang, 'NO_MATCH', { q, list: names }) };
    }
    s.enabled = on;
    if (!on) this.armed.delete(s.id);
    this.save(ctx, list);
    return {
      success: true,
      message: say(lang, on ? 'SCENARIO_ENABLED' : 'SCENARIO_DISABLED', { name: s.name }),
      data: { id: s.id, name: s.name, enabled: on },
    };
  }

  async actDelete(args, ctx, lang) {
    const q = String(args.name || '').trim();
    const list = this.load(ctx);
    const s = this.findByName(list, q);
    if (!s) {
      const names = list.map((x) => x.name).slice(0, 8).join(', ') || '—';
      return { success: false, error: say(lang, 'NO_MATCH', { q, list: names }) };
    }
    this.save(ctx, list.filter((x) => x.id !== s.id));
    this.armed.delete(s.id);
    return { success: true, message: say(lang, 'SCENARIO_DELETED', { name: s.name }), data: { id: s.id } };
  }

  /* ---------------- HTTP routes (the dashboard page backend) ---------------- */

  routes(ctx) {
    const wrap = (fn) => async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
      }
    };
    return [
      { method: 'GET', path: '/scenarios', role: 'user', handler: wrap(async (req, res) => {
        res.json({ scenarios: this.load(ctx) });
      }) },
      { method: 'POST', path: '/scenarios', role: 'admin', handler: wrap(async (req, res) => {
        const b = req.body || {};
        const lang = PHRASES[b.language] ? b.language : 'en';
        const v = this.validateScenario({ ...b, language: lang }, ctx, { forCreate: !b.id });
        if (v.errors.length) { res.status(400).json({ error: v.errors[0] }); return; }
        const refs = await this.verifyRefs({ ...b, language: lang }, ctx);
        if (refs.errors.length) { res.status(400).json({ error: refs.errors[0] }); return; }
        const list = this.load(ctx);
        let scenario;
        if (b.id) {
          scenario = list.find((s) => s.id === b.id);
          if (!scenario) { res.status(404).json({ error: `no scenario with id "${b.id}"` }); return; }
          Object.assign(scenario, {
            name: v.name,
            phrases: (Array.isArray(b.phrases) ? b.phrases : []).map((p) => String(p).trim()).filter(Boolean).slice(0, 10),
            enabled: b.enabled !== false,
            trigger: v.trig,
            conditions: v.conditions,
            actions: v.actions.map((a) => this.cleanAction(a)),
            cooldownSeconds: cooldownOf(b.cooldownSeconds),
          });
          this.armed.delete(scenario.id);
        } else {
          scenario = {
            id: `sc-${crypto.randomBytes(6).toString('hex')}`,
            name: v.name,
            phrases: (Array.isArray(b.phrases) ? b.phrases : []).map((p) => String(p).trim()).filter(Boolean).slice(0, 10),
            enabled: b.enabled !== false,
            trigger: v.trig,
            conditions: v.conditions,
            actions: v.actions.map((a) => this.cleanAction(a)),
            cooldownSeconds: cooldownOf(b.cooldownSeconds),
            createdAt: new Date(this._now()).toISOString(),
            lastFiredAt: null,
            lastFiredDay: null,
            firedCount: 0,
            lastError: null,
          };
          list.push(scenario);
        }
        this.save(ctx, list);
        res.json({ scenario, warnings: refs.warnings });
      }) },
      { method: 'DELETE', path: '/scenarios', role: 'admin', handler: wrap(async (req, res) => {
        const id = String(req.query.id || '').trim();
        const list = this.load(ctx);
        if (!list.some((s) => s.id === id)) { res.status(404).json({ error: `no scenario with id "${id}"` }); return; }
        this.save(ctx, list.filter((s) => s.id !== id));
        this.armed.delete(id);
        res.json({ ok: true });
      }) },
      { method: 'POST', path: '/run', role: 'user', handler: wrap(async (req, res) => {
        const id = String((req.body || {}).id || '').trim();
        const s = this.load(ctx).find((x) => x.id === id);
        if (!s) { res.status(404).json({ error: `no scenario with id "${id}"` }); return; }
        this.spawn(ctx, s, 'voice/dashboard run');
        res.json({ ok: true });
      }) },
      { method: 'POST', path: '/dryrun', role: 'user', handler: wrap(async (req, res) => {
        const b = req.body || {};
        const dry = b.dry !== false; // checkbox default: dry
        let s;
        if (b.id) {
          s = this.load(ctx).find((x) => x.id === b.id);
          if (!s) { res.status(404).json({ error: `no scenario with id "${b.id}"` }); return; }
        } else if (b.scenario && typeof b.scenario === 'object') {
          // debug the unsaved editor state — pseudo id keeps bookkeeping off
          s = { ...b.scenario, id: b.scenario.id || `debug-${crypto.randomBytes(6).toString('hex')}` };
        } else {
          res.status(400).json({ error: 'body needs "id" or a "scenario" object' });
          return;
        }
        if (dry) {
          res.json({ ok: true, report: await this.dryReport(ctx, s) });
          return;
        }
        // genuine run-through — the cascade spawns in the background; the
        // trigger/guard part of the report still describes the present
        const snapshot = await this.dryReport(ctx, s);
        delete snapshot.dry;
        this.spawn(ctx, s, 'debug live run');
        res.json({ ok: true, report: { ...snapshot, dry: false, live: true } });
      }) },
      { method: 'POST', path: '/toggle', role: 'admin', handler: wrap(async (req, res) => {
        const { id, enabled } = req.body || {};
        const list = this.load(ctx);
        const s = list.find((x) => x.id === id);
        if (!s) { res.status(404).json({ error: `no scenario with id "${id}"` }); return; }
        s.enabled = Boolean(enabled);
        if (!s.enabled) this.armed.delete(s.id);
        this.save(ctx, list);
        res.json({ ok: true });
      }) },
      { method: 'GET', path: '/registry', role: 'user', handler: wrap(async (req, res) => {
        const reg = await this.registry(ctx, { force: req.query.refresh === '1' });
        res.json({ providers: reg.providers, devices: reg.rows });
      }) },
      { method: 'GET', path: '/settings', role: 'user', handler: wrap(async (req, res) => {
        res.json(this.settings(ctx));
      }) },
      { method: 'PUT', path: '/settings', role: 'admin', handler: wrap(async (req, res) => {
        res.json(this.saveSettings(ctx, req.body || {}));
      }) },
    ];
  }

}

module.exports = new ScenariosPlugin();

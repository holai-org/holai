const { db } = require('./db');

/**
 * Event priorities — a thin layer around the event bus.
 *
 * Three tiers (docs/architecture.md "Event flow"):
 *   normal   — default; the event behaves exactly as before
 *   moderate — important, the phone shows a notification (person on camera)
 *   alarm    — danger, immediate reaction: the phone plays alarm audio even
 *              in the background, the speaker speaks the message out loud
 *
 * Which events mean what is a HUMAN judgement — an event can only happen in
 * the future, so rules are defined manually by the admin (dashboard →
 * Events): each rule matches event type/source and a text fragment and
 * assigns a priority. The first matching rule wins; no rule = normal.
 *
 * Moderate/alarm events are also written to the audit log (tool "events")
 * so dangerous moments stay searchable afterwards.
 */

db.exec(`CREATE TABLE IF NOT EXISTS store (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
const selectStmt = db.prepare('SELECT value FROM store WHERE key = ?');
const upsertStmt = db.prepare('INSERT INTO store (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

const PRIORITIES = ['moderate', 'alarm'];
const STORE_KEY = 'eventPriorities';
const RECENT_MAX = 200;

class EventPriorities {
  constructor({ audit } = {}) {
    this.audit = audit;
    this.recent = []; // ring of the last events for the rules editor picker
    this._lastId = 0;
  }

  rules() {
    const row = selectStmt.get(STORE_KEY);
    if (!row) return [];
    try {
      const list = JSON.parse(row.value);
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  saveRules(rules) {
    upsertStmt.run(STORE_KEY, JSON.stringify(rules));
  }

  /** one rule: {id, priority, enabled?, type?, source?, text?} */
  static ruleMatches(rule, event) {
    if (!rule || rule.enabled === false) return false;
    if (rule.type && String(rule.type) !== String(event.type ?? '')) return false;
    // tool.call events carry the plugin as `plugin` — it is their source
    if (rule.source && String(rule.source) !== String(event.source ?? event.plugin ?? '')) return false;
    if (rule.text) {
      const hay = EventPriorities.textOf(event).toLowerCase();
      if (!hay.includes(String(rule.text).toLowerCase())) return false;
    }
    return rule.type || rule.source || rule.text; // an empty rule matches nothing
  }

  /** the human-readable line of an event — what rules' text matches against */
  static textOf(event) {
    return [event.message, event.text, event.name, event.reason, event.body]
      .filter((v) => typeof v === 'string')
      .join(' · ');
  }

  /** priority of an event: first matching enabled rule ('normal' otherwise) */
  priorityOf(event) {
    for (const rule of this.rules()) {
      if (PRIORITIES.includes(rule.priority) && EventPriorities.ruleMatches(rule, event)) {
        return rule.priority;
      }
    }
    return 'normal';
  }

  /** wraps publish: tags the payload with a priority, keeps the recent
   *  ring, and audits moderate/alarm events. A `speak` payload (orbit
   *  alarms/timers) is worth at least 'moderate' — without a matching rule
   *  it would stay 'normal' and never reach the thin clients' alarm feed.
   *  A plugin can declare its own floor with `payload.priority` (e.g. camera
   *  detections) — matching rules can only RAISE it, never lower. */
  wrapPublish(basePublish) {
    return (type, payload = {}) => {
      let event;
      try {
        const declared = PRIORITIES.includes(payload?.priority) ? payload.priority : null;
        let priority = this.priorityOf({ type, ...payload });
        if (priority === 'normal' && declared) priority = declared;
        if (priority === 'normal' && payload?.speak) priority = 'moderate';
        event = basePublish(type, priority === 'normal' ? payload : { ...payload, priority });
      } catch {
        event = basePublish(type, payload); // never break the event flow
      }
      this.remember(event);
      return event;
    };
  }

  remember(event) {
    const priority = typeof event.priority === 'string' ? event.priority : 'normal';
    const id = ++this._lastId;
    // the payload minus the ring's own fields — the rules editor shows it so
    // e.g. "tool.call" reveals which tool ran and by whom
    const rest = { ...event };
    delete rest.type;
    delete rest.ts;
    delete rest.priority;
    let params;
    try {
      const json = JSON.stringify(rest);
      if (json && json !== '{}') params = json.slice(0, 800);
    } catch { /* never let a payload break the ring */ }
    this.recent.unshift({
      id, ts: event.ts, type: event.type, priority,
      // speak-targeted notifications (orbit alarms/timers) carry their
      // targeting through to the thin-client alarm feed
      ...(event.speak ? { speak: true } : {}),
      ...(event.speaker ? { speaker: event.speaker } : {}),
      source: event.source ?? event.plugin ?? undefined,
      text: EventPriorities.textOf(event).slice(0, 300),
      params,
    });
    if (this.recent.length > RECENT_MAX) this.recent.length = RECENT_MAX;
    if (priority === 'normal') return;
    this.audit?.append?.({
      userId: null,
      username: 'system',
      role: 'admin',
      tool: 'events',
      args: {
        priority,
        type: event.type,
        source: event.source,
        message: EventPriorities.textOf(event).slice(0, 300),
      },
      success: true,
      durationMs: 0,
    });
  }

  /** alarm/moderate events newer than the `since` ISO timestamp (string
   *  compare on ISO dates is order-safe) — the speaker and other thin
   *  clients poll this instead of keeping a websocket open.
   *  `deep: true` (the phone's catch-up after being offline) also reads the
   *  PERSISTENT audit (tool "events") — the recent ring churns within
   *  minutes on a busy home, while a phone can be away for days; capped at
   *  7 days back so a fresh install does not replay a month of detections. */
  alarmsSince(since = '', { deep = false } = {}) {
    const ring = this.recent
      .filter((r) => r.priority !== 'normal' && r.text && String(r.ts) > String(since || ''));
    let audited = [];
    if (deep) {
      try {
        const floor = new Date(Date.now() - 7 * 86400000).toISOString();
        const from = String(since || '') > floor ? String(since) : floor;
        audited = (this.audit?.query?.({ tool: 'events', from, limit: 1000 }) || [])
          .map((r) => {
            const a = r.args || {};
            return {
              ts: r.ts,
              type: a.type,
              priority: a.priority,
              text: String(a.message || ''),
            };
          })
          .filter((r) => r.priority && r.priority !== 'normal' && r.text);
      } catch { /* audit hiccup — the ring alone still answers */ }
    }
    const key = (r) => `${r.ts}|${r.type}|${r.text}`;
    const seen = new Set(ring.map(key));
    return [...ring, ...audited.filter((r) => !seen.has(key(r)))]
      .sort((a, b) => (a.ts < b.ts ? -1 : 1));
  }
}

module.exports = { EventPriorities, PRIORITIES };

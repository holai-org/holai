'use strict';

const fs = require('fs');

/**
 * Media library plugin — Music Assistant integration.
 *
 * Speaks Music Assistant's NATIVE JSON API (the same surface the Home
 * Assistant integration drives from Python):
 *
 *   POST http://<ma-host>:8095/api
 *   Authorization: Bearer <long-lived token>
 *   { "message_id": "1", "command": "players/cmd/volume_set", "args": {...} }
 *
 * The household plays music by voice ("play some jazz in the kitchen"):
 * the agent tool searches the MA library and starts the best match on the
 * default (or named) player. The dashboard shows players with transport
 * controls, now playing, library search, recently played and a shortcut
 * to MA's own web dashboard (library management lives there).
 *
 * No files on disk — the only state is the config row in the central db
 * (plugin-media_library-config via ctx.sqlStore).
 */

const IN_CONTAINER = (() => {
  try { return fs.existsSync('/.dockerenv'); } catch { return false; }
})();
const MA_URL_DEFAULT = IN_CONTAINER
  ? 'http://host.docker.internal:8095'
  : 'http://127.0.0.1:8095';

const HTTP_TIMEOUT_MS = 10000;
const SEARCH_LIMIT = 12;
// the media types the one-input search covers, in result-priority order
const SEARCH_TYPES = ['track', 'playlist', 'artist', 'album', 'radio'];
const VOLUME_STEP = 10;

/** URL normalizer: accept "192.168.1.50:8095", "ma:8095", full urls. */
function normalizeUrl(v) {
  const s = String(v || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return `http://${s}`;
}

class MediaLibraryPlugin {
  constructor() {
    this.store = null;
    this.msgId = 0;
  }

  // ---- config ---------------------------------------------------------------

  _init(ctx) {
    if (!this.store) this.store = ctx.sqlStore('config');
  }

  cfg(ctx) {
    this._init(ctx);
    const saved = this.store.get('config', {}) || {};
    return {
      url: normalizeUrl(saved.url) || MA_URL_DEFAULT,
      token: saved.token || process.env.MA_TOKEN || '',
      defaultPlayer: saved.defaultPlayer || '',
    };
  }

  saveCfg(ctx, patch) {
    this._init(ctx);
    const next = { ...this.cfg(ctx), ...patch };
    this.store.set('config', next);
    return next;
  }

  publicCfg(ctx) {
    const c = this.cfg(ctx);
    return { url: c.url, defaultPlayer: c.defaultPlayer, tokenSet: !!c.token };
  }

  // ---- MA client ------------------------------------------------------------

  /** One JSON API call; throws with an actionable message on failure. */
  async maCall(ctx, command, args = {}) {
    const { url, token } = this.cfg(ctx);
    if (!url) throw new Error('Music Assistant URL is not configured');
    const res = await fetch(`${url}/api`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ message_id: String(++this.msgId), command, args }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    const text = await res.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
    if (!res.ok) {
      const msg = data && (data.error || data.details || data.message);
      const fallback = !msg && text.trim() ? `: ${text.trim().slice(0, 120)}` : '';
      throw new Error(`Music Assistant API ${res.status}${msg ? `: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}` : fallback}`);
    }
    return data;
  }

  /** Error message for the user when MA does not answer. */
  connFail(err) {
    const reason = err && err.cause && err.cause.code ? err.cause.code : (err.message || 'unknown error');
    if (/setup required/i.test(reason)) {
      return 'Music Assistant needs its one-time setup: open the MA dashboard ("Open Music Assistant" button) and finish the setup wizard, then create a long-lived token on the settings screen.';
    }
    return `Music Assistant is not reachable (${reason}). Check that the MA server runs and that the URL on the settings screen is right.`;
  }

  // ---- domain helpers ---------------------------------------------------------

  /** All players, defensively mapped (MA model drift should not kill the UI). */
  async players(ctx) {
    const raw = await this.maCall(ctx, 'players/all');
    const list = Array.isArray(raw) ? raw : (raw.players || raw.items || []);
    return list.map((p) => ({
      id: p.player_id || p.id,
      name: p.display_name || p.name || p.player_id || p.id,
      state: p.state || 'unknown',
      volume: typeof p.volume_level === 'number' ? p.volume_level : null,
      muted: !!p.volume_muted,
      grouped: !!(p.group_child_players && p.group_child_players.length),
      available: p.available !== false,
      queueId: p.queue_id || p.active_queue?.queue_id || p.player_id || p.id,
    }));
  }

  /** Resolve "playerId may be an id OR a name" against the live list. */
  async resolvePlayer(ctx, playerId) {
    const list = await this.players(ctx);
    if (!list.length) throw new Error('no Music Assistant players found — add a player in the MA dashboard first');
    if (!playerId) {
      // a voice command from a named speaker ("play some jazz" said in the
      // kitchen) plays on THAT speaker's player, not on a random default
      const voiceSpeaker = String(ctx.user?.voiceSpeaker || '').trim().toLowerCase();
      if (voiceSpeaker) {
        const hit = list.find((p) => p.name.toLowerCase().includes(voiceSpeaker))
          || list.find((p) => voiceSpeaker.includes(p.name.toLowerCase()));
        if (hit) return hit;
      }
      const def = this.cfg(ctx).defaultPlayer;
      const picked = (def && list.find((p) => p.id === def)) || list.find((p) => p.available);
      if (!picked) throw new Error('none of the Music Assistant players is available');
      return picked;
    }
    const key = String(playerId).toLowerCase();
    const hit = list.find((p) => p.id.toLowerCase() === key)
      || list.find((p) => p.name.toLowerCase() === key)
      || list.find((p) => p.name.toLowerCase().includes(key));
    if (!hit) throw new Error(`no player matches "${playerId}" — known players: ${list.map((p) => p.name).join(', ')}`);
    return hit;
  }

  /** Library search across the main media types (priority: tracks first). */
  async search(ctx, query, limit = SEARCH_LIMIT) {
    const out = await this.maCall(ctx, 'music/search', {
      search_query: String(query || '').trim(),
      media_types: SEARCH_TYPES,
      limit,
    });
    return out;
  }

  /** Flatten search results to a prioritized, UI-ready list. */
  resultsList(searchOut, limit = SEARCH_LIMIT) {
    const res = searchOut || {};
    const groups = [
      ['track', res.tracks], ['radio', res.radio], ['playlist', res.playlists],
      ['artist', res.artists], ['album', res.albums],
    ];
    const flat = [];
    for (const [type, arr] of groups) {
      for (const it of arr || []) {
        flat.push({
          type,
          uri: it.uri,
          name: it.name,
          artist: it.artists ? it.artists.map((a) => a.name).join(', ') : (it.artist || ''),
          image: it.image || null,
        });
      }
    }
    return flat.slice(0, limit);
  }

  /** Now playing per player from the queue snapshots. */
  async queues(ctx) {
    const raw = await this.maCall(ctx, 'player_queues/all');
    const list = Array.isArray(raw) ? raw : (raw.queues || raw.items || []);
    const byId = {};
    for (const q of list) {
      const cur = q.current_item || (q.items && q.items[q.index]) || null;
      byId[q.queue_id || q.player_id] = {
        state: q.state,
        elapsed: q.elapsed_time,
        title: cur ? (cur.name || cur.title) : null,
        artist: cur && cur.artists ? cur.artists.map((a) => a.name).join(', ') : (cur && cur.artist) || null,
        image: cur ? (cur.image || null) : null,
      };
    }
    return byId;
  }

  // ---- tool (agent) ------------------------------------------------------------

  async execute(args, ctx) {
    this._init(ctx);
    const action = args.action;
    try {
      switch (action) {
        case 'play': {
          const query = String(args.query || '').trim();
          if (!query) throw new Error("action='play' needs a query, e.g. query='some jazz'");
          const hits = this.resultsList(await this.search(ctx, query), 5);
          if (!hits.length) return { success: false, message: `nothing in the library matches "${query}"` };
          const player = await this.resolvePlayer(ctx, args.playerId);
          await this.maCall(ctx, 'player_queues/play_media', {
            queue_id: player.queueId,
            media: hits[0].uri,
            ...(args.enqueue ? { enqueue: 'play' } : {}),
          });
          const label = hits[0].artist ? `${hits[0].name} — ${hits[0].artist}` : hits[0].name;
          return {
            success: true,
            message: `playing ${label} (${hits[0].type}) on ${player.name}` + (args.enqueue ? ' (added to the queue)' : ''),
            data: { picked: hits[0], player: player.name, alternatives: hits.slice(1, 4).map((h) => `${h.name} (${h.type})`) },
          };
        }
        case 'pause':
        case 'resume':
        case 'play_pause':
        case 'stop':
        case 'next':
        case 'previous': {
          const player = await this.resolvePlayer(ctx, args.playerId);
          const cmd = action === 'resume' ? 'play' : action;
          await this.maCall(ctx, `players/cmd/${cmd}`, { player_id: player.id });
          return { success: true, message: `${cmd} on ${player.name}` };
        }
        case 'volume': {
          const player = await this.resolvePlayer(ctx, args.playerId);
          if (typeof args.level === 'number') {
            const level = Math.min(100, Math.max(0, Math.round(args.level)));
            await this.maCall(ctx, 'players/cmd/volume_set', { player_id: player.id, volume_level: level });
            return { success: true, message: `volume of ${player.name} set to ${level}%` };
          }
          const cmd = args.direction === 'down' ? 'volume_down' : 'volume_up';
          await this.maCall(ctx, `players/cmd/${cmd}`, { player_id: player.id, volume_step: VOLUME_STEP });
          return { success: true, message: `volume of ${player.name} ${args.direction === 'down' ? 'lowered' : 'raised'}` };
        }
        case 'players': {
          const list = await this.players(ctx);
          if (!list.length) return { success: true, message: 'no players are registered in Music Assistant yet' };
          return {
            success: true,
            message: `players: ${list.map((p) => `${p.name} (${p.state}${typeof p.volume === 'number' ? `, ${p.volume}%` : ''})`).join('; ')}`,
            data: { players: list },
          };
        }
        case 'now': {
          const [list, qs] = await Promise.all([this.players(ctx), this.queues(ctx)]);
          const withNow = list.map((p) => ({ ...p, now: qs[p.queueId] || null }));
          const playing = withNow.filter((p) => p.now && p.now.title);
          if (!playing.length) return { success: true, message: 'nothing is playing right now' };
          return {
            success: true,
            message: playing.map((p) => `${p.now.title}${p.now.artist ? ` — ${p.now.artist}` : ''} on ${p.name}`).join('; '),
            data: { players: withNow },
          };
        }
        case 'search': {
          const query = String(args.query || '').trim();
          if (!query) throw new Error("action='search' needs a query");
          const hits = this.resultsList(await this.search(ctx, query, args.limit || SEARCH_LIMIT), args.limit || SEARCH_LIMIT);
          if (!hits.length) return { success: true, message: `nothing in the library matches "${query}"` };
          return {
            success: true,
            message: `matches: ${hits.map((h, i) => `${i + 1}. ${h.name}${h.artist ? ` — ${h.artist}` : ''} (${h.type})`).join(', ')}`,
            data: { results: hits },
          };
        }
        case 'recent': {
          const out = await this.maCall(ctx, 'music/recently_played_items', { limit: args.limit || 10 });
          const items = (out.items || out || []).map((it) => ({ uri: it.uri, name: it.name, artist: it.artists ? it.artists.map((a) => a.name).join(', ') : (it.artist || ''), type: it.media_type }));
          if (!items.length) return { success: true, message: 'the recently played list is empty' };
          return { success: true, message: `recently played: ${items.map((i) => `${i.name}${i.artist ? ` — ${i.artist}` : ''}`).join(', ')}`, data: { items } };
        }
        case 'status': {
          const cfg = this.cfg(ctx);
          try {
            const list = await this.players(ctx);
            return {
              success: true,
              message: `Music Assistant at ${cfg.url} is reachable, ${list.length} player(s)${cfg.defaultPlayer ? `, default: ${(list.find((p) => p.id === cfg.defaultPlayer) || {}).name || cfg.defaultPlayer}` : ' , no default player chosen'}`,
              data: { ...this.publicCfg(ctx), players: list.length },
            };
          } catch (err) {
            return { success: false, message: this.connFail(err) };
          }
        }
        default:
          return { success: false, message: `unknown action "${action}"` };
      }
    } catch (err) {
      const off = /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|abort/i.test(`${err.message} ${err.cause?.code || ''}`);
      return { success: false, message: off ? this.connFail(err) : `music: ${err.message}` };
    }
  }

  // ---- admin HTTP -----------------------------------------------------------------

  routes(ctx) {
    this._init(ctx);
    return [
      {
        method: 'GET', path: '/status', role: 'user',
        handler: async (req, res) => {
          const out = { ...this.publicCfg(ctx), reachable: false, players: [], error: null };
          try {
            const [players, qs] = await Promise.all([this.players(ctx), this.queues(ctx)]);
            out.reachable = true;
            out.players = players.map((p) => ({ ...p, now: qs[p.queueId] || null }));
          } catch (err) {
            out.error = this.connFail(err);
          }
          res.json(out);
        },
      },
      {
        method: 'GET', path: '/search', role: 'user',
        handler: async (req, res) => {
          try {
            const q = String(req.query.q || '').trim();
            if (!q) return res.json({ results: [] });
            const hits = this.resultsList(await this.search(ctx, q, Number(req.query.limit) || SEARCH_LIMIT));
            res.json({ results: hits });
          } catch (err) {
            res.status(502).json({ error: this.connFail(err) });
          }
        },
      },
      {
        method: 'GET', path: '/recent', role: 'user',
        handler: async (req, res) => {
          try {
            const out = await this.maCall(ctx, 'music/recently_played_items', { limit: 8 });
            const items = (out.items || out || []).map((it) => ({
              uri: it.uri, name: it.name, type: it.media_type,
              artist: it.artists ? it.artists.map((a) => a.name).join(', ') : (it.artist || ''),
              image: it.image || null,
            }));
            res.json({ items });
          } catch (err) {
            res.status(502).json({ error: this.connFail(err) });
          }
        },
      },
      {
        method: 'POST', path: '/player/:id/cmd', role: 'user',
        handler: async (req, res) => {
          try {
            const player = await this.resolvePlayer(ctx, req.params.id);
            const { cmd, level } = req.body || {};
            const map = { play: 'play', pause: 'pause', play_pause: 'play_pause', stop: 'stop', next: 'next', previous: 'previous' };
            if (cmd === 'volume') {
              if (typeof level !== 'number') return res.status(400).json({ error: 'level (0-100) required' });
              await this.maCall(ctx, 'players/cmd/volume_set', { player_id: player.id, volume_level: Math.min(100, Math.max(0, Math.round(level))) });
              return res.json({ ok: true });
            }
            if (!map[cmd]) return res.status(400).json({ error: 'bad cmd' });
            await this.maCall(ctx, `players/cmd/${map[cmd]}`, { player_id: player.id });
            res.json({ ok: true });
          } catch (err) {
            res.status(502).json({ error: err.message });
          }
        },
      },
      {
        method: 'POST', path: '/play', role: 'user',
        handler: async (req, res) => {
          try {
            const { uri, query, playerId, enqueue } = req.body || {};
            const player = await this.resolvePlayer(ctx, playerId);
            let media = uri;
            if (!media) {
              const q = String(query || '').trim();
              if (!q) return res.status(400).json({ error: 'uri or query required' });
              const hits = this.resultsList(await this.search(ctx, q), 1);
              if (!hits.length) return res.status(404).json({ error: `nothing matches "${q}"` });
              media = hits[0].uri;
            }
            await this.maCall(ctx, 'player_queues/play_media', { queue_id: player.queueId, media, ...(enqueue ? { enqueue: 'play' } : {}) });
            res.json({ ok: true, player: player.name });
          } catch (err) {
            res.status(502).json({ error: err.message });
          }
        },
      },
      {
        // artwork proxy: <img> tags cannot send the Authorization header —
        // the plugin fetches the image with the stored token
        method: 'GET', path: '/artwork', role: 'user',
        handler: async (req, res) => {
          try {
            const raw = String(req.query.u || '');
            if (!raw) return res.status(400).json({ error: 'u required' });
            const { url, token } = this.cfg(ctx);
            const u = /^https?:\/\//i.test(raw) ? raw : `${url}${raw.startsWith('/') ? '' : '/'}${raw}`;
            const img = await fetch(u, {
              headers: token ? { authorization: `Bearer ${token}` } : {},
              signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
            });
            if (!img.ok) return res.status(404).json({ error: `image ${img.status}` });
            res.setHeader('content-type', img.headers.get('content-type') || 'image/jpeg');
            res.setHeader('cache-control', 'private, max-age=300');
            res.send(Buffer.from(await img.arrayBuffer()));
          } catch {
            res.status(502).json({ error: 'artwork fetch failed' });
          }
        },
      },
      {
        method: 'GET', path: '/settings', role: 'user',
        handler: async (req, res) => {
          const out = this.publicCfg(ctx);
          try {
            const list = await this.players(ctx);
            out.players = list.map((p) => ({ id: p.id, name: p.name }));
          } catch { out.players = []; }
          res.json(out);
        },
      },
      {
        method: 'PUT', path: '/settings', role: 'admin',
        handler: (req, res) => {
          const b = req.body || {};
          const patch = {};
          if (typeof b.url === 'string') patch.url = normalizeUrl(b.url);
          if (typeof b.token === 'string') { if (b.token.trim()) patch.token = b.token.trim(); } // blank keeps the stored token
          if (typeof b.defaultPlayer === 'string') patch.defaultPlayer = b.defaultPlayer;
          this.saveCfg(ctx, patch);
          res.json({ ok: true, settings: this.publicCfg(ctx) });
        },
      },
      {
        method: 'POST', path: '/test', role: 'admin',
        handler: async (req, res) => {
          try {
            const started = Date.now();
            const list = await this.players(ctx);
            res.json({ ok: true, ms: Date.now() - started, players: list.length });
          } catch (err) {
            res.json({ ok: false, error: err.message.slice(0, 300) });
          }
        },
      },
    ];
  }
}

module.exports = new MediaLibraryPlugin();

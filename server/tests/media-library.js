/** Offline functional test for the media_library plugin (Music Assistant).
 *  Instantiates the plugin directly with a fake ctx (memory store) and an
 *  in-process mock of MA's JSON API — no real Music Assistant, no core. */
const http = require('http');
const path = require('path');

let failures = 0;
const check = (n, c, x) => (c ? console.log(`ok   ${n}`) : (failures++, console.log(`FAIL ${n}${x !== undefined ? ' — ' + JSON.stringify(x).slice(0, 300) : ''}`)));

// ---- in-process mock of the Music Assistant API ---------------------------

const lib = {
  'library://track/1': { uri: 'library://track/1', name: 'Coffee & Jazz', artists: [{ name: 'The Brew' }], image: '/images/coffee.jpg' },
  'library://track/2': { uri: 'library://track/2', name: 'Nightfall', artists: [{ name: 'Lo Fi Cat' }], image: '/images/night.jpg' },
  'library://track/9': { uri: 'library://track/9', name: 'Bohemian Rhapsody', artists: [{ name: 'Queen' }], image: '/images/queen.jpg' },
  'library://album/3': { uri: 'library://album/3', name: 'Jazz Cafe', artists: [{ name: 'Various' }], image: '/images/jazzcafe.jpg' },
  'library://artist/4': { uri: 'library://artist/4', name: 'Queen', image: '/images/queen.jpg' },
  'library://playlist/5': { uri: 'library://playlist/5', name: 'Jazz Classics', image: '/images/jazz.jpg' },
  'library://radio/6': { uri: 'library://radio/6', name: 'Smooth Jazz Radio', image: '/images/radio.jpg' },
};
const state = {
  players: {
    'kitchen-1': { player_id: 'kitchen-1', display_name: 'Kitchen', state: 'playing', volume_level: 35, volume_muted: false, available: true, queue_id: 'kitchen-1' },
    'living-1': { player_id: 'living-1', display_name: 'Living Room', state: 'paused', volume_level: 60, volume_muted: false, available: true, queue_id: 'living-1' },
  },
  queues: {
    'kitchen-1': { queue_id: 'kitchen-1', state: 'playing', elapsed_time: 42, current_item: lib['library://track/1'] },
    'living-1': { queue_id: 'living-1', state: 'paused', elapsed_time: 0, current_item: lib['library://track/2'] },
  },
  recent: [],
  commands: [],
};

const mock = http.createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.url.startsWith('/images/')) {
    if (!req.headers.authorization?.startsWith('Bearer ')) return send(401, { error: 'no token' });
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#243"/></svg>');
  }
  if (req.method !== 'POST' || req.url !== '/api') return send(404, { error: 'not found' });
  if (!req.headers.authorization?.startsWith('Bearer matoken')) return send(401, { error: 'invalid token' });
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const { command, args = {} } = JSON.parse(body);
    state.commands.push(command);
    const player = () => state.players[args.player_id];
    switch (command) {
      case 'players/all': return send(200, Object.values(state.players));
      case 'player_queues/all': return send(200, Object.values(state.queues));
      case 'players/cmd/play_pause': player().state = player().state === 'playing' ? 'paused' : 'playing'; state.queues[args.player_id].state = player().state; return send(200, {});
      case 'players/cmd/pause': case 'players/cmd/stop': player().state = 'paused'; state.queues[args.player_id].state = 'paused'; return send(200, {});
      case 'players/cmd/play': case 'players/cmd/resume': player().state = 'playing'; state.queues[args.player_id].state = 'playing'; return send(200, {});
      case 'players/cmd/next': case 'players/cmd/previous': state.queues[args.player_id].current_item = lib['library://track/9']; return send(200, {});
      case 'players/cmd/volume_set': player().volume_level = args.volume_level; return send(200, {});
      case 'players/cmd/volume_up': case 'players/cmd/volume_down': player().volume_level += command.endsWith('up') ? 10 : -10; return send(200, {});
      case 'player_queues/play_media': {
        const item = lib[Array.isArray(args.media) ? args.media[0] : args.media] || { uri: String(args.media), name: String(args.media), artists: [] };
        state.queues[args.queue_id].current_item = item;
        state.queues[args.queue_id].state = 'playing';
        if (state.players[args.queue_id]) state.players[args.queue_id].state = 'playing';
        state.recent.unshift({ ...item, media_type: 'track' });
        return send(200, {});
      }
      case 'music/search': {
        const q = String(args.search_query || '').toLowerCase();
        const byType = (t) => Object.values(lib).filter((it) => it.uri.startsWith(`library://${t}`) && it.name.toLowerCase().includes(q));
        return send(200, { tracks: byType('track'), artists: byType('artist'), albums: byType('album'), playlists: byType('playlist'), radio: byType('radio') });
      }
      case 'music/recently_played_items': return send(200, { items: state.recent.slice(0, args.limit || 10) });
      default: return send(400, { error: `unknown command ${command}` });
    }
  });
});

// ---- fake ctx (memory store) + plugin under test ---------------------------

const mem = {};
const ctx = {
  plugin: 'media_library',
  dataDir: path.join(require('os').tmpdir(), `ml-test-${Date.now()}`),
  logger: { log() {}, warn() {}, error() {} },
  sqlStore: (sub) => ({
    get: (k, d) => (mem[sub + '/' + k] ?? d),
    set: (k, v) => { mem[sub + '/' + k] = v; },
  }),
};

const plugin = require(path.join(__dirname, '..', 'plugins', 'media_library', 'index.js'));

(async () => {
  await new Promise((r) => mock.listen(9097, '127.0.0.1', r));
  try {
    // settings roundtrip: write-only token
    const routes = plugin.routes(ctx);
    const route = (method, p) => routes.find((r) => r.method === method && r.path === p).handler;
    const putSettings = route('PUT', '/settings');
    let res = { json() {} }; res.json = (o) => (res.out = o);
    await putSettings({ body: { url: '127.0.0.1:9097', token: 'matoken', defaultPlayer: 'kitchen-1' } }, res);
    check('settings save', res.out && res.out.ok && res.out.settings.tokenSet === true, res.out);
    check('url normalized', res.out.settings.url === 'http://127.0.0.1:9097', res.out.settings);
    check('token never echoes', JSON.stringify(res.out).includes('matoken') === false);

    // status route against the mock
    res = { json() {} }; res.json = (o) => (res.out = o);
    await route('GET', '/status')({ query: {} }, res);
    check('status reachable', res.out.reachable === true, res.out);
    check('status now playing', res.out.players[0].now?.title === 'Coffee & Jazz', res.out.players[0]);

    // search route
    res = { json() {} }; res.json = (o) => (res.out = o);
    await route('GET', '/search')({ query: { q: 'jazz' } }, res);
    check('search finds results', res.out.results.length >= 3, res.out);

    // tool: play by query on the default player
    let out = await plugin.execute({ action: 'play', query: 'bohemian rhapsody' }, ctx);
    check('tool play', out.success === true && /playing Bohemian Rhapsody/i.test(out.message), out);
    check('play went to default player', state.queues['kitchen-1'].current_item.name === 'Bohemian Rhapsody');

    // tool: play on a NAMED player (id or name accepted)
    out = await plugin.execute({ action: 'play', query: 'jazz', playerId: 'Living Room' }, ctx);
    check('tool play named player', out.success === true && /Living Room/.test(out.message), out);

    // tool: volume level + directions
    out = await plugin.execute({ action: 'volume', level: 15 }, ctx);
    check('tool volume level', out.success === true && /15%/.test(out.message), out);
    await plugin.execute({ action: 'volume', direction: 'up' }, ctx);
    check('tool volume up', state.players['kitchen-1'].volume_level === 25, state.players['kitchen-1'].volume_level);

    // tool: transport + now + players + search + recent + status
    check('tool next', (await plugin.execute({ action: 'next' }, ctx)).success === true);
    out = await plugin.execute({ action: 'now' }, ctx);
    check('tool now', out.success === true && /Bohemian Rhapsody/.test(out.message), out);
    out = await plugin.execute({ action: 'players' }, ctx);
    check('tool players', out.success === true && /Kitchen/.test(out.message));
    out = await plugin.execute({ action: 'search', query: 'queen' }, ctx);
    check('tool search', out.success === true && /matches/i.test(out.message), out);
    out = await plugin.execute({ action: 'recent' }, ctx);
    check('tool recent', out.success === true && state.recent.length > 0, out);
    out = await plugin.execute({ action: 'status' }, ctx);
    check('tool status', out.success === true && /reachable/.test(out.message));

    // unreachable MA → actionable message, no crash
    await putSettings({ body: { url: 'http://127.0.0.1:59999' } }, (res = { json() {}, out: null }));
    out = await plugin.execute({ action: 'play', query: 'jazz' }, ctx);
    check('tool unreachable message', out.success === false && /not reachable/i.test(out.message), out);
    out = await plugin.execute({ action: 'status' }, ctx);
    check('tool status offline', out.success === false && /not reachable/i.test(out.message), out);
    check('no token in error', !JSON.stringify(out).includes('matoken'));

    // restore settings for the artwork proxy check
    await putSettings({ body: { url: 'http://127.0.0.1:9097', token: 'matoken' } }, (res = { json() {}, out: null }));
    res = { json() {}, setHeader() {}, send() {}, out: null }; res.send = (b) => (res.out = b); res.setHeader = () => {};
    await route('GET', '/artwork')({ query: { u: '/images/queen.jpg' } }, res);
    check('artwork proxy', res.out && res.out.length > 50, res.status);

    // play route by uri
    res = { json() {} }; res.json = (o) => (res.out = o);
    await route('POST', '/play')({ body: { uri: 'library://track/2', playerId: 'kitchen-1' } }, res);
    check('play route by uri', res.out.ok === true && state.queues['kitchen-1'].current_item.name === 'Nightfall', res.out);

    console.log(failures ? `\n${failures} FAILURES` : '\nall passed');
    process.exit(failures ? 1 : 0);
  } finally {
    mock.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });

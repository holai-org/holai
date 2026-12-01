import { writable } from 'svelte/store';
import { api, SESSION_EXPIRED } from './api';

export type Role = 'admin' | 'user' | 'guest' | 'kid';
export type User = { id: string; username: string; role: Role; scopes?: string[] };

export const auth = writable<{ user: User | null; ready: boolean }>({ user: null, ready: false });
export const isAdmin = writable(false);

// ---------- toasts ----------
export type Toast = { id: string; title: string; description?: string; variant?: 'default' | 'destructive' };
export const toasts = writable<Toast[]>([]);

export function toast(t: { title: string; description?: string; variant?: 'default' | 'destructive' }) {
  // an expired session reroutes to the login screen — the error toast is noise
  if (t.description === SESSION_EXPIRED || t.title === SESSION_EXPIRED) return;
  const id = crypto.randomUUID();
  toasts.update((list) => [...list, { id, ...t }]);
  setTimeout(() => dismissToast(id), 6000);
}
export function dismissToast(id: string) {
  toasts.update((list) => list.filter((t) => t.id !== id));
}

// ---------- auth ----------
export async function boot() {
  const token = localStorage.getItem('holai_token');
  if (token) {
    try {
      const me = await api.get('/auth/me');
      setUserFromMe(me);
      connectEvents();
      refreshUiPlugins();
      return;
    } catch {
      localStorage.removeItem('holai_token');
    }
  }
  auth.set({ user: null, ready: true });
}

export async function login(username: string, password: string) {
  const res = await api.post('/auth/login', { username, password });
  localStorage.setItem('holai_token', res.token);
  setUserFromMe(await api.get('/auth/me'));
  connectEvents();
  refreshUiPlugins();
}

export function logout() {
  localStorage.removeItem('holai_token');
  disconnectEvents();
  events.set([]);
  auth.set({ user: null, ready: true });
}

function setUserFromMe(me: any) {
  const user: User = { id: me.sub, username: me.username, role: me.role, scopes: me.scopes };
  auth.set({ user, ready: true });
  isAdmin.set(user.role === 'admin');
}

// ---------- websocket event stream ----------
export type HolaiEvent = { type: string; ts: string } & Record<string, any>;
export const events = writable<HolaiEvent[]>([]);

let ws: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

export function connectEvents() {
  if (ws) return;
  const token = localStorage.getItem('holai_token');
  if (!token) return;
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  try {
    ws = new WebSocket(`${proto}://${window.location.host}/api/v1/events?token=${token}`);
  } catch {
    return;
  }
  ws.onmessage = (m) => {
    try {
      const e = JSON.parse(m.data) as HolaiEvent;
      events.update((list) => [e, ...list].slice(0, 100));
    } catch {
      /* ignore broken frames */
    }
  };
  ws.onclose = () => {
    ws = null;
    let logged = false;
    const unsub = auth.subscribe((a) => (logged = !!a.user));
    unsub();
    if (logged) reconnectTimer = setTimeout(connectEvents, 5000); // auto-reconnect while signed in
  };
}

export function disconnectEvents() {
  clearTimeout(reconnectTimer);
  ws?.close();
  ws = null;
}

// ---------- navigation ----------
export function go(path: string) {
  window.location.hash = `#/${path}`;
}

// ---------- plugin pages ----------
export type UiPlugin = { name: string; title: string; entry: string; adminOnly: boolean };
export const uiPlugins = writable<UiPlugin[]>([]);

/** Refreshes the auto-generated nav entries for plugins that ship a UI. */
export async function refreshUiPlugins() {
  let list: UiPlugin[] = [];
  try {
    const plugins = (await api.get('/plugins')) as any[];
    list = plugins
      .filter((p) => p.hasUi && p.ui)
      .map((p) => ({ name: p.name, title: p.ui.title, entry: p.ui.entry, adminOnly: p.minRole === 'admin' }));
  } catch {
    /* not authenticated / core unreachable */
  }
  uiPlugins.set(list);
}

// ---------- theme ----------
export type Theme = 'light' | 'dark';
const THEME_KEY = 'holai_theme';
// black by default — the persisted choice is the only way to get white
const initTheme = (): Theme => (localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark');
export const theme = writable<Theme>(initTheme());

export function applyTheme(t: Theme, broadcast = true) {
  document.documentElement.classList.toggle('dark', t === 'dark');
  localStorage.setItem(THEME_KEY, t);
  if (broadcast) {
    // same-tab plugin-page iframes don't get storage events — tell them directly
    for (const f of Array.from(document.querySelectorAll('iframe'))) {
      try { f.contentWindow?.postMessage({ type: 'holai-theme', theme: t }, '*'); } catch { /* cross-origin plugin page */ }
    }
  }
}
applyTheme(initTheme(), false);
theme.subscribe(applyTheme);
export function toggleTheme() {
  theme.update((t) => (t === 'dark' ? 'light' : 'dark'));
}

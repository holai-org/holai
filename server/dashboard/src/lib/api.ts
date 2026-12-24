export class ApiError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

/** Marker message of an expiry-caused 401: the session-expiry handler reroutes
 *  to the login screen and the toast helper suppresses the error UI. */
export const SESSION_EXPIRED = 'SESSION_EXPIRED';

async function expireSession(failedPath: string) {
  // one 401 must not throw the user out: re-ask /auth/me with the SAME
  // token — only a genuinely dead session logs out. A flaky 401 from a
  // proxy hiccup or a single broken endpoint keeps the user signed in.
  try {
    const token = localStorage.getItem('holai_token');
    const res = await fetch('/api/v1/auth/me', {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (res.ok) return; // token still valid — the 401 came from elsewhere
  } catch {
    return; // core unreachable — no reason to drop a working session
  }
  // lazy import — avoids the api ↔ stores module cycle at load time
  const { logout } = await import('./stores');
  // the login screen explains WHY the user was thrown out (once)
  try {
    sessionStorage.setItem('session_expired', '1');
    sessionStorage.setItem('session_expired_path', failedPath);
  } catch { /* private mode */ }
  logout();
  window.location.hash = '#/';
}

async function request(
  path: string,
  { method = 'GET', body, form }: { method?: string; body?: unknown; form?: FormData } = {}
): Promise<any> {
  const headers: Record<string, string> = {};
  const token = localStorage.getItem('holai_token');
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';

  const res = await fetch(`/api/v1${path}`, {
    method,
    headers,
    body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      message = (await res.json()).error || message;
    } catch {
      /* keep statusText */
    }
    // expired/invalid session → straight to the login page, no error UI
    // ("/auth/login" 401 stays visible: wrong-password feedback)
    if (res.status === 401 && path !== '/auth/login') {
      message = SESSION_EXPIRED;
      void expireSession(path);
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return null;
  const ct = res.headers.get('content-type') || '';
  return ct.includes('application/json') ? res.json() : res;
}

export const api = {
  get: (path: string) => request(path),
  post: (path: string, body?: unknown) => request(path, { method: 'POST', body }),
  put: (path: string, body?: unknown) => request(path, { method: 'PUT', body }),
  del: (path: string) => request(path, { method: 'DELETE' }),
  form: (path: string, form: FormData) => request(path, { method: 'POST', form }),

  /** Fetches a TTS wav with auth and returns an object URL for <audio>. */
  async audioUrl(id: string): Promise<string> {
    const token = localStorage.getItem('holai_token');
    const res = await fetch(`/api/v1/audio/${id}`, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new ApiError(res.status, 'audio not found');
    return URL.createObjectURL(await res.blob());
  },
};

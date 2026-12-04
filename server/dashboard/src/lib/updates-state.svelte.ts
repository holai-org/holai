/**
 * Software-update badge state, shared by the sidebar dot (App.svelte) and the
 * updates page. The dismissal is per version: "won't update" hides the dot
 * until a NEWER release shows up in the feed.
 */
export const updState = $state({
  available: false,
  latest: null as string | null,
  dismissed: false,
  loaded: false,
});

function storedDismissed(): string | null {
  try {
    return localStorage.getItem('upd.dismissed');
  } catch {
    return null;
  }
}

/** call after (re)learning the latest release — resets a stale dismissal */
export function setUpdState(available: boolean, latest: string | null) {
  updState.available = available;
  updState.latest = latest;
  updState.dismissed = Boolean(latest && storedDismissed() === latest);
  updState.loaded = true;
}

export function dismissUpdate() {
  try {
    if (updState.latest) localStorage.setItem('upd.dismissed', updState.latest);
  } catch { /* private mode */ }
  updState.dismissed = true;
}

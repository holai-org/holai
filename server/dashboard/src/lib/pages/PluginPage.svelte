<script lang="ts">
  import { api } from '../api';
  import { theme, uiPlugins } from '../stores';

  /**
   * Renders a plugin's own admin page inside the dashboard.
   * The plugin decides what the page shows and does; the core serves the
   * static files at /plugins-ui/<plugin>/ and the plugin's HTTP routes live
   * at /api/v1/plugins/<plugin>/….
   */
  let { name }: { name: string } = $props();

  let entry: string | null = $state(null);
  let error: string = $state('');
  let frame: HTMLIFrameElement | null = $state(null);

  $effect(() => {
    entry = null;
    error = '';
    const found = $uiPlugins.find((p) => p.name === name);
    if (found) {
      entry = `/plugins-ui/${name}/${found.entry.replace(/^\/+/, '')}`;
      return;
    }
    // deep link / store not yet filled: resolve the entry from the manifest
    api
      .get(`/plugins/${name}/manifest`)
      .then((m: any) => {
        if (m?.ui?.entry) entry = `/plugins-ui/${name}/${m.ui.entry.replace(/^\/+/, '')}`;
        else error = `plugin "${name}" has no UI (only plugins with a "ui" block appear here)`;
      })
      .catch((err) => (error = err.message));
  });

  // the common theme reaches the plugin page: once on load (the page also
  // reads the localStorage key itself) and on every toggle while mounted
  const pushTheme = () => {
    try { frame?.contentWindow?.postMessage({ type: 'holai-theme', theme: $theme }, '*'); } catch { /* cross-origin */ }
  };
  $effect(() => {
    void $theme;
    pushTheme();
  });

  // modal veil: a plugin page's modal backdrop only covers the iframe, so a
  // click OUTSIDE the frame (sidebar, app chrome) used to fall dead. The
  // page reports "modal open" → this host shows a dim+blur veil over the
  // WHOLE app; the iframe stays stacked above it (no double-dim inside the
  // frame) and a tap on the veil tells the page to close its modal.
  let veil = $state(false);
  function onMessage(e: MessageEvent) {
    if (e.source !== frame?.contentWindow || !e.data) return;
    if ((e.data as any).type === 'holai-modal') veil = Boolean((e.data as any).open);
  }
  function veilClick() {
    veil = false;
    try { frame?.contentWindow?.postMessage({ type: 'holai-modal-close' }, '*'); } catch { }
  }
  $effect(() => {
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  });
  // while the veil is up the app behind must not scroll (wheel/touch over
  // the veil would otherwise move the page under it)
  $effect(() => {
    if (!veil) return;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
    };
  });
</script>

{#if error}
  <p class="text-sm text-destructive">{error}</p>
{:else if !entry}
  <p class="text-sm text-muted-foreground">Loading plugin page…</p>
{:else}
  <iframe bind:this={frame} onload={pushTheme} src={entry} title={`plugin ${name}`} class="relative z-[70] h-[calc(100vh-4rem)] min-h-[560px] w-full rounded-lg border bg-background"></iframe>
  {#if veil}
    <div
      class="fixed inset-0 z-[60] bg-black/55 backdrop-blur-md"
      onclick={veilClick}
      aria-hidden="true"></div>
  {/if}
{/if}

<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { api } from '../api';
  import { toast } from '../stores';
  import { t } from '../i18n';
  import Button from '../ui/button.svelte';
  import Badge from '../ui/badge.svelte';
  import Card from '../ui/card.svelte';
  import Dialog from '../ui/dialog.svelte';
  import { cn } from '../utils';
  import { updState, setUpdState, dismissUpdate } from '../updates-state.svelte';

  type Release = {
    version: string;
    name: string;
    prerelease: boolean;
    publishedAt: string | null;
    url: string;
    notes: string;
  };
  type HistoryRow = { id: string; action: string; from: string; to: string; at: string; state: string };
  type Status = {
    current: string;
    mode: 'docker' | 'manual';
    channel: string;
    repo: string;
    lastCheck: string | null;
    latest: string | null;
    updateAvailable: boolean;
    major: boolean;
    release: Release | null;
    imageAvailable?: boolean;
    staged?: Record<string, string>;
    status?: { STATE: string; STEP?: string; ERROR?: string; VERSION?: string; ACTION?: string; SWAPPED?: string };
    history: HistoryRow[];
  };

  let st = $state<Status | null>(null);
  let busy = $state(false);
  let checking = $state(false);
  let confirmOpen = $state(false);
  let rollbackOpen = $state(false);
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  onMount(refresh);
  onDestroy(() => clearInterval(pollTimer));

  async function refresh() {
    try {
      st = await api.get('/updates');
      setUpdState(Boolean(st.updateAvailable), st.latest ?? st.release?.version ?? null);
      // while the host updater works the core, poll until it reports done/failed
      const running = st?.status?.STATE === 'running';
      if (running && !pollTimer) pollTimer = setInterval(refresh, 3000);
      if (!running && pollTimer) {
        clearInterval(pollTimer);
        pollTimer = undefined;
        if (st?.status?.STATE === 'done') toast({ title: $t('upd.doneTitle'), description: `${st.status.ACTION} ${st.status.VERSION ?? ''}` });
        if (st?.status?.STATE === 'failed') toast({ title: $t('upd.failedTitle'), description: st.status.ERROR ?? '', variant: 'destructive' });
      }
    } catch (err: any) {
      toast({ title: $t('upd.loadFailed'), description: err.message, variant: 'destructive' });
    }
  }

  async function checkNow() {
    checking = true;
    try {
      st = await api.post('/updates/check');
    } catch (err: any) {
      toast({ title: $t('upd.checkFailed'), description: err.message, variant: 'destructive' });
    } finally {
      checking = false;
    }
  }

  async function setChannel(channel: string) {
    if (!st || channel === st.channel) return;
    busy = true;
    try {
      st = await api.put('/updates/channel', { channel });
    } catch (err: any) {
      toast({ title: $t('upd.channelFailed'), description: err.message, variant: 'destructive' });
    } finally {
      busy = false;
    }
  }

  async function apply() {
    confirmOpen = false;
    busy = true;
    try {
      st = await api.post('/updates/apply', {});
      toast({ title: $t('upd.stagedToast') });
      refresh();
    } catch (err: any) {
      toast({ title: $t('upd.applyFailed'), description: err.message, variant: 'destructive' });
    } finally {
      busy = false;
    }
  }

  async function rollback() {
    rollbackOpen = false;
    busy = true;
    try {
      st = await api.post('/updates/rollback', {});
      toast({ title: $t('upd.rollbackStaged') });
      refresh();
    } catch (err: any) {
      toast({ title: $t('upd.applyFailed'), description: err.message, variant: 'destructive' });
    } finally {
      busy = false;
    }
  }

  const STEP_KEYS: Record<string, string> = { pull: 'upd.stepPull', swap: 'upd.stepSwap', db: 'upd.stepDb', health: 'upd.stepHealth' };

  // release bodies come as plain text with bare URLs ("Full Changelog: …") —
  // turn them into real links, keep everything else untouched
  type NotePart = string | { url: string };
  function linkify(text: string): NotePart[] {
    return text
      .split(/(https?:\/\/[^\s<>"')\]]+)/g)
      // release bodies arrive as markdown — the ** bold markers would
      // render literally inside the pre block
      .map((part) => (part.replace(/\*\*/g, '')))
      .map((part) => (/^https?:\/\//.test(part) ? { url: part } : part) as NotePart);
  }

  let copied = $state(false);
  // setup-style one-liners: they download the helper themselves and run in
  // ANY console — the release version is embedded so a copy is complete
  const RAW = 'https://raw.githubusercontent.com/holai-org/holai/main';
  const UPDATER_TABS = [
    { id: 'bash', label: 'bash · Linux/macOS', tpl: `bash <(curl -fsSL ${RAW}/updater/holai-updater.sh) update %V%` },
    { id: 'ps', label: 'PowerShell · Windows', tpl: `irm ${RAW}/updater/holai-updater.ps1 -OutFile "$env:TEMP/holai-updater.ps1"; powershell -ExecutionPolicy Bypass -File "$env:TEMP/holai-updater.ps1" update %V%` },
  ];
  let osTab = $state(navigator.userAgent.includes('Windows') ? 'ps' : 'bash');
  // %V% → the version this dashboard currently offers
  const updaterCmd = (v) => (UPDATER_TABS.find((x) => x.id === osTab)?.tpl ?? UPDATER_TABS[0].tpl).replace('%V%', v);
  async function copyUpdaterCmd(cmd) {
    try {
      await navigator.clipboard.writeText(cmd);
      copied = true;
      setTimeout(() => (copied = false), 2000);
    } catch { /* clipboard blocked — the command is selectable text anyway */ }
  }
</script>

<Card
  title={$t('upd.title')}
  description={$t('upd.hint')}
>
  {#if st}
    <div class="flex flex-wrap items-center gap-3 text-sm">
      <span class="font-medium">{st.current}</span>
      {#if st.updateAvailable}
        <Badge variant="secondary">{$t('upd.available', { v: st.latest ?? '' })}</Badge>
        {#if st.major}<Badge variant="destructive">{$t('upd.major')}</Badge>{/if}
      {:else if st.latest}
        <Badge variant="outline">{$t('upd.upToDate')}</Badge>
      {/if}
      <span class="text-muted-foreground">
        {$t('upd.channel')}:
        <select
          class="ml-1 rounded-md border bg-background px-2 py-1 text-sm"
          disabled={busy}
          value={st.channel}
          onchange={(e) => setChannel((e.currentTarget as HTMLSelectElement).value)}
        >
          <option value="stable">{$t('upd.channelStable')}</option>
          <option value="unstable">{$t('upd.channelUnstable')}</option>
        </select>
      </span>
      <Button variant="outline" size="sm" onclick={checkNow} disabled={checking || busy}>
        {checking ? $t('upd.checking') : $t('upd.check')}
      </Button>
      <span class="text-xs text-muted-foreground">
        {st.lastCheck ? new Date(st.lastCheck).toLocaleString() : $t('upd.never')}
      </span>
    </div>

    <!-- the available release -->
    {#if st.release && st.updateAvailable}
      <div class="mt-4 rounded-md border p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="font-medium">
            {st.release.name || st.release.version}
            {#if st.release.prerelease}<Badge variant="secondary" class="ml-1">{$t('upd.prerelease')}</Badge>{/if}
          </div>
          <div class="flex items-center gap-2">
            <a class="text-xs text-muted-foreground underline" href={st.release.url} target="_blank" rel="noreferrer">{$t('upd.openRelease')}</a>
            <Button variant="ghost" size="sm" onclick={() => { dismissUpdate(); toast({ title: $t('upd.dismissedToast') }); }}>
              {$t('upd.wontUpdate')}
            </Button>
            {#if st.mode === 'docker' && st.imageAvailable}
              <Button size="sm" disabled={busy || st.status?.STATE === 'running'} onclick={() => (confirmOpen = true)}>
                {$t('upd.applyBtn')}
              </Button>
              {#if busy}
                <!-- the apply request is open: the core is taking the db
                     snapshot, which can take minutes on big databases -->
                <span class="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span class="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"></span>
                  {$t('upd.staging')}
                </span>
              {/if}
            {/if}
          </div>
          {#if st.mode === 'docker' && st.release && !st.imageAvailable}
            <!-- a release without a pullable container image is a dead end
                 (typical for releases older than the image workflow) -->
            <p class="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">{$t('upd.imageMissing')}</p>
          {/if}
        </div>
        <p class="text-xs text-muted-foreground">{st.release.publishedAt ? new Date(st.release.publishedAt).toLocaleString() : ''}</p>
        {#if st.release.notes}
          <pre class="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted/40 p-2 text-xs">{#each linkify(st.release.notes) as part}{#if typeof part === 'object'}<a class="underline text-primary" href={part.url} target="_blank" rel="noreferrer">{part.url}</a>{:else}{part}{/if}{/each}</pre>
        {/if}
      </div>
    {/if}

    <!-- manual mode guidance -->
    {#if st.mode !== 'docker'}
      <p class="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
        {$t('upd.modeManualHint')}
      </p>
    {/if}

    <!-- live update status -->
    {#if st.status}
      <div class="mt-3 rounded-md border p-2 text-sm">
        {#if st.status.STATE === 'running'}
          <span class="font-medium">{$t('upd.statusRunning')}</span>
          <span class="text-muted-foreground"> — {st.status.ACTION} {st.status.VERSION ?? ''} · {$t(STEP_KEYS[st.status.STEP ?? ''] ?? 'upd.stepWait')}…</span>
        {:else if st.status.STATE === 'done'}
          <span class="font-medium text-green-600 dark:text-green-400">{$t('upd.done')}</span>
          <span class="text-muted-foreground"> — {st.status.ACTION} {st.status.VERSION ?? ''}</span>
        {:else}
          <span class="font-medium text-destructive">{$t('upd.failed')}</span>
          <span class="text-muted-foreground"> — {st.status.ERROR ?? ''}</span>
          {#if st.mode === 'docker' && st.status.SWAPPED === '1'}
            <!-- only a swapped container leaves something to roll back —
                 a failed pull changed NOTHING -->
            <Button variant="outline" size="sm" class="ml-2" onclick={rollback}>{$t('upd.rollbackBtn')}</Button>
          {/if}
        {/if}
      </div>
    {:else if st.staged}
      <p class="mt-3 rounded-md border p-2 text-sm">
        {$t('upd.staged')} — <span class="font-mono text-xs">{st.staged.ACTION} {st.staged.VERSION}</span>
        {#if st.mode === 'manual'}<span class="text-muted-foreground"> · {$t('upd.stagedManual')}</span>{/if}
      </p>
      {#if st.mode === 'docker' && (st.staged || (st.status?.STATE === 'failed' && st.status.SWAPPED !== '1'))}
        <div class="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-2">
          <div class="font-medium">{$t('upd.howTitle')}</div>
          <p>{$t('upd.howRun')}</p>
          <div class="flex flex-wrap gap-1">
            {#each UPDATER_TABS as tab (tab.id)}
              <button
                class={cn(
                  'rounded-t-md border border-b-0 px-3 py-1 text-xs',
                  osTab === tab.id ? 'bg-muted/60 font-medium' : 'text-muted-foreground hover:bg-muted/30'
                )}
                onclick={() => { osTab = tab.id; copied = false; }}
              >
                {tab.label}
              </button>
            {/each}
          </div>
          <div class="flex items-center gap-2 rounded-md rounded-tl-none border bg-muted/60 px-2 py-1">
            <code class="min-w-0 flex-1 overflow-x-auto font-mono">{updaterCmd(st.release.version)}</code>
            <Button variant="outline" size="sm" class="shrink-0" onclick={() => copyUpdaterCmd(updaterCmd(st.release.version))}>{copied ? $t('upd.copied') : $t('upd.copy')}</Button>
          </div>
          <p class="text-muted-foreground">{$t('upd.howWhat')}</p>
        </div>
      {/if}
    {/if}

    <!-- rollback of the last applied update -->
    {#if st.mode === 'docker' && (st.history ?? []).some((h) => h.action === 'update' && h.state === 'done')}
      <div class="mt-3 flex items-center gap-2">
        <Button variant="outline" size="sm" disabled={busy || Boolean(st.staged) || st.status?.STATE === 'running'} onclick={() => (rollbackOpen = true)}>
          {$t('upd.rollbackBtn')}
        </Button>
        <span class="text-xs text-muted-foreground">{$t('upd.rollbackHint')}</span>
      </div>
    {/if}

    <!-- history -->
    <div class="mt-4">
      <div class="text-sm font-medium">{$t('upd.history')}</div>
      {#if (st.history ?? []).length === 0}
        <p class="text-xs text-muted-foreground">{$t('upd.historyEmpty')}</p>
      {:else}
        <div class="mt-1 max-h-40 space-y-1 overflow-auto">
          {#each st.history as h (h.id)}
            <div class="flex items-center gap-2 text-xs">
              <span class="w-40 shrink-0 text-muted-foreground">{new Date(h.at).toLocaleString()}</span>
              <Badge variant={h.action === 'rollback' ? 'outline' : 'secondary'}>{h.action}</Badge>
              <span>{h.from} → {h.to}</span>
              <span class="text-muted-foreground">{h.state}</span>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {:else}
    <p class="text-sm text-muted-foreground">…</p>
  {/if}
</Card>

<!-- update confirmation: the core restarts; a db snapshot + rollback image are staged automatically -->
<Dialog bind:open={confirmOpen} title={$t('upd.confirmTitle')}>
  <p class="text-sm text-muted-foreground">
    {$t('upd.confirmBody', { v: st?.release?.version ?? '', c: st?.current ?? '' })}
  </p>
  {#snippet footer()}
    <Button variant="ghost" size="sm" onclick={() => (confirmOpen = false)}>{$t('common.cancel')}</Button>
    <Button size="sm" disabled={busy} onclick={apply}>{$t('upd.confirmYes')}</Button>
  {/snippet}
</Dialog>

<Dialog bind:open={rollbackOpen} title={$t('upd.rollbackConfirmTitle')}>
  <p class="text-sm text-muted-foreground">
    {$t('upd.rollbackConfirmBody')}
  </p>
  {#snippet footer()}
    <Button variant="ghost" size="sm" onclick={() => (rollbackOpen = false)}>{$t('common.cancel')}</Button>
    <Button size="sm" disabled={busy} onclick={rollback}>{$t('upd.rollbackBtn')}</Button>
  {/snippet}
</Dialog>

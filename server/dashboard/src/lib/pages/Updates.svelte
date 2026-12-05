<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { api } from '../api';
  import { toast } from '../stores';
  import { t } from '../i18n';
  import Button from '../ui/button.svelte';
  import Badge from '../ui/badge.svelte';
  import Card from '../ui/card.svelte';
  import Dialog from '../ui/dialog.svelte';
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
  // recent releases list: any published version can be installed (the core
  // gates on the image existing) — paged, newest first
  const REL_PAGE = 5;
  let relItems = $state<{ version: string; publishedAt: string | null; url: string | null }[]>([]);
  let relPage = $state(0);
  let relHasMore = $state(false);
  let pendingVersion = $state<string | null>(null);

  async function loadReleases(pg = 0) {
    try {
      const res = await api.get(`/updates/releases?page=${pg}`);
      relItems = res.items ?? [];
      relPage = res.page ?? 0;
      relHasMore = Boolean(res.hasMore);
    } catch { /* the endpoint needs a current core — keep the list empty */ }
  }
  let rollbackOpen = $state(false);
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  onMount(() => {
    refresh();
    loadReleases(0);
    silentCheck();
  });
  onDestroy(() => clearInterval(pollTimer));

  // the page may sit between feed checks — a cached-feed check freshens
  // latest/lastCheck so the version chips don't contradict the feed
  async function silentCheck() {
    try {
      const res = await api.post('/updates/check?force=0');
      if (res) st = res;
    } catch { /* offline — keep the loaded state */ }
  }

  async function refresh() {
    try {
      st = await api.get('/updates');
      if (st) setUpdState(Boolean(st.updateAvailable), st.latest ?? st.release?.version ?? null);
      // while the host updater works the core (or the core is still taking
      // the pre-update db snapshot), poll until it reports done/failed
      const running = st?.status?.STATE === 'running';
      if ((running || progBusy) && !pollTimer) pollTimer = setInterval(refresh, 3000);
      if (!running && !progBusy && pollTimer) {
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
    // the POST blocks while the core takes the db snapshot (minutes on big
    // databases) — the progress panel shows the snapshot step meanwhile
    progAction = 'update';
    progVersion = pendingVersion ?? st?.release?.version ?? '';
    progBusy = true;
    const body = pendingVersion ? { version: pendingVersion } : {};
    pendingVersion = null;
    try {
      st = await api.post('/updates/apply', body);
      toast({ title: $t('upd.stagedToast') });
    } catch (err: any) {
      toast({ title: $t('upd.applyFailed'), description: err.message, variant: 'destructive' });
    } finally {
      busy = false;
      progBusy = false;
      refresh();
    }
  }

  async function rollback() {
    rollbackOpen = false;
    busy = true;
    progAction = 'rollback';
    progVersion = st?.current ?? '';
    progBusy = true;
    try {
      st = await api.post('/updates/rollback', {});
      toast({ title: $t('upd.rollbackStaged') });
    } catch (err: any) {
      toast({ title: $t('upd.applyFailed'), description: err.message, variant: 'destructive' });
    } finally {
      busy = false;
      progBusy = false;
      refresh();
    }
  }

  // the progress panel: every update walks its own step list — the core
  // takes the db snapshot first (rollback safety), the host updater then
  // pulls, swaps and health-checks; a rollback re-does swap + db restore
  const STEPS: Record<string, string[]> = {
    update: ['snapshot', 'pull', 'swap', 'health'],
    rollback: ['swap', 'db', 'health'],
  };
  let progBusy = $state(false);
  let progAction = $state<'update' | 'rollback'>('update');
  let progVersion = $state('');
  function progSteps(): string[] {
    return STEPS[(st?.status?.ACTION ?? progAction) === 'rollback' ? 'rollback' : 'update'];
  }
  function progCurrent(): number {
    if (progBusy) return 0; // the POST is still open: snapshot (update) / swap (rollback)
    const list = progSteps();
    const idx = list.indexOf(st?.status?.STEP ?? '');
    return idx < 0 ? list.length - 1 : idx;
  }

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

  // is this release newer than the RUNNING core? (plain semver, no deps)
  function newerThanInstalled(version: string): boolean {
    const p = (v: string) => (v || '').replace(/^v/, '').split('.').map(Number);
    const a = p(version); const b = p(st?.current ?? '');
    for (let i = 0; i < 3; i++) {
      const d = (a[i] || 0) - (b[i] || 0);
      if (d !== 0) return d > 0;
    }
    return false;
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
              <Button size="sm" disabled={busy || st.status?.STATE === 'running'} onclick={() => { pendingVersion = null; confirmOpen = true; }}>
                {$t('upd.applyBtn')}
              </Button>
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

    <!-- manual mode guidance: no console commands here — point at the docs -->
    {#if st.mode !== 'docker'}
      <p class="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
        {$t('upd.manualDocs')}
        <a class="underline" href="https://github.com/holai-org/holai/blob/main/docs/deployment.md#software-updates--rollback" target="_blank" rel="noreferrer">docs/deployment.md</a>
      </p>
    {/if}

    <!-- live progress: title row + the step list, fed by status.env -->
    {#if st.status || progBusy}
      {@const running = st.status?.STATE === 'running'}
      {@const done = st.status?.STATE === 'done'}
      {@const failed = st.status?.STATE === 'failed'}
      {@const action = st.status?.ACTION ?? progAction}
      {@const steps = progSteps()}
      {@const cur = progCurrent()}
      <div class="mt-3 rounded-md border p-3 text-sm">
        <div class="flex flex-wrap items-center gap-2">
          {#if running}
            <span class="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"></span>
            <span class="font-medium">
              {$t(action === 'rollback' ? 'upd.progRollback' : 'upd.progUpdate', { v: st.status?.VERSION ?? '' })}
            </span>
          {:else if progBusy}
            <span class="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"></span>
            <span class="font-medium">
              {$t(action === 'rollback' ? 'upd.progRollback' : 'upd.progUpdate', { v: progVersion })}
            </span>
          {:else if done}
            <span class="font-medium text-green-600 dark:text-green-400">{$t('upd.done')}</span>
            <span class="text-muted-foreground"> — {action} {st.status?.VERSION ?? ''}</span>
            {#if st.status?.VERSION && st.status?.VERSION.replace(/^v/, '') !== st.current}
              <!-- the running core moved on since (e.g. a local build) — say so,
                   the green "Done" alone reads like the installed version -->
              <span class="text-muted-foreground"> · {$t('upd.nowRunning', { v: st.current })}</span>
            {/if}
          {:else if failed}
            <span class="font-medium text-destructive">{$t('upd.failed')}</span>
            <span class="text-muted-foreground"> — {st.status?.ERROR ?? ''}</span>
            {#if st.mode === 'docker' && st.status?.SWAPPED === '1'}
              <!-- only a swapped container leaves something to roll back —
                   a failed pull changed NOTHING -->
              <Button variant="outline" size="sm" class="ml-2" onclick={rollback}>{$t('upd.rollbackBtn')}</Button>
            {/if}
          {/if}
        </div>
        {#if running || (progBusy && !done && !failed)}
          <ol class="mt-2 space-y-1 text-xs">
            {#each steps as s, i (s)}
              <li class="flex items-center gap-2">
                {#if i < cur}
                  <span class="w-4 shrink-0 text-center text-green-600 dark:text-green-400">✓</span>
                  <span class="text-muted-foreground">{$t(`upd.step${s[0].toUpperCase()}${s.slice(1)}`)}</span>
                {:else if i === cur}
                  <span class="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"></span>
                  <span>{$t(`upd.step${s[0].toUpperCase()}${s.slice(1)}`)}</span>
                {:else}
                  <span class="w-4 shrink-0 text-center text-muted-foreground/50">·</span>
                  <span class="text-muted-foreground/70">{$t(`upd.step${s[0].toUpperCase()}${s.slice(1)}`)}</span>
                {/if}
              </li>
            {/each}
          </ol>
        {/if}
      </div>
    {:else if st.staged}
      <p class="mt-3 rounded-md border p-2 text-sm">
        {$t('upd.staged')} — <span class="font-mono text-xs">{st.staged.ACTION} {st.staged.VERSION}</span>
      </p>
      {#if st.mode === 'docker'}
        <p class="mt-1 text-xs text-muted-foreground">
          {$t('upd.stagedDocs')}
          <a class="underline" href="https://github.com/holai-org/holai/blob/main/docs/deployment.md#software-updates--rollback" target="_blank" rel="noreferrer">docs/deployment.md</a>
        </p>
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

    <!-- recent releases: install ANY published version (downgrades included,
         the core gates on the image) — paged, newest first -->
    {#if relItems.length > 0}
      <div class="mt-4">
        <div class="text-sm font-medium">{$t('upd.recentTitle')}</div>
        <div class="mt-1 space-y-1">
          {#each relItems as rel (rel.version)}
            <div class="flex items-center gap-2 text-xs">
              <span class="w-40 shrink-0 text-muted-foreground">{rel.publishedAt ? new Date(rel.publishedAt).toLocaleString() : ''}</span>
              <span class="font-mono">{rel.version}</span>
              {#if rel.version === st.current}
                <Badge variant="secondary">{$t('upd.chipInstalled')}</Badge>
              {:else if newerThanInstalled(rel.version)}
                <Badge variant="secondary">{$t('upd.chipNewer')}</Badge>
              {:else}
                <Badge variant="outline">{$t('upd.chipOlder')}</Badge>
              {/if}
              {#if rel.url}
                <a class="text-muted-foreground underline" href={rel.url} target="_blank" rel="noreferrer">{$t('upd.openRelease')}</a>
              {/if}
              {#if rel.version !== st.current}
                <Button
                  variant="ghost"
                  size="sm"
                  class="ml-auto"
                  disabled={busy || Boolean(st.staged) || st.status?.STATE === 'running'}
                  onclick={() => { pendingVersion = rel.version; confirmOpen = true; }}
                >
                  {$t('upd.installThis')}
                </Button>
              {/if}
            </div>
          {/each}
        </div>
        <div class="mt-2 flex items-center justify-center gap-2 text-sm">
          <Button variant="outline" size="sm" onclick={() => loadReleases(relPage - 1)} disabled={relPage === 0}>{$t('upd.prev')}</Button>
          <span class="text-muted-foreground">{$t('upd.pageOf').replace('{n}', String(relPage + 1))}</span>
          <Button variant="outline" size="sm" onclick={() => loadReleases(relPage + 1)} disabled={!relHasMore}>{$t('upd.next')}</Button>
        </div>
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

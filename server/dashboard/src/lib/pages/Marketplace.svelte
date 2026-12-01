<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../api';
  import { toast } from '../stores';
  import { t } from '../i18n';
  import { applyPluginUpdate, applyPluginUpdateAck } from '../pluginOps';
  import Badge from '../ui/badge.svelte';
  import Button from '../ui/button.svelte';
  import Card from '../ui/card.svelte';
  import Dialog from '../ui/dialog.svelte';
  import Input from '../ui/input.svelte';
  import Tabs from '../ui/tabs.svelte';

  let tab = $state<'browse' | 'updates'>('browse');
  let query = $state('');
  let searching = $state(false);
  let results = $state<any[] | null>(null);
  let updates = $state<any[]>([]);
  let installing = $state<string | null>(null);

  let pendingApproval = $state<any>(null);
  let approvalOpen = $state(false);
  let approvalPkg = $state<any>(null);

  // unverified package: explicit "install at own risk" confirmation
  let riskOpen = $state(false);
  let riskPkg = $state<any>(null);

  let updatingBusy = $state<string | null>(null);

  onMount(() => loadUpdates());

  $effect(() => {
    if (tab === 'updates') loadUpdates();
  });

  async function loadUpdates() {
    try {
      updates = await api.get('/plugins/updates');
    } catch (err: any) {
      toast({ title: $t('mk.updatesFailed'), description: err.message, variant: 'destructive' });
    }
  }

  async function search() {
    searching = true;
    try {
      results = await api.get(`/registry/search?q=${encodeURIComponent(query)}&limit=12`);
    } catch (err: any) {
      toast({ title: $t('mk.searchFailed'), description: err.message, variant: 'destructive' });
      results = [];
    } finally {
      searching = false;
    }
  }

  function askInstall(pkg: any) {
    if (!pkg.trust) {
      riskPkg = pkg;
      riskOpen = true;
      return;
    }
    install(pkg);
  }

  async function install(pkg: any, approveScopes = false, acknowledgeRisk = false) {
    installing = pkg.name;
    try {
      const res = await api.post('/plugins/install', { package: pkg.name, version: pkg.version, approveScopes, acknowledgeRisk });
      if (res.status === 'approval-required') {
        pendingApproval = res;
        approvalPkg = pkg;
        approvalOpen = true;
      } else {
        toast({
          title: res.status === 'installed' ? $t('mk.installed') : $t('mk.updated'),
          description: `${res.plugin}${res.version ? ` v${res.version}` : ''} — ${$t('mk.checkUpdatesHint')}`,
        });
        await loadUpdates();
      }
    } catch (err: any) {
      toast({ title: $t('mk.installFailed'), description: err.message, variant: 'destructive' });
    } finally {
      installing = null;
    }
  }

  function approveInstall() {
    const res = pendingApproval;
    approvalOpen = false;
    pendingApproval = null;
    install({ ...approvalPkg, version: res.version }, true, riskPkg?.name === approvalPkg?.name);
  }

  function acceptRisk() {
    const pkg = riskPkg;
    riskOpen = false;
    riskPkg = null;
    install(pkg, false, true);
  }

  async function runUpdate(name: string, trust?: string | null) {
    updatingBusy = name;
    try {
      const fn = trust ? applyPluginUpdate : applyPluginUpdateAck;
      await fn(name, async (info) => {
        toast({
          title: $t('mk.approvalRequired'),
          description: `${$t('mk.newScopes')}: ${(info.newScopes ?? []).join(', ')}`,
        });
      });
      await loadUpdates();
    } catch (err: any) {
      toast({ title: $t('mk.updateFailed', { name }), description: err.message, variant: 'destructive' });
    } finally {
      updatingBusy = null;
    }
  }
</script>

<div class="space-y-4">
  <Tabs value={tab} items={[{ id: 'browse', label: 'Browse' }, { id: 'updates', label: 'Updates' }]} />

  {#if tab === 'browse'}
    <Card
      title="npm marketplace"
      description="Packages tagged with the holai-plugin keyword. Official = published in the holai-org npm scope; approved = vetted by the org; unverified = install at your own risk. Installation requires admin approval of the requested scopes."
    >
      <form class="flex gap-2" onsubmit={(e) => { e.preventDefault(); search(); }}>
        <Input placeholder="Search plugins…" bind:value={query} />
        <Button type="submit" disabled={searching}>{searching ? 'Searching…' : 'Search'}</Button>
      </form>

      <div class="mt-4 space-y-2">
        {#if results === null}
          <p class="text-sm text-muted-foreground">Type a query and press Search.</p>
        {:else if results.length === 0}
          <p class="text-sm text-muted-foreground">
            No packages found. Publish yours: name it <code>@holai-org/plugin-*</code> (official) or <code>holai-plugin-*</code> and add
            <code>"keywords": ["holai-plugin"]</code>.
          </p>
        {:else}
          {#each results as pkg (pkg.name)}
            <div class="flex items-start justify-between gap-3 rounded-md border p-3">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-medium">{pkg.name}</span>
                  <Badge variant="secondary">v{pkg.version}</Badge>
                  {#if pkg.trust === 'official'}
                    <Badge variant="default">{$t('mk.official')}</Badge>
                  {:else if pkg.trust === 'approved'}
                    <Badge variant="outline">{$t('mk.approved')}</Badge>
                  {:else}
                    <Badge variant="destructive">{$t('mk.unverified')}</Badge>
                  {/if}
                  {#if pkg.publisher}<span class="text-xs text-muted-foreground">by {pkg.publisher}</span>{/if}
                </div>
                <p class="mt-1 truncate text-sm text-muted-foreground">{pkg.description}</p>
                {#if pkg.links?.repository}
                  <a class="text-xs text-muted-foreground underline" href={pkg.links.repository} target="_blank" rel="noreferrer">repository</a>
                {/if}
              </div>
              <Button size="sm" disabled={installing === pkg.name} onclick={() => askInstall(pkg)}>
                {installing === pkg.name ? $t('mk.installing') : $t('mk.install')}
              </Button>
            </div>
          {/each}
        {/if}
      </div>
    </Card>
  {:else}
    <Card title="Available updates" description="Installed vs latest npm version">
      <div class="mb-3 flex justify-end">
        <Button size="sm" variant="outline" onclick={loadUpdates}>Check now</Button>
      </div>
      {#if updates.length === 0}
        <p class="text-sm text-muted-foreground">
          No npm-managed plugins yet — install something from the Browse tab.
        </p>
      {:else}
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="border-b text-left text-muted-foreground">
                <th class="h-10 px-2 font-medium">Plugin</th>
                <th class="h-10 px-2 font-medium">npm package</th>
                <th class="h-10 px-2 font-medium">Installed</th>
                <th class="h-10 px-2 font-medium">Latest</th>
                <th class="h-10 px-2 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody>
              {#each updates as u (u.name)}
                <tr class="border-b hover:bg-muted/50">
                  <td class="px-2 py-2 font-medium">
                    {u.name}
                    {#if u.trust === 'official'}<Badge variant="default" class="ml-1">{$t('mk.official')}</Badge>
                    {:else if u.trust === 'approved'}<Badge variant="outline" class="ml-1">{$t('mk.approved')}</Badge>
                    {:else}<Badge variant="destructive" class="ml-1">{$t('mk.unverified')}</Badge>{/if}
                  </td>
                  <td class="px-2 py-2 font-mono text-xs">{u.npmName}</td>
                  <td class="px-2 py-2">{u.installed}</td>
                  <td class="px-2 py-2">
                    {#if u.error}
                      <Badge variant="outline" title={u.error}>unknown</Badge>
                    {:else}
                      {u.latest}
                    {/if}
                  </td>
                  <td class="px-2 py-2 text-right">
                    {#if u.updateAvailable}
                      {#if u.major}<Badge variant="destructive" class="mr-2">major</Badge>{/if}
                      <Button size="sm" disabled={updatingBusy === u.name} onclick={() => runUpdate(u.name, u.trust)}>
                        {updatingBusy === u.name ? 'Updating…' : 'Update'}
                      </Button>
                    {:else}
                      <span class="text-muted-foreground">up to date</span>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </Card>
  {/if}
</div>

<Dialog
  bind:open={approvalOpen}
  title="Permission escalation requires approval"
  description={`"${approvalPkg?.name}" (v${pendingApproval?.version}) requests the following scopes:`}
>
  <div class="flex flex-wrap gap-1">
    {#each pendingApproval?.requestedScopes ?? [] as s}<Badge variant="destructive">{s}</Badge>{/each}
  </div>
  <footer>
    <Button variant="ghost" size="sm" onclick={() => (approvalOpen = false)}>Cancel</Button>
    <Button size="sm" onclick={approveInstall}>Approve & install</Button>
  </footer>
</Dialog>

<!-- unverified package: the org neither publishes nor has vetted it — explicit own-risk consent -->
<Dialog
  bind:open={riskOpen}
  title={$t('mk.riskTitle')}
  description={$t('mk.riskBody', { pkg: riskPkg?.name ?? '' })}
>
  <p class="text-sm text-muted-foreground">{$t('mk.riskHint')}</p>
  <footer>
    <Button variant="ghost" size="sm" onclick={() => (riskOpen = false)}>{$t('common.cancel')}</Button>
    <Button variant="destructive" size="sm" onclick={acceptRisk}>{$t('mk.riskAccept')}</Button>
  </footer>
</Dialog>

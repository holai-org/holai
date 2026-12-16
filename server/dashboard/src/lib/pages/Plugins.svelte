<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../api';
  import { t } from '../i18n';
  import { toast, go, refreshUiPlugins } from '../stores';
  import { applyPluginUpdate } from '../pluginOps';
  import Badge from '../ui/badge.svelte';
  import Button from '../ui/button.svelte';
  import Card from '../ui/card.svelte';
  import Dialog from '../ui/dialog.svelte';
  import Input from '../ui/input.svelte';

  let plugins = $state<any[]>([]);
  let updates = $state<Record<string, any>>({});
  let busy = $state<string | null>(null);
  let q = $state('');

  // quick search: filter the installed list by (fuzzy, lowercase) name
  const shown = $derived.by(() => {
    const want = q.trim().toLowerCase();
    if (!want) return plugins;
    return plugins.filter((p) => p.name.toLowerCase().includes(want));
  });

  let confirmOpen = $state(false);
  let confirmAction = $state<null | { action: 'rollback' | 'update' | 'disable'; name: string; major?: boolean; from?: string; to?: string }>(null);
  let approvalPayload = $state<any>(null);
  let approvalOpen = $state(false);
  let approvalFor = $state('');

  onMount(refresh);

  async function refresh() {
    try {
      plugins = await api.get('/plugins');
    } catch (err: any) {
      toast({ title: 'Failed to load plugins', description: err.message, variant: 'destructive' });
    }
    try {
      const list = await api.get('/plugins/updates');
      updates = Object.fromEntries(list.map((u: any) => [u.name, u]));
    } catch {
      /* non-admin or offline */
    }
    refreshUiPlugins();
  }

  async function toggle(p: any) {
    busy = `${p.name}:toggle`;
    try {
      await api.post(`/plugins/${p.name}/${p.enabled ? 'disable' : 'enable'}`);
      await refresh();
    } catch (err: any) {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    } finally {
      busy = null;
    }
  }

  function runDisable(name: string) {
    confirmAction = { action: 'disable', name };
    confirmOpen = true;
  }

  function awaitApproval(info: any): Promise<void> {
    approvalFor = info.plugin;
    approvalPayload = info;
    approvalOpen = true;
    return Promise.resolve(); // continues via the dialog's approve() handler
  }

  function approve() {
    const name = approvalFor;
    approvalOpen = false;
    approvalPayload = null;
    busy = `${name}:update`;
    api
      .post(`/plugins/${name}/apply-update`, { approveScopes: true })
      .then(async (res) => {
        toast({ title: 'Plugin updated', description: `${res.plugin}: ${res.from} → ${res.to}` });
        await refresh();
      })
      .catch((err: any) => {
        toast({ title: 'Update failed', description: err.message, variant: 'destructive' });
        refresh();
      })
      .finally(() => (busy = null));
  }

  async function runUpdate(name: string, major?: boolean) {
    confirmAction = { action: 'update', name, major };
    confirmOpen = true;
  }

  async function runRollback(name: string) {
    confirmAction = { action: 'rollback', name };
    confirmOpen = true;
  }

  async function doConfirmed() {
    if (!confirmAction) return;
    const { action, name } = confirmAction;
    confirmOpen = false;
    confirmAction = null;
    busy = `${name}:${action === 'disable' ? 'toggle' : action}`;
    try {
      if (action === 'update') {
        await applyPluginUpdate(name, awaitApproval);
        await refresh();
      } else if (action === 'disable') {
        await api.post(`/plugins/${name}/disable`);
        toast({ title: 'Plugin disabled', description: `${name} — re-enable it any time from this screen.` });
        await refresh();
      } else {
        const res = await api.post(`/plugins/${name}/rollback`);
        toast({ title: 'Rolled back', description: `${res.plugin}: ${res.from} → ${res.to}` });
        await refresh();
      }
    } catch (err: any) {
      toast({ title: `${action} failed`, description: err.message, variant: 'destructive' });
      refresh();
    } finally {
      busy = null;
    }
  }
</script>

<Card title="Installed plugins" description="Click a name for manifest, migrations and audit trail">
  <div class="mb-3 flex flex-wrap items-center gap-2">
    <Input
      class="w-full sm:max-w-[240px]"
      bind:value={q}
      placeholder={$t('pl.filter')}
      aria-label={$t('pl.filter')}
      onkeydown={(e) => { if (e.key === 'Escape') q = ''; }}
    />
    <Button size="sm" variant="outline" class="sm:ml-auto" onclick={refresh}>Refresh</Button>
  </div>
  <div class="overflow-x-auto">
    <table class="w-full text-sm">
      <thead>
        <tr class="border-b text-left text-muted-foreground">
          <th class="h-10 px-2 font-medium">Name</th>
          <th class="h-10 px-2 font-medium">Version</th>
          <th class="h-10 px-2 font-medium">Update</th>
          <th class="h-10 px-2 font-medium">Status</th>
          <th class="h-10 px-2 font-medium">Scopes</th>
          <th class="h-10 px-2 font-medium">minRole</th>
          <th class="h-10 px-2 text-right font-medium">Actions</th>
        </tr>
      </thead>
      <tbody>
        {#each shown as p (p.name)}
          <tr class="border-b hover:bg-muted/50">
            <td class="px-2 py-2">
              <button class="font-medium underline-offset-2 hover:underline" onclick={() => go(`plugins/${p.name}`)}>
                {p.name}
              </button>
            </td>
            <td class="px-2 py-2">{p.version ?? '—'}</td>
            <td class="px-2 py-2">
              {#if !p.npmManaged}
                <!-- bundled core plugin / pure local plugin: no npm package,
                     it updates with the core (or by hand) -->
                <Badge variant="outline">{$t('mk.bundled')}</Badge>
              {:else if updates[p.name]?.updateAvailable}
                {#if updates[p.name].major}
                  <Badge variant="destructive">major → {updates[p.name].latest}</Badge>
                {:else}
                  <Badge>→ {updates[p.name].latest}</Badge>
                {/if}
              {:else}
                <span class="text-muted-foreground">latest</span>
              {/if}
            </td>
            <td class="px-2 py-2">
              {#if p.error}
                <Badge variant="destructive" title={p.error}>load error</Badge>
              {:else if p.enabled}
                <Badge variant="success" class="rounded-full">enabled</Badge>
              {:else}
                <Badge variant="destructive" class="rounded-full">disabled</Badge>
              {/if}
            </td>
            <td class="px-2 py-2">
              <div class="flex flex-wrap gap-1">
                {#each p.scopes as s}<Badge variant="outline">{s}</Badge>{/each}
              </div>
            </td>
            <td class="px-2 py-2">{p.minRole ?? 'any'}</td>
            <td class="px-2 py-2">
              <div class="flex justify-end gap-1">
                {#if p.hasUi}
                  <Button size="sm" variant="outline" onclick={() => go(`pui/${p.name}`)}>Open UI</Button>
                {/if}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy === `${p.name}:toggle`}
                  onclick={() => (p.enabled ? runDisable(p.name) : toggle(p))}
                >
                  {p.enabled ? 'Disable' : 'Enable'}
                </Button>
                {#if updates[p.name]?.updateAvailable}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === `${p.name}:update`}
                    onclick={() => runUpdate(p.name, updates[p.name]?.major)}
                  >
                    Update
                  </Button>
                {/if}
                {#if p.hasVersions}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy === `${p.name}:rollback`}
                    onclick={() => runRollback(p.name)}
                  >
                    Rollback
                  </Button>
                {/if}
              </div>
            </td>
          </tr>
        {/each}
        {#if !shown.length}
          <tr>
            <td class="px-2 py-4 text-muted-foreground" colspan="7">{$t('pl.noMatch')}</td>
          </tr>
        {/if}
      </tbody>
    </table>
  </div>
</Card>

<!-- major version / explicit confirmation -->
<Dialog
  bind:open={confirmOpen}
  title="Confirm plugin action"
  description={confirmAction?.action === 'disable'
    ? `Disable "${confirmAction.name}"? Its tool stops answering (the assistant can no longer use it) and its admin page disappears until you enable it again.`
    : confirmAction?.action === 'rollback'
      ? `Roll ${confirmAction.name} back to the previous version stored in .versions?`
      : confirmAction?.major
        ? `${confirmAction.name} → ${updates[confirmAction.name]?.latest} is a MAJOR version bump — review the changelog before continuing.`
        : `Apply the update for ${confirmAction?.name}?`}
>
  <footer>
    <Button variant="ghost" size="sm" onclick={() => (confirmOpen = false)}>Cancel</Button>
    <Button size="sm" onclick={doConfirmed}>{confirmAction?.action === 'disable' ? 'Disable' : 'Continue'}</Button>
  </footer>
</Dialog>

<!-- permission escalation approval -->
<Dialog
  bind:open={approvalOpen}
  title="Permission escalation requires approval"
  description={`The new version of "${approvalFor}" requests additional scopes.`}
>
  <div>
    <p class="font-medium">New scopes:</p>
    <div class="mt-1 flex flex-wrap gap-1">
      {#each approvalPayload?.newScopes ?? [] as s}<Badge variant="destructive">{s}</Badge>{/each}
    </div>
    <p class="mt-3 font-medium">Full list after update:</p>
    <div class="mt-1 flex flex-wrap gap-1">
      {#each approvalPayload?.requestedScopes ?? [] as s}<Badge variant="outline">{s}</Badge>{/each}
    </div>
  </div>
  <footer>
    <Button variant="ghost" size="sm" onclick={() => (approvalOpen = false)}>Cancel</Button>
    <Button size="sm" onclick={approve}>Approve & update</Button>
  </footer>
</Dialog>

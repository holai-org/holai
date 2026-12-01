<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../api';
  import { go } from '../stores';
  import Badge from '../ui/badge.svelte';
  import Button from '../ui/button.svelte';
  import Card from '../ui/card.svelte';

  let { name }: { name: string } = $props();

  let manifest = $state<any>(null);
  let migrations = $state<any[]>([]);
  let audit = $state<any[]>([]);
  let loadError = $state('');

  onMount(load);

  async function load() {
    loadError = '';
    try {
      manifest = await api.get(`/plugins/${name}/manifest`);
    } catch (err: any) {
      loadError = err.message;
      return;
    }
    try {
      migrations = await api.get(`/plugins/${name}/migrations`);
    } catch {
      migrations = [];
    }
    try {
      const rows = await api.get('/audit?limit=200');
      audit = rows.filter((r: any) => r.tool === name || r.args?.plugin === name).slice(0, 30);
    } catch {
      audit = [];
    }
  }

  function pretty(json: any) {
    return JSON.stringify(json, null, 2);
  }
</script>

{#if loadError}
  <Card title={`Plugin "${name}"`} description="Failed to load">
    <p class="text-sm text-destructive">{loadError}</p>
    <Button class="mt-3" size="sm" variant="outline" onclick={() => go('plugins')}>← Back to plugins</Button>
  </Card>
{:else}
  <div class="space-y-4">
    <Card title={name} description="Manifest viewer, migration status and audit trail">
      <div class="flex items-center gap-2">
        <Badge variant="secondary">v{manifest?.version ?? '?'}</Badge>
        {#each manifest?.permissions?.scopes ?? [] as s}<Badge variant="outline">{s}</Badge>{/each}
        {#if manifest?.permissions?.minRole}<Badge>minRole: {manifest.permissions.minRole}</Badge>{/if}
        <Button class="ml-auto" size="sm" variant="ghost" onclick={() => go('plugins')}>← Back</Button>
      </div>
    </Card>

    <Card title="manifest.json">
      <pre class="max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs">{pretty(manifest)}</pre>
    </Card>

    <Card title="Migrations" description="Applied on activation; tracked in .plugin-state.json">
      {#if migrations.length === 0}
        <p class="text-sm text-muted-foreground">No migrations folder.</p>
      {:else}
        <ul class="space-y-1 text-sm">
          {#each migrations as m (m.file)}
            <li class="flex items-center justify-between border-b pb-1">
              <span class="font-mono">{m.file}</span>
              {#if m.applied}<Badge variant="secondary">applied</Badge>{:else}<Badge variant="outline">pending</Badge>{/if}
            </li>
          {/each}
        </ul>
      {/if}
    </Card>

    <Card title="Recent audit entries" description="Tool calls and system operations for this plugin">
      {#if audit.length === 0}
        <p class="text-sm text-muted-foreground">Nothing recorded yet.</p>
      {:else}
        <ul class="space-y-1 text-sm">
          {#each audit as r (r.ts)}
            <li class="flex items-center gap-2 border-b pb-1">
              <span class="text-xs text-muted-foreground">{new Date(r.ts).toLocaleString()}</span>
              <Badge variant="outline">{r.tool}</Badge>
              <span>{r.username}</span>
              {#if r.success}<Badge variant="secondary">ok</Badge>{:else}<Badge variant="destructive" title={r.error}>failed</Badge>{/if}
              <span class="ml-auto text-xs text-muted-foreground">{r.durationMs} ms</span>
            </li>
          {/each}
        </ul>
      {/if}
    </Card>
  </div>
{/if}

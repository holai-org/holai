<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../api';
  import { toast } from '../stores';
  import Badge from '../ui/badge.svelte';
  import Button from '../ui/button.svelte';
  import Card from '../ui/card.svelte';
  import Input from '../ui/input.svelte';

  const PAGE_SIZE = 200;
  const EXPORT_PAGE = 1000;
  const EXPORT_MAX = 20000;

  let rows = $state<any[]>([]);
  let filterUser = $state('');
  let filterTool = $state('');
  // tool filter mode: checked = show only this tool, unchecked = hide it
  let includeTool = $state(true);
  let filterFrom = $state('');
  let filterTo = $state('');
  let page = $state(0);
  let hasMore = $state(false);
  let loading = $state(false);
  // audit ring retention (days) — admin-editable, persisted on the core
  let retentionDays = $state(30);
  let savingRetention = $state(false);

  onMount(async () => {
    apply(0);
    try {
      retentionDays = (await api.get('/audit/retention')).days ?? 30;
    } catch { /* older core without the endpoint — keep the default display */ }
  });

  async function saveRetention() {
    savingRetention = true;
    try {
      retentionDays = (await api.put('/audit/retention', { days: retentionDays })).days;
      toast({ title: `Retention set to ${retentionDays} days — older entries pruned.` });
    } catch (err: any) {
      toast({ title: 'Failed to set retention', description: err.message, variant: 'destructive' });
    } finally {
      savingRetention = false;
    }
  }

  function buildParams(limit: number, offset: number) {
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (filterUser) params.set('user', filterUser);
    if (filterTool) {
      params.set('tool', filterTool);
      if (!includeTool) params.set('toolExclude', '1');
    }
    // datetime-local values are local time — send proper ISO with timezone
    if (filterFrom) params.set('from', new Date(filterFrom).toISOString());
    if (filterTo) params.set('to', new Date(filterTo).toISOString());
    return params;
  }

  async function apply(p = 0) {
    loading = true;
    try {
      // one extra row probes whether a next page exists
      const params = buildParams(PAGE_SIZE + 1, p * PAGE_SIZE);
      const all = await api.get(`/audit?${params.toString()}`);
      hasMore = all.length > PAGE_SIZE;
      rows = all.slice(0, PAGE_SIZE);
      page = p;
    } catch (err: any) {
      toast({ title: 'Failed to load audit log', description: err.message, variant: 'destructive' });
    } finally {
      loading = false;
    }
  }


  async function fetchAll() {
    const all: any[] = [];
    let offset = 0;
    while (all.length < EXPORT_MAX) {
      const batch = await api.get(`/audit?${buildParams(EXPORT_PAGE, offset).toString()}`);
      all.push(...batch);
      if (batch.length < EXPORT_PAGE) break;
      offset += EXPORT_PAGE;
    }
    return all;
  }

  function toCsv(list: any[]) {
    const header = ['ts', 'user', 'role', 'tool', 'args', 'success', 'durationMs', 'result', 'error'];
    return [header, ...list.map((r) => [r.ts, r.username, r.role, r.tool, JSON.stringify(r.args ?? ''), String(r.success), String(r.durationMs ?? ''), JSON.stringify(r.result ?? ''), r.error ?? ''])]
      .map((cells) => cells.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
      .join('\n');
  }

  async function exportCsv() {
    loading = true;
    try {
      const all = await fetchAll();
      const url = URL.createObjectURL(new Blob([toCsv(all)], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = 'holai-audit.csv';
      a.click();
      URL.revokeObjectURL(url);
      toast({ title: `Exported ${all.length} entries` });
    } catch (err: any) {
      toast({ title: 'Failed to export', description: err.message, variant: 'destructive' });
    } finally {
      loading = false;
    }
  }

  function preview(obj: any) {
    return JSON.stringify(obj ?? {});
  }
</script>

<Card
  title="Audit log"
  description="Who ran what, when, with which arguments and what came back."
>
  <div class="flex flex-wrap items-end gap-2">
    <label class="flex flex-col gap-1 text-xs text-muted-foreground">
      <span class="flex items-center gap-1">
        <input type="checkbox" bind:checked={includeTool} class="h-3.5 w-3.5" />
        {includeTool ? 'search tool' : 'exclude tool'}
      </span>
      <Input placeholder="tool" bind:value={filterTool} class="max-w-40" />
    </label>
    <Input placeholder="user" bind:value={filterUser} class="max-w-40" />
    <label class="flex flex-col gap-1 text-xs text-muted-foreground">
      From
      <Input type="datetime-local" bind:value={filterFrom} class="max-w-52" />
    </label>
    <label class="flex flex-col gap-1 text-xs text-muted-foreground">
      To
      <Input type="datetime-local" bind:value={filterTo} class="max-w-52" />
    </label>
    <Button onclick={() => apply(0)} disabled={loading}>{loading ? 'Loading…' : 'Apply'}</Button>
    <label class="flex flex-col gap-1 text-xs text-muted-foreground">
      Keep entries (days)
      <span class="flex items-center gap-1">
        <Input type="number" min="1" max="365" bind:value={retentionDays} class="max-w-20" />
        <Button variant="outline" size="sm" onclick={saveRetention} disabled={savingRetention}>
          {savingRetention ? 'Saving…' : 'Save'}
        </Button>
      </span>
    </label>
    <Button variant="outline" size="sm" class="ml-auto" onclick={exportCsv} disabled={loading}>Export CSV</Button>
  </div>

  <div class="mt-4 max-h-[32rem] overflow-auto rounded-md border">
    <table class="w-full text-sm">
      <thead class="sticky top-0 bg-muted/80 backdrop-blur">
        <tr class="border-b text-left text-muted-foreground">
          <th class="h-9 px-2 font-medium">When</th>
          <th class="h-9 px-2 font-medium">User</th>
          <th class="h-9 px-2 font-medium">Tool</th>
          <th class="h-9 px-2 font-medium">Args</th>
          <th class="h-9 px-2 font-medium">Result</th>
          <th class="h-9 px-2 text-right font-medium">Duration</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as r, i (i)}
          <tr class="border-b hover:bg-muted/50">
            <td class="px-2 py-2 whitespace-nowrap text-xs">{new Date(r.ts).toLocaleString()}</td>
            <td class="px-2 py-2">{r.username} <span class="text-xs text-muted-foreground">({r.role})</span></td>
            <td class="px-2 py-2"><Badge variant="outline">{r.tool}</Badge></td>
            <td class="max-w-56 truncate px-2 py-2 font-mono text-xs" title={preview(r.args)}>{preview(r.args)}</td>
            <td class="max-w-56 truncate px-2 py-2 font-mono text-xs" title={r.success ? preview(r.result) : (r.error ?? '')}>
              {#if r.success}
                <span class="mr-1 inline-flex"><Badge variant="secondary">ok</Badge></span>{preview(r.result)}
              {:else}
                <span class="mr-1 inline-flex" title={r.error}><Badge variant="destructive">failed</Badge></span>{r.error ?? ''}
              {/if}
            </td>
            <td class="px-2 py-2 text-right text-xs text-muted-foreground">{r.durationMs ?? ''}</td>
          </tr>
        {:else}
          <tr><td colspan="6" class="px-2 py-4 text-center text-muted-foreground">No entries for the current filters.</td></tr>
        {/each}
      </tbody>
    </table>
  </div>

  <div class="mt-3 flex items-center justify-center gap-2 text-sm">
    <Button variant="outline" size="sm" onclick={() => apply(page - 1)} disabled={loading || page === 0}>Prev</Button>
    <span class="text-muted-foreground">Page {page + 1}{hasMore ? '+' : ''}</span>
    <Button variant="outline" size="sm" onclick={() => apply(page + 1)} disabled={loading || !hasMore}>Next</Button>
  </div>
</Card>

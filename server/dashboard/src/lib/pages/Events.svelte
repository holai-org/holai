<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../api';
  import { toast } from '../stores';
  import Badge from '../ui/badge.svelte';
  import Button from '../ui/button.svelte';
  import Card from '../ui/card.svelte';
  import Input from '../ui/input.svelte';

  type Rule = {
    id: string;
    priority: 'moderate' | 'alarm';
    enabled?: boolean;
    type?: string;
    source?: string;
    text?: string;
  };

  type RecentEvent = {
    id: number;
    ts: string;
    type: string;
    priority: string;
    text: string;
    source?: string;
    params?: string;
  };

  const PRIORITY_LABEL: Record<string, string> = {
    normal: 'normal — nothing special',
    moderate: 'moderate — notification on the phones',
    alarm: 'alarm — phone siren + the speaker speaks',
  };

  let rules = $state<Rule[]>([]);
  let recent = $state<RecentEvent[]>([]);
  let loading = $state(false);

  // recent-list filters (client side — the ring is ~200 entries)
  let fType = $state('');
  let fSource = $state('');
  let fText = $state('');
  let fPriority = $state('');

  const filtered = $derived(
    recent.filter((e) => {
      if (fType && !(e.type ?? '').toLowerCase().includes(fType.toLowerCase())) return false;
      if (fSource && !(e.source ?? '').toLowerCase().includes(fSource.toLowerCase())) return false;
      if (fPriority && e.priority !== fPriority) return false;
      if (fText) {
        const hay = `${e.type} ${e.source} ${e.text} ${e.params}`.toLowerCase();
        if (!hay.includes(fText.toLowerCase())) return false;
      }
      return true;
    })
  );

  // new-rule draft
  let dType = $state('');
  let dSource = $state('');
  let dText = $state('');
  let dPriority = $state<'moderate' | 'alarm'>('moderate');

  async function load() {
    loading = true;
    try {
      const [r, rec] = await Promise.all([api.get('/events/priorities'), api.get('/events/recent')]);
      rules = r.rules ?? [];
      recent = rec.events ?? [];
    } catch (err: any) {
      toast({ title: 'Failed to load event settings', description: err.message, variant: 'destructive' });
    } finally {
      loading = false;
    }
  }

  onMount(() => load());

  async function addRule() {
    const rule: Rule = { id: '', priority: dPriority };
    if (dType.trim()) rule.type = dType.trim();
    if (dSource.trim()) rule.source = dSource.trim();
    if (dText.trim()) rule.text = dText.trim();
    if (!rule.type && !rule.source && !rule.text) {
      toast({ title: 'A rule needs at least one match field', variant: 'destructive' });
      return;
    }
    try {
      const next = [...rules, rule];
      const res = await api.put('/events/priorities', { rules: next });
      rules = res.rules ?? [];
      dType = '';
      dSource = '';
      dText = '';
      dPriority = 'moderate';
      toast({ title: 'Rule saved' });
    } catch (err: any) {
      toast({ title: 'Failed to save', description: err.message, variant: 'destructive' });
    }
  }

  async function removeRule(id: string) {
    try {
      const res = await api.put('/events/priorities', { rules: rules.filter((r) => r.id !== id) });
      rules = res.rules ?? [];
    } catch (err: any) {
      toast({ title: 'Failed to save', description: err.message, variant: 'destructive' });
    }
  }

  async function toggleRule(rule: Rule) {
    try {
      const res = await api.put('/events/priorities', {
        rules: rules.map((r) => (r.id === rule.id ? { ...r, enabled: r.enabled === false } : r)),
      });
      rules = res.rules ?? [];
    } catch (err: any) {
      toast({ title: 'Failed to save', description: err.message, variant: 'destructive' });
    }
  }

  /** prefill the draft from a past event (events happen in the future —
   *  history is how you name one that already occurred) */
  function markEvent(e: RecentEvent) {
    dType = e.type ?? '';
    dSource = e.source ?? '';
    dText = e.text?.slice(0, 120) ?? '';
    dPriority = e.priority === 'alarm' ? 'alarm' : 'moderate';
  }
</script>

<Card
  title="Event priorities"
  description="Tag the events this home will push: moderate = a notification on the phones (person on camera), alarm = the phones play a siren even in the background and the speaker speaks the message (fire, gas, water). Events only happen in the future, so rules are manual — match the event type, its source and/or a text fragment; the first matching rule wins."
>
  <!-- rules list -->
  <div class="mt-2 space-y-2">
    {#if rules.length === 0}
      <p class="text-sm text-muted-foreground">No rules yet — every event is "normal".</p>
    {/if}
    {#each rules as r (r.id)}
      <div class="flex flex-wrap items-center gap-2 rounded-md border p-2">
        <Badge variant={r.priority === 'alarm' ? 'destructive' : 'secondary'}>{r.priority}</Badge>
        {#if r.type}<span class="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">type: {r.type}</span>{/if}
        {#if r.source}<span class="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">source: {r.source}</span>{/if}
        {#if r.text}<span class="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">text: {r.text}</span>{/if}
        <span class="ml-auto flex items-center gap-2">
          <label class="flex items-center gap-1 text-xs text-muted-foreground">
            <input type="checkbox" checked={r.enabled !== false} onchange={() => toggleRule(r)} />
            enabled
          </label>
          <Button variant="outline" size="sm" onclick={() => removeRule(r.id)}>Remove</Button>
        </span>
      </div>
    {/each}
  </div>

  <!-- new rule -->
  <div class="mt-4 rounded-md border p-3">
    <div class="text-sm font-medium">New rule</div>
    <div class="mt-2 flex flex-wrap items-end gap-2">
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Event type
        <Input bind:value={dType} placeholder="notify" class="w-36" />
      </label>
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Source (plugin)
        <Input bind:value={dSource} placeholder="cameras" class="w-36" />
      </label>
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Text contains
        <Input bind:value={dText} placeholder="fire, person detected…" class="w-64" />
      </label>
      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        Priority
        <select bind:value={dPriority} class="h-9 rounded-md border bg-background px-3 text-sm">
          <option value="moderate">moderate</option>
          <option value="alarm">alarm</option>
        </select>
      </label>
      <Button onclick={addRule} disabled={loading}>Add rule</Button>
    </div>
  </div>

  <!-- recent events picker -->
  <div class="mt-4">
    <div class="text-sm font-medium">Recent events</div>
    <p class="text-xs text-muted-foreground">Mark one to prefill a rule — match it, choose the priority, add. Since the last restart (last 200).</p>
    <div class="mt-2 flex flex-wrap items-end gap-2">
      <Input placeholder="type" bind:value={fType} class="w-32" />
      <Input placeholder="source" bind:value={fSource} class="w-32" />
      <Input placeholder="search text / params" bind:value={fText} class="w-48" />
      <select bind:value={fPriority} class="h-9 rounded-md border bg-background px-3 text-sm">
        <option value="">any priority</option>
        <option value="normal">normal</option>
        <option value="moderate">moderate</option>
        <option value="alarm">alarm</option>
      </select>
    </div>
    <div class="mt-2 max-h-80 space-y-1 overflow-auto rounded-md border p-2">
      {#if recent.length === 0}
        <p class="text-sm text-muted-foreground">No events observed since the last restart.</p>
      {:else if filtered.length === 0}
        <p class="text-sm text-muted-foreground">No events match the current filters.</p>
      {/if}
      {#each filtered as e (e.id)}
        <div class="flex items-center gap-2 text-xs">
          <span class="w-40 shrink-0 text-muted-foreground">{new Date(e.ts).toLocaleString()}</span>
          <Badge variant="outline">{e.type}</Badge>
          {#if e.source}<span class="rounded bg-muted px-1.5 py-0.5 font-mono">{e.source}</span>{/if}
          {#if e.priority !== 'normal'}<Badge variant={e.priority === 'alarm' ? 'destructive' : 'secondary'}>{e.priority}</Badge>{/if}
          <span class="min-w-0 flex-1 truncate font-mono" title={`${e.text ?? ''}\n${e.params ?? ''}`}>{e.text || e.params || ''}</span>
          <Button variant="outline" size="sm" class="shrink-0" onclick={() => markEvent(e)}>Mark</Button>
        </div>
      {/each}
    </div>
  </div>
</Card>

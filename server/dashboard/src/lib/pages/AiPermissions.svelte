<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../api';
  import { toast } from '../stores';
  import Badge from '../ui/badge.svelte';
  import Button from '../ui/button.svelte';
  import Card from '../ui/card.svelte';

  type UserRow = { id: string; username: string; role: string };
  type CatalogTool = { name: string; description: string; control: string[]; controlDescription: string };

  type Mode = 'allow' | 'ask' | 'deny';
  type Modes = { provider: Record<string, Mode>; tool: Record<string, Mode>; device: Record<string, Mode>; scenario: Record<string, Mode> };

  const MODE_LABEL: Record<Mode, string> = {
    allow: 'always allow',
    ask: 'ask each time',
    deny: 'deny',
  };

  let users = $state<UserRow[]>([]);
  let providers = $state<string[]>([]);
  let tools = $state<CatalogTool[]>([]);
  let devices = $state<{ id: string; name?: string }[]>([]);
  let userId = $state('');
  let modes = $state<Modes>({ provider: {}, tool: {}, device: {}, scenario: {} });
  let loading = $state(false);

  async function loadUsers() {
    try {
      users = (await api.get('/users')) as UserRow[];
      if (!userId && users.length) userId = users[0].id;
    } catch (err: any) {
      toast({ title: 'Failed to load users', description: err.message, variant: 'destructive' });
    }
  }

  async function loadModes() {
    if (!userId) return;
    loading = true;
    try {
      const res = await api.get(`/permissions/${userId}`);
      modes = { provider: {}, tool: {}, device: {}, scenario: {}, ...(res.modes ?? {}) };
    } catch (err: any) {
      toast({ title: 'Failed to load permission modes', description: err.message, variant: 'destructive' });
    } finally {
      loading = false;
    }
  }

  async function loadCatalog() {
    try {
      const res = await api.get('/permissions/catalog');
      providers = res.providers ?? [];
      tools = res.tools ?? [];
    } catch (err: any) {
      toast({ title: 'Failed to load catalog', description: err.message, variant: 'destructive' });
    }
    try {
      const res = await api.get('/plugins/tuya/devices');
      devices = res.devices ?? [];
    } catch {
      devices = []; // no tuya cloud / plugin off — device rows simply stay empty
    }
  }

  onMount(async () => {
    await Promise.all([loadUsers(), loadCatalog()]);
    await loadModes();
  });

  function setMode(kind: keyof Modes, key: string, ev: Event) {
    const mode = (ev.currentTarget as HTMLSelectElement).value as Mode;
    api
      .put(`/permissions/${userId}`, { kind, key, mode })
      .then(() => {
        modes = { ...modes, [kind]: { ...modes[kind], [key]: mode } };
        toast({ title: 'Permission saved' });
      })
      .catch((err: any) => toast({ title: 'Failed to save', description: err.message, variant: 'destructive' }));
  }
</script>

{#snippet modeSelect(kind: keyof Modes, key: string)}
  <select
    class="h-8 rounded-md border bg-background px-2 text-xs"
    value={modes[kind]?.[key] ?? 'ask'}
    onchange={(ev: Event) => setMode(kind, key, ev)}
  >
    <option value="allow">{MODE_LABEL.allow}</option>
    <option value="ask">{MODE_LABEL.ask}</option>
    <option value="deny">{MODE_LABEL.deny}</option>
  </select>
{/snippet}

<Card
  title="AI permissions"
  description="What the AI may use on its own, per user: a subject is 'always allow' (runs freely), 'ask each time' (a confirmation dialog appears in the app / a spoken yes-no on the speaker — default) or 'deny' (the AI must not touch it at all). Subjects: external AI services (queries leaving the home), control actions of a tool, single controllable devices and single scenarios. User-authored logic (scenario auto-fires, chained steps) never asks."
>
  <div class="flex items-end gap-2">
    <label class="flex flex-col gap-1 text-xs text-muted-foreground">
      User
      <select
        class="h-9 w-56 rounded-md border bg-background px-3 text-sm"
        value={userId}
        onchange={(ev) => {
          userId = (ev.currentTarget as HTMLSelectElement).value;
          loadModes();
        }}
      >
        {#each users as u (u.id)}
          <option value={u.id}>{u.username} ({u.role})</option>
        {/each}
      </select>
    </label>
    <Button variant="outline" size="sm" onclick={loadModes} disabled={loading || !userId}>Reload</Button>
  </div>

  <!-- external providers -->
  <div class="mt-4">
    <div class="text-sm font-medium">External AI services</div>
    <p class="text-xs text-muted-foreground">Queries sent to these services leave the home — consent applies before the first byte goes out.</p>
    <div class="mt-2 space-y-1">
      {#each providers as p (p)}
        <div class="flex items-center gap-2 rounded-md border p-2 text-sm">
          <Badge variant="outline">{p}</Badge>
          <span class="text-xs text-muted-foreground">{modes.provider[p] ?? 'ask each time (default)'}</span>
          <span class="ml-auto">{@render modeSelect('provider', p)}</span>
        </div>
      {/each}
    </div>
  </div>

  <!-- tools with control actions -->
  <div class="mt-4">
    <div class="text-sm font-medium">Control actions</div>
    <p class="text-xs text-muted-foreground">Only the actuating actions of a tool are listed — read-only queries never ask. Tools marked "per device" confirm on the concrete device/scenario instead.</p>
    <div class="mt-2 max-h-72 space-y-1 overflow-auto rounded-md border p-2">
      {#each tools.filter((t) => t.control.length) as t (t.name)}
        <div class="flex items-center gap-2 rounded-md border p-2 text-sm">
          <Badge variant="outline">{t.name}</Badge>
          <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={t.controlDescription}>
            {t.controlDescription || t.control.join(', ')}
          </span>
          <span class="shrink-0">{@render modeSelect('tool', t.name)}</span>
        </div>
      {/each}
    </div>
  </div>

  <!-- devices -->
  <div class="mt-4">
    <div class="text-sm font-medium">Devices</div>
    <p class="text-xs text-muted-foreground">Per-device permission (from the tuya registry) — a control call on the device obeys this setting; without a device entry the tool's setting applies.</p>
    <div class="mt-2 max-h-72 space-y-1 overflow-auto rounded-md border p-2">
      {#if devices.length === 0}
        <p class="text-sm text-muted-foreground">No devices (tuya cloud unreachable or none paired).</p>
      {/if}
      {#each devices as d (d.id)}
        <div class="flex items-center gap-2 rounded-md border p-2 text-sm">
          <span class="min-w-0 flex-1 truncate">{d.name || d.id}</span>
          <span class="shrink-0">{@render modeSelect('device', d.id)}</span>
        </div>
      {/each}
    </div>
  </div>
</Card>

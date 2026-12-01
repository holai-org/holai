<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../api';
  import { toast } from '../stores';
  import Badge from '../ui/badge.svelte';
  import Button from '../ui/button.svelte';
  import Card from '../ui/card.svelte';
  import Dialog from '../ui/dialog.svelte';
  import Input from '../ui/input.svelte';
  import Select from '../ui/select.svelte';

  const ROLES = ['admin', 'user', 'guest', 'kid'];

  let users = $state<any[]>([]);
  let editOpen = $state(false);
  let editing = $state<any>(null); // null = create
  let form = $state<any>({});
  let deleteTarget = $state<any>(null);
  let deleteOpen = $state(false);
  let toolOptions = $state<string[]>([]);

  onMount(refresh);

  async function refresh() {
    try {
      users = await api.get('/users');
    } catch (err: any) {
      toast({ title: 'Failed to load users', description: err.message, variant: 'destructive' });
    }
  }

  /** installed + enabled tools for the multiselect (admin sees them all) */
  async function loadTools() {
    try {
      toolOptions = (await api.get('/tools')).map((t: any) => t.name);
    } catch {
      toolOptions = [];
    }
  }

  const selectedTools = $derived(
    String(form.allowedTools || '').split(',').map((s) => s.trim()).filter(Boolean)
  );
  /** stored values that are no longer installed stay visible (and removable) */
  const toolChoices = $derived([...new Set([...toolOptions, ...selectedTools])]);

  function toggleTool(name: string) {
    const cur = new Set(selectedTools);
    if (cur.has(name)) cur.delete(name);
    else cur.add(name);
    form.allowedTools = [...cur].join(',');
  }

  function openCreate() {
    editing = null;
    form = { username: '', password: '', role: 'user', allowedTools: '', quietEnabled: false, quietStart: 21, quietEnd: 7 };
    loadTools();
    editOpen = true;
  }

  function openEdit(u: any) {
    editing = u;
    form = {
      username: u.username,
      password: '',
      role: u.role,
      allowedTools: (u.allowedTools ?? []).join(','),
      quietEnabled: !!u.quietHours,
      quietStart: u.quietHours?.start ?? 21,
      quietEnd: u.quietHours?.end ?? 7,
    };
    loadTools();
    editOpen = true;
  }

  async function save() {
    const payload: any = {
      username: form.username?.trim(),
      password: form.password || undefined,
      role: form.role,
      allowedTools:
        typeof form.allowedTools === 'string' && form.allowedTools.trim()
          ? form.allowedTools.split(',').map((s: string) => s.trim()).filter(Boolean)
          : undefined,
      quietHours: form.quietEnabled ? { start: Number(form.quietStart), end: Number(form.quietEnd) } : undefined,
    };
    try {
      if (editing) {
        await api.put(`/users/${editing.id}`, payload);
        toast({ title: 'User updated', description: editing.username });
      } else {
        await api.post('/users', payload);
        toast({ title: 'User created', description: payload.username });
      }
      editOpen = false;
      await refresh();
    } catch (err: any) {
      toast({ title: 'Save failed', description: err.message, variant: 'destructive' });
    }
  }

  async function doDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    deleteTarget = null;
    try {
      await api.del(`/users/${target.id}`);
      toast({ title: 'User deleted', description: target.username });
      await refresh();
    } catch (err: any) {
      toast({ title: 'Delete failed', description: err.message, variant: 'destructive' });
    }
  }
</script>

<Card
  title="Users & roles"
  description="Household profiles: role determines the scopes; kid profiles can have quiet hours and a tool allow-list."
>
  <div class="mb-3 flex justify-end">
    <Button size="sm" onclick={openCreate}>New user</Button>
  </div>
  <div class="overflow-x-auto">
    <table class="w-full text-sm">
      <thead>
        <tr class="border-b text-left text-muted-foreground">
          <th class="h-10 px-2 font-medium">Username</th>
          <th class="h-10 px-2 font-medium">Role</th>
          <th class="h-10 px-2 font-medium">Allowed tools</th>
          <th class="h-10 px-2 font-medium">Quiet hours</th>
          <th class="h-10 px-2 text-right font-medium">Actions</th>
        </tr>
      </thead>
      <tbody>
        {#each users as u (u.id)}
          <tr class="border-b hover:bg-muted/50">
            <td class="px-2 py-2 font-medium">{u.username}</td>
            <td class="px-2 py-2">
              <Badge variant={u.role === 'admin' ? 'default' : 'secondary'}>{u.role}</Badge>
            </td>
            <td class="px-2 py-2 font-mono text-xs">{u.allowedTools?.join(', ') ?? '—'}</td>
            <td class="px-2 py-2">
              {#if u.quietHours}{u.quietHours.start}:00 – {u.quietHours.end}:00{:else}—{/if}
            </td>
            <td class="px-2 py-2">
              <div class="flex justify-end gap-1">
                <Button size="sm" variant="outline" onclick={() => openEdit(u)}>Edit</Button>
                <Button size="sm" variant="outline" class="text-destructive" onclick={() => ((deleteTarget = u), (deleteOpen = true))}>Delete</Button>
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
</Card>

<Dialog bind:open={editOpen} title={editing ? `Edit ${editing.username}` : 'Create user'}>
  <div class="grid gap-2">
    <Input placeholder="Username" bind:value={form.username} disabled={!!editing} />
    <Input
      type="password"
      placeholder={editing ? 'New password (optional)' : 'Password'}
      bind:value={form.password}
    />
    <Select bind:value={form.role}>
      {#each ROLES as r}<option value={r}>{r}</option>{/each}
    </Select>
    <div>
      <div class="mb-1 text-xs text-muted-foreground">Allowed tools (for kid profiles)</div>
      {#if toolChoices.length}
        <div class="max-h-44 overflow-y-auto rounded-md border border-border bg-background p-2">
          <div class="flex flex-wrap gap-1.5">
            {#each toolChoices as name (name)}
              <button
                type="button"
                onclick={() => toggleTool(name)}
                class={`rounded-full border px-2.5 py-1 text-xs font-mono transition-colors ${
                  selectedTools.includes(name)
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border text-muted-foreground hover:bg-muted'
                }`}
                title={name}
              >{name}</button>
            {/each}
          </div>
        </div>
        <div class="mt-1 text-xs text-muted-foreground">
          {selectedTools.length ? selectedTools.join(', ') : 'no tools selected'}
        </div>
      {:else}
        <Input placeholder="Allowed tools (comma separated)" bind:value={form.allowedTools} />
        <div class="mt-1 text-xs text-muted-foreground">tool list unavailable — enter names separated by commas</div>
      {/if}
    </div>
    <label class="flex items-center gap-2 text-sm">
      <input type="checkbox" bind:checked={form.quietEnabled} />
      Quiet hours (kid profile)
    </label>
    {#if form.quietEnabled}
      <div class="flex items-center gap-2">
        <Input type="number" min="0" max="23" bind:value={form.quietStart} />
        <span>–</span>
        <Input type="number" min="0" max="23" bind:value={form.quietEnd} />
      </div>
    {/if}
  </div>
  <footer>
    <Button variant="ghost" size="sm" onclick={() => (editOpen = false)}>Cancel</Button>
    <Button size="sm" onclick={save}>{editing ? 'Save' : 'Create'}</Button>
  </footer>
</Dialog>

<Dialog
  bind:open={deleteOpen}
  title="Delete user"
  description={deleteTarget ? `Remove "${deleteTarget.username}"? This cannot be undone.` : ''}
>
  <footer>
    <Button variant="ghost" size="sm" onclick={() => (deleteOpen = false)}>Cancel</Button>
    <Button variant="destructive" size="sm" onclick={doDelete}>Delete</Button>
  </footer>
</Dialog>

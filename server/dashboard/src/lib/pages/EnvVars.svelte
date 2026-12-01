<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../api';
  import { toast } from '../stores';
  import Button from '../ui/button.svelte';
  import Card from '../ui/card.svelte';
  import Dialog from '../ui/dialog.svelte';
  import Input from '../ui/input.svelte';

  let env = $state<Record<string, string>>({});
  let key = $state('');
  let value = $state('');
  let busy = $state(false);

  // removal: a confirm screen where the admin must TYPE the env name
  let confirmOpen = $state(false);
  let confirmKey = $state('');
  let typed = $state('');
  let busyDelete = $state(false);

  onMount(refresh);

  async function refresh() {
    try {
      env = await api.get('/settings/env');
    } catch (err: any) {
      toast({ title: 'Failed to load env variables', description: err.message, variant: 'destructive' });
    }
  }

  async function save() {
    if (!key.trim()) return;
    busy = true;
    try {
      await api.put('/settings/env', { [key.trim()]: value });
      key = '';
      value = '';
      await refresh();
      toast({ title: 'Environment variable saved' });
    } catch (err: any) {
      toast({ title: 'Save failed', description: err.message, variant: 'destructive' });
    } finally {
      busy = false;
    }
  }

  function askRemove(k: string) {
    confirmKey = k;
    typed = '';
    confirmOpen = true;
  }

  async function doRemove() {
    busyDelete = true;
    try {
      await api.del(`/settings/env/${encodeURIComponent(confirmKey)}`);
      confirmOpen = false;
      await refresh();
      toast({ title: `Environment variable ${confirmKey} removed` });
    } catch (err: any) {
      toast({ title: 'Remove failed', description: err.message, variant: 'destructive' });
    } finally {
      busyDelete = false;
    }
  }
</script>

<Card
  title="Environment variables"
  description="API keys and tool paths injected into the plugin context (ctx.env). Values are write-only — they can be replaced but never read back."
>
  <div class="overflow-hidden rounded-md border">
    <table class="w-full text-sm">
      <thead>
        <tr class="border-b bg-muted/50 text-left text-muted-foreground">
          <th class="h-9 px-3 font-medium">Key</th>
          <th class="h-9 px-3 font-medium">Value</th>
          <th class="h-9 w-24 px-3 font-medium"><span class="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        {#each Object.keys(env) as k (k)}
          <tr class="border-b last:border-0">
            <td class="px-3 py-2 font-mono">{k}</td>
            <td class="px-3 py-2 text-muted-foreground">{env[k]}</td>
            <td class="px-3 py-2 text-right">
              <Button variant="ghost" size="sm" class="text-destructive" onclick={() => askRemove(k)}>Remove</Button>
            </td>
          </tr>
        {:else}
          <tr>
            <td colspan="3" class="px-3 py-3 text-muted-foreground">
              No variables yet — e.g. <code>LIGHTS_CLI</code> for the example plugin, or API keys used by the AI provider.
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>

  <form class="mt-4 flex gap-2" onsubmit={(e) => { e.preventDefault(); save(); }}>
    <Input placeholder="KEY" bind:value={key} class="max-w-48 font-mono" />
    <Input placeholder="value" bind:value={value} />
    <Button type="submit" disabled={busy}>Save</Button>
  </form>
</Card>

<!-- type-the-name confirmation (env vars feed plugins — a stray click must not break them) -->
<Dialog bind:open={confirmOpen} title="Remove environment variable">
  <p class="text-sm text-muted-foreground">
    Remove <code class="font-mono text-foreground">{confirmKey}</code> from the home configuration?
    Plugins relying on it (API keys, tool paths) will lose it on their next call or restart.
    This cannot be undone. Type the name to confirm:
  </p>
  <Input
    placeholder="type the key name exactly"
    bind:value={typed}
    class="mt-2 font-mono"
    onkeydown={(e) => { if (e.key === 'Enter' && typed === confirmKey) doRemove(); }}
  />
  {#snippet footer()}
    <Button variant="ghost" size="sm" onclick={() => (confirmOpen = false)}>Cancel</Button>
    <Button variant="destructive" size="sm" disabled={typed !== confirmKey || busyDelete} onclick={doRemove}>
      Remove
    </Button>
  {/snippet}
</Dialog>

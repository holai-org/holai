<script lang="ts">
  import { onMount } from 'svelte';
  import QRCode from 'qrcode';
  import { api, ApiError } from '../api';
  import Badge from '../ui/badge.svelte';
  import Button from '../ui/button.svelte';
  import { toast } from '../stores';

  type Status = {
    enabled: boolean;
    connected: boolean;
    homeId: string | null;
    hubUrl: string | null;
    canPair: boolean;
    mode: string | null;
    activeTunnels: number;
    code: string | null;
  };

  let status: Status | null = $state(null);
  let hubUrl = $state('');
  let hubPubKey = $state('');
  let adminToken = $state('');
  let publicUrl = $state('');
  let enable = $state(false);
  let qrDataUrl = $state<string | null>(null);
  let busy = $state(false);

  async function refresh() {
    try {
      status = await api.get('/relay/status');
      hubUrl = status.hubUrl ?? hubUrl;
      if (status.mode === 'public') publicUrl = status.hubUrl ?? '';
      enable = status.enabled;
      qrDataUrl = status.code ? await QRCode.toDataURL(status.code, { width: 240 }) : null;
    } catch {
      toast({ title: 'could not load remote access status', variant: 'destructive' });
    }
  }

  onMount(() => {
    refresh();
    // live badge + QR: the hub session reconnects asynchronously (URL edits,
    // network blips); a one-shot fetch left the badge saying "reconnecting…"
    // forever and hid the QR until a manual full reload
    const poll = setInterval(refresh, 5000);
    return () => clearInterval(poll);
  });

  async function save() {
    busy = true;
    try {
      status = await api.put('/relay/config', { hubUrl, enabled: enable, hubPubKey, adminToken });
      qrDataUrl = status.code ? await QRCode.toDataURL(status.code, { width: 240 }) : null;
      toast({ title: 'saved' });
    } catch (e) {
      toast({ title: e instanceof ApiError ? e.message : 'save failed', variant: 'destructive' });
    } finally {
      busy = false;
    }
  }

  /** Register at the hub / rotate the home's pair key (hub-signs, home verifies).
   *  Rotation keeps the previous pair key alive at the hub (legacy grace):
   *  phones holding an old scanned code keep working and refresh themselves.
   *  `revoke` = hard cut: no legacy key, fresh E2E key — every previously
   *  scanned code stops working (lost/stolen phone), rescans required. */
  async function pair(rotate: boolean, revoke = false) {
    busy = true;
    try {
      status = await api.post('/relay/pair', { rotate, revoke, enabled: true });
      qrDataUrl = status?.code ? await QRCode.toDataURL(status.code, { width: 240 }) : null;
      toast({
        title: revoke
          ? 'revoked — previously scanned codes no longer work'
          : rotate
            ? 'pair key rotated (previous code keeps working)'
            : 'registered at the hub',
      });
    } catch (e) {
      toast({ title: e instanceof ApiError ? e.message : 'pairing failed', variant: 'destructive' });
    } finally {
      busy = false;
    }
  }

  /** Self-service pairing: register against a hosted public-mode hub. */
  async function pairPublic() {
    busy = true;
    try {
      status = await api.post('/relay/public-pair', { hubUrl: (publicUrl || hubUrl).trim() });
      qrDataUrl = status?.code ? await QRCode.toDataURL(status.code, { width: 240 }) : null;
      toast({ title: 'registered at the public hub' });
    } catch (e) {
      toast({ title: e instanceof ApiError ? e.message : 'public pairing failed', variant: 'destructive' });
    } finally {
      busy = false;
    }
  }

  async function copyCode() {
    if (status?.code) await navigator.clipboard.writeText(status.code);
    toast({ title: 'connection string copied' });
  }
</script>

<div class="space-y-4">
  <div class="flex items-center justify-between">
    <h1 class="text-lg font-semibold">Remote access</h1>
    {#if status}
      <Badge variant={status.connected ? 'default' : status.enabled ? 'secondary' : 'outline'}>
        {status.connected ? 'connected' : status.enabled ? 'reconnecting…' : 'off'}
      </Badge>
    {/if}
  </div>
  <p class="max-w-xl text-sm text-muted-foreground">
    Your holai core lives in the home LAN (behind NAT). To reach it from the
    internet, a small <em>hub</em> runs on a public VPS: the core keeps one <strong>outbound</strong> WebSocket to the hub,
    and your phone tunnels its API calls through it. No port forwarding in
    your router is needed; the hub sees no payloads.
  </p>

  <div class="max-w-xl space-y-3 rounded-lg border bg-background p-4">
    <label class="block text-sm font-medium" for="hub">Hub WebSocket URL</label>
    <input
      id="hub"
      bind:value={hubUrl}
      placeholder="wss://your-vps.example.com:8091"
      class="w-full rounded-md border bg-background px-3 py-2 text-sm"
    />
    <label class="flex items-center gap-2 text-sm">
      <input type="checkbox" bind:checked={enable} /> enabled
    </label>
    <div class="flex gap-2">
      <Button size="sm" onclick={save} disabled={busy}>Save</Button>
      <Button size="sm" variant="outline" onclick={() => pair(false)} disabled={busy}>Register / get pair key</Button>
      <Button size="sm" variant="outline" onclick={() => pair(true)} disabled={busy}>Rotate pair key</Button>
      <Button
        size="sm"
        variant="destructive"
        disabled={busy || !status?.homeId}
        onclick={() => {
          if (confirm('Revoke ALL previously scanned connection codes? Every phone must scan again (or visit the home LAN). Use when a phone was lost or stolen.'))
            pair(true, true);
        }}
      >
        Revoke old phones
      </Button>
    </div>
    {#if status}
      <p class="text-xs text-muted-foreground">
        home id: {status.homeId || '—'} · pairing: {status.mode === 'public' ? 'via public hub' : status.canPair ? 'ready' : 'paste hub credentials below'}
      </p>
    {/if}
  </div>

  <div class="max-w-xl space-y-3 rounded-lg border bg-background p-4">
    <h2 class="text-sm font-medium">Public hub — free remote access, no credentials</h2>
    <p class="text-xs text-muted-foreground">
      Run by a hub operator: paste just the hub address and click
      <em>Use public hub</em> — you get the QR code immediately. Your pair key
      and encryption key are generated on this machine and are never sent to
      the hub. Self-service instead of keys/servers to run; free places are
      limited by the operator.
    </p>
    <input
      bind:value={publicUrl}
      placeholder="wss://hub.holai.org"
      class="w-full rounded-md border bg-background px-3 py-2 text-sm"
    />
    <Button size="sm" variant="outline" onclick={pairPublic} disabled={busy}>Use public hub</Button>
  </div>

  <div class="max-w-xl space-y-3 rounded-lg border bg-background p-4">
    <h2 class="text-sm font-medium">Hub credentials (once per hub)</h2>
    <p class="text-xs text-muted-foreground">
      On the VPS read the hub's first-boot console output (or the stored
      <code>hub.json</code>): copy its <em>public key</em> and <em>admin
      token</em> here. The token is signed by the hub's private key — the home
      verifies it against the public key before pairing, the hub verifies it
      on every admin call. Without it nobody can register homes on the hub.
    </p>
    <input
      bind:value={hubPubKey}
      placeholder="hub public key (base64)"
      class="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs"
    />
    <input
      bind:value={adminToken}
      placeholder="hub admin token (v1:…:…)"
      class="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs"
    />
    <Button size="sm" variant="outline" onclick={save} disabled={busy}>Save credentials</Button>
  </div>

  {#if qrDataUrl && status?.code}
    <div class="flex items-start gap-4 rounded-lg border bg-background p-4">
      <img src={qrDataUrl} alt="connection QR code" width="160" height="160" class="rounded-md" />
      <div class="space-y-2 text-sm">
        <p class="font-medium">Scan with the holai app</p>
        <p class="text-muted-foreground">
          Client settings → Connect via QR code. The shown key is the pairing
          secret — keep it private; rotate it in case of doubt.
        </p>
        <code class="block max-w-xl overflow-x-auto rounded bg-muted px-2 py-1 text-xs">{status.code}</code>
        <Button size="sm" variant="outline" onclick={copyCode}>Copy string</Button>
      </div>
    </div>
  {/if}
</div>

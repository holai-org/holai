<script lang="ts">
  import { login, toast } from '../stores';
  import { t } from '../i18n';
  import Button from '../ui/button.svelte';
  import Card from '../ui/card.svelte';
  import Input from '../ui/input.svelte';

  let username = $state('');
  let password = $state('');
  let showPassword = $state(false);
  let busy = $state(false);
  // an expired session reroutes here silently — say WHY (once, then clear)
  let expiredNotice = $state(false);
  // the request that returned 401 — shown as-is (machine path, no words)
  let expiredPath = $state('');
  try {
    expiredNotice = sessionStorage.getItem('session_expired') === '1';
    expiredPath = sessionStorage.getItem('session_expired_path') || '';
    if (expiredNotice) {
      sessionStorage.removeItem('session_expired');
      sessionStorage.removeItem('session_expired_path');
    }
  } catch { /* private mode */ }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    busy = true;
    try {
      await login(username, password);
    } catch (err: any) {
      toast({ title: $t('login.failed'), description: err.message, variant: 'destructive' });
    } finally {
      busy = false;
    }
  }
</script>

<div class="grid min-h-screen place-items-center bg-muted/30">
  <Card
    class="w-full max-w-sm"
    title="holai admin"
    description={$t('login.description')}
  >
    <div class="mb-3 flex items-center gap-2">
      <img src="logo-128.webp" alt="holai" class="h-10 w-10" />
    </div>
    {#if expiredNotice}
      <p class="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-700">
        {$t('login.expired')}
        {#if expiredPath}
          <span class="mt-1 block font-mono text-[11px] opacity-80">{expiredPath}</span>
        {/if}
      </p>
    {/if}
    <form class="space-y-3" onsubmit={submit}>
      <Input placeholder={$t('login.username')} bind:value={username} autocomplete="username" required />
      <div class="relative">
        <Input
          type={showPassword ? 'text' : 'password'}
          placeholder={$t('login.password')}
          bind:value={password}
          autocomplete="current-password"
          required
          class="pr-10"
        />
        <button
          type="button"
          class="absolute inset-y-0 right-0 flex h-9 w-10 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
          aria-label={showPassword ? $t('login.hide') : $t('login.show')}
          onclick={() => (showPassword = !showPassword)}
        >
          {#if showPassword}
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
              <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
              <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
              <line x1="2" x2="22" y1="2" y2="22" />
            </svg>
          {:else}
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          {/if}
        </button>
      </div>
      <Button class="w-full" disabled={busy}>{busy ? $t('login.signing') : $t('login.signin')}</Button>
    </form>
    <p class="mt-3 text-xs text-muted-foreground">
      {$t('login.hint')}
    </p>
  </Card>
</div>

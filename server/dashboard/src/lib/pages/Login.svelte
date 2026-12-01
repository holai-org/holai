<script lang="ts">
  import { login, toast } from '../stores';
  import { t } from '../i18n';
  import Button from '../ui/button.svelte';
  import Card from '../ui/card.svelte';
  import Input from '../ui/input.svelte';

  let username = $state('');
  let password = $state('');
  let busy = $state(false);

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
    <form class="space-y-3" onsubmit={submit}>
      <Input placeholder={$t('login.username')} bind:value={username} autocomplete="username" required />
      <Input
        type="password"
        placeholder={$t('login.password')}
        bind:value={password}
        autocomplete="current-password"
        required
      />
      <Button class="w-full" disabled={busy}>{busy ? $t('login.signing') : $t('login.signin')}</Button>
    </form>
    <p class="mt-3 text-xs text-muted-foreground">
      {$t('login.hint')}
    </p>
  </Card>
</div>

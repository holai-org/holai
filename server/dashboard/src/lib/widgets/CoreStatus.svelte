<script lang="ts">
  // Built-in dashboard widget: core + speech service health, plugin count.
  import { api } from '../api';
  import { isAdmin } from '../stores';
  import { t } from '../i18n';

  let health = $state<any>(null);
  let pluginCount = $state<number | null>(null);
  let provider = $state<any>(null);

  function statusColor(ok: boolean | undefined) {
    return ok ? 'bg-green-500' : 'bg-red-500';
  }

  $effect(() => {
    let alive = true;
    const load = async () => {
      try {
        const h = await api.get('/health');
        if (alive) health = h;
      } catch {
        if (alive) health = { status: 'error', services: {} };
      }
      try {
        const list = (await api.get('/plugins')) as any[];
        if (alive) pluginCount = list.length;
      } catch {
        /* keep the last count */
      }
      if ($isAdmin) {
        try {
          const p = await api.get('/settings/ai-provider');
          if (alive) provider = p;
        } catch {
          provider = null;
        }
      }
    };
    load();
    const timer = setInterval(load, 30000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  });
</script>

{#snippet dot(color: string)}
  <span class="relative flex size-2 shrink-0" title={$t('dash.live')}>
    <span class="absolute inline-flex h-full w-full animate-ping rounded-full {color} opacity-60"></span>
    <span class="relative inline-flex size-2 rounded-full {color}"></span>
  </span>
{/snippet}

<div class="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
  <div class="flex flex-wrap items-center gap-x-5 gap-y-1">
    <div class="flex items-center gap-2">
      {@render dot(health?.status === 'ok' ? 'bg-green-500' : 'bg-red-500')}
      <span class="font-medium">{$t('dash.core')}</span>
    </div>
    <div class="flex items-center gap-2">
      {@render dot(statusColor(health?.services?.stt === 'up'))}
      <span class="text-muted-foreground">STT</span>
    </div>
    <div class="flex items-center gap-2">
      {@render dot(statusColor(health?.services?.tts === 'up'))}
      <span class="text-muted-foreground">TTS</span>
    </div>
  </div>
  <div class="ml-auto flex flex-wrap items-center gap-x-5 gap-y-1 text-muted-foreground">
    {#if pluginCount !== null}
      <span>{$t('dash.plugins')}: {pluginCount}</span>
    {/if}
    {#if $isAdmin && provider?.type}
      <span>AI: {provider.type}{provider.model ? ` · ${provider.model}` : ''}</span>
    {/if}
  </div>
</div>

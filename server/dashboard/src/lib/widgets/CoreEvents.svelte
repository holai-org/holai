<script lang="ts">
  // Built-in dashboard widget: the live event feed (websocket store).
  import { events } from '../stores';
  import { t } from '../i18n';

  function describe(e: any): string {
    return [e.stage && `stage: ${e.stage}`, e.plugin, e.tool, e.username, e.reason]
      .filter(Boolean)
      .join(' · ');
  }
</script>

<div class="flex h-full flex-col p-3">
  {#if $events.length === 0}
    <p class="text-sm text-muted-foreground">{$t('dash.noEvents')}</p>
  {:else}
    <ul class="min-h-0 flex-1 space-y-1 overflow-y-auto text-sm">
      {#each $events as e, i (i)}
        <li class="flex items-center gap-2 border-b pb-1">
          <span class="shrink-0 rounded border px-1 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">{e.type}</span>
          <span class="shrink-0 text-xs text-muted-foreground">{new Date(e.ts).toLocaleTimeString()}</span>
          <span class="truncate text-xs text-muted-foreground">{describe(e)}</span>
        </li>
      {/each}
    </ul>
  {/if}
</div>

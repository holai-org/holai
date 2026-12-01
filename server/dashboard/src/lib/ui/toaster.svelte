<script lang="ts">
  import { toasts, dismissToast } from '../stores';
  import { cn } from '../utils';
</script>

<div class="fixed right-4 bottom-4 z-[100] flex w-80 flex-col gap-2">
  {#each $toasts as t (t.id)}
    <div
      class={cn(
        'rounded-lg border bg-background p-4 shadow-lg',
        t.variant === 'destructive' && 'border-destructive/50 text-destructive'
      )}
    >
      <div class="flex items-start justify-between gap-2">
        <p class="text-sm font-semibold">{t.title}</p>
        <button class="text-muted-foreground hover:text-foreground" onclick={() => dismissToast(t.id)}>×</button>
      </div>
      {#if t.description}
        <p class="mt-1 text-xs opacity-90">{t.description}</p>
      {/if}
    </div>
  {/each}
</div>

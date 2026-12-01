<script lang="ts">
  import { cn } from '../utils';

  let {
    value = $bindable(),
    items = [],
    class: cls = '',
  }: {
    value?: string;
    items?: { id: string; label: string }[];
    class?: string;
  } = $props();
</script>

<div class={cn('inline-flex rounded-lg bg-muted p-1', cls)}>
  {#each items as it}
    <button
      class={cn(
        'rounded-md px-3 py-1.5 text-sm',
        value === it.id ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground'
      )}
      onclick={() => (value = it.id)}
    >
      {it.label}
    </button>
  {/each}
</div>

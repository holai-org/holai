<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  let {
    title = '',
    description = '',
    class: cls = '',
    children,
    footer,
  }: {
    title?: string;
    description?: string;
    class?: string;
    children?: Snippet;
    footer?: Snippet;
  } = $props();
</script>

<div class={cn('rounded-lg border bg-card text-card-foreground shadow-sm', cls)}>
  {#if title || description}
    <div class="flex flex-col gap-1 p-4 pb-0">
      <h3 class="font-semibold leading-none">{title}</h3>
      {#if description}
        <p class="text-sm text-muted-foreground">{description}</p>
      {/if}
    </div>
  {/if}
  <div class="p-4">
    {@render children?.()}
  </div>
  {#if footer}
    <div class="flex items-center gap-2 border-t px-4 py-3">
      {@render footer()}
    </div>
  {/if}
</div>

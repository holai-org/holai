<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  let {
    open = $bindable(false),
    title = '',
    description = '',
    class: cls = '',
    children,
    footer,
  }: {
    open?: boolean;
    title?: string;
    description?: string;
    class?: string;
    children?: Snippet;
    footer?: Snippet;
  } = $props();
</script>

<svelte:window onkeydown={(e) => (open && e.key === 'Escape' ? (open = false) : null)} />

{#if open}
  <div class="fixed inset-0 z-50 grid place-items-center">
    <div
      class="absolute inset-0 bg-black/80"
      onclick={() => (open = false)}
      role="presentation"
    ></div>
    <div
      class={cn(
        'relative z-10 mx-4 max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-lg border bg-background p-6 shadow-lg',
        cls
      )}
    >
      {#if title}
        <h2 class="text-lg font-semibold leading-none">{title}</h2>
      {/if}
      {#if description}
        <p class="mt-2 text-sm text-muted-foreground">{description}</p>
      {/if}
      <div class="mt-4 space-y-3 text-sm">
        {@render children?.()}
      </div>
      {#if footer}
        <div class="mt-6 flex justify-end gap-2">
          {@render footer()}
        </div>
      {/if}
    </div>
  </div>
{/if}

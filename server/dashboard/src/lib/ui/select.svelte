<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  let {
    value = $bindable(''),
    class: cls = '',
    children,
    ...rest
  }: {
    value?: string;
    class?: string;
    children?: Snippet;
  } & Record<string, any> = $props();
</script>

<select
  bind:value
  class={cn(
    'flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
    cls
  )}
  {...rest}
>
  {@render children?.()}
</select>

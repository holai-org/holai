<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  let {
    variant = 'default',
    class: cls = '',
    children,
  }: {
    variant?: 'default' | 'secondary' | 'destructive' | 'outline' | 'success';
    class?: string;
    children?: Snippet;
  } = $props();

  const variants = {
    default: 'bg-primary text-primary-foreground',
    secondary: 'bg-secondary text-secondary-foreground',
    destructive: 'bg-destructive text-destructive-foreground',
    outline: 'border text-foreground',
    success: 'bg-green-600 text-white dark:bg-green-500',
  };
</script>

<span
  class={cn(
    'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap',
    variants[variant],
    cls
  )}
>
  {@render children?.()}
</span>

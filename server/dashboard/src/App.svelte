<script lang="ts">
  import { auth, boot, logout, isAdmin, uiPlugins } from './lib/stores';
  import Login from './lib/pages/Login.svelte';
  import Dashboard from './lib/pages/Dashboard.svelte';
  import Plugins from './lib/pages/Plugins.svelte';
  import PluginDetail from './lib/pages/PluginDetail.svelte';
  import Marketplace from './lib/pages/Marketplace.svelte';
  import VoiceConsole from './lib/pages/VoiceConsole.svelte';
  import Users from './lib/pages/Users.svelte';
  import AIProvider from './lib/pages/AIProvider.svelte';
  import EnvVars from './lib/pages/EnvVars.svelte';
  import Updates from './lib/pages/Updates.svelte';
  import RemoteAccess from './lib/pages/RemoteAccess.svelte';
  import AuditLog from './lib/pages/AuditLog.svelte';
  import Events from './lib/pages/Events.svelte';
  import AiPermissions from './lib/pages/AiPermissions.svelte';
  import PluginPage from './lib/pages/PluginPage.svelte';
  import Toaster from './lib/ui/toaster.svelte';
  import Badge from './lib/ui/badge.svelte';
  import Button from './lib/ui/button.svelte';
  import { cn } from './lib/utils';
  import { t, lang, LANGS } from './lib/i18n';
  import { theme, toggleTheme, toast } from './lib/stores';
  import { api } from './lib/api';
  import { updState, setUpdState } from './lib/updates-state.svelte';

  boot();

  // the sidebar dot + the on-load toast for a new release (admin only —
  // the updates screen is admin-gated); fires once the auth store is ready
  $effect(() => {
    if (!$isAdmin || !$auth) return;
    api
      .get('/updates')
      .then((st) => {
        setUpdState(Boolean(st.updateAvailable), st.latest ?? st.release?.version ?? null);
        if (updState.available && !updState.dismissed) {
          toast({ title: $t('upd.badgeTitle'), description: $t('upd.badgeBody', { v: updState.latest ?? '' }) });
        }
      })
      .catch(() => { /* non-admin or offline — no badge */ });
  });

  const NAV = [
    { id: 'overview', key: 'nav.overview' },
    { id: 'plugins', key: 'nav.plugins' },
    { id: 'marketplace', key: 'nav.marketplace' },
    { id: 'voice', key: 'nav.voice' },
    { id: 'audit', key: 'nav.audit' },
    { id: 'events', key: 'nav.events', adminOnly: true },
    { id: 'aipermissions', key: 'nav.aiPermissions', adminOnly: true },
    { id: 'users', key: 'nav.users', adminOnly: true },
    { id: 'ai', key: 'nav.ai', adminOnly: true },
    { id: 'env', key: 'nav.env', adminOnly: true },
    { id: 'updates', key: 'nav.updates', adminOnly: true },
    { id: 'relay', key: 'nav.relay', adminOnly: true },
  ];

  let route = $state(parseHash());

  function parseHash() {
    const raw = window.location.hash.replace(/^#\//, '');
    const [page = 'overview', param = ''] = raw.split('/');
    return { page, param };
  }

  const page = $derived(
    route.page === 'plugins' && route.param ? 'plugin-detail' : route.page
  );
</script>

<svelte:window
  onhashchange={() => (route = parseHash())}
  onmessage={(e) => {
    // a plugin page that hits an expired token asks the PARENT to log out
    // (it must never navigate its own iframe to /admin — that would nest
    // the whole app inside the plugin page)
    if (e.data?.type === 'holai-logout') {
      logout();
      window.location.hash = '#/';
    }
  }}
/>

{#if !$auth.ready}
  <div class="grid min-h-screen place-items-center text-muted-foreground">{$t('common.loading')}</div>
{:else if !$auth.user}
  <Login />
{:else}
  <div class="flex min-h-screen">
    <aside class="flex w-56 shrink-0 flex-col border-r bg-muted/30">
      <div class="flex items-center gap-2 border-b px-4 py-4 font-semibold">
        <img src="logo-128.webp" alt="holai" class="h-8 w-8 shrink-0" />
        holai admin
      </div>
      <nav class="flex-1 space-y-1 p-2">
        {#each NAV.filter((n) => !n.adminOnly || $isAdmin) as n (n.id)}
          <button
            class={cn(
              'w-full rounded-md px-3 py-2 text-left text-sm',
              page === n.id
                ? 'bg-background font-medium shadow-sm'
                : 'text-muted-foreground hover:bg-background/60'
            )}
            onclick={() => (window.location.hash = `#/${n.id}`)}
          >
            {$t(n.key)}
            {#if n.id === 'updates' && updState.available && !updState.dismissed}
              <!-- a new release is waiting in Software updates -->
              <span class="ml-2 inline-block h-2 w-2 shrink-0 rounded-full bg-green-500 align-middle"></span>
            {/if}
          </button>
        {/each}
        {#if $uiPlugins.filter((p) => !p.adminOnly || $isAdmin).length}
          <div class="mt-3 mb-1 px-3 text-[11px] uppercase tracking-wider text-muted-foreground/70">{$t('common.pluginTools')}</div>
          {#each $uiPlugins.filter((p) => !p.adminOnly || $isAdmin) as p (p.name)}
            <button
              class={cn(
                'w-full rounded-md px-3 py-2 text-left text-sm',
                page === 'pui' && route.param === p.name
                  ? 'bg-background font-medium shadow-sm'
                  : 'text-muted-foreground hover:bg-background/60'
              )}
              onclick={() => (window.location.hash = `#/pui/${p.name}`)}
            >
              {p.title}
            </button>
          {/each}
        {/if}
        <div class="mt-3 mb-1 px-3 text-[11px] uppercase tracking-wider text-muted-foreground/70">{$t('common.support')}</div>
        <a
          class="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-background/60"
          href="https://discord.gg/zBJf8uqpUc"
          target="_blank"
          rel="noreferrer"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.058a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128c.126-.094.252-.192.372-.291a.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.099.246.198.373.292a.077.077 0 0 1-.006.127 12.3 12.3 0 0 1-1.873.891.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.84 19.84 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03ZM8.02 15.331c-1.182 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z"/></svg>
          Discord
          <span class="ml-auto text-[10px] text-muted-foreground/50">↗</span>
        </a>
        <a
          class="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-background/60"
          href="https://github.com/holai-org/holai/discussions"
          target="_blank"
          rel="noreferrer"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>
          GitHub Discussions
          <span class="ml-auto text-[10px] text-muted-foreground/50">↗</span>
        </a>
      </nav>
      <div class="border-t p-3 text-sm">
        <div class="flex items-center justify-between">
          <span class="font-medium">{$auth.user.username}</span>
          <Badge variant="secondary">{$auth.user.role}</Badge>
        </div>
        <div class="mt-2 flex items-center gap-2">
          <select
            class="min-w-0 flex-1 rounded-md border bg-transparent px-2 py-1 text-xs"
            aria-label="language"
            bind:value={$lang}
          >
            {#each Object.entries(LANGS) as [code, name] (code)}
              <option value={code}>{name}</option>
            {/each}
          </select>
          <button
            class="shrink-0 rounded-md border p-1.5 text-foreground/80 hover:bg-background/60"
            aria-label={$theme === 'dark' ? $t('nav.themeLight') : $t('nav.themeDark')}
            title={$theme === 'dark' ? $t('nav.themeLight') : $t('nav.themeDark')}
            onclick={toggleTheme}
          >
            {#if $theme === 'dark'}
              <!-- moon → switch to white -->
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
            {:else}
              <!-- sun → switch to black -->
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>
            {/if}
          </button>
        </div>
        <Button variant="ghost" size="sm" class="mt-2 w-full" onclick={logout}>{$t('common.signOut')}</Button>
      </div>
    </aside>
    <main class="flex-1 overflow-y-auto p-6">
      <div class="mx-auto max-w-5xl">
        {#if page === 'overview'}
          <Dashboard />
        {:else if page === 'plugins'}
          <Plugins />
        {:else if page === 'plugin-detail'}
          {#key route.param}
            <PluginDetail name={route.param} />
          {/key}
        {:else if page === 'marketplace'}
          <Marketplace />
        {:else if page === 'voice'}
          <VoiceConsole />
        {:else if page === 'users'}
          <Users />
        {:else if page === 'ai'}
          <AIProvider />
        {:else if page === 'env'}
          <EnvVars />
        {:else if page === 'updates'}
          <Updates />
        {:else if page === 'relay'}
          <RemoteAccess />
        {:else if page === 'audit'}
          <AuditLog />
        {:else if page === 'events'}
          <Events />
        {:else if page === 'aipermissions'}
          <AiPermissions />
        {:else if page === 'pui' && route.param}
          {#key route.param}
            <PluginPage name={route.param} />
          {/key}
        {:else}
          <Dashboard />
        {/if}
      </div>
    </main>
  </div>
{/if}

<Toaster />

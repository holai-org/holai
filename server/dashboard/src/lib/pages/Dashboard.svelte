<script lang="ts">
  // Widget dashboard: a drag-and-drop grid fed by plugin-declared widgets
  // (manifest `widgets`, rendered as compact iframes served from the plugin's
  // ui/ folder) plus two built-in core widgets. The arrangement is per user
  // (PUT /dashboard/layout); edit mode offers reorder (pointer drag, works on
  // touch), span cycling within the manifest min/max, removal and an add
  // picker. Mobile uses 2 columns — wide spans clamp to the viewport count.
  import { untrack } from 'svelte';
  import { api } from '../api';
  import { toast, logout } from '../stores';
  import { t } from '../i18n';
  import Button from '../ui/button.svelte';
  import CoreStatus from '../widgets/CoreStatus.svelte';
  import CoreEvents from '../widgets/CoreEvents.svelte';

  type Span = [number, number];
  type Item = {
    plugin: string;
    widget: string;
    w: number;
    h: number;
    iid: string; // instance id — the SAME widget can be placed many times with different settings
    s?: Record<string, unknown>; // per-widget settings (schema comes from the widget itself)
  };
  type WidgetDef = {
    plugin: string;
    id: string;
    title: string;
    entry?: string;
    size: Span;
    min: Span;
    max: Span;
    hasSettings?: boolean;
  };
  type Field = { id: string; type: 'select' | 'multi'; label: string; options: { v: string; l: string }[] };

  // rendered natively by the dashboard — no plugin behind them
  const BUILTINS: WidgetDef[] = [
    { plugin: 'core', id: 'events', title: 'Live events', size: [2, 2], min: [1, 1], max: [2, 2] },
  ];

  let defs = $state<WidgetDef[]>([]);
  let items = $state<Item[]>([]);
  let saved = $state<Item[]>([]); // last persisted arrangement
  let loading = $state(true);
  let editing = $state(false);
  let dirty = $state(false);
  let showAdd = $state(false);
  let cols = $state(typeof window !== 'undefined' && window.innerWidth < 768 ? 2 : 4);
  let dragKey = $state<string | null>(null);
  let dragTarget = $state<string | null>(null);

  const keyOf = (i: { plugin: string; widget: string }) => `${i.plugin}/${i.widget}`;
  const defOf = (i: { plugin: string; widget: string }) =>
    defs.find((d) => d.plugin === i.plugin && d.id === i.widget);
  const iidOf = (i: Item) => i.iid;
  const newIid = () => Math.random().toString(36).slice(2, 10);

  const clamp = (it: Item): Item => {
    const def = defOf(it);
    if (!def) return it;
    return {
      ...it,
      w: Math.max(def.min[0], Math.min(def.max[0], it.w)),
      h: Math.max(def.min[1], Math.min(def.max[1], it.h)),
    };
  };

  function defaultLayout(all: WidgetDef[]): Item[] {
    return all.map((d) => ({ plugin: d.plugin, widget: d.id, w: d.size[0], h: d.size[1], iid: newIid() }));
  }

  const CACHE_KEY = 'dashboard-state'; // last known defs + arrangement
  function cacheState() {
    try {
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ defs, items, dismissed })
      );
    } catch { /* private mode */ }
  }

  // kinds the user deliberately removed — the boot merge must not respawn
  // them; re-adding from the picker clears the entry
  let dismissed = $state<string[]>([]);
  let savedDismissed = $state<string[]>([]);

  // A corrupt cache or layout must never reach the keyed each: duplicate or
  // missing instance ids throw each_key_duplicate inside the flush, the
  // scheduler stays wedged and re-fires the boot fetches endlessly (the
  // "update loop" memory leak). Normalize defensively on every path
  // that fills `items`.
  function sanitize(raw: any[]): Item[] {
    const seen = new Set<string>();
    const out: Item[] = [];
    for (const i of Array.isArray(raw) ? raw : []) {
      if (!i || typeof i !== 'object') continue;
      if (typeof i.plugin !== 'string' || typeof i.widget !== 'string') continue;
      let iid = typeof i.iid === 'string' && i.iid ? i.iid : newIid();
      while (seen.has(iid)) iid = newIid();
      seen.add(iid);
      out.push({
        plugin: i.plugin,
        widget: i.widget,
        w: Math.max(1, Math.round(Number(i.w)) || 1),
        h: Math.max(1, Math.round(Number(i.h)) || 1),
        iid,
        ...(i.s && typeof i.s === 'object' && !Array.isArray(i.s) ? { s: i.s } : {}),
      });
    }
    return out;
  }

  $effect(() => {
    let alive = true;
    // the boot effect must run exactly once per mount: any $state read here
    // (even `savedDismissed = dismissed`) becomes a dependency, and the async
    // continuation's writes then re-trigger the effect forever — a fetch
    // storm with a matching memory leak. untrack keeps it dependency-free.
    untrack(() =>
      (async () => {
      // hydrate from the last snapshot FIRST — the grid (and the widget
      // iframes inside it) renders instantly, the fresh fetch refines after
      try {
        const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
        // defs must be complete (min/max for size cycling) or the cache is skipped
        if (
          c &&
          Array.isArray(c.defs) &&
          c.defs.length &&
          c.defs.every((d: any) => d && d.plugin && d.id && Array.isArray(d.min) && Array.isArray(d.max))
        ) {
          const clean = sanitize(c.items);
          if (clean.length) {
            const dis = Array.isArray(c.dismissed)
              ? c.dismissed.filter((k: any) => typeof k === 'string')
              : [];
            defs = c.defs;
            items = clean;
            saved = clean;
            dismissed = dis;
            savedDismissed = dis;
            loading = false;
          }
        }
      } catch { /* no cache yet */ }
      // both boot calls in parallel — the grid must not wait on the other
      try {
        const [remote, layout] = await Promise.all([
          api.get('/dashboard/widgets').catch(() => []), // core unreachable — builtins still render
          api.get('/dashboard/layout').catch(() => null),
        ]);
        if (!alive) return;
        // duplicate plugin/id entries (e.g. from a misbehaving runtime hook)
        // would crash the picker's keyed each — dedupe here
        const list: WidgetDef[] = [...BUILTINS];
        for (const w of (remote as any[]) || []) {
          if (!w || typeof w.plugin !== 'string' || typeof w.id !== 'string') continue;
          if (list.some((d) => d.plugin === w.plugin && d.id === w.id)) continue;
          list.push({
            plugin: w.plugin,
            id: w.id,
            title: w.title,
            entry: w.entry,
            size: w.size as Span,
            min: w.min as Span,
            max: w.max as Span,
            hasSettings: Boolean(w.hasSettings),
          });
        }
        defs = list;
        const known = new Set(list.map((d) => `${d.plugin}/${d.id}`));
        let arranged = sanitize(
          ((layout as any)?.items ?? []).filter((i: any) => i && known.has(`${i.plugin}/${i.widget}`))
        ).map(clamp);
        dismissed = (Array.isArray((layout as any)?.dismissed) ? (layout as any).dismissed : []).filter(
          (k: string) => known.has(k)
        );
        // defaults ONLY for widgets that appeared since the layout was saved
        // — kinds the user removed (dismissed) must not respawn
        const placed = new Set(arranged.map(keyOf));
        arranged = [
          ...arranged,
          ...defaultLayout(list).filter(
            (i) => !placed.has(keyOf(i)) && !dismissed.includes(keyOf(i))
          ),
        ];
        items = arranged;
        saved = items;
        savedDismissed = dismissed;
        dirty = false;
      } catch {
        // a broken merge must never wedge the page on "Loading…"
      }
      loading = false;
      cacheState();
      })());
    const mq = window.matchMedia('(min-width: 768px)');
    const onResize = () => (cols = mq.matches ? 4 : 2);
    onResize();
    mq.addEventListener('change', onResize);
    return () => {
      alive = false;
      mq.removeEventListener('change', onResize);
    };
  });

  function isDirty() {
    return (
      JSON.stringify(items) !== JSON.stringify(saved) ||
      JSON.stringify(dismissed) !== JSON.stringify(savedDismissed)
    );
  }

  function setItems(next: Item[]) {
    items = next;
    dirty = isDirty();
  }

  async function save() {
    try {
      await api.put('/dashboard/layout', { items, dismissed });
      saved = items;
      savedDismissed = dismissed;
      dirty = false;
      cacheState();
      toast({ title: $t('dash.saved') });
    } catch (err: any) {
      toast({ title: $t('dash.saveFailed'), description: err.message, variant: 'destructive' });
    }
  }

  function cancel() {
    items = saved;
    dismissed = savedDismissed;
    dirty = false;
  }

  function remove(it: Item) {
    const next = items.filter((x) => iidOf(x) !== iidOf(it));
    const kind = keyOf(it);
    // removing the LAST instance of a kind remembers the dismissal —
    // otherwise the boot merge would respawn it as a "new" default
    if (!next.some((x) => keyOf(x) === kind) && !dismissed.includes(kind)) {
      dismissed = [...dismissed, kind];
    }
    items = next;
    dirty = isDirty();
  }

  // span candidates from the manifest range, smallest area first
  function spans(def: WidgetDef): Span[] {
    const out: Span[] = [];
    for (let w = def.min[0]; w <= def.max[0]; w++)
      for (let h = def.min[1]; h <= def.max[1]; h++) out.push([w, h]);
    return out.sort((a, b) => a[0] * a[1] - b[0] * b[1] || a[0] - b[0]);
  }

  function cycleSize(it: Item) {
    const def = defOf(it);
    if (!def) return;
    const list = spans(def);
    const cur = Math.max(0, list.findIndex(([w, h]) => w === it.w && h === it.h));
    const [w, h] = list[(cur + 1) % list.length];
    setItems(items.map((x) => (iidOf(x) === iidOf(it) ? { ...x, w, h } : x)));
  }

  function spanLabel(it: Item): string {
    return `${Math.min(it.w, cols)}×${it.h}`;
  }

  // ---- drag-to-reorder (pointer events; works for mouse and touch) ----
  let press: { key: string; x: number; y: number; active: boolean } | null = null;

  function dragStart(e: PointerEvent, it: Item) {
    if (!editing || (e.target as HTMLElement).closest('button')) return;
    press = { key: iidOf(it), x: e.clientX, y: e.clientY, active: false };
  }

  function dragMove(e: PointerEvent) {
    if (!press) return;
    if (!press.active) {
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < 8) return;
      press.active = true;
      dragKey = press.key;
    }
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-key]');
    const target = el?.getAttribute('data-key') ?? null;
    if (!target || target === dragTarget) return;
    dragTarget = target;
    const key = press.key;
    if (target === key) return;
    const from = items.findIndex((x) => iidOf(x) === key);
    const to = items.findIndex((x) => iidOf(x) === target);
    if (from < 0 || to < 0) return;
    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setItems(next);
  }

  function dragEnd() {
    press = null;
    dragKey = null;
    dragTarget = null;
  }

  // the picker offers every declared widget — the SAME widget may be placed
  // several times with different settings (e.g. one chart card per parameter)
  const available = $derived(defs);

  // ---- per-widget settings: the widget owns its schema, the dashboard is a
  // generic modal renderer. Flow: ⚙ → request → widget replies with fields +
  // current values → user edits → apply stores `s` in the layout and the
  // iframe reloads with ?s=<json> so the widget boots with its settings.
  let settingsItem = $state<Item | null>(null);
  let settingsFields = $state<Field[]>([]);
  let settingsValues = $state<Record<string, any>>({});

  function openSettings(it: Item) {
    const def = defOf(it);
    if (!def?.entry) return;
    settingsItem = it;
    settingsFields = [];
    // it.s is a reactive $state proxy — structuredClone chokes on proxies
    // (DataCloneError), so clone the plain way
    settingsValues = it.s ? JSON.parse(JSON.stringify(it.s)) : {};
    // widget iframes are same-origin: the schema is a global function on
    // the widget's window — call it directly (race-free), retrying while
    // the widget is still mounting or its data is still loading
    let tries = 0;
    const ask = () => {
      if (!settingsItem) return; // closed meanwhile
      if (askSchema(it)) return; // answered
      tries += 1;
      if (tries < 12) setTimeout(ask, 250);
      else closeSettings(); // the widget offers no settings
    };
    ask();
  }

  // one schema round-trip; false = widget not ready (or has no settings)
  function askSchema(it: Item): boolean {
    const el = document.querySelector(
      `iframe[data-iid="${CSS.escape(it.iid)}"]`
    ) as HTMLIFrameElement | null;
    let schema: { fields?: Field[]; values?: Record<string, any> } | null = null;
    try {
      // the current draft rides along so the widget can rebuild its
      // options live (e.g. the device list follows the online/all toggle)
      schema =
        (el?.contentWindow as any)?.holaiWidgetSettings?.(settingsValues) ?? null;
    } catch {
      return false; // cross-origin edge — treat as not ready
    }
    if (schema && Array.isArray(schema.fields)) {
      // the widget owns the schema — dedupe ids/values so duplicate entries
      // from a misbehaving widget can never crash the modal's keyed each
      const fields: Field[] = [];
      for (const f of schema.fields) {
        if (!f || typeof f.id !== 'string' || !f.id) continue;
        if (f.type !== 'select' && f.type !== 'multi') continue;
        if (fields.some((x) => x.id === f.id)) continue;
        const opts: { v: string; l: string }[] = [];
        for (const o of Array.isArray(f.options) ? f.options : []) {
          if (!o || typeof o.v !== 'string' || !o.v) continue;
          if (opts.some((x) => x.v === o.v)) continue;
          opts.push({ v: o.v, l: String(o.l ?? o.v) });
        }
        fields.push({ id: f.id, type: f.type, label: String(f.label ?? f.id), options: opts });
      }
      settingsFields = fields;
      if (schema.values && typeof schema.values === 'object') {
        settingsValues = { ...settingsValues, ...schema.values };
      }
      return true;
    }
    return false;
  }

  function closeSettings() {
    settingsItem = null;
    settingsFields = [];
  }

  function isChecked(f: Field, v: string) {
    return ((settingsValues[f.id] as string[]) || []).includes(v);
  }

  function toggleMulti(f: Field, v: string, on: boolean) {
    const cur = (settingsValues[f.id] as string[]) || [];
    const next = on ? [...cur, v] : cur.filter((x) => x !== v);
    settingsValues = { ...settingsValues, [f.id]: next };
  }

  async function applySettings() {
    const it = settingsItem;
    if (!it) return;
    const s = settingsFields.length ? settingsValues : undefined;
    setItems(items.map((x) => (iidOf(x) === iidOf(it) ? { ...x, s } : x)));
    closeSettings();
    await save();
  }

  function srcOf(it: Item, def: WidgetDef): string {
    const base = `/plugins-ui/${it.plugin}/${def.entry}`;
    const sep = def.entry.includes('?') ? '&' : '?';
    return it.s && Object.keys(it.s).length
      ? `${base}${sep}s=${encodeURIComponent(JSON.stringify(it.s))}`
      : base;
  }
</script>

<div class="space-y-4">
  <div class="rounded-lg border bg-card px-3 py-2">
    <CoreStatus />
  </div>

  <div class="flex flex-wrap items-center gap-2">
    <h1 class="text-lg font-semibold">{$t('nav.overview')}</h1>
    <div class="ml-auto flex items-center gap-2">
      {#if editing && dirty}
        <Button size="sm" variant="ghost" onclick={cancel}>{$t('common.cancel')}</Button>
        <Button size="sm" onclick={save}>{$t('dash.save')}</Button>
      {/if}
      {#if editing}
        <Button size="sm" variant={showAdd ? 'secondary' : 'outline'} onclick={() => (showAdd = !showAdd)}>
          + {$t('dash.add')}
        </Button>
      {/if}
      <Button
        size="sm"
        variant={editing ? 'secondary' : 'outline'}
        onclick={() => {
          editing = !editing;
          showAdd = false;
          if (!editing) dragEnd();
        }}
      >
        {editing ? $t('dash.done') : $t('dash.edit')}
      </Button>
    </div>
  </div>

  {#if editing && showAdd}
    <div class="rounded-lg border bg-muted/30 p-3">
      <p class="mb-2 text-sm text-muted-foreground">{$t('dash.pick')}</p>
      {#if available.length === 0}
        <p class="text-sm text-muted-foreground">{$t('dash.noWidgets')}</p>
      {:else}
        <div class="flex flex-wrap gap-2">
          {#each available as d (keyOf({ plugin: d.plugin, widget: d.id }))}
            <Button
              size="sm"
              variant="outline"
              onclick={() => {
                setItems([...items, { plugin: d.plugin, widget: d.id, w: d.size[0], h: d.size[1], iid: newIid() }]);
                // an explicit re-add clears the dismissal
                dismissed = dismissed.filter((k) => k !== `${d.plugin}/${d.id}`);
                dirty = isDirty();
                showAdd = false;
              }}
            >
              {d.title}
              <span class="ml-1 text-xs text-muted-foreground">({d.plugin} · {d.size[0]}×{d.size[1]})</span>
            </Button>
          {/each}
        </div>
      {/if}
    </div>
  {/if}

  {#if loading}
    <p class="text-sm text-muted-foreground">{$t('common.loading')}</p>
  {:else if items.length === 0}
    <div class="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
      {$t('dash.empty')}
    </div>
  {:else}
    <div
      class="grid gap-4 {editing ? 'editing' : ''} {dragKey ? 'dragging' : ''}"
      style="grid-template-columns: repeat({cols}, minmax(0, 1fr)); grid-auto-rows: 88px; grid-auto-flow: row;"
    >
      {#each items as it, idx (it.iid)}
        {@const def = defOf(it)}
        <div
          data-key={it.iid}
          data-idx={idx}
          class="relative overflow-hidden rounded-lg border bg-card {dragKey === it.iid
            ? 'opacity-60 ring-2 ring-primary'
            : ''} {dragKey && dragTarget === it.iid && dragKey !== it.iid
            ? 'ring-2 ring-primary/40'
            : ''} {editing ? 'cursor-grab select-none' : ''}"
          style="grid-column: span {Math.min(it.w, cols)}; grid-row: span {it.h};"
          onpointerdown={(e) => dragStart(e, it)}
        >
          <div class="absolute right-1 top-1 z-10 flex gap-1">
            {#if editing && def}
              <button
                class="rounded-md border bg-background/90 px-1.5 py-0.5 text-xs hover:bg-muted"
                title={$t('dash.resize')}
                onclick={(e) => {
                  e.stopPropagation();
                  cycleSize(it);
                }}
              >
                ⤢ {spanLabel(it)}
              </button>
            {/if}
            {#if def?.entry && def.hasSettings}
              <button
                class="rounded-md border bg-background/90 px-1.5 py-0.5 text-xs hover:bg-muted"
                title={$t('dash.settings')}
                onclick={(e) => {
                  e.stopPropagation();
                  openSettings(it);
                }}
              >
                ⚙
              </button>
            {/if}
            {#if editing}
              <button
                class="rounded-md border bg-background/90 px-1.5 py-0.5 text-xs text-destructive hover:bg-muted"
                title={$t('dash.remove')}
                onclick={(e) => {
                  e.stopPropagation();
                  remove(it);
                }}
              >
                ✕
              </button>
            {/if}
          </div>
          {#if def?.plugin === 'core'}
            <div class="h-full w-full">
              {#if def.id === 'status'}
                <CoreStatus />
              {:else}
                <CoreEvents />
              {/if}
            </div>
          {:else if def?.entry}
            <iframe
              src={srcOf(it, def)}
              data-iid={it.iid}
              title="{def.title} ({it.plugin})"
              loading="lazy"
              class="h-full w-full border-0 {dragKey ? 'pointer-events-none' : ''}"
            ></iframe>
          {:else}
            <div class="grid h-full place-items-center p-2 text-xs text-muted-foreground">?</div>
          {/if}
        </div>
      {/each}
    </div>
    {#if editing}
      <p class="text-xs text-muted-foreground">{$t('dash.editHint')}</p>
    {/if}
  {/if}

  {#if settingsItem}
    <div
      class="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4"
      onclick={(e) => {
        if (e.target === e.currentTarget) closeSettings();
      }}
    >
      <div class="w-full max-w-md rounded-lg border bg-background p-4 shadow-lg">
        <h3 class="mb-3 text-sm font-semibold">{$t('dash.settings')}</h3>
        {#if settingsFields.length === 0}
          <p class="text-sm text-muted-foreground">{$t('common.loading')}</p>
        {:else}
          <div class="space-y-3">
            {#each settingsFields as f (f.id)}
              {#if f.type === 'select'}
                <div>
                  <p class="mb-1 text-xs text-muted-foreground">{f.label}</p>
                  <div class="flex flex-wrap gap-2">
                    {#each f.options as o (o.v)}
                      <button
                        class="rounded-md border px-2 py-1 text-xs {settingsValues[f.id] === o.v
                          ? 'border-primary bg-primary/10'
                          : ''}"
                        onclick={() => {
                          settingsValues = { ...settingsValues, [f.id]: o.v };
                          // a select choice may reshape the other fields —
                          // re-ask the widget for a fresh schema (draft-aware)
                          if (settingsItem) askSchema(settingsItem);
                        }}
                      >
                        {o.l}
                      </button>
                    {/each}
                  </div>
                </div>
              {:else}
                <div>
                  <p class="mb-1 text-xs text-muted-foreground">{f.label}</p>
                  <div class="max-h-48 space-y-1 overflow-y-auto pr-1">
                    {#each f.options as o (o.v)}
                      <label class="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={isChecked(f, o.v)}
                          onchange={(e) => toggleMulti(f, o.v, e.currentTarget.checked)}
                        />
                        <span class="truncate">{o.l}</span>
                      </label>
                    {/each}
                  </div>
                </div>
              {/if}
            {/each}
          </div>
          <div class="mt-4 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onclick={closeSettings}>{$t('common.cancel')}</Button>
            <Button size="sm" onclick={applySettings}>{$t('dash.apply')}</Button>
          </div>
        {/if}
      </div>
    </div>
  {/if}
</div>

<svelte:window
  onpointermove={dragMove}
  onpointerup={dragEnd}
  onpointercancel={dragEnd}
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

<style>
  /* in edit mode the widget iframes must not eat the pointer: drag starts
     anywhere on the card, and while a drag is live every frame is inert */
  .grid.editing iframe,
  .grid.dragging iframe {
    pointer-events: none;
  }
  .grid.editing [data-key] {
    touch-action: none;
  }
</style>

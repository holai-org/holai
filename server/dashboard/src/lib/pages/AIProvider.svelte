<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../api';
  import { toast } from '../stores';
  import Badge from '../ui/badge.svelte';
  import Button from '../ui/button.svelte';
  import Card from '../ui/card.svelte';
  import Input from '../ui/input.svelte';
  import Select from '../ui/select.svelte';

  const TYPES = ['mock', 'openai', 'openrouter', 'ollama', 'llamacpp', 'anthropic'];
  const MASK = '••••••';
  // per-provider facts the form adapts to: known base URL / model placeholder
  // and whether an API key is needed at all
  const KNOWNS: Record<string, { baseUrl?: string; model: string; key: boolean }> = {
    mock: { model: '', key: false },
    openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', key: true },
    openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', key: true },
    anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-haiku-latest', key: true },
    ollama: { model: 'llama3', key: false },
    llamacpp: { baseUrl: 'http://localhost:8081/v1', model: 'local', key: false },
  };

  let type = $state('mock');
  let model = $state('');
  let baseUrl = $state('');
  let temperature = $state(0.2);
  let newKey = $state('');
  let saved = $state<Record<string, any>>({});
  let fallback = $state('none');
  let busy = $state(false);

  // Speech / multi-language settings (faster-whisper detection + piper voices)
  let sttLanguage = $state('auto');
  let voicesText = $state('');
  let speechError = $state('');

  onMount(load);

  // the form always edits ONE provider — switching the type swaps in that
  // provider's own saved settings (or blank fields with the known defaults
  // as placeholders)
  function loadFields() {
    const entry = saved[type] || {};
    model = entry.model ?? '';
    baseUrl = entry.baseUrl ?? '';
    temperature = typeof entry.temperature === 'number' ? entry.temperature : 0.2;
    newKey = '';
  }

  async function load() {
    try {
      const cfg = await api.get('/settings/ai-provider');
      saved = cfg.providers ?? {};
      type = cfg.type ?? 'mock';
      fallback = cfg.fallback?.type ?? 'none';
      loadFields();
    } catch (err: any) {
      toast({ title: 'Failed to load provider settings', description: err.message, variant: 'destructive' });
    }
    try {
      const speech = await api.get('/settings/speech');
      sttLanguage = speech.sttLanguage ?? 'auto';
      voicesText = Object.keys(speech.ttsVoices ?? {})
        .sort()
        .map((code) => `${code}=${speech.ttsVoices[code]}`)
        .join('\n');
    } catch {
      sttLanguage = 'auto'; // likely non-admin — speech section stays at defaults
    }
  }

  function parseVoices(text: string): Record<string, string> {
    const map: Record<string, string> = {};
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      map[trimmed.slice(0, eq).trim().toLowerCase()] = trimmed.slice(eq + 1).trim();
    }
    return map;
  }

  async function saveSpeech() {
    speechError = '';
    try {
      const next = await api.put('/settings/speech', {
        sttLanguage: sttLanguage.trim() || 'auto',
        ttsVoices: parseVoices(voicesText),
      });
      sttLanguage = next.sttLanguage;
      voicesText = Object.keys(next.ttsVoices)
        .sort()
        .map((code) => `${code}=${next.ttsVoices[code]}`)
        .join('\n');
      toast({ title: 'Speech settings saved', description: 'STT language detection + TTS voice map updated' });
    } catch (err: any) {
      speechError = err.message;
      toast({ title: 'Save failed', description: err.message, variant: 'destructive' });
    }
  }

  async function save() {
    busy = true;
    try {
      const body: any = {
        type,
        model,
        baseUrl,
        temperature: Number(temperature),
        fallback: fallback === 'none' ? null : { type: fallback },
      };
      if (newKey && newKey !== MASK) body.apiKey = newKey;
      const cfg = await api.put('/settings/ai-provider', body);
      saved = cfg.providers ?? {};
      type = cfg.type ?? type;
      fallback = cfg.fallback?.type ?? 'none';
      loadFields();
      toast({ title: 'AI provider saved', description: `${type}${model ? ` · ${model}` : ''}` });
    } catch (err: any) {
      toast({ title: 'Save failed', description: err.message, variant: 'destructive' });
    } finally {
      busy = false;
    }
  }
</script>

<Card
  title="AI provider"
  description="Who decides which tool to call: a local mock matcher, Ollama/Llama.cpp, or a cloud LLM. Every provider keeps its own settings; the selected one is the default that answers."
>
  <div class="grid gap-3 sm:grid-cols-2">
    <label class="space-y-1 text-sm">
      <span class="font-medium">Provider type</span>
      <Select bind:value={type} onchange={loadFields}>
        {#each TYPES as t}<option value={t}>{t}</option>{/each}
      </Select>
    </label>
    <label class="space-y-1 text-sm">
      <span class="font-medium">Model</span>
      <Input placeholder={KNOWNS[type]?.model || 'model id'} bind:value={model} />
    </label>
    <label class="space-y-1 text-sm">
      <span class="font-medium">Base URL (optional)</span>
      <Input placeholder={KNOWNS[type]?.baseUrl || (type === 'ollama' ? 'auto (sidecar / :11434)' : 'auto per provider')} bind:value={baseUrl} />
    </label>
    <label class="space-y-1 text-sm">
      <span class="font-medium">Temperature</span>
      <Input type="number" min="0" max="1" step="0.1" bind:value={temperature} />
    </label>
    {#if KNOWNS[type]?.key}
      <label class="space-y-1 text-sm">
        <span class="font-medium">API key</span>
        <Input type="password" placeholder={saved[type]?.hasApiKey ? MASK : 'paste a new key to replace'} bind:value={newKey} />
      </label>
    {:else}
      <label class="space-y-1 text-sm">
        <span class="font-medium">API key</span>
        <span class="block text-xs text-muted-foreground">not needed for this provider</span>
      </label>
    {/if}
    <label class="space-y-1 text-sm">
      <span class="font-medium">Fallback provider</span>
      <Select bind:value={fallback}>
        <option value="none">none</option>
        {#each TYPES as t}<option value={t}>{t}</option>{/each}
      </Select>
    </label>
  </div>
  <div class="mt-4 flex items-center gap-2">
    <Button onclick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
    {#if saved[type]?.hasApiKey}<Badge variant="outline">key configured</Badge>{/if}
    <span class="text-xs text-muted-foreground">Keys are stored server-side and never sent back to the browser.</span>
  </div>
</Card>

<Card
  class="mt-4"
  title="Speech (multi-language)"
  description={'Determines the language the speech pipeline assumes per voice request. "auto" lets faster-whisper guess from the audio and CAN misdetect short clips (an English phrase transcribed as Ukrainian/Bulgarian junk); a PINNED code makes recognition + the answer language deterministic.'}
>
  <div class="space-y-3">
    <label class="text-sm">
      <span class="font-medium">STT language</span>
      <div class="mt-1"><Input placeholder="auto" bind:value={sttLanguage} /></div>
      <span class="text-xs text-muted-foreground">Recommended: your household's MAIN language (en, ru, es, de...) unless recordings genuinely mix languages. "auto" guesses per recording and mislabels short utterances.</span>
    </label>
    <label class="text-sm">
      <span class="font-medium">TTS voice per language</span>
      <textarea
        class="mt-1 min-h-24 w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        placeholder={'en=en_US-lessac-medium\nde=de_DE-thorsten-medium\nru=ru_RU-irina-medium'}
        bind:value={voicesText}
      ></textarea>
      <span class="text-xs text-muted-foreground">One "code=voice" per line. Unknown/missing codes keep the piper startup voice. Voice models must exist in the piper container.</span>
    </label>
    <div class="flex items-center gap-2">
      <Button onclick={saveSpeech}>Save speech settings</Button>
      {#if speechError}<span class="text-xs text-destructive">{speechError}</span>{/if}
    </div>
  </div>
</Card>

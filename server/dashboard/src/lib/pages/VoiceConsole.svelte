<script lang="ts">
  import { api } from '../api';
  import { blobToWav } from '../wav';
  import { toast } from '../stores';
  import { t } from '../i18n';
  import Badge from '../ui/badge.svelte';
  import Button from '../ui/button.svelte';
  import Card from '../ui/card.svelte';

  let recording = $state(false);
  let busy = $state(false);
  let result = $state<any>(null);
  let audioUrl = $state('');
  let recorder: MediaRecorder | null = null;

  async function start() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        busy = true;
        result = null;
        audioUrl = '';
        try {
          // client records → .wav (16 kHz PCM) → POST /voice
          const wav = await blobToWav(new Blob(chunks, { type: rec.mimeType || 'audio/webm' }));
          const form = new FormData();
          form.append('audio', wav, 'speech.wav');
          result = await api.form('/voice', form);
          if (result.audioId) audioUrl = await api.audioUrl(result.audioId);
          if (result.reply) toast({ title: $t('voice.assistant'), description: result.reply });
        } catch (err: any) {
          toast({ title: $t('voice.failed'), description: err.message, variant: 'destructive' });
        } finally {
          busy = false;
        }
      };
      rec.start();
      recorder = rec;
      recording = true;
    } catch (err: any) {
      toast({ title: $t('voice.microphone'), description: err.message, variant: 'destructive' });
    }
  }

  function stop() {
    recorder?.stop();
    recording = false;
    recorder = null;
  }
</script>

<Card
  title={$t('nav.voice')}
  description={$t('voice.description')}
>
  <div class="flex items-center gap-3">
    {#if !recording}
      <Button onclick={start} disabled={busy}>{busy ? $t('voice.processing') : $t('voice.record')}</Button>
    {:else}
      <Button variant="destructive" onclick={stop}>{$t('voice.stop')}</Button>
      <span class="flex items-center gap-2 text-sm text-muted-foreground">
        <span class="size-2 animate-pulse rounded-full bg-red-500"></span> {$t('voice.listening')}
      </span>
    {/if}
    {#if audioUrl}
      <audio controls src={audioUrl} class="ml-auto max-w-sm"></audio>
    {/if}
  </div>

  {#if result}
    <div class="mt-4 space-y-2 text-sm">
      <div class="rounded-md border p-3">
        <p class="text-xs font-medium text-muted-foreground">{$t('voice.transcript')}</p>
        <p class="mt-1">
          {#if result.transcript}{result.transcript}{:else}<em>{$t('voice.silence')}</em>{/if}
        </p>
      </div>
      <div class="rounded-md border p-3">
        <p class="text-xs font-medium text-muted-foreground">{$t('voice.decision')}</p>
        <div class="mt-1 flex flex-wrap items-center gap-2">
          {#if result.tool}
            <Badge>{result.tool}</Badge>
            <span class="font-mono text-xs">{JSON.stringify(result.args)}</span>
          {:else}
            <span class="text-muted-foreground">{$t('voice.noTool')}</span>
          {/if}
          {#if result.language}<Badge variant="outline">🗣 {result.language}</Badge>{/if}
          {#if result.rationale}<Badge variant="outline">{result.rationale}</Badge>{/if}
        </div>
      </div>
      <div class="rounded-md border p-3">
        <p class="text-xs font-medium text-muted-foreground">{$t('voice.toolResult')}</p>
        <pre class="mt-1 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(result.result ?? result.reply, null, 2)}</pre>
      </div>
    </div>
  {/if}
</Card>

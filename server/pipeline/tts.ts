// Text-to-speech proxy (ElevenLabs, Deepgram or an OpenRouter model, picked in the page's
// settings). The browser sends one sentence at a time; we stream raw 16-bit mono PCM back so
// playback can start before the sentence is done. The sample rate is in the content type
// (audio/pcm;rate=24000): 24 kHz for most voices, 44.1 kHz for some OpenRouter models. The API
// keys never leave the server.
import {
  DEEPGRAM_API_KEY,
  DEMO_PASSCODE,
  ELEVENLABS_API_KEY,
  ELEVENLABS_MODEL,
  ELEVENLABS_MODEL_EN,
  OPENROUTER_API_KEY,
  TTS_LIMIT,
} from '../env.js';
import { lookupFailure, resolveRestaurant } from '../businesses.js';
import { TTS_RETRY_BASE_MS } from '../timings.js';
import { openRouterTtsModel, resolveVoice, ttsEnabled, type Lang, type TtsProviderId } from './voices.js';

export const TTS_SAMPLE_RATE = 24_000;

type TtsRequest = { text?: unknown; provider?: unknown; model?: unknown; voiceId?: unknown; speed?: unknown; previousText?: unknown; restaurant?: unknown };
export type TtsResult =
  | { status: number; body: { error: string; message?: string } }
  | { status: 200; stream: ReadableStream<Uint8Array>; contentType: string };

const ttsHits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const hits = (ttsHits.get(ip) ?? []).filter((t) => now - t < TTS_LIMIT.windowMs);
  if (hits.length >= TTS_LIMIT.max) return true;
  hits.push(now);
  ttsHits.set(ip, hits);
  return false;
}

export async function synthesize(
  payload: TtsRequest,
  passcode: string | undefined,
  ip: string,
  signal: AbortSignal,
): Promise<TtsResult> {
  let lang: Lang;
  let custom = false;
  try {
    const r = await resolveRestaurant(payload?.restaurant);
    lang = r.language;
    custom = Boolean(r.custom);
  } catch (err) {
    return lookupFailure(err, 'speech');
  }
  if (!ttsEnabled(lang)) return { status: 404, body: { error: 'tts_not_configured' } };
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) return { status: 401, body: { error: 'wrong_passcode' } };

  const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
  if (!text || text.length > TTS_LIMIT.maxChars) return { status: 400, body: { error: 'invalid_text' } };

  // Only voices configured on the server can be used (no spending credits on arbitrary voices).
  const choice = resolveVoice(lang, payload.provider, payload.model, payload.voiceId);
  if (!choice) return { status: 404, body: { error: 'tts_not_configured' } };
  const speed = Math.min(1.2, Math.max(0.7, Number(payload.speed) || 1));
  const previousText =
    typeof payload.previousText === 'string' ? payload.previousText.slice(-TTS_LIMIT.maxChars) : undefined;

  if (rateLimited(ip)) return { status: 429, body: { error: 'too_many_requests' } };
  if (choice.provider === 'openrouter' && Date.now() < openRouterQuotaResetAt)
    return quotaExhausted(openRouterQuotaResetAt);

  const label = LABELS[choice.provider];
  try {
    const upstream =
      choice.provider === 'deepgram'
        ? await deepgramSpeak(text, choice.voice, signal)
        : choice.provider === 'openrouter'
          ? await openRouterSpeak(text, choice.model, choice.voice, lang, speed, signal, custom)
          : await elevenLabsSpeak(text, choice.voice, lang, speed, previousText, signal);
    if (!upstream) return { status: 499, body: { error: 'client_closed' } };
    if (choice.provider === 'openrouter' && upstream.status === 429) {
      const text = await upstream.text().catch(() => '');
      const resetAt = dailyQuotaReset(text);
      if (resetAt) {
        // Out of free requests for the day: stop calling OpenRouter until the reset.
        openRouterQuotaResetAt = resetAt;
        console.error(`${label} TTS daily quota used up; skipping it until ${new Date(resetAt).toISOString()}`);
        return quotaExhausted(resetAt);
      }
      console.error(`${label} TTS failed:`, upstream.status, text);
      return ttsFailed(`${label} (HTTP ${upstream.status}): ${upstreamMessage(text)}`);
    }
    if (!upstream.ok || !upstream.body) {
      const text = await upstream.text().catch(() => '');
      console.error(`${label} TTS failed:`, upstream.status, text);
      return ttsFailed(`${label} (HTTP ${upstream.status}): ${upstreamMessage(text)}`);
    }
    // OpenRouter says which rate the model produced (e.g. audio/pcm;rate=44100;channels=1).
    let rate = TTS_SAMPLE_RATE;
    if (choice.provider === 'openrouter') {
      const type = upstream.headers.get('content-type') ?? '';
      if (!type.startsWith('audio/pcm')) {
        console.error(`${label} TTS returned ${type || 'no content type'} instead of PCM (${choice.model})`);
        await upstream.body.cancel().catch(() => {});
        return ttsFailed(`${label} returned ${type || 'no content type'} instead of audio`);
      }
      rate = Number(/rate=(\d+)/.exec(type)?.[1]) || TTS_SAMPLE_RATE;
    }
    return { status: 200, stream: upstream.body, contentType: `audio/pcm;rate=${rate}` };
  } catch (err) {
    if (signal.aborted) return { status: 499, body: { error: 'client_closed' } };
    console.error(`${label} TTS error:`, err);
    return ttsFailed(`${label}: ${err instanceof Error ? err.message : 'request failed'}`);
  }
}

// Error bodies carry a short, human-readable message the page shows in its snackbar.
function ttsFailed(message: string): TtsResult {
  return { status: 502, body: { error: 'tts_failed', message } };
}

function quotaExhausted(resetAt: number): TtsResult {
  const resets = new Date(resetAt).toISOString().slice(11, 16);
  return {
    status: 503,
    body: { error: 'tts_quota_exhausted', message: `OpenRouter: free daily limit used up (resets ${resets} UTC)` },
  };
}

// The provider's own error text (JSON {error:{message}}, {detail}, … or plain text), kept short.
function upstreamMessage(body: string): string {
  let msg = body;
  try {
    const json = JSON.parse(body);
    const m = json?.error?.message ?? json?.error ?? json?.detail?.message ?? json?.detail ?? json?.message ?? json?.err_msg;
    if (m) msg = typeof m === 'string' ? m : JSON.stringify(m);
  } catch {}
  msg = msg.trim();
  return msg ? (msg.length > 200 ? `${msg.slice(0, 200)}…` : msg) : 'no details';
}

const LABELS: Record<TtsProviderId, string> = { elevenlabs: 'ElevenLabs', deepgram: 'Deepgram', openrouter: 'OpenRouter' };

// Null when the caller hung up while we were retrying.
async function elevenLabsSpeak(
  text: string,
  voiceId: string,
  lang: Lang,
  speed: number,
  previousText: string | undefined,
  signal: AbortSignal,
): Promise<Response | null> {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=pcm_${TTS_SAMPLE_RATE}`;
  const body = JSON.stringify({
    text,
    model_id: lang === 'en' ? ELEVENLABS_MODEL_EN : ELEVENLABS_MODEL,
    language_code: lang,
    // Earlier sentences of the same reply, so intonation carries across sentence breaks.
    previous_text: previousText || undefined,
    voice_settings: { speed },
  });
  for (let attempt = 0; ; attempt++) {
    const upstream = await fetch(url, {
      method: 'POST',
      signal,
      headers: { 'xi-api-key': ELEVENLABS_API_KEY, 'content-type': 'application/json' },
      body,
    });
    // A Voice Library voice that isn't in "My Voices" gets added to the account on first
    // use; sentences requested in parallel then collide with 409 "already_running".
    // It clears within a moment, so retry a few times instead of losing the sentence.
    if (upstream.status !== 409 || attempt >= 4) return upstream;
    await upstream.body?.cancel().catch(() => {});
    await new Promise((r) => setTimeout(r, TTS_RETRY_BASE_MS * (attempt + 1)));
    if (signal.aborted) return null;
  }
}

// Deepgram Aura: the voice is the model name (e.g. aura-2-thalia-en). linear16 with
// container=none streams bare PCM, the same format as ElevenLabs' pcm_24000. The speed
// setting isn't sent (ElevenLabs only).
function deepgramSpeak(text: string, model: string, signal: AbortSignal): Promise<Response> {
  const params = new URLSearchParams({
    model,
    encoding: 'linear16',
    sample_rate: String(TTS_SAMPLE_RATE),
    container: 'none',
  });
  return fetch(`https://api.deepgram.com/v1/speak?${params}`, {
    method: 'POST',
    signal,
    headers: { authorization: `Token ${DEEPGRAM_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
}

// OpenRouter text-to-speech (POST /audio/speech): streams raw PCM. Speed is only sent to
// models that honour it, and the accent request only to models that take instructions (Fish
// Audio would read it out as a bracketed tag, HeyGen ignores it).
const OPENROUTER_TTS_INSTRUCTIONS: Record<Lang, string> = {
  ar: 'Speak natural Cairene Egyptian Arabic (Egyptian dialect, not Modern Standard Arabic), like a friendly, calm restaurant call-center agent on the phone.',
  en: 'Speak like a friendly, upbeat restaurant phone agent, at a natural conversational pace.',
};

// The same for custom businesses ("Add your business"): not every business is a restaurant.
const CUSTOM_TTS_INSTRUCTIONS: Record<Lang, string> = {
  ar: 'Speak natural Cairene Egyptian Arabic (Egyptian dialect, not Modern Standard Arabic), like a friendly, calm call-center agent on the phone.',
  en: 'Speak like a friendly, upbeat phone agent, at a natural conversational pace.',
};

// When OpenRouter's free-tier daily limit is used up, every request fails until the reset,
// so remember the reset time instead of calling (and logging) for each sentence.
let openRouterQuotaResetAt = 0;

// The reset time (ms) if a 429 body is the daily limit rather than a short burst limit.
function dailyQuotaReset(body: string): number | null {
  try {
    const error = JSON.parse(body)?.error;
    const reset = Number(error?.metadata?.headers?.['X-RateLimit-Reset']);
    const daily = /daily|per-day/.test(`${error?.metadata?.limit_source ?? ''} ${error?.message ?? ''}`);
    if (!daily && !(reset - Date.now() > 5 * 60_000)) return null;
    // Fall back to an hour if the reset time is missing or odd.
    return reset > Date.now() ? reset : Date.now() + 60 * 60_000;
  } catch {
    return null;
  }
}

// Null when the caller hung up while we were retrying.
async function openRouterSpeak(
  text: string,
  model: string,
  voice: string,
  lang: Lang,
  speed: number,
  signal: AbortSignal,
  custom = false,
): Promise<Response | null> {
  const caps = openRouterTtsModel(model);
  const body = JSON.stringify({
    model,
    input: text,
    voice,
    response_format: 'pcm',
    ...(caps?.speed && speed !== 1 && { speed }),
    ...(caps?.instructions && { instructions: (custom ? CUSTOM_TTS_INSTRUCTIONS : OPENROUTER_TTS_INSTRUCTIONS)[lang] }),
  });
  for (let attempt = 0; ; attempt++) {
    const upstream = await fetch('https://openrouter.ai/api/v1/audio/speech', {
      method: 'POST',
      signal,
      headers: { authorization: `Bearer ${OPENROUTER_API_KEY}`, 'content-type': 'application/json' },
      body,
    });
    // The free models are rate limited; a reply's sentences are requested in parallel, so
    // one of them can be turned away for a moment. Retry a couple of times, unless it's the
    // daily limit (retrying that only wastes time).
    if (upstream.status !== 429 || attempt >= 2) return upstream;
    const text = await upstream.text().catch(() => '');
    if (dailyQuotaReset(text)) return new Response(text, { status: 429 });
    await new Promise((r) => setTimeout(r, TTS_RETRY_BASE_MS * (attempt + 1)));
    if (signal.aborted) return null;
  }
}

// Shared by Express and Vercel: both hand us a Node ServerResponse-like object.
export async function sendTts(
  result: TtsResult,
  res: { status(code: number): any; setHeader(k: string, v: string): any; write(chunk: Uint8Array): boolean; end(): any; json?(b: unknown): any },
) {
  if (!('stream' in result)) {
    res.status(result.status);
    res.setHeader('content-type', 'application/json');
    res.write(new TextEncoder().encode(JSON.stringify(result.body)));
    res.end();
    return;
  }
  res.status(200);
  res.setHeader('content-type', result.contentType);
  res.setHeader('cache-control', 'no-store');
  const reader = result.stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  } catch {
    // Client hung up (caller interrupted the agent) — nothing to do.
  } finally {
    res.end();
  }
}

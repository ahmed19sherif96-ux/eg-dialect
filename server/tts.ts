// ElevenLabs text-to-speech proxy. The browser sends one sentence at a time; we stream
// raw PCM (16-bit, 24 kHz, mono) back so playback can start before the sentence is done.
// The ElevenLabs key never leaves the server.
import {
  DEMO_PASSCODE,
  ELEVENLABS_API_KEY,
  ELEVENLABS_MODEL,
  ELEVENLABS_MODEL_EN,
  TTS_LIMIT,
  elevenLabsEnabled,
  voicesFor,
} from './env.js';
import { getRestaurant } from './restaurants.js';
import { TTS_RETRY_BASE_MS } from './timings.js';

export const TTS_SAMPLE_RATE = 24_000;

type TtsRequest = { text?: unknown; voiceId?: unknown; speed?: unknown; previousText?: unknown; restaurant?: unknown };
export type TtsResult =
  | { status: number; body: { error: string } }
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
  const lang = getRestaurant(payload?.restaurant).language;
  if (!elevenLabsEnabled(lang)) return { status: 404, body: { error: 'tts_not_configured' } };
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) return { status: 401, body: { error: 'wrong_passcode' } };

  const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
  if (!text || text.length > TTS_LIMIT.maxChars) return { status: 400, body: { error: 'invalid_text' } };

  // Only voices configured on the server can be used (no spending credits on arbitrary voices).
  const voices = voicesFor(lang);
  const voice = voices.find((v) => v.id === payload.voiceId) ?? voices[0];
  const speed = Math.min(1.2, Math.max(0.7, Number(payload.speed) || 1));
  const previousText =
    typeof payload.previousText === 'string' ? payload.previousText.slice(-TTS_LIMIT.maxChars) : undefined;

  if (rateLimited(ip)) return { status: 429, body: { error: 'too_many_requests' } };

  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice.id)}/stream?output_format=pcm_${TTS_SAMPLE_RATE}`;
  const body = JSON.stringify({
    text,
    model_id: lang === 'en' ? ELEVENLABS_MODEL_EN : ELEVENLABS_MODEL,
    language_code: lang,
    // Earlier sentences of the same reply, so intonation carries across sentence breaks.
    previous_text: previousText || undefined,
    voice_settings: { speed },
  });
  try {
    let upstream: Response;
    for (let attempt = 0; ; attempt++) {
      upstream = await fetch(url, {
        method: 'POST',
        signal,
        headers: { 'xi-api-key': ELEVENLABS_API_KEY, 'content-type': 'application/json' },
        body,
      });
      // A Voice Library voice that isn't in "My Voices" gets added to the account on first
      // use; sentences requested in parallel then collide with 409 "already_running".
      // It clears within a moment, so retry a few times instead of losing the sentence.
      if (upstream.status !== 409 || attempt >= 4) break;
      await upstream.body?.cancel().catch(() => {});
      await new Promise((r) => setTimeout(r, TTS_RETRY_BASE_MS * (attempt + 1)));
      if (signal.aborted) return { status: 499, body: { error: 'client_closed' } };
    }
    if (!upstream.ok || !upstream.body) {
      console.error('ElevenLabs TTS failed:', upstream.status, await upstream.text().catch(() => ''));
      return { status: 502, body: { error: 'tts_failed' } };
    }
    return { status: 200, stream: upstream.body, contentType: `audio/pcm;rate=${TTS_SAMPLE_RATE}` };
  } catch (err) {
    if (signal.aborted) return { status: 499, body: { error: 'client_closed' } };
    console.error('ElevenLabs TTS error:', err);
    return { status: 502, body: { error: 'tts_failed' } };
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

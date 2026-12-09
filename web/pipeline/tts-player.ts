// Speaks the agent's text replies with ElevenLabs, Deepgram or an OpenRouter text-to-speech
// model (through our /api/tts proxy).
// Text arrives from the Realtime model as small deltas; we cut it into sentences, request
// each sentence as soon as it's complete (in parallel), and play them back-to-back in order
// while their PCM audio is still streaming in.

import { currentRestaurant } from '../restaurant';
import { createEchoSafeOutput, needsEchoSafeOutput, type EchoSafeOutput } from './echo-safe-output';
import { TTS_MIN_CHUNK_MS, TTS_REBUFFER_MS, TTS_SECONDS_PER_CHAR, TTS_START_LEAD_S } from '../../server/timings';

// Sample rate when the response doesn't say (server/pipeline/tts.ts sends audio/pcm;rate=N).
const DEFAULT_SAMPLE_RATE = 24_000;

// Sentence ends: Latin/Arabic punctuation and newlines.
const SENTENCE_END = /[.!?؟…\n]/;
const MIN_SENTENCE_CHARS = 12;
const LONG_CLAUSE_CHARS = 120; // also split a long sentence at an Arabic/Latin comma

/** One piece of a reply's text as it was cut for speech, with when its audio plays. */
type Piece = {
  raw: string; // exactly the text the model streamed (so pieces join back into the reply)
  spoken: boolean; // false for pieces with nothing to say aloud (emoji, symbols)
  start: number | null; // AudioContext time its first audio plays, once scheduled
  end: number; // AudioContext time its last scheduled audio ends
  done: boolean; // all of its audio has been scheduled
};

/** What the caller actually heard of a reply that was cut off. */
export type Interruption = { responseId: string; heard: string };

type Options = {
  getProvider: () => string;
  /** The OpenRouter model ('' for providers without a model choice). */
  getModel: () => string;
  getVoiceId: () => string;
  getSpeed: () => number;
  getPasscode: () => string;
  onSpeakingStart: () => void;
  onIdle: () => void;
  /** A sentence couldn't be spoken; message says why (from the server when it knows). */
  onError: (message: string) => void;
};

export class TtsPlayer {
  private ctx: AudioContext | null = null;
  // All speech goes into `out`, which plays either directly or through the echo-safe
  // loopback (echo-safe-output.ts), so the phone's echo canceller removes it from the mic.
  private out: GainNode | null = null;
  private echoSafe: EchoSafeOutput | null = null;
  private echoSafeSetup: Promise<void> | null = null;
  private readonly speaker = Object.assign(new Audio(), { autoplay: true });
  private nextTime = 0;
  private playing = new Set<AudioBufferSourceNode>();
  private aborts = new Set<AbortController>();
  private chain: Promise<void> = Promise.resolve();
  private pending = 0; // sentences requested but not fully scheduled yet
  private generation = 0; // bumped by stop(), so stale work drops out
  private speaking = false;

  // Per-reply text buffering.
  private buffer = '';
  private spokenSoFar = '';
  private ignoredResponses = new Set<string>();
  private currentResponse: string | null = null;
  // Every piece of the latest reply (across its tool rounds), to tell what was heard.
  private utterance: { id: string; pieces: Piece[] } | null = null;

  constructor(private opts: Options) {}

  /** Call inside the tap handler, so mobile browsers allow playback. */
  unlock() {
    if (!this.ctx) {
      const ctx = new AudioContext();
      this.ctx = ctx;
      // Mobile browsers suspend audio on their own (iOS: "interrupted" by a notification,
      // the screen locking or the mic starting). Resume it, or the agent goes silent.
      ctx.onstatechange = () => {
        if (this.ctx === ctx && ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => {});
      };
      this.out = ctx.createGain();
      this.out.connect(ctx.destination);
    }
    this.ctx.resume().catch(() => {});
    // Started inside the tap, so it may play the loopback later (mobile autoplay rules).
    if (needsEchoSafeOutput()) void this.speaker.play().catch(() => {});
  }

  /**
   * Route the voice through the echo-safe loopback (Chromium only; once per page). Resolves
   * when it is in place, or when it couldn't be set up and the voice plays directly.
   */
  prepareEchoSafeOutput(): Promise<void> {
    if (!needsEchoSafeOutput() || !this.ctx || !this.out) return Promise.resolve();
    const ctx = this.ctx;
    const out = this.out;
    this.echoSafeSetup ??= createEchoSafeOutput(ctx, this.speaker).then((echoSafe) => {
      if (!echoSafe || this.ctx !== ctx) {
        echoSafe?.close();
        this.echoSafeSetup = null; // try again next call
        return;
      }
      this.echoSafe = echoSafe;
      out.disconnect();
      out.connect(echoSafe.node);
      console.info('[agent voice plays through the echo-safe loopback]');
    });
    return this.echoSafeSetup;
  }

  /** Feed a text delta from response.output_text.delta. */
  pushDelta(responseId: string, delta: string) {
    if (this.ignoredResponses.has(responseId)) return;
    if (this.currentResponse !== responseId) {
      this.currentResponse = responseId;
      this.buffer = '';
      this.spokenSoFar = '';
    }
    if (this.utterance?.id !== responseId) this.utterance = { id: responseId, pieces: [] };
    this.buffer += delta;
    this.flushSentences(false);
  }

  /** The reply's text is complete: speak whatever is left. */
  endResponse(responseId: string) {
    if (this.ignoredResponses.has(responseId) || this.currentResponse !== responseId) return;
    this.flushSentences(true);
    this.currentResponse = null;
  }

  /**
   * Caller barged in: silence immediately and drop the rest of this reply.
   * Returns what the caller heard of the reply if part of it went unheard, else null.
   */
  stop(): Interruption | null {
    const interruption = this.heardSoFar();
    this.utterance = null;
    if (this.currentResponse) this.ignoredResponses.add(this.currentResponse);
    this.currentResponse = null;
    this.buffer = '';
    this.spokenSoFar = '';
    this.generation++;
    this.aborts.forEach((a) => a.abort());
    this.aborts.clear();
    this.playing.forEach((s) => {
      s.onended = null;
      try {
        s.stop();
      } catch {}
    });
    this.playing.clear();
    this.chain = Promise.resolve();
    this.pending = 0;
    this.nextTime = 0;
    this.speaking = false;
    return interruption;
  }

  // Text of the latest reply the caller has heard, cut at the playback position (a prefix
  // of the streamed text). The conversation compares it with the full reply.
  private heardSoFar(): Interruption | null {
    const u = this.utterance;
    if (!u || !this.ctx) return null;
    const now = this.ctx.currentTime;
    let heard = '';
    for (const p of u.pieces) {
      if (!p.spoken) {
        heard += p.raw; // silent piece: heard as soon as everything before it was
        continue;
      }
      if (p.start === null || p.start > now) break;
      if (p.done && p.end <= now) {
        heard += p.raw;
        continue;
      }
      // Cut off inside this piece: estimate how far in from the playback position. If its
      // audio is still streaming in, guess its full length from the text.
      const duration = p.done ? p.end - p.start : Math.max(p.end - p.start, p.raw.length * TTS_SECONDS_PER_CHAR);
      const chars = Math.floor(p.raw.length * Math.min(1, (now - p.start) / duration));
      heard += cutAtWord(p.raw, chars);
      break;
    }
    return { responseId: u.id, heard };
  }

  close() {
    this.stop();
    this.echoSafe?.close();
    this.echoSafe = null;
    this.echoSafeSetup = null;
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.out = null;
  }

  get isBusy() {
    return this.pending > 0 || this.playing.size > 0;
  }

  private flushSentences(final: boolean) {
    for (;;) {
      const cut = this.findCut();
      if (cut === -1) break;
      this.speakSentence(this.buffer.slice(0, cut));
      this.buffer = this.buffer.slice(cut);
    }
    if (final) {
      this.speakSentence(this.buffer);
      this.buffer = '';
    }
  }

  private findCut(): number {
    for (let i = MIN_SENTENCE_CHARS; i < this.buffer.length; i++) {
      if (SENTENCE_END.test(this.buffer[i])) return i + 1;
    }
    if (this.buffer.length > LONG_CLAUSE_CHARS) {
      const comma = Math.max(this.buffer.lastIndexOf('،'), this.buffer.lastIndexOf(','));
      if (comma >= MIN_SENTENCE_CHARS) return comma + 1;
    }
    return -1;
  }

  private speakSentence(raw: string) {
    if (!raw) return;
    // Strip things that shouldn't be read aloud (emoji, markdown symbols).
    const text = raw.replace(/[*_#`>|~]/g, ' ').replace(/\p{Extended_Pictographic}/gu, '').trim();
    const spoken = !!text && /[\p{L}\p{N}]/u.test(text);
    const piece: Piece = { raw, spoken, start: null, end: 0, done: false };
    this.utterance?.pieces.push(piece);
    if (!spoken) return;
    const previousText = this.spokenSoFar;
    this.spokenSoFar += ` ${text}`;

    const gen = this.generation;
    const abort = new AbortController();
    this.aborts.add(abort);
    this.pending++;
    // Start the request now (overlapping with the previous sentence's playback)…
    const response = fetch('/api/tts', {
      method: 'POST',
      signal: abort.signal,
      headers: { 'content-type': 'application/json', 'x-demo-passcode': this.opts.getPasscode() },
      body: JSON.stringify({
        restaurant: currentRestaurant().id,
        text,
        previousText: previousText.trim() || undefined,
        provider: this.opts.getProvider(),
        model: this.opts.getModel() || undefined,
        voiceId: this.opts.getVoiceId(),
        speed: this.opts.getSpeed(),
      }),
    });
    // …but play strictly in order.
    this.chain = this.chain
      .then(() => this.playStream(response, gen, piece))
      .catch((err) => {
        if (gen === this.generation) console.error('TTS failed', err);
      })
      .finally(() => {
        this.aborts.delete(abort);
        if (gen !== this.generation) return;
        this.pending--;
        this.checkIdle();
      });
  }

  private async playStream(responsePromise: Promise<Response>, gen: number, piece: Piece) {
    const res = await responsePromise;
    if (!res.ok || !res.body) {
      const body = await res.json().catch(() => null);
      if (gen === this.generation && res.status !== 499) this.opts.onError(body?.message ?? body?.error ?? `HTTP ${res.status}`);
      throw new Error(`tts ${res.status}`);
    }
    const rate = Number(/rate=(\d+)/.exec(res.headers.get('content-type') ?? '')?.[1]) || DEFAULT_SAMPLE_RATE;
    const minChunkSamples = (rate * TTS_MIN_CHUNK_MS) / 1000;
    const rebufferSamples = (rate * TTS_REBUFFER_MS) / 1000;
    // Audio already queued ahead of the playback position, in seconds.
    const queuedAhead = () => (this.ctx ? this.nextTime - this.ctx.currentTime : 0);
    const reader = res.body.getReader();
    let leftover: Uint8Array | null = null; // odd byte split across network chunks
    let samples: number[] = [];

    const schedule = () => {
      if (!samples.length || gen !== this.generation || !this.ctx) return;
      const buf = this.ctx.createBuffer(1, samples.length, rate);
      buf.getChannelData(0).set(samples);
      samples = [];
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.out ?? this.ctx.destination);
      const startAt = Math.max(this.nextTime, this.ctx.currentTime + TTS_START_LEAD_S);
      src.start(startAt);
      this.nextTime = startAt + buf.duration;
      piece.start ??= startAt;
      piece.end = this.nextTime;
      this.playing.add(src);
      if (!this.speaking) {
        this.speaking = true;
        this.opts.onSpeakingStart();
      }
      src.onended = () => {
        this.playing.delete(src);
        this.checkIdle();
      };
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (gen !== this.generation) {
        reader.cancel().catch(() => {});
        return;
      }
      if (done) break;
      let bytes = value;
      if (leftover) {
        const merged = new Uint8Array(leftover.length + bytes.length);
        merged.set(leftover);
        merged.set(bytes, leftover.length);
        bytes = merged;
        leftover = null;
      }
      const even = bytes.length - (bytes.length % 2);
      if (even < bytes.length) leftover = bytes.slice(even);
      const view = new DataView(bytes.buffer, bytes.byteOffset, even);
      for (let i = 0; i < even; i += 2) samples.push(view.getInt16(i, true) / 32768);
      // Nothing (or almost nothing) left to play: collect a little more first, so a slow
      // connection doesn't play in choppy bursts.
      const need = queuedAhead() > TTS_MIN_CHUNK_MS / 1000 ? minChunkSamples : rebufferSamples;
      if (samples.length >= need) schedule();
    }
    schedule();
    if (gen === this.generation) piece.done = true;
  }

  private checkIdle() {
    if (this.speaking && !this.isBusy) {
      this.speaking = false;
      this.opts.onIdle();
    }
  }
}

// The first `chars` characters of text, backed up to the last whole word.
function cutAtWord(text: string, chars: number): string {
  if (chars >= text.length) return text;
  const space = text.lastIndexOf(' ', chars);
  return space > 0 ? text.slice(0, space) : '';
}

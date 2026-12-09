// Speaks the agent's text replies with ElevenLabs (through our /api/tts proxy).
// Text arrives from the Realtime model as small deltas; we cut it into sentences, request
// each sentence as soon as it's complete (in parallel), and play them back-to-back in order
// while their PCM audio is still streaming in.

import { currentRestaurant } from './restaurant';

const SAMPLE_RATE = 24_000; // must match server/tts.ts
const MIN_CHUNK_SAMPLES = 2_400; // schedule audio in >=100 ms pieces to avoid crackles
const START_LEAD_S = 0.05;

// Sentence ends: Latin/Arabic punctuation and newlines.
const SENTENCE_END = /[.!?؟…\n]/;
const MIN_SENTENCE_CHARS = 12;
const LONG_CLAUSE_CHARS = 120; // also split a long sentence at an Arabic/Latin comma

type Options = {
  getVoiceId: () => string;
  getSpeed: () => number;
  getPasscode: () => string;
  onSpeakingStart: () => void;
  onIdle: () => void;
};

export class TtsPlayer {
  private ctx: AudioContext | null = null;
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

  constructor(private opts: Options) {}

  /** Call inside the tap handler, so mobile browsers allow playback. */
  unlock() {
    this.ctx ??= new AudioContext();
    this.ctx.resume().catch(() => {});
  }

  /** Feed a text delta from response.output_text.delta. */
  pushDelta(responseId: string, delta: string) {
    if (this.ignoredResponses.has(responseId)) return;
    if (this.currentResponse !== responseId) {
      this.currentResponse = responseId;
      this.buffer = '';
      this.spokenSoFar = '';
    }
    this.buffer += delta;
    this.flushSentences(false);
  }

  /** The reply's text is complete: speak whatever is left. */
  endResponse(responseId: string) {
    if (this.ignoredResponses.has(responseId) || this.currentResponse !== responseId) return;
    this.flushSentences(true);
    this.currentResponse = null;
  }

  /** Caller barged in: silence immediately and drop the rest of this reply. */
  stop() {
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
  }

  close() {
    this.stop();
    this.ctx?.close().catch(() => {});
    this.ctx = null;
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
    // Strip things that shouldn't be read aloud (emoji, markdown symbols).
    const text = raw.replace(/[*_#`>|~]/g, ' ').replace(/\p{Extended_Pictographic}/gu, '').trim();
    if (!text || !/[\p{L}\p{N}]/u.test(text)) return;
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
        voiceId: this.opts.getVoiceId(),
        speed: this.opts.getSpeed(),
      }),
    });
    // …but play strictly in order.
    this.chain = this.chain
      .then(() => this.playStream(response, gen))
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

  private async playStream(responsePromise: Promise<Response>, gen: number) {
    const res = await responsePromise;
    if (!res.ok || !res.body) throw new Error(`tts ${res.status}`);
    const reader = res.body.getReader();
    let leftover: Uint8Array | null = null; // odd byte split across network chunks
    let samples: number[] = [];

    const schedule = () => {
      if (!samples.length || gen !== this.generation || !this.ctx) return;
      const buf = this.ctx.createBuffer(1, samples.length, SAMPLE_RATE);
      buf.getChannelData(0).set(samples);
      samples = [];
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.ctx.destination);
      const startAt = Math.max(this.nextTime, this.ctx.currentTime + START_LEAD_S);
      src.start(startAt);
      this.nextTime = startAt + buf.duration;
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
      if (samples.length >= MIN_CHUNK_SAMPLES) schedule();
    }
    schedule();
  }

  private checkIdle() {
    if (this.speaking && !this.isBusy) {
      this.speaking = false;
      this.opts.onIdle();
    }
  }
}

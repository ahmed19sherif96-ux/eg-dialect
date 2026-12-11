// Turns the caller's microphone into text. Three providers, picked in the page's settings
// (the server confirms the choice in /api/session; see server/pipeline/stt.ts):
//   deepgram    Deepgram over WebSocket, live (Egyptian Arabic: ar-EG).
//   openai      OpenAI Realtime *transcription* session over WebRTC, live.
//   openrouter  the browser detects each turn from the mic's loudness and sends the
//               finished clip to /api/transcribe (OpenRouter speech-to-text).
// All report the caller's speech with the same events, so main.ts doesn't care which
// one runs:
//   input_audio_buffer.speech_started                        caller started talking (barge-in)
//   transcript.partial { text }                              live text of the current utterance
//   input_audio_buffer.speech_stopped                        caller's turn is over
//   conversation.item.input_audio_transcription.completed { transcript }
//   error
import {
  LOCAL_VAD_MAX_CLIP_MS,
  LOCAL_VAD_MIN_CLIP_MS,
  LOCAL_VAD_MIN_RMS,
  LOCAL_VAD_MIN_RMS_STRICT,
  LOCAL_VAD_NOISE_RATIO,
  LOCAL_VAD_NOISE_RATIO_STRICT,
  LOCAL_VAD_START_MS,
  NORMAL_SILENCE_MS,
  VAD_PREFIX_PADDING_MS,
  turnDetection,
} from '../../server/timings';

export type SessionInfo =
  | { provider: 'openai'; value: string }
  | { provider: 'deepgram'; value: string; url: string }
  | { provider: 'openrouter'; model: string };

/**
 * What the OpenRouter transcriber needs to call /api/transcribe, and `strictVad`: the
 * "Less sensitive mic" setting (OpenAI and OpenRouter; Deepgram has no such threshold).
 */
export type TranscriberContext = { getPasscode: () => string; restaurant: string; strictVad: boolean };

export interface Transcriber {
  connect(mic: MediaStream): Promise<void>;
  /** How long the caller must stay silent before their turn counts as over. */
  setSilence(ms: number): void;
  close(): void;
}

type OnEvent = (ev: any) => void;

export function createTranscriber(session: SessionInfo, onEvent: OnEvent, ctx: TranscriberContext): Transcriber {
  if (session.provider === 'deepgram') return new DeepgramTranscriber(session.value, session.url, onEvent);
  if (session.provider === 'openrouter') return new OpenRouterTranscriber(session.model, ctx, onEvent);
  return new OpenAITranscriber(session.value, ctx.strictVad, onEvent);
}

// ---- Mic capture as 16-bit PCM (Deepgram and OpenRouter) ----

// Mic audio is captured with Web Audio. The context must be created/resumed inside the
// Start button's tap handler (mobile autoplay rules), so main.ts calls this right away.
let captureCtx: AudioContext | null = null;
export function unlockMicCapture() {
  if (!captureCtx || captureCtx.state === 'closed') {
    const ctx = new AudioContext();
    captureCtx = ctx;
    // Mobile browsers can suspend it on their own (iOS "interrupted"); the mic then goes
    // quiet and the caller is no longer heard. Resume it.
    ctx.onstatechange = () => {
      if (captureCtx === ctx && ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => {});
    };
  }
  captureCtx.resume().catch(() => {});
}

/** The unlocked mic AudioContext (also used by the speaker gate, web/speaker-gate.ts). */
export function micContext(): AudioContext {
  unlockMicCapture();
  return captureCtx!;
}

// Converts the mic to 16 kHz 16-bit PCM (what Deepgram gets as encoding=linear16) and
// posts it in ~50 ms pieces. Downsampling averages each window of input samples, which
// also filters out the high frequencies that would otherwise alias.
const PCM_WORKLET = `
class PcmSender extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.step = sampleRate / options.processorOptions.targetRate;
    this.pos = 0; this.sum = 0; this.cnt = 0;
    this.size = Math.round(options.processorOptions.targetRate / 20);
    this.out = new Int16Array(this.size); this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.cnt++; this.pos += 1;
      if (this.pos >= this.step) {
        this.pos -= this.step;
        const s = Math.max(-1, Math.min(1, this.sum / this.cnt));
        this.sum = 0; this.cnt = 0;
        this.out[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this.n === this.size) {
          this.port.postMessage(this.out.buffer, [this.out.buffer]);
          this.out = new Int16Array(this.size); this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('pcm-sender', PcmSender);
`;
const TARGET_SAMPLE_RATE = 16000;

/** The PCM sample rate the capture will use (16 kHz, or less if the device can't). */
function captureRate(): number {
  unlockMicCapture();
  return Math.min(TARGET_SAMPLE_RATE, captureCtx!.sampleRate);
}

/** Start posting the mic as 16-bit PCM pieces (~50 ms each). Returns a stop function. */
async function startPcmCapture(mic: MediaStream, rate: number, onPcm: (pcm: ArrayBuffer) => void): Promise<() => void> {
  unlockMicCapture();
  const ctx = captureCtx!;
  const url = URL.createObjectURL(new Blob([PCM_WORKLET], { type: 'application/javascript' }));
  try {
    await ctx.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const source = ctx.createMediaStreamSource(mic);
  const sender = new AudioWorkletNode(ctx, 'pcm-sender', { processorOptions: { targetRate: rate } });
  sender.port.onmessage = (e) => onPcm(e.data);
  // Keep the node in the rendered graph so it is always processed (its output is silent).
  const mute = ctx.createGain();
  mute.gain.value = 0;
  source.connect(sender).connect(mute).connect(ctx.destination);
  return () => [source, sender, mute].forEach((n) => n.disconnect());
}

// ---- Deepgram ----

const KEEPALIVE_MS = 5000;

class DeepgramTranscriber implements Transcriber {
  private ws: WebSocket | null = null;
  private stopCapture: (() => void) | null = null;
  private keepAlive: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  // The caller's current utterance: finished segments (is_final) plus the live guess.
  private finals: string[] = [];
  private interim = '';
  private inSpeech = false;
  private silenceMs = NORMAL_SILENCE_MS;
  private finishTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private token: string, private url: string, private onEvent: OnEvent) {}

  async connect(mic: MediaStream): Promise<void> {
    const rate = captureRate();

    // The short-lived token goes in the WebSocket subprotocol (browsers can't set headers).
    const ws = new WebSocket(`${this.url}&sample_rate=${rate}`, ['bearer', this.token]);
    this.ws = ws;
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('deepgram connect failed'));
      ws.onclose = (e) => reject(new Error(`deepgram closed: ${e.code} ${e.reason}`));
    });
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      try {
        this.handle(JSON.parse(e.data));
      } catch (err) {
        console.error('bad deepgram message', err);
      }
    };
    ws.onerror = null;
    ws.onclose = (e) => {
      if (!this.closed) this.onEvent({ type: 'error', error: `deepgram closed: ${e.code} ${e.reason}` });
    };

    this.stopCapture = await startPcmCapture(mic, rate, (pcm) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(pcm);
    });

    this.keepAlive = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'KeepAlive' }));
    }, KEEPALIVE_MS);
  }

  private handle(msg: any) {
    if (msg.type === 'Results') {
      const text = String(msg.channel?.alternatives?.[0]?.transcript ?? '').trim();
      if (text) {
        this.cancelFinish(); // still talking
        // Barge-in only on recognized words, so noise or a cough doesn't cut the agent off.
        if (!this.inSpeech) {
          this.inSpeech = true;
          this.onEvent({ type: 'input_audio_buffer.speech_started' });
        }
      }
      if (msg.is_final) {
        if (text) this.finals.push(text);
        this.interim = '';
      } else {
        this.interim = text;
      }
      if (this.inSpeech) this.onEvent({ type: 'transcript.partial', text: this.currentText() });
      // Deepgram heard NORMAL_SILENCE_MS of silence (endpointing) after the speech.
      if (msg.speech_final && this.inSpeech) this.scheduleFinish(NORMAL_SILENCE_MS);
    } else if (msg.type === 'UtteranceEnd') {
      // Backup end-of-turn signal (a gap after the last word), for when speech_final
      // doesn't come, e.g. in background noise.
      if (msg.last_word_end !== -1 && this.inSpeech && !this.finishTimer) this.scheduleFinish(this.silenceMs);
    } else if (msg.type === 'Error') {
      this.onEvent({ type: 'error', error: msg });
    }
  }

  private currentText() {
    return [...this.finals, this.interim].filter(Boolean).join(' ');
  }

  /** End the turn once the caller has been silent for `silenceMs` in total. */
  private scheduleFinish(alreadySilentMs: number) {
    this.cancelFinish();
    this.finishTimer = setTimeout(() => this.finish(), Math.max(0, this.silenceMs - alreadySilentMs));
  }

  private cancelFinish() {
    if (this.finishTimer) clearTimeout(this.finishTimer);
    this.finishTimer = null;
  }

  private finish() {
    this.finishTimer = null;
    const transcript = this.currentText();
    this.finals = [];
    this.interim = '';
    this.inSpeech = false;
    this.onEvent({ type: 'input_audio_buffer.speech_stopped' });
    this.onEvent({ type: 'conversation.item.input_audio_transcription.completed', transcript });
  }

  setSilence(ms: number) {
    // Deepgram's own endpointing stays at NORMAL_SILENCE_MS; a longer wait (phone number
    // dictation) is added here before the turn is handed to the agent.
    this.silenceMs = Math.max(ms, NORMAL_SILENCE_MS);
  }

  close() {
    this.closed = true;
    this.cancelFinish();
    if (this.keepAlive) clearInterval(this.keepAlive);
    this.keepAlive = null;
    this.stopCapture?.();
    this.stopCapture = null;
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'CloseStream' }));
    this.ws?.close();
    this.ws = null;
  }
}

// ---- OpenRouter (per-turn clips) ----

// OpenRouter transcribes finished clips, not a live stream, so turn-taking happens here:
// a piece of mic audio is speech when it is clearly louder than the background noise (echo
// cancellation has already removed most of the agent's own voice). Speech lasting
// LOCAL_VAD_START_MS starts a turn (and barges in); `silenceMs` of quiet ends it, and the
// clip, with a little audio from just before the speech, goes to /api/transcribe.
class OpenRouterTranscriber implements Transcriber {
  private stopCapture: (() => void) | null = null;
  private rate = TARGET_SAMPLE_RATE;
  private silenceMs = NORMAL_SILENCE_MS;
  private minRms: number;
  private noiseRatio: number;
  private noise: number; // running background loudness
  private before: Int16Array[] = []; // recent audio before the turn (prefix padding)
  private clip: Int16Array[] = []; // the current turn
  private inSpeech = false;
  private loudMs = 0; // loud run so far, before the turn starts
  private speechMs = 0; // loud audio in the current turn
  private quietMs = 0; // quiet since the last loud piece
  private clipMs = 0;
  // Transcripts are reported in turn order even if a later request finishes first.
  private reported: Promise<void> = Promise.resolve();
  private aborts = new Set<AbortController>();
  private closed = false;

  constructor(private model: string, private ctx: TranscriberContext, private onEvent: OnEvent) {
    this.minRms = ctx.strictVad ? LOCAL_VAD_MIN_RMS_STRICT : LOCAL_VAD_MIN_RMS;
    this.noiseRatio = ctx.strictVad ? LOCAL_VAD_NOISE_RATIO_STRICT : LOCAL_VAD_NOISE_RATIO;
    this.noise = this.minRms / this.noiseRatio;
  }

  async connect(mic: MediaStream): Promise<void> {
    this.rate = captureRate();
    this.stopCapture = await startPcmCapture(mic, this.rate, (pcm) => this.onPcm(new Int16Array(pcm)));
  }

  private onPcm(pcm: Int16Array) {
    if (this.closed || pcm.length === 0) return;
    const ms = (pcm.length / this.rate) * 1000;
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += (pcm[i] / 32768) ** 2;
    const rms = Math.sqrt(sum / pcm.length);
    const loud = rms >= Math.max(this.minRms, this.noise * this.noiseRatio);

    if (!this.inSpeech) {
      if (!loud) this.noise = this.noise * 0.95 + rms * 0.05;
      this.loudMs = loud ? this.loudMs + ms : 0;
      this.before.push(pcm);
      const keep = Math.ceil((VAD_PREFIX_PADDING_MS + this.loudMs) / ms);
      if (this.before.length > keep) this.before.splice(0, this.before.length - keep);
      if (this.loudMs < LOCAL_VAD_START_MS) return;
      this.inSpeech = true;
      this.clip = this.before;
      this.before = [];
      this.clipMs = this.clip.length * ms;
      this.speechMs = this.loudMs;
      this.quietMs = 0;
      this.loudMs = 0;
      this.onEvent({ type: 'input_audio_buffer.speech_started' });
      return;
    }

    this.clip.push(pcm);
    this.clipMs += ms;
    if (loud) {
      this.speechMs += ms;
      this.quietMs = 0;
    } else {
      this.quietMs += ms;
    }
    if (this.quietMs >= this.silenceMs || this.clipMs >= LOCAL_VAD_MAX_CLIP_MS) this.finish();
  }

  private finish() {
    const clip = this.clip;
    const speechMs = this.speechMs;
    this.clip = [];
    this.inSpeech = false;
    this.speechMs = this.quietMs = this.clipMs = 0;
    this.onEvent({ type: 'input_audio_buffer.speech_stopped' });

    // Too little speech to be words: report an empty turn (main.ts then lets the agent
    // finish anything this cut off).
    const text = speechMs < LOCAL_VAD_MIN_CLIP_MS ? Promise.resolve('') : this.transcribe(toWav(clip, this.rate));
    this.reported = this.reported.then(async () => {
      try {
        const transcript = await text;
        if (!this.closed) this.onEvent({ type: 'conversation.item.input_audio_transcription.completed', transcript });
      } catch (error) {
        if (!this.closed) this.onEvent({ type: 'conversation.item.input_audio_transcription.failed', error });
      }
    });
  }

  private async transcribe(wav: Uint8Array): Promise<string> {
    const abort = new AbortController();
    this.aborts.add(abort);
    try {
      const res = await fetch('/api/transcribe', {
        method: 'POST',
        signal: abort.signal,
        headers: { 'content-type': 'application/json', 'x-demo-passcode': this.ctx.getPasscode() },
        body: JSON.stringify({ model: this.model, restaurant: this.ctx.restaurant, audio: toBase64(wav) }),
      });
      if (!res.ok) throw new Error(`transcribe failed: ${res.status}`);
      const { text } = await res.json();
      return String(text ?? '');
    } finally {
      this.aborts.delete(abort);
    }
  }

  setSilence(ms: number) {
    this.silenceMs = ms;
  }

  close() {
    this.closed = true;
    this.stopCapture?.();
    this.stopCapture = null;
    this.aborts.forEach((a) => a.abort());
    this.aborts.clear();
  }
}

/** 16-bit mono PCM pieces as a WAV file. */
function toWav(pieces: Int16Array[], rate: number): Uint8Array {
  const samples = pieces.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(44 + samples * 2);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  v.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); // bytes per second
  v.setUint16(32, 2, true); // bytes per sample frame
  v.setUint16(34, 16, true); // bits per sample
  text(36, 'data');
  v.setUint32(40, samples * 2, true);
  let at = 44;
  for (const p of pieces) {
    for (let i = 0; i < p.length; i++, at += 2) v.setInt16(at, p[i], true);
  }
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const STEP = 0x8000; // String.fromCharCode takes a limited number of arguments
  for (let i = 0; i < bytes.length; i += STEP) bin += String.fromCharCode(...bytes.subarray(i, i + STEP));
  return btoa(bin);
}

// ---- OpenAI Realtime transcription ----

// Streams the mic to an OpenAI Realtime transcription session over WebRTC. The server does
// voice activity detection and sends the events listed at the top of this file.
class OpenAITranscriber implements Transcriber {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private silenceMs = NORMAL_SILENCE_MS;

  constructor(private clientSecret: string, private strictVad: boolean, private onEvent: OnEvent) {}

  async connect(mic: MediaStream): Promise<void> {
    const pc = new RTCPeerConnection();
    this.pc = pc;
    mic.getAudioTracks().forEach((t) => pc.addTrack(t, mic));

    const dc = pc.createDataChannel('oai-events');
    this.dc = dc;
    dc.onmessage = (e) => {
      try {
        this.onEvent(JSON.parse(e.data));
      } catch (err) {
        console.error('bad realtime event', err);
      }
    };
    const opened = new Promise<void>((resolve, reject) => {
      dc.onopen = () => resolve();
      dc.onerror = () => reject(new Error('data channel failed'));
    });

    await pc.setLocalDescription(await pc.createOffer());
    const res = await fetch('https://api.openai.com/v1/realtime/calls', {
      method: 'POST',
      body: pc.localDescription!.sdp,
      headers: { Authorization: `Bearer ${this.clientSecret}`, 'Content-Type': 'application/sdp' },
    });
    if (!res.ok) throw new Error(`realtime connect failed: ${res.status} ${await res.text()}`);
    await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    await opened;
    // The server minted the session with the normal threshold.
    if (this.strictVad) this.sendTurnDetection();
  }

  setSilence(ms: number) {
    if (ms === this.silenceMs) return;
    this.silenceMs = ms;
    this.sendTurnDetection();
  }

  private sendTurnDetection() {
    // Partial update: only turn detection changes; transcription settings stay as minted.
    this.send({
      type: 'session.update',
      session: { type: 'transcription', audio: { input: { turn_detection: turnDetection(this.silenceMs, this.strictVad) } } },
    });
  }

  private send(event: unknown) {
    if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(event));
  }

  close() {
    this.dc?.close();
    this.pc?.close();
    this.dc = null;
    this.pc = null;
  }
}

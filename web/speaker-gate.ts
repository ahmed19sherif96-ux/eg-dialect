// "Ignore quieter voices" (settings panel). Voice detection can't tell whose voice it hears,
// so someone talking next to the caller counts as the caller. But that person is farther
// from the mic, so their voice arrives much quieter. This gate learns how loud the caller's
// own turns are and flags a turn whose loudest point is well below that as background.
//
// Each flow calls:
//   start()   when a turn starts (speech_started)
//   end()     when it stops: { background, peak }
//   learn()   with the peak of a turn that turned out to be the caller's real words
//   isBackground()  during the turn, to hold off a barge-in
import { GATE_LOOKBACK_MS, GATE_RATIO, GATE_SAMPLE_MS, GATE_WARMUP_TURNS, type GateStrength } from '../server/timings';
import { micContext } from './pipeline/transcriber';

export class SpeakerGate {
  private analyser: AnalyserNode;
  private source: MediaStreamAudioSourceNode;
  private buf: Float32Array<ArrayBuffer>;
  private timer: ReturnType<typeof setInterval>;
  private recent: number[] = []; // loudness of the last GATE_LOOKBACK_MS
  private inTurn = false;
  private peak = 0;
  private usual = 0; // running average of the caller's turn peaks
  private learned = 0;
  private ratio: number;

  constructor(mic: MediaStream, strength: GateStrength) {
    this.ratio = GATE_RATIO[strength];
    const ctx = micContext();
    this.source = ctx.createMediaStreamSource(mic);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.buf = new Float32Array(this.analyser.fftSize);
    this.source.connect(this.analyser);
    this.timer = setInterval(() => this.sample(), GATE_SAMPLE_MS);
  }

  private sample() {
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const v of this.buf) sum += v * v;
    const rms = Math.sqrt(sum / this.buf.length);
    this.recent.push(rms);
    if (this.recent.length > GATE_LOOKBACK_MS / GATE_SAMPLE_MS) this.recent.shift();
    if (this.inTurn) this.peak = Math.max(this.peak, rms);
  }

  /** A turn started. Speech begins a little before it is detected, so recent audio counts. */
  start() {
    this.inTurn = true;
    this.peak = Math.max(0, ...this.recent);
  }

  /** The current turn (so far) is much quieter than the caller usually is. */
  isBackground(): boolean {
    return this.learned >= GATE_WARMUP_TURNS && this.peak < this.usual * this.ratio;
  }

  end(): { background: boolean; peak: number } {
    const result = { background: this.isBackground(), peak: this.peak };
    this.inTurn = false;
    return result;
  }

  /** The turn with this peak was the caller's real words: update their usual loudness. */
  learn(peak: number) {
    if (peak <= 0) return;
    this.usual = this.learned === 0 ? peak : this.usual * 0.7 + peak * 0.3;
    this.learned++;
  }

  close() {
    clearInterval(this.timer);
    this.source.disconnect();
  }
}

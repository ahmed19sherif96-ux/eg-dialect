// Pipeline flow: the caller's speech is transcribed (Deepgram / OpenAI / OpenRouter, see
// transcriber.ts), a text model writes the reply and calls the tools (conversation.ts ->
// /api/chat), and a TTS voice speaks it sentence by sentence (tts-player.ts).
import type { CallFlow, CallFlowEvents, Item } from '../call-flow';
import type { CallerInfo } from '../../server/caller-info';
import { Conversation } from './conversation';
import { createTranscriber, type SessionInfo, type Transcriber } from './transcriber';
import type { TtsPlayer } from './tts-player';
import { looksLikeEcho } from '../echo';
import { BARGE_IN_CONFIRM_MS } from '../../server/timings';
import { SpeakerGate } from '../speaker-gate';
import type { BackgroundVoices } from '../settings';

export type PipelineOptions = {
  /** /api/session's answer for the speech-to-text provider picked in settings. */
  session: SessionInfo;
  /** Shared player: it must be unlocked inside the Start button's tap handler. */
  tts: TtsPlayer;
  restaurant: string;
  getPasscode: () => string;
  /** The text model picked in settings. */
  getModel: () => { provider: string; model: string };
  /** Spoken numbers -> digits in the caller's text (main.ts knows when a phone is being taken). */
  digitize: (text: string) => string;
  /** The "Background voices" switches from the settings panel. */
  background: BackgroundVoices;
};

export class PipelineCall implements CallFlow {
  private conversation: Conversation;
  private transcriber: Transcriber;
  private partial = '';
  // Barge-in: confirmed only once the caller has kept talking for BARGE_IN_CONFIRM_MS.
  private bargeInTimer: ReturnType<typeof setTimeout> | null = null;
  private bargedIn = false;
  private agentTextAtSpeech = '';
  // Until the caller's first real turn, sound alone never cuts the agent off: the echo
  // canceller is still adapting in the first seconds of a call, so the greeting is when echo
  // leaks through most. Real words still interrupt once their transcript arrives.
  private greetingPhase = false;
  // "Ignore quieter voices": set up once the mic is connected, if switched on.
  private gate: SpeakerGate | null = null;
  private turnGate: { background: boolean; peak: number } | null = null;

  constructor(private opts: PipelineOptions, private events: CallFlowEvents) {
    const { tts } = opts;
    this.conversation = new Conversation({
      getPasscode: opts.getPasscode,
      getModel: opts.getModel,
      onTurnStart: () => events.onAgentBusy(),
      onText: (turnId, delta) => tts.pushDelta(turnId, delta),
      onTextDone: (turnId) => tts.endResponse(turnId),
      onTurnEnd: () => {
        if (!tts.isBusy) events.onAgentIdle(); // e.g. a reply with nothing to say
      },
      onHistory: (history) => events.onHistory(history),
      onError: (err) => events.onError('agent', err),
    });
    this.transcriber = createTranscriber(opts.session, (ev) => this.onTranscriberEvent(ev), {
      getPasscode: opts.getPasscode,
      restaurant: opts.restaurant,
      strictVad: opts.background.strictVad,
    });
  }

  get items(): Item[] {
    return this.conversation.items;
  }

  get busy() {
    return this.conversation.busy;
  }

  async connect(mic: MediaStream) {
    await this.transcriber.connect(mic);
    if (this.opts.background.gate) this.gate = new SpeakerGate(mic, this.opts.background.gateStrength);
  }

  // The greeting is fixed text, so it is spoken right away instead of waiting for a model round.
  greet(greeting: string, caller: CallerInfo) {
    this.conversation.addCallerInfo(caller);
    if (this.opts.background.sideTalk) this.conversation.addSideTalkNote();
    this.greetingPhase = true;
    this.conversation.say(greeting);
  }

  setSilence(ms: number) {
    this.transcriber.setSilence(ms);
  }

  close() {
    this.cancelBargeIn();
    this.gate?.close();
    this.gate = null;
    this.opts.tts.stop();
    this.conversation.cancel();
    this.transcriber.close(); // closes the connection, which ends the transcription session
  }

  private setPartial(text: string) {
    this.partial = text;
    this.events.onPartial(text);
  }

  /** Stop the agent (caller barged in) and keep only what the caller heard in the history. */
  private interruptAgent() {
    this.cancelBargeIn();
    if (this.bargedIn) return;
    this.bargedIn = true;
    this.conversation.interrupt(this.opts.tts.stop());
  }

  private cancelBargeIn() {
    if (this.bargeInTimer) clearTimeout(this.bargeInTimer);
    this.bargeInTimer = null;
  }

  // Events from the transcription session (caller's speech); see the list in transcriber.ts.
  private onTranscriberEvent(ev: any) {
    switch (ev.type) {
      case 'input_audio_buffer.speech_started': {
        this.events.onCallerSpeechStart();
        this.bargedIn = false;
        this.cancelBargeIn();
        this.gate?.start();
        this.turnGate = null;
        const agentTalking = this.opts.tts.isBusy || this.conversation.busy;
        // Remember what the agent was saying, so its own voice leaking back can be told apart.
        this.agentTextAtSpeech = agentTalking ? this.conversation.recentAgentText() : '';
        // Don't cut the agent off on the first sound: only if the caller keeps talking.
        // A voice much quieter than the caller's (someone nearby) doesn't cut the agent off.
        if (agentTalking && !this.greetingPhase) {
          this.bargeInTimer = setTimeout(() => {
            if (this.gate?.isBackground()) this.bargeInTimer = null;
            else this.interruptAgent();
          }, BARGE_IN_CONFIRM_MS);
        }
        if (!this.partial) this.setPartial('…');
        break;
      }
      case 'input_audio_buffer.speech_stopped':
        // Too short to count as barging in: the agent keeps talking, unless the transcript
        // turns out to have real words (handled when it arrives).
        this.cancelBargeIn();
        if (this.gate) this.turnGate = this.gate.end();
        this.events.onCallerSpeechStop(); // covers noise that produces no transcript
        break;
      case 'transcript.partial': // Deepgram: the whole utterance so far
        this.setPartial(ev.text || '…');
        break;
      case 'conversation.item.input_audio_transcription.delta':
        this.setPartial((this.partial === '…' ? '' : this.partial) + ev.delta);
        break;
      case 'conversation.item.input_audio_transcription.completed': {
        this.setPartial('');
        const text = this.opts.digitize(String(ev.transcript ?? '').trim());
        if (text && this.agentTextAtSpeech && looksLikeEcho(text, this.agentTextAtSpeech)) {
          // The agent's own voice came back through the mic. Ignore it; if it already cut the
          // agent off, let the agent carry on.
          console.info('[ignored echo of the agent]', text);
          if (this.conversation.interrupted) this.conversation.respond();
          break;
        }
        const turnGate = this.turnGate;
        this.turnGate = null;
        if (text && turnGate?.background) {
          // "Ignore quieter voices": much quieter than the caller usually is, so someone near
          // them. Same as echo: ignore it, and let the agent carry on if it was cut off.
          console.info('[ignored background voice]', text);
          if (this.conversation.interrupted) this.conversation.respond();
          break;
        }
        if (text && turnGate) this.gate?.learn(turnGate.peak);
        if (text) {
          this.greetingPhase = false;
          this.interruptAgent(); // a short real answer ("لا") that didn't trigger barge-in yet
          this.conversation.addUserText(text);
          this.conversation.respond();
        } else if (this.conversation.interrupted) {
          // Only noise, but it cut the agent off: let the agent finish its reply.
          this.conversation.respond();
        }
        break;
      }
      case 'conversation.item.input_audio_transcription.failed':
        console.warn('Transcription failed', ev.error);
        this.setPartial('');
        break;
      case 'error':
        this.events.onError('connection', ev);
        break;
    }
  }
}

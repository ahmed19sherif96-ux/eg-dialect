// Pipeline flow: the caller's speech is transcribed (Deepgram / OpenAI / OpenRouter, see
// transcriber.ts), a text model writes the reply and calls the tools (conversation.ts ->
// /api/chat), and a TTS voice speaks it sentence by sentence (tts-player.ts).
import type { CallFlow, CallFlowEvents, Item } from '../call-flow';
import { Conversation } from './conversation';
import { createTranscriber, type SessionInfo, type Transcriber } from './transcriber';
import type { TtsPlayer } from './tts-player';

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
};

export class PipelineCall implements CallFlow {
  private conversation: Conversation;
  private transcriber: Transcriber;
  private partial = '';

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
    });
  }

  get items(): Item[] {
    return this.conversation.items;
  }

  get busy() {
    return this.conversation.busy;
  }

  connect(mic: MediaStream) {
    return this.transcriber.connect(mic);
  }

  // The greeting is fixed text, so it is spoken right away instead of waiting for a model round.
  greet(greeting: string) {
    this.conversation.say(greeting);
  }

  setSilence(ms: number) {
    this.transcriber.setSilence(ms);
  }

  close() {
    this.opts.tts.stop();
    this.conversation.cancel();
    this.transcriber.close(); // closes the connection, which ends the transcription session
  }

  private setPartial(text: string) {
    this.partial = text;
    this.events.onPartial(text);
  }

  // Events from the transcription session (caller's speech); see the list in transcriber.ts.
  private onTranscriberEvent(ev: any) {
    switch (ev.type) {
      case 'input_audio_buffer.speech_started': // caller started talking: barge in
        this.events.onCallerSpeechStart();
        // Tell the agent how much of its reply the caller actually heard before cutting in.
        this.conversation.interrupt(this.opts.tts.stop());
        this.setPartial('…');
        break;
      case 'input_audio_buffer.speech_stopped':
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
        if (text) {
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

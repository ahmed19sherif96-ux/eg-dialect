// Realtime flow: one OpenAI Realtime session (gpt-realtime) over WebRTC hears the caller and
// answers in its own voice. The prompt, tools and voice were set by the server when it
// minted the session (server/realtime/session.ts). The tools run here in the browser,
// through the same runTool() as the pipeline flow.
//
// The server detects when the caller starts and stops talking (VAD), but this class decides
// what that means. The server's own barge-in stopped the agent on any sound, including its
// own voice leaking back from the phone's speaker (echo cancellation differs a lot between
// phones), so the agent kept cutting itself off mid-sentence. Here:
//   - The agent is cut off only once the caller has kept talking for BARGE_IN_CONFIRM_MS,
//     or the transcript shows real words (a short "لا").
//   - A turn that started while the agent was talking waits for its transcript. If it was
//     noise or an echo of the agent, it is deleted and the agent carries on.
//   - A turn that started while the agent was quiet gets its reply right away.
// Clearing the output audio over WebRTC also cuts the agent's message down to what was played.
import { assistantMessage, type CallFlow, type CallFlowEvents, type Item } from '../call-flow';
import { runTool } from '../tools';
import { looksLikeEcho } from '../echo';
import { BARGE_IN_CONFIRM_MS, NORMAL_SILENCE_MS, turnDetection } from '../../server/timings';
import { callerInfoNote, sideTalkNote, type CallerInfo } from '../../server/caller-info';
import { SpeakerGate } from '../speaker-gate';
import type { BackgroundVoices } from '../settings';
import type { Language } from '../../server/restaurants';

export type RealtimeSessionInfo = { value: string; model: string };

export type RealtimeOptions = {
  session: RealtimeSessionInfo;
  /** The language the agent speaks (for the caller-info note). */
  language: Language;
  /** Spoken numbers -> digits in the caller's text (display and call log only). */
  digitize: (text: string) => string;
  /** The "Background voices" switches from the settings panel. */
  background: BackgroundVoices;
};

// The agent's voice plays through this element. It is started inside the Start button's
// tap handler (unlockRealtimeAudio), so mobile browsers let it play later.
const speaker = new Audio();
speaker.autoplay = true;
export function unlockRealtimeAudio() {
  void speaker.play().catch(() => {});
}

// The turn-detection settings sent with every partial session.update (it replaces the
// whole turn_detection object, so the reply flags must be repeated). Both are off: this
// class decides when to interrupt and when to reply (see the top of the file).
// `strict` is the "Less sensitive mic" setting.
const turnDetectionFor = (ms: number, strict: boolean) => ({ ...turnDetection(ms, strict), interrupt_response: false, create_response: false });

export class RealtimeCall implements CallFlow {
  readonly items: Item[] = [];
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private silenceMs = NORMAL_SILENCE_MS;
  private partial = '';
  // Caller turns are added when their audio is committed (to keep the order right) and
  // filled in when the transcription arrives, which can be after the agent started replying.
  private userItems = new Map<string, Item>();
  private agentItems = new Map<string, Item>();
  private responding = false;
  private speaking = false;
  private toolsRunning = 0;
  // A response.cancel was sent for the response in progress.
  private cancelSent = false;
  // A reply is wanted once the response being cancelled is done.
  private replyPending = false;
  // Barge-in for the caller's current turn.
  private bargeInTimer: ReturnType<typeof setTimeout> | null = null;
  private bargedIn = false;
  private agentTalkingAtSpeech = false;
  private agentTextAtSpeech = '';
  // Until the caller's first real turn, sound alone never cuts the agent off: the echo
  // canceller is still adapting in the first seconds of a call, so the greeting is when echo
  // leaks through most. Real words still interrupt once their transcript arrives.
  private greetingPhase = false;
  // Caller turns that started while the agent was talking (-> what it was saying then):
  // their transcript decides.
  private awaitingTranscript = new Map<string, string>();
  // "Ignore quieter voices": set up once the mic is connected, if switched on.
  private gate: SpeakerGate | null = null;
  private turnGate: { background: boolean; peak: number } | null = null;
  // Loudness peak of each caller turn, to learn from once its transcript shows real words.
  private turnPeaks = new Map<string, number>();
  // Turns dropped as background voices (their transcript is only logged).
  private backgroundItems = new Set<string>();

  constructor(private opts: RealtimeOptions, private events: CallFlowEvents) {}

  get busy() {
    return this.responding || this.speaking || this.toolsRunning > 0;
  }

  async connect(mic: MediaStream): Promise<void> {
    const pc = new RTCPeerConnection();
    this.pc = pc;
    pc.ontrack = (e) => {
      speaker.srcObject = e.streams[0];
      void speaker.play().catch((err) => console.warn('speaker play failed', err));
    };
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
      headers: { Authorization: `Bearer ${this.opts.session.value}`, 'Content-Type': 'application/sdp' },
    });
    if (!res.ok) throw new Error(`realtime connect failed: ${res.status} ${await res.text()}`);
    await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    await opened;
    // The server minted the session with the normal threshold.
    if (this.opts.background.strictVad) this.sendTurnDetection();
    if (this.opts.background.gate) this.gate = new SpeakerGate(mic, this.opts.background.gateStrength);
  }

  greet(greeting: string, caller: CallerInfo) {
    // Who is calling, before anything is said, so the agent never asks for the number.
    this.items.push({ type: 'caller_info', ...caller });
    this.greetingPhase = true;
    this.send({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: callerInfoNote(caller, this.opts.language) }] },
    });
    if (this.opts.background.sideTalk) {
      this.send({
        type: 'conversation.item.create',
        item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: sideTalkNote(this.opts.language) }] },
      });
    }
    // A one-off instruction for this reply only, so the greeting is said word for word.
    this.send({
      type: 'response.create',
      response: { instructions: `Say exactly this greeting to the caller, word for word, and nothing else: "${greeting}"` },
    });
  }

  setSilence(ms: number) {
    if (ms === this.silenceMs) return;
    this.silenceMs = ms;
    this.sendTurnDetection();
  }

  private sendTurnDetection() {
    const turn_detection = turnDetectionFor(this.silenceMs, this.opts.background.strictVad);
    this.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection } } } });
  }

  close() {
    this.cancelBargeIn();
    this.gate?.close();
    this.gate = null;
    this.dc?.close();
    this.pc?.close(); // closing the WebRTC connection ends the Realtime session
    this.dc = null;
    this.pc = null;
    speaker.srcObject = null;
  }

  private send(event: unknown) {
    if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify(event));
  }

  private history() {
    this.events.onHistory(this.items);
  }

  private setPartial(text: string) {
    this.partial = text;
    this.events.onPartial(text);
  }

  private idleCheck() {
    if (!this.busy) this.events.onAgentIdle();
  }

  private recentAgentText(): string {
    const last = [...this.items].reverse().find((i) => i.type === 'message' && i.role === 'assistant');
    return last ? last.content.map((c: Item) => c.text ?? '').join(' ') : '';
  }

  private cancelBargeIn() {
    if (this.bargeInTimer) clearTimeout(this.bargeInTimer);
    this.bargeInTimer = null;
  }

  /** The caller really cut in: stop the reply and the audio still queued to play. */
  private bargeIn() {
    this.cancelBargeIn();
    if (this.bargedIn) return;
    this.bargedIn = true;
    this.cancelResponse();
    // WebRTC only: drops the unplayed audio and cuts the agent's message to what was heard.
    if (this.speaking) this.send({ type: 'output_audio_buffer.clear' });
  }

  private cancelResponse() {
    if (!this.responding || this.cancelSent) return;
    this.cancelSent = true;
    this.send({ type: 'response.cancel' });
  }

  /** Ask for the agent's next reply (after the one being cancelled, if any, is done). */
  private reply() {
    if (this.responding) {
      this.replyPending = true;
      this.cancelResponse();
      return;
    }
    this.replyPending = false;
    this.send({ type: 'response.create' });
  }

  /** Forget a caller turn that was only noise or echo, here and in the model's context. */
  private dropUserTurn(itemId: string, item: Item | undefined) {
    if (item && this.items.includes(item)) this.items.splice(this.items.indexOf(item), 1);
    this.send({ type: 'conversation.item.delete', item_id: itemId });
  }

  private onEvent(ev: any) {
    switch (ev.type) {
      // ---- Caller ----
      case 'input_audio_buffer.speech_started':
        this.events.onCallerSpeechStart();
        this.cancelBargeIn();
        this.bargedIn = false;
        this.agentTalkingAtSpeech = this.responding || this.speaking;
        this.agentTextAtSpeech = this.agentTalkingAtSpeech ? this.recentAgentText() : '';
        this.gate?.start();
        this.turnGate = null;
        // Don't cut the agent off on the first sound: only if the caller keeps talking.
        // A voice much quieter than the caller's (someone nearby) doesn't cut it off either.
        if (this.agentTalkingAtSpeech && !this.greetingPhase) {
          this.bargeInTimer = setTimeout(() => {
            if (this.gate?.isBackground()) this.bargeInTimer = null;
            else this.bargeIn();
          }, BARGE_IN_CONFIRM_MS);
        }
        if (!this.partial) this.setPartial('…');
        break;
      case 'input_audio_buffer.speech_stopped':
        this.cancelBargeIn(); // too short to be a barge-in; the transcript may still say otherwise
        if (this.gate) this.turnGate = this.gate.end();
        this.events.onCallerSpeechStop();
        break;
      case 'input_audio_buffer.committed': {
        const turnGate = this.turnGate;
        this.turnGate = null;
        if (turnGate?.background) {
          // "Ignore quieter voices": much quieter than the caller usually is, so someone near
          // them. Drop it before the model answers; if it cut the agent off, carry on.
          this.backgroundItems.add(ev.item_id);
          this.send({ type: 'conversation.item.delete', item_id: ev.item_id });
          if (this.bargedIn) this.reply();
          break;
        }
        if (turnGate) this.turnPeaks.set(ev.item_id, turnGate.peak);
        const item: Item = { role: 'user', content: '' };
        this.userItems.set(ev.item_id, item);
        this.items.push(item);
        // The agent was quiet: answer right away. Otherwise wait for the transcript, which
        // tells real words from noise or echo.
        if (this.agentTalkingAtSpeech) this.awaitingTranscript.set(ev.item_id, this.agentTextAtSpeech);
        else this.reply();
        break;
      }
      case 'conversation.item.input_audio_transcription.delta':
        this.setPartial((this.partial === '…' ? '' : this.partial) + (ev.delta ?? ''));
        break;
      case 'conversation.item.input_audio_transcription.completed': {
        this.setPartial('');
        if (this.backgroundItems.delete(ev.item_id)) {
          if (ev.transcript) console.info('[ignored background voice]', ev.transcript);
          break;
        }
        const item = this.userItems.get(ev.item_id);
        const text = this.opts.digitize(String(ev.transcript ?? '').trim());
        this.userItems.delete(ev.item_id);
        const peak = this.turnPeaks.get(ev.item_id);
        this.turnPeaks.delete(ev.item_id);
        const agentSaid = this.awaitingTranscript.get(ev.item_id);
        if (agentSaid !== undefined) {
          this.awaitingTranscript.delete(ev.item_id);
          if (!text || looksLikeEcho(text, agentSaid)) {
            if (text) console.info('[ignored echo of the agent]', text);
            this.dropUserTurn(ev.item_id, item);
            // If it already cut the agent off, let the agent carry on from where it stopped.
            if (this.bargedIn) this.reply();
            this.history();
            break;
          }
          this.greetingPhase = false;
          this.bargeIn(); // real words (maybe a short "لا" that didn't trigger barge-in yet)
          this.reply();
        }
        if (text) this.greetingPhase = false;
        if (text && peak !== undefined) this.gate?.learn(peak); // the caller's own voice
        if (item && text) item.content = text;
        else if (item) this.items.splice(this.items.indexOf(item), 1); // only noise
        this.history();
        break;
      }
      case 'conversation.item.input_audio_transcription.failed':
        console.warn('Transcription failed', ev.error);
        this.setPartial('');
        this.turnPeaks.delete(ev.item_id);
        if (this.backgroundItems.delete(ev.item_id)) break;
        // Can't tell what it was: answer rather than leave the caller waiting.
        if (this.awaitingTranscript.delete(ev.item_id)) {
          this.bargeIn();
          this.reply();
        }
        break;

      // ---- Agent ----
      case 'response.created':
        this.responding = true;
        this.cancelSent = false;
        this.events.onAgentBusy();
        break;
      case 'response.output_audio_transcript.delta': {
        let item = this.agentItems.get(ev.item_id);
        if (!item) {
          item = assistantMessage('');
          this.agentItems.set(ev.item_id, item);
          this.items.push(item);
        }
        item.content[0].text += ev.delta ?? '';
        this.history();
        break;
      }
      case 'response.output_audio_transcript.done': {
        const item = this.agentItems.get(ev.item_id);
        if (item && typeof ev.transcript === 'string') item.content[0].text = ev.transcript;
        this.history();
        break;
      }
      case 'output_audio_buffer.started':
        this.speaking = true;
        this.events.onAgentBusy();
        break;
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared': // caller barged in
        this.speaking = false;
        this.idleCheck();
        break;
      case 'response.done': {
        this.responding = false;
        this.cancelSent = false;
        const output: Item[] = ev.response?.output ?? [];
        // Tool calls end with their own response.create, which also covers a pending reply.
        if (hasToolCalls(output)) {
          this.replyPending = false;
          void this.runToolCalls(output);
        } else if (this.replyPending) {
          this.reply();
        }
        this.idleCheck();
        break;
      }

      case 'error':
        // The caller talked while a tool round's reply was being requested: the server's
        // own reply to the caller wins, nothing is lost.
        if (ev.error?.code === 'conversation_already_has_active_response') return;
        // A cancel that raced the response finishing on its own: nothing to cancel.
        if (ev.error?.code === 'response_cancel_not_active') return;
        this.events.onError('connection', ev);
        break;
    }
  }

  // Runs the reply's tool calls, hands their outputs back, and asks for the next reply.
  private async runToolCalls(output: Item[]) {
    const calls = toolCalls(output);
    if (calls.length === 0) return;
    this.toolsRunning++;
    try {
      for (const call of calls) {
        this.items.push({ type: 'function_call', call_id: call.call_id, name: call.name, arguments: call.arguments });
        const result = await runTool(call.name, call.arguments);
        this.items.push({ type: 'function_call_output', call_id: call.call_id, output: result });
        this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: call.call_id, output: result } });
      }
      this.history();
      this.send({ type: 'response.create' });
    } finally {
      this.toolsRunning--;
    }
  }
}

const toolCalls = (output: Item[]) => output.filter((i) => i.type === 'function_call' && i.status !== 'incomplete');
const hasToolCalls = (output: Item[]) => toolCalls(output).length > 0;

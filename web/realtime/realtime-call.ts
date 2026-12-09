// Realtime flow: one OpenAI Realtime session (gpt-realtime) over WebRTC hears the caller and
// answers in its own voice. The prompt, tools and voice were set by the server when it
// minted the session (server/realtime/session.ts). The tools run here in the browser,
// through the same runTool() as the pipeline flow.
//
// With WebRTC the server does the turn-taking: it detects when the caller starts and stops
// talking, starts a reply on its own, and stops and truncates the agent's audio when the
// caller barges in.
import { assistantMessage, type CallFlow, type CallFlowEvents, type Item } from '../call-flow';
import { runTool } from '../tools';
import { NORMAL_SILENCE_MS, turnDetection } from '../../server/timings';

export type RealtimeSessionInfo = { value: string; model: string };

export type RealtimeOptions = {
  session: RealtimeSessionInfo;
  /** Spoken numbers -> digits in the caller's text (display and call log only). */
  digitize: (text: string) => string;
};

// The agent's voice plays through this element. It is started inside the Start button's
// tap handler (unlockRealtimeAudio), so mobile browsers let it play later.
const speaker = new Audio();
speaker.autoplay = true;
export function unlockRealtimeAudio() {
  void speaker.play().catch(() => {});
}

// The turn-detection settings sent with every partial session.update (it replaces the
// whole turn_detection object, so the reply flags must be repeated).
const turnDetectionFor = (ms: number) => ({ ...turnDetection(ms), interrupt_response: true, create_response: true });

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
  }

  greet(greeting: string) {
    // A one-off instruction for this reply only, so the greeting is said word for word.
    this.send({
      type: 'response.create',
      response: { instructions: `Say exactly this greeting to the caller, word for word, and nothing else: "${greeting}"` },
    });
  }

  setSilence(ms: number) {
    if (ms === this.silenceMs) return;
    this.silenceMs = ms;
    this.send({ type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: turnDetectionFor(ms) } } } });
  }

  close() {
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

  private onEvent(ev: any) {
    switch (ev.type) {
      // ---- Caller ----
      case 'input_audio_buffer.speech_started':
        this.events.onCallerSpeechStart();
        this.setPartial('…');
        break;
      case 'input_audio_buffer.speech_stopped':
        this.events.onCallerSpeechStop();
        break;
      case 'input_audio_buffer.committed': {
        const item: Item = { role: 'user', content: '' };
        this.userItems.set(ev.item_id, item);
        this.items.push(item);
        break;
      }
      case 'conversation.item.input_audio_transcription.delta':
        this.setPartial((this.partial === '…' ? '' : this.partial) + (ev.delta ?? ''));
        break;
      case 'conversation.item.input_audio_transcription.completed': {
        this.setPartial('');
        const item = this.userItems.get(ev.item_id);
        const text = this.opts.digitize(String(ev.transcript ?? '').trim());
        if (item && text) item.content = text;
        else if (item) this.items.splice(this.items.indexOf(item), 1); // only noise
        this.userItems.delete(ev.item_id);
        this.history();
        break;
      }
      case 'conversation.item.input_audio_transcription.failed':
        console.warn('Transcription failed', ev.error);
        this.setPartial('');
        break;

      // ---- Agent ----
      case 'response.created':
        this.responding = true;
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
      case 'response.done':
        this.responding = false;
        void this.runToolCalls(ev.response?.output ?? []);
        this.idleCheck();
        break;

      case 'error':
        // The caller talked while a tool round's reply was being requested: the server's
        // own reply to the caller wins, nothing is lost.
        if (ev.error?.code === 'conversation_already_has_active_response') return;
        this.events.onError('connection', ev);
        break;
    }
  }

  // Runs the reply's tool calls, hands their outputs back, and asks for the next reply.
  private async runToolCalls(output: Item[]) {
    const calls = output.filter((i) => i.type === 'function_call' && i.status !== 'incomplete');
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

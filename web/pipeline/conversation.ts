// Runs the conversation with the text model: sends the history to /api/chat, streams the
// reply text out (for the TTS voice), runs any tool calls, and loops until the model
// answers without calling a tool.
import { getCallId } from '../call-log';
import { runTool } from '../tools';
import { currentRestaurant } from '../restaurant';
import type { Interruption } from './tts-player';
import { assistantMessage, type Item } from '../call-flow';
import type { CallerInfo } from '../../server/caller-info';


type Options = {
  getPasscode: () => string;
  /** The text model picked in the page's Provider / Model dropdowns. */
  getModel: () => { provider: string; model: string };
  onTurnStart: () => void;
  onText: (turnId: string, delta: string) => void;
  onTextDone: (turnId: string) => void;
  onTurnEnd: () => void;
  onHistory: (items: Item[]) => void;
  onError: (err: unknown) => void;
};

const MAX_TOOL_ROUNDS = 8;

export class Conversation {
  items: Item[] = [];
  private abort: AbortController | null = null;
  private turnCount = 0;
  // The latest reply: where its items start in the history and all the text it streamed.
  private turn: { id: string; start: number; text: string } | null = null;
  /** True when the last reply was cut off before it finished (caller barged in). */
  interrupted = false;

  constructor(private opts: Options) {}

  get busy() {
    return this.abort !== null;
  }

  /** What the agent said in its latest reply (streamed text included), for the echo check. */
  recentAgentText(): string {
    const last = [...this.items].reverse().find((i) => i.type === 'message' && i.role === 'assistant');
    const lastText = last ? last.content.map((c: Item) => c.text ?? '').join(' ') : '';
    return `${lastText} ${this.turn?.text ?? ''}`;
  }

  /** Who is calling (from before the call); the server turns it into a note for the agent. */
  addCallerInfo(info: CallerInfo) {
    this.items.push({ type: 'caller_info', ...info });
  }

  /** "Agent ignores side talk" setting: the server turns this into its fixed note. */
  addSideTalkNote() {
    this.items.push({ type: 'side_talk' });
  }

  addUserText(text: string) {
    this.items.push({ role: 'user', content: text });
    this.opts.onHistory(this.items);
  }

  /** Stop the reply in progress (its unfinished text is dropped from the history). */
  cancel() {
    if (!this.abort) return;
    this.abort.abort();
    this.abort = null;
    this.interrupted = true;
    this.opts.onTurnEnd();
  }

  /**
   * Caller barged in. Stop the reply and make the history hold only what the caller heard
   * of it, followed by a note with the part they missed. Without this the model sees its
   * whole reply and assumes the caller heard all of it.
   */
  interrupt(info: Interruption | null) {
    this.cancel();
    const turn = this.turn;
    this.turn = null;
    if (!info || !turn || info.responseId !== turn.id || !turn.text.startsWith(info.heard)) return;
    const unheard = turn.text.slice(info.heard.length);
    if (!unheard.trim()) return; // the caller heard all of it

    // Cut this turn's agent messages down to the heard text.
    let left = info.heard.length;
    const items: Item[] = [];
    this.items.forEach((item, i) => {
      if (i < turn.start || item.type !== 'message' || item.role !== 'assistant') return items.push(item);
      const text = item.content.map((c: Item) => c.text).join('');
      const keep = text.slice(0, left);
      left -= keep.length;
      if (keep.trim()) items.push(assistantMessage(keep));
    });
    // Heard text from a round that was still streaming (not in the history yet).
    if (left > 0) {
      const rest = info.heard.slice(info.heard.length - left);
      if (rest.trim()) items.push(assistantMessage(rest));
    }
    items.push({ type: 'interruption', heard: info.heard.trim(), unheard: unheard.trim() });
    // A reasoning item must be followed by the output it produced; drop any left without one.
    this.items = items.filter(
      (item, i) => item.type !== 'reasoning' || ['message', 'function_call'].includes(items[i + 1]?.type),
    );
    this.interrupted = true;
    this.opts.onHistory(this.items);
  }

  /**
   * Say fixed text as the agent, without asking the model (the greeting at call start, so
   * the caller hears it right away). It goes into the history like any other reply.
   */
  say(text: string) {
    this.cancel();
    this.interrupted = false;
    const turnId = `turn_${++this.turnCount}`;
    this.turn = { id: turnId, start: this.items.length, text };
    this.opts.onTurnStart();
    this.items.push(assistantMessage(text));
    this.opts.onHistory(this.items);
    this.opts.onText(turnId, text);
    this.opts.onTextDone(turnId);
    this.opts.onTurnEnd();
  }

  /** Get the agent's next reply (cancelling any reply still in progress). */
  async respond() {
    this.cancel();
    this.interrupted = false;
    const abort = new AbortController();
    this.abort = abort;
    const turnId = `turn_${++this.turnCount}`;
    this.turn = { id: turnId, start: this.items.length, text: '' };
    this.opts.onTurnStart();
    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const output = await this.streamRound(turnId, abort.signal);
        if (abort.signal.aborted) return;
        this.opts.onTextDone(turnId);
        this.items.push(...output.map(cleanItem));
        this.opts.onHistory(this.items);

        const calls = output.filter((i) => i.type === 'function_call');
        if (calls.length === 0) break;
        // Tool outputs are always recorded (even if the caller interrupts meanwhile),
        // since the model must see a result for every call it made.
        for (const call of calls) {
          const result = await runTool(call.name, call.arguments);
          this.items.push({ type: 'function_call_output', call_id: call.call_id, output: result });
        }
        this.opts.onHistory(this.items);
        if (abort.signal.aborted) return;
      }
    } catch (err) {
      if (!abort.signal.aborted) this.opts.onError(err);
    } finally {
      if (this.abort === abort) {
        this.abort = null;
        this.opts.onTurnEnd();
      }
    }
  }

  private async streamRound(turnId: string, signal: AbortSignal): Promise<Item[]> {
    const res = await fetch('/api/chat', {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        'x-demo-passcode': this.opts.getPasscode(),
        'x-call-id': getCallId(),
      },
      body: JSON.stringify({ restaurant: currentRestaurant().id, ...this.opts.getModel(), input: this.items }),
    });
    if (!res.ok || !res.body) throw new Error(`chat request failed: ${res.status}`);

    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffered = '';
    let output: Item[] | null = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += value;
      let nl;
      while ((nl = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, nl).trim();
        buffered = buffered.slice(nl + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.type === 'delta') {
          if (this.turn?.id === turnId) this.turn.text += ev.text;
          this.opts.onText(turnId, ev.text);
        }
        else if (ev.type === 'done') output = ev.output;
        else if (ev.type === 'error') throw new Error('model error');
      }
    }
    if (!output) throw new Error('reply ended early');
    return output;
  }
}

// Keep only what the next request needs. Responses aren't stored on OpenAI's side
// (store: false), so item ids from the reply are dropped; reasoning items are kept whole
// because they carry their encrypted content.
function cleanItem(item: Item): Item {
  if (item.type === 'message') {
    return {
      type: 'message',
      role: 'assistant',
      content: item.content
        .filter((c: Item) => c.type === 'output_text')
        .map((c: Item) => ({ type: 'output_text', text: c.text })),
    };
  }
  if (item.type === 'function_call') {
    return { type: 'function_call', call_id: item.call_id, name: item.name, arguments: item.arguments };
  }
  return item;
}

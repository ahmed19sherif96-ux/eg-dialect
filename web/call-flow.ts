// What main.ts needs from a call, whichever flow runs it (picked in the settings panel):
//   pipeline  web/pipeline/  speech-to-text -> text model (/api/chat) -> text-to-speech
//   realtime  web/realtime/  one gpt-realtime session that hears and speaks (WebRTC)
// Both keep the conversation in the same Item shape (Responses API style), so the
// transcript, phone-number patience and the call log work the same for both.

import type { CallerInfo } from '../server/caller-info';

export type Item = Record<string, any>;

export interface CallFlow {
  /** The conversation so far. */
  readonly items: Item[];
  /** True while the agent is thinking or speaking (the idle hang-up waits for it). */
  readonly busy: boolean;
  connect(mic: MediaStream): Promise<void>;
  /**
   * The agent speaks first, like a real call center. `caller` (the mobile number typed in
   * before the call and its lookup result) goes to the agent first, so it never asks for it.
   */
  greet(greeting: string, caller: CallerInfo): void;
  /** How long the caller must stay silent before their turn counts as over. */
  setSilence(ms: number): void;
  /** Stop speaking, cancel any reply and close the connection. */
  close(): void;
}

export type CallFlowEvents = {
  onHistory(items: Item[]): void;
  /** Live text of what the caller is saying right now ('' when done). */
  onPartial(text: string): void;
  onCallerSpeechStart(): void;
  onCallerSpeechStop(): void;
  /** The agent started thinking or speaking. */
  onAgentBusy(): void;
  /** The agent finished; it may still be `busy` (e.g. tool calls pending). */
  onAgentIdle(): void;
  onError(kind: 'agent' | 'connection', err: unknown): void;
};

export function assistantMessage(text: string): Item {
  return { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] };
}

/** Plain text of a history item, for the on-screen transcript. */
export function itemText(item: Item): string {
  if (item.role === 'user' && typeof item.content === 'string') return item.content;
  if (item.type === 'message') return item.content.map((c: Item) => c.text ?? '').join(' ');
  return '';
}

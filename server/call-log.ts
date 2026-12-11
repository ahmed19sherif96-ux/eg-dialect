// Call logs: one JSON object per line on stdout. On Vercel these show up in the project's
// Runtime Logs (search e.g. `call_end` or a callId); locally they print in the terminal.
//   call_turn   one model round: what came in (caller text / tool results) and the reply
//   order_placed  the final, server-priced order
//   call_end    summary when the caller hangs up: duration, reason, order, full transcript
// Single-line JSON keeps each event in one log entry (Vercel caps a line at 256 KB).

type Item = Record<string, any>;

const MAX_FIELD_CHARS = 4000;

const clip = (v: unknown) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s && s.length > MAX_FIELD_CHARS ? s.slice(0, MAX_FIELD_CHARS) + '…' : s;
};

/** A browser-generated call id: short, url-safe, so it can't inject anything into logs. */
export function cleanCallId(v: unknown): string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : 'unknown';
}

export function logEvent(event: string, data: Record<string, unknown>): void {
  console.log(JSON.stringify({ event, at: new Date().toISOString(), ...data }));
}

/** History items in readable form: caller/agent text, tool calls and tool results. */
export function describeItems(items: Item[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const item of items) {
    if (item?.role === 'user' && typeof item.content === 'string') {
      out.push({ caller: clip(item.content) });
    } else if (item?.type === 'message' && Array.isArray(item.content)) {
      const text = item.content.map((c: Item) => c?.text ?? '').join(' ').trim();
      if (text) out.push({ agent: clip(text) });
    } else if (item?.type === 'function_call') {
      out.push({ tool: item.name, args: clip(item.arguments) });
    } else if (item?.type === 'function_call_output') {
      out.push({ toolResult: clip(item.output) });
    } else if (item?.type === 'interruption') {
      out.push({ interrupted: { heard: clip(item.heard), unheard: clip(item.unheard) } });
    } else if (item?.type === 'caller_info') {
      out.push({ caller_info: { phone: clip(item.phone), name: item.name ? clip(item.name) : null } });
    } else if (item?.type === 'side_talk') {
      out.push({ side_talk_note: true });
    }
  }
  return out;
}

/** Items the browser added since the model last spoke (new caller text, tool results). */
export function newInput(items: Item[]): Item[] {
  let i = items.length;
  while (i > 0) {
    const it = items[i - 1];
    if (it?.type === 'message' || it?.type === 'function_call' || it?.type === 'reasoning') break;
    i--;
  }
  return items.slice(i);
}

// One model turn: the browser sends the conversation so far, we stream the text model's
// reply back as newline-delimited JSON. Tool calls come back in the final `done` event;
// the browser runs them and calls again with their outputs.
//   {"type":"delta","text":"..."}   reply text, as it is generated
//   {"type":"done","output":[...]}  the turn's output items (messages, function calls)
//   {"type":"error"}
import OpenAI from 'openai';
import { agentFor } from './agent.js';
import { cleanCallId, describeItems, logEvent, newInput } from './call-log.js';
import { CHAT_LIMIT, DEMO_PASSCODE, TEXT_MODEL, TEXT_REASONING_EFFORT, assertApiKey } from './env.js';

let openai: OpenAI | null = null;
function client(): OpenAI {
  assertApiKey();
  openai ??= new OpenAI();
  return openai;
}

const chatHits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const hits = (chatHits.get(ip) ?? []).filter((t) => now - t < CHAT_LIMIT.windowMs);
  if (hits.length >= CHAT_LIMIT.max) return true;
  hits.push(now);
  chatHits.set(ip, hits);
  return false;
}

type Item = Record<string, any>;
// gpt-4o / gpt-4.1 style models don't accept reasoning settings or return reasoning items.
const supportsReasoning = !/^(gpt-4|gpt-3\.5|chatgpt-4o)/.test(TEXT_MODEL);

const textOk = (v: unknown) => typeof v === 'string' && v.length <= CHAT_LIMIT.maxTextChars;

// Only conversation items are accepted (no system/developer messages), so a caller
// can't replace the agent's instructions.
function validItem(item: Item): boolean {
  if (!item || typeof item !== 'object') return false;
  if (item.role === 'user') return textOk(item.content);
  if (item.type === 'message' && item.role === 'assistant') {
    return Array.isArray(item.content) && item.content.every((c: Item) => c?.type === 'output_text' && textOk(c.text));
  }
  if (item.type === 'function_call') return textOk(item.name) && textOk(item.call_id) && textOk(item.arguments);
  if (item.type === 'function_call_output') return textOk(item.call_id) && textOk(item.output);
  if (item.type === 'reasoning') return true; // returned by the model itself (encrypted)
  // Added by the browser when the caller cut the agent off (see web/conversation.ts).
  if (item.type === 'interruption') return textOk(item.heard) && textOk(item.unheard);
  return false;
}

export type ChatResult =
  | { status: number; body: { error: string } }
  | { status: 200; stream: ReadableStream<Uint8Array>; contentType: string };

export async function chat(
  payload: any,
  passcode: string | undefined,
  ip: string,
  signal: AbortSignal,
  callIdHeader?: string,
): Promise<ChatResult> {
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) return { status: 401, body: { error: 'wrong_passcode' } };
  const items = payload?.input;
  if (!Array.isArray(items) || items.length > CHAT_LIMIT.maxItems || !items.every(validItem)) {
    return { status: 400, body: { error: 'invalid_input' } };
  }
  if (rateLimited(ip)) return { status: 429, body: { error: 'too_many_requests' } };

  const callId = cleanCallId(callIdHeader);
  const agent = agentFor(payload?.restaurant);
  if (items.length === 0) logEvent('call_start', { callId, restaurant: agent.restaurant.id, model: TEXT_MODEL });
  const input = describeItems(newInput(items));
  const started = Date.now();

  let upstream;
  try {
    upstream = await client().responses.create(
      {
        model: TEXT_MODEL,
        instructions: agent.instructions,
        tools: agent.tools as any,
        // The first item marks the start of the call, so the agent greets the caller first.
        input: [
          { role: 'developer', content: agent.callStarted },
          ...(supportsReasoning ? items : items.filter((i: Item) => i.type !== 'reasoning')).map((i: Item): any =>
            // Our own fixed wording, with the agent's own text quoted in it.
            i.type === 'interruption' ? { role: 'developer', content: agent.interrupted(i.heard, i.unheard) } : i,
          ),
        ],
        ...(supportsReasoning && {
          reasoning: { effort: TEXT_REASONING_EFFORT },
          include: ['reasoning.encrypted_content' as const],
        }),
        // Same key for every call, so requests are routed to the cached copy of the
        // (identical) instructions + tools prefix; cached input tokens are much cheaper.
        prompt_cache_key: agent.cacheKey,
        // Replies are a sentence or two; this only stops a runaway reply.
        max_output_tokens: 600,
        store: false,
        stream: true,
      },
      { signal },
    );
  } catch (err) {
    if (!signal.aborted) console.error('Chat request failed:', err);
    logEvent('call_turn', { callId, input, error: signal.aborted ? 'interrupted' : 'model_failed' });
    return { status: 502, body: { error: 'model_failed' } };
  }

  const enc = new TextEncoder();
  const line = (obj: unknown) => enc.encode(JSON.stringify(obj) + '\n');
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const ev of upstream) {
          if (ev.type === 'response.output_text.delta') controller.enqueue(line({ type: 'delta', text: ev.delta }));
          else if (ev.type === 'response.completed') {
            controller.enqueue(line({ type: 'done', output: ev.response.output }));
            logEvent('call_turn', {
              callId,
              input,
              output: describeItems(ev.response.output as Item[]),
              ms: Date.now() - started,
              tokens: ev.response.usage && {
                in: ev.response.usage.input_tokens,
                cached: ev.response.usage.input_tokens_details?.cached_tokens,
                out: ev.response.usage.output_tokens,
              },
            });
          }
          else if (ev.type === 'response.failed' || ev.type === 'error') {
            console.error('Chat stream error:', JSON.stringify(ev));
            logEvent('call_turn', { callId, input, error: 'stream_error' });
            controller.enqueue(line({ type: 'error' }));
          }
        }
      } catch (err) {
        if (signal.aborted) logEvent('call_turn', { callId, input, error: 'interrupted' });
        else {
          console.error('Chat stream failed:', err);
          logEvent('call_turn', { callId, input, error: 'stream_failed' });
          controller.enqueue(line({ type: 'error' }));
        }
      }
      controller.close();
    },
    cancel() {
      upstream.controller.abort();
    },
  });
  // Sent with sendTts() from tts.ts, which streams any { stream, contentType } result.
  return { status: 200, stream, contentType: 'application/x-ndjson; charset=utf-8' };
}

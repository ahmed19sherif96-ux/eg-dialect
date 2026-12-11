// One model turn: the browser sends the conversation so far, we stream the text model's
// reply back as newline-delimited JSON. Tool calls come back in the final `done` event;
// the browser runs them and calls again with their outputs.
//   {"type":"delta","text":"..."}   reply text, as it is generated
//   {"type":"done","output":[...]}  the turn's output items (messages, function calls)
//   {"type":"error"}
import { agentFor } from '../agent.js';
import { lookupFailure } from '../businesses.js';
import { callerInfoNote, sideTalkNote, validCallerInfo, type CallerInfo } from '../caller-info.js';
import { cleanCallId, describeItems, logEvent, newInput } from '../call-log.js';
import { CHAT_LIMIT, DEMO_PASSCODE } from '../env.js';
import { clientFor, resolveModel, supportsReasoning } from './llm.js';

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
  // Added by the browser when the caller cut the agent off (see web/pipeline/conversation.ts).
  if (item.type === 'interruption') return textOk(item.heard) && textOk(item.unheard);
  // The caller's mobile number and lookup result, from before the call (web/main.ts).
  if (item.type === 'caller_info') return validCallerInfo(item);
  // "Agent ignores side talk" setting: our own fixed note (server/caller-info.ts), no payload.
  if (item.type === 'side_talk') return Object.keys(item).length === 1;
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

  // The provider + model picked in the page's dropdowns (only listed models are accepted).
  const llm = resolveModel(payload?.provider, payload?.model);
  if (!llm) return { status: 503, body: { error: 'no_text_model' } };
  const reasoning = supportsReasoning(llm.provider, llm.model);
  const isOpenAI = llm.provider === 'openai';

  const callId = cleanCallId(callIdHeader);
  let agent;
  try {
    agent = await agentFor(payload?.restaurant);
  } catch (err) {
    return lookupFailure(err, 'chat');
  }
  if (items.length === 0) {
    logEvent('call_start', { callId, restaurant: agent.restaurant.id, provider: llm.provider, model: llm.model });
  }
  const input = describeItems(newInput(items));
  const started = Date.now();

  let upstream;
  try {
    upstream = await clientFor(llm.provider).responses.create(
      {
        model: llm.model,
        instructions: agent.instructions,
        tools: agent.tools as any,
        // The first item marks the start of the call, so the agent greets the caller first.
        input: [
          { role: 'developer', content: agent.callStarted },
          ...(reasoning ? items : items.filter((i: Item) => i.type !== 'reasoning')).map((i: Item): any => {
            // Our own fixed wording, with the agent's own text (or the caller's data) quoted in it.
            if (i.type === 'interruption') return { role: 'developer', content: agent.interrupted(i.heard, i.unheard) };
            if (i.type === 'caller_info') return { role: 'developer', content: callerInfoNote(i as CallerInfo, agent.restaurant.language) };
            if (i.type === 'side_talk') return { role: 'developer', content: sideTalkNote(agent.restaurant.language) };
            return i;
          }),
        ],
        ...(reasoning && {
          reasoning: { effort: agent.reasoningEffort },
          include: ['reasoning.encrypted_content' as const],
        }),
        // OpenAI only: same key for every call, so requests are routed to the cached copy of
        // the (identical) instructions + tools prefix; cached input tokens are much cheaper.
        // OpenRouter's Responses endpoint is stateless and does its own caching.
        ...(isOpenAI && { prompt_cache_key: agent.cacheKey, store: false }),
        // Replies are a sentence or two; this only stops a runaway reply.
        max_output_tokens: 600,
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
  // Newer models tag each message with a phase: "commentary" (said before acting, e.g.
  // before a tool call) or "final_answer". Commentary often repeats the final answer, or
  // asks a question right before a tool call whose follow-up round asks another one, so
  // the caller heard the same thing twice or two questions in a row. Commentary is held
  // until it is complete, then spoken only if it is a short filler without a question
  // ("تمام، ثواني بس"); otherwise it is dropped (from the voice and the history), unless
  // the reply has nothing else to say.
  const phaseOf = new Map<string, unknown>();
  const held = new Map<string, string>();
  const dropped = new Map<string, string>();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const say = (text: string) => controller.enqueue(line({ type: 'delta', text }));
      try {
        for await (const ev of upstream) {
          if (ev.type === 'response.output_item.added' && ev.item.type === 'message') {
            phaseOf.set(ev.item.id, (ev.item as Item).phase);
          } else if (ev.type === 'response.output_text.delta') {
            if (phaseOf.get(ev.item_id) === 'commentary') held.set(ev.item_id, (held.get(ev.item_id) ?? '') + ev.delta);
            else say(ev.delta);
          } else if (ev.type === 'response.output_item.done' && ev.item.type === 'message' && phaseOf.get(ev.item.id) === 'commentary') {
            const text = held.get(ev.item.id) ?? '';
            if (/[?؟]/.test(text)) dropped.set(ev.item.id, text);
            else if (text) say(text);
          } else if (ev.type === 'response.completed') {
            let output = ev.response.output as Item[];
            const saysSomething = output.some(
              (i) => i.type === 'function_call' || (i.type === 'message' && !dropped.has(i.id)),
            );
            if (!saysSomething) {
              dropped.forEach((text) => say(text));
              dropped.clear();
            }
            output = output.filter((i) => !(i.type === 'message' && dropped.has(i.id)));
            controller.enqueue(line({ type: 'done', output }));
            logEvent('call_turn', {
              callId,
              input,
              output: describeItems(output),
              ...(dropped.size > 0 && { droppedCommentary: [...dropped.values()] }),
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

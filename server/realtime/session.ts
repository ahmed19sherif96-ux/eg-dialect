// Realtime flow: one OpenAI Realtime session (gpt-realtime) hears the caller and answers by
// voice itself, over WebRTC from the browser (web/realtime/realtime-call.ts). The server
// only mints a short-lived client secret with the prompt, tools and voice baked in, so the
// browser can't change the prompt or the model.
//
// The tools are the same as in the pipeline flow: schemas from server/agent.ts, run in the
// browser by web/tools.ts.
import OpenAI from 'openai';
import { agentFor } from '../agent.js';
import { lookupFailure } from '../businesses.js';
import { logEvent, cleanCallId } from '../call-log.js';
import { DEMO_PASSCODE, REALTIME_MODEL, TRANSCRIBE_MODEL } from '../env.js';
import { sessionRateLimited } from '../rate-limit.js';
import { NORMAL_SILENCE_MS, SESSION_SECRET_TTL_S, turnDetection } from '../timings.js';
import { keywordsFor } from '../transcribe-keywords.js';

const fromEnv = (raw: string | undefined) => (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Models offered in the settings panel (only these can be picked). */
export const REALTIME_MODELS = [...new Set([REALTIME_MODEL, 'gpt-realtime-2.1', 'gpt-realtime-2.1-mini', ...fromEnv(process.env.REALTIME_MODELS)])];

/** The model's own voices (marin and cedar sound the most natural). */
export const REALTIME_VOICES = ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'];
const DEFAULT_VOICE = 'marin';

const keySet = () => Boolean(process.env.OPENAI_API_KEY) && process.env.OPENAI_API_KEY !== 'YOUR_API_KEY';

export type RealtimeConfig = {
  enabled: boolean;
  models: string[];
  voices: string[];
  default: { model: string; voice: string };
};

/** What the page shows in the Realtime section of the settings panel. */
export function realtimeConfig(): RealtimeConfig {
  return { enabled: keySet(), models: REALTIME_MODELS, voices: REALTIME_VOICES, default: { model: REALTIME_MODEL, voice: DEFAULT_VOICE } };
}

let openai: OpenAI | null = null;
const client = () => (openai ??= new OpenAI());

type Result<T> = { status: number; body: T };

export async function createRealtimeSession(
  passcode: string | undefined,
  ip: string,
  restaurantId: unknown,
  model: unknown,
  voice: unknown,
  callIdHeader?: string,
): Promise<Result<{ error: string } | { value: string; expires_at: number; model: string }>> {
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) return { status: 401, body: { error: 'wrong_passcode' } };
  if (!keySet()) return { status: 503, body: { error: 'no_openai_key' } };
  const pickedModel = typeof model === 'string' && model ? model : REALTIME_MODEL;
  const pickedVoice = typeof voice === 'string' && voice ? voice : DEFAULT_VOICE;
  if (!REALTIME_MODELS.includes(pickedModel)) return { status: 400, body: { error: 'invalid_model' } };
  if (!REALTIME_VOICES.includes(pickedVoice)) return { status: 400, body: { error: 'invalid_voice' } };
  if (sessionRateLimited(ip)) return { status: 429, body: { error: 'too_many_calls' } };

  let agent;
  try {
    agent = await agentFor(restaurantId);
  } catch (err) {
    return lookupFailure(err, 'a realtime session');
  }
  const lang = agent.restaurant.language;
  try {
    const secret = await client().realtime.clientSecrets.create({
      expires_after: { anchor: 'created_at', seconds: SESSION_SECRET_TTL_S },
      session: {
        type: 'realtime',
        model: pickedModel,
        instructions: agent.realtimeInstructions,
        // Same function schemas as the pipeline flow; Realtime doesn't take `strict`.
        tools: agent.tools.map(({ strict: _strict, ...t }) => t),
        audio: {
          input: {
            // Only for the on-screen transcript and the call log: the model hears the audio.
            transcription: { model: TRANSCRIBE_MODEL, language: lang, keywords: keywordsFor(agent.restaurant) },
            // The browser decides when the caller really barged in and when to reply
            // (web/realtime/realtime-call.ts): the server's VAD alone cut the agent off on
            // any noise or echo of its own voice, which phones with weak echo cancellation
            // produce all the time.
            turn_detection: { ...turnDetection(NORMAL_SILENCE_MS), interrupt_response: false, create_response: false },
            noise_reduction: { type: 'near_field' },
          },
          output: { voice: pickedVoice },
        },
      },
    });
    logEvent('call_start', { callId: cleanCallId(callIdHeader), restaurant: agent.restaurant.id, provider: 'openai-realtime', model: pickedModel, voice: pickedVoice });
    return { status: 200, body: { value: secret.value, expires_at: secret.expires_at, model: pickedModel } };
  } catch (err) {
    console.error('Failed to create realtime session:', err);
    return { status: 500, body: { error: 'failed_to_create_session' } };
  }
}

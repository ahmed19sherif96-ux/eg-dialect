import { CHAT_LIMIT_WINDOW_MS, SESSION_LIMIT_WINDOW_MS, TRANSCRIBE_LIMIT_WINDOW_MS, TTS_LIMIT_WINDOW_MS } from './timings.js';

export const PORT = Number(process.env.PORT ?? 3001);
// Text model that writes the agent's replies and calls the tools (cheap, text only).
export const TEXT_MODEL = process.env.TEXT_MODEL ?? 'gpt-6-luna';
// 'none' keeps replies fast; raise to 'low' if the agent makes ordering mistakes.
type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';
export const TEXT_REASONING_EFFORT = (process.env.TEXT_REASONING_EFFORT ?? 'none') as ReasoningEffort;
// The English agent with no reasoning often ran a step on a guessed answer (e.g. called
// set_order_type before the caller chose) and moved on without waiting; 'low' fixes that
// at about the same speed.
export const TEXT_REASONING_EFFORT_EN = (process.env.TEXT_REASONING_EFFORT_EN ?? 'low') as ReasoningEffort;
// Speech-to-text model for the caller's voice (OpenAI Realtime transcription session).
export const TRANSCRIBE_MODEL = process.env.TRANSCRIBE_MODEL ?? 'gpt-transcribe';
// Deepgram speech-to-text. When the key is set, the caller's speech is transcribed by
// Deepgram (Nova-3, Egyptian Arabic ar-EG) instead of OpenAI; TRANSCRIBE_MODEL is unused.
export const DEEPGRAM_API_KEY = process.env.DEEPGRAM_API_KEY ?? '';
export const DEEPGRAM_MODEL = process.env.DEEPGRAM_MODEL || 'nova-3';
export const deepgramEnabled = () => Boolean(DEEPGRAM_API_KEY) && DEEPGRAM_API_KEY !== 'YOUR_API_KEY';
export const CHAT_LIMIT = { max: 300, windowMs: CHAT_LIMIT_WINDOW_MS, maxItems: 400, maxTextChars: 2000 }; // per IP
// When set, callers must enter this code before a call can start (protects your OpenAI credit).
export const DEMO_PASSCODE = process.env.DEMO_PASSCODE ?? '';
export const SESSION_LIMIT = { max: 5, windowMs: SESSION_LIMIT_WINDOW_MS }; // per IP

export function assertApiKey(): void {
  if (!process.env.OPENAI_API_KEY || process.env.OPENAI_API_KEY === 'YOUR_API_KEY') {
    throw new Error('Missing OPENAI_API_KEY. Set it in .env locally, or in your host\'s dashboard.');
  }
}

// Text-to-speech keys and models. Voice lists per provider and language are in
// server/pipeline/voices.ts. At least one provider is required: the text model has no voice of its own.
export const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY ?? '';
export const ELEVENLABS_MODEL = process.env.ELEVENLABS_MODEL ?? 'eleven_flash_v2_5';
// Optional separate model for English; defaults to ELEVENLABS_MODEL.
export const ELEVENLABS_MODEL_EN = process.env.ELEVENLABS_MODEL_EN || ELEVENLABS_MODEL;
// OpenRouter: also a text-model and speech-to-text provider (server/pipeline/llm.ts, server/pipeline/stt.ts).
// Its text-to-speech models are listed in server/pipeline/voices.ts.
export const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY ?? '';

export const TTS_LIMIT = { max: 400, windowMs: TTS_LIMIT_WINDOW_MS, maxChars: 500 }; // per IP
// OpenRouter speech-to-text: one request per caller turn. A 30 s clip of 16 kHz 16-bit
// mono WAV is ~1 MB, ~1.3 MB as base64.
export const TRANSCRIBE_LIMIT = { max: 300, windowMs: TRANSCRIBE_LIMIT_WINDOW_MS, maxBase64Chars: 1_500_000 }; // per IP


// Realtime flow (speech-to-speech): the default gpt-realtime model. More models can be
// offered with REALTIME_MODELS (comma-separated); see server/realtime/session.ts.
export const REALTIME_MODEL = process.env.REALTIME_MODEL || 'gpt-realtime-2.1';

// "Add your business" (server/business/): the model that reads the owner's material and
// writes the agent's prompt (OpenAI, Responses API, structured output), its reasoning
// effort, and the speech-to-text model for uploaded call recordings.
export const BUSINESS_GEN_MODEL = process.env.BUSINESS_GEN_MODEL || TEXT_MODEL;
export const BUSINESS_GEN_REASONING = (process.env.BUSINESS_GEN_REASONING || 'medium') as ReasoningEffort;
export const BUSINESS_TRANSCRIBE_MODEL = process.env.BUSINESS_TRANSCRIBE_MODEL || TRANSCRIBE_MODEL;

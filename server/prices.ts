// Rough price level of each listed model, shown next to it in the page's Model dropdowns.
//
// Prices from the providers' public pricing, checked 2026-12-09:
//   - text models and OpenRouter speech-to-text: https://openrouter.ai/api/v1/models
//     (OpenRouter passes the vendor's own price through)
//   - Deepgram direct: https://deepgram.com/pricing (Nova-3 streaming, regular rate; a
//     promotional $0.0048/min was running at the time)
//   - OpenAI direct: https://developers.openai.com/api/docs/models/gpt-transcribe
//   - OpenRouter text-to-speech: https://openrouter.ai/api/v1/models?output_modalities=speech
// Models added only through *_MODELS env vars have no entry here and show no price level.
// When adding a model to server/pipeline/llm.ts, server/pipeline/stt.ts or server/pipeline/voices.ts, add its price here too.

export type PriceTier = 'free' | 'very-low' | 'low' | 'medium' | 'high';

// Text models: USD per 1M output tokens (output dominates the cost of a spoken reply).
const TEXT_OUTPUT_PER_1M: Record<string, number> = {
  'gpt-6-luna': 0.5, // input $0.10
  'openai/gpt-6-luna': 0.5, // input $0.10
  'z-ai/glm-5.3-flash': 0.184, // input $0.042
  'meta/muse-ember-1.1:free': 0,
  '~recursive/flint-latest:free': 0,
  'deepseek/deepseek-v4.1-flash-1017': 0.2, // input $0.02
  'qwen/qwen3.7-flash': 0.13, // input $0.03 (more above 32k prompt tokens)
};

// Speech-to-text: USD per minute of audio. Token-billed models use the vendor's per-minute
// estimate.
const STT_PER_MINUTE: Record<string, number> = {
  'deepgram:nova-3': 0.0077,
  'openai:gpt-transcribe': 0.0045,
  'openrouter:openai/gpt-transcribe': 0.0045,
  'openrouter:deepgram/nova-3': 0.0043,
  'openrouter:elevenlabs/scribe-v2': 0.0037,
  'openrouter:openai/gpt-4o-transcribe': 0.006,
  'openrouter:openai/gpt-4o-mini-transcribe': 0.003,
  'openrouter:openai/whisper-large-v3-turbo': 0.0002,
  'openrouter:google/gemini-3.5-transcribe': 0.004,
};

// OpenRouter text-to-speech: USD per minute of speech. Gemini TTS bills its output at 25
// audio tokens per second (1,500 per minute); Qwen's is estimated the same way.
const TTS_PER_MINUTE: Record<string, number> = {
  'fish-audio/s3-pro:free': 0,
  'heygen/heygen-voice-1-turbo:free': 0,
  'qwen/qwen-audio-3.1-tts-flash': 0.003, // $1.87 per 1M output tokens
  'google/gemini-3.8-flash-lite-tts': 0.009, // $6 per 1M output tokens
  'google/gemini-3.8-flash-tts': 0.0135, // $9 per 1M output tokens
};

const tier = (price: number | undefined, [veryLow, low, medium]: [number, number, number]): PriceTier | undefined => {
  if (price === undefined) return undefined;
  if (price === 0) return 'free';
  if (price < veryLow) return 'very-low';
  if (price < low) return 'low';
  if (price < medium) return 'medium';
  return 'high';
};

/** Price level of a text model, by its output price per 1M tokens. */
export const textPriceTier = (model: string) => tier(TEXT_OUTPUT_PER_1M[model], [0.3, 1.5, 6]);

/** Price level of a speech-to-text model, by its price per minute of audio. */
export const sttPriceTier = (provider: string, model: string) => tier(STT_PER_MINUTE[`${provider}:${model}`], [0.001, 0.005, 0.01]);

/** Price level of an OpenRouter text-to-speech model, by its price per minute of speech. */
export const ttsPriceTier = (model: string) => tier(TTS_PER_MINUTE[model], [0.005, 0.012, 0.05]);

/** model -> price level, for the models that have one. */
export function priceMap(models: string[], tierOf: (model: string) => PriceTier | undefined): Record<string, PriceTier> {
  const out: Record<string, PriceTier> = {};
  for (const m of models) {
    const t = tierOf(m);
    if (t) out[m] = t;
  }
  return out;
}

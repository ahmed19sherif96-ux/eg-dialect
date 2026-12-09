// Speech-to-text providers and their models, for the page's Speech-to-text dropdowns.
//   deepgram    live: the browser streams the mic to Deepgram over WebSocket.
//   openai      live: the browser streams the mic to an OpenAI Realtime transcription session.
//   openrouter  per turn: the browser detects when the caller stops talking and sends that
//               clip to /api/transcribe, which forwards it to OpenRouter's
//               /audio/transcriptions. Adds ~1 s after each turn, but any of OpenRouter's
//               speech-to-text models can be used (see
//               https://openrouter.ai/models?output_modalities=transcription).
//
// Extra model IDs can be added without a code change through DEEPGRAM_MODELS,
// OPENAI_TRANSCRIBE_MODELS and OPENROUTER_TRANSCRIBE_MODELS (comma-separated). Only listed
// models can be picked, so callers can't switch to some other (more expensive) model.
import { DEEPGRAM_MODEL, TRANSCRIBE_MODEL, deepgramEnabled } from '../env.js';
import { providerEnabled } from './llm.js';
import { priceMap, sttPriceTier, type PriceTier } from '../prices.js';

export type SttProviderId = 'deepgram' | 'openai' | 'openrouter';

const fromEnv = (raw: string | undefined) => (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const unique = (list: string[]) => [...new Set(list)];

// OpenRouter models tried with this app (English and Egyptian Arabic). The first ones are
// the same models the live providers use.
const OPENROUTER_MODELS = [
  'openai/gpt-transcribe',
  'deepgram/nova-3',
  'elevenlabs/scribe-v2',
  'openai/gpt-4o-transcribe',
  'openai/gpt-4o-mini-transcribe',
  'openai/whisper-large-v3-turbo',
  'google/gemini-3.5-transcribe',
];

const PROVIDERS: Record<SttProviderId, { label: string; enabled: () => boolean; models: string[] }> = {
  deepgram: {
    label: 'Deepgram',
    enabled: deepgramEnabled,
    models: unique([DEEPGRAM_MODEL, ...fromEnv(process.env.DEEPGRAM_MODELS)]),
  },
  openai: {
    label: 'OpenAI',
    enabled: () => providerEnabled('openai'),
    models: unique([TRANSCRIBE_MODEL, ...fromEnv(process.env.OPENAI_TRANSCRIBE_MODELS)]),
  },
  openrouter: {
    label: 'OpenRouter',
    enabled: () => providerEnabled('openrouter'),
    models: unique([...OPENROUTER_MODELS, ...fromEnv(process.env.OPENROUTER_TRANSCRIBE_MODELS)]),
  },
};

// Default preference: the live providers first (fastest turn-taking).
const PROVIDER_IDS = Object.keys(PROVIDERS) as SttProviderId[];

export type SttConfig = {
  providers: { id: SttProviderId; label: string; enabled: boolean; models: string[]; prices: Record<string, PriceTier> }[];
  default: { provider: SttProviderId; model: string } | null;
};

/** What the page shows in its Speech-to-text Provider / Model dropdowns. */
export function sttConfig(): SttConfig {
  return {
    providers: PROVIDER_IDS.map((id) => ({
      id,
      label: PROVIDERS[id].label,
      enabled: PROVIDERS[id].enabled(),
      models: PROVIDERS[id].models,
      prices: priceMap(PROVIDERS[id].models, (m) => sttPriceTier(id, m)),
    })),
    default: defaultChoice(),
  };
}

function defaultChoice(): { provider: SttProviderId; model: string } | null {
  const provider = PROVIDER_IDS.find((id) => PROVIDERS[id].enabled() && PROVIDERS[id].models.length > 0);
  return provider ? { provider, model: PROVIDERS[provider].models[0] } : null;
}

/**
 * The speech-to-text provider + model for a call: the caller's choice if it is a listed
 * model of a provider with a key, otherwise the default. Null when no provider has a key.
 */
export function resolveStt(provider: unknown, model: unknown): { provider: SttProviderId; model: string } | null {
  const id = provider as SttProviderId;
  if (
    typeof provider === 'string' &&
    typeof model === 'string' &&
    PROVIDER_IDS.includes(id) &&
    PROVIDERS[id].enabled() &&
    PROVIDERS[id].models.includes(model)
  ) {
    return { provider: id, model };
  }
  return defaultChoice();
}

/** True if `model` is a listed OpenRouter speech-to-text model (for /api/transcribe). */
export function isOpenRouterSttModel(model: unknown): model is string {
  return typeof model === 'string' && PROVIDERS.openrouter.enabled() && PROVIDERS.openrouter.models.includes(model);
}

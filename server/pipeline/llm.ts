// Text-model providers and the models each one offers in the page's Provider / Model
// dropdowns. Both speak the OpenAI Responses API (OpenRouter through its OpenAI-compatible
// endpoint), so the same client code serves both.
//
// To offer another model, add its ID to the provider's list below (OpenRouter IDs look like
// "vendor/model", e.g. "openai/gpt-6-luna"; see https://openrouter.ai/models). Extra IDs can
// also be added without a code change through OPENAI_MODELS / OPENROUTER_MODELS
// (comma-separated). Only models listed here can be picked, so callers can't switch the
// agent to some other (more expensive) model.
import OpenAI from 'openai';
import { TEXT_MODEL } from '../env.js';
import { priceMap, textPriceTier, type PriceTier } from '../prices.js';

export type ProviderId = 'openai' | 'openrouter';

const MODELS: Record<ProviderId, string[]> = {
  openai: [TEXT_MODEL],
  openrouter: ['openai/gpt-6-luna','z-ai/glm-5.3-flash',"meta/muse-ember-1.1:free","~recursive/flint-latest:free","deepseek/deepseek-v4.1-flash-1017","qwen/qwen3.7-flash"],
};

const fromEnv = (raw: string | undefined) => (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const unique = (list: string[]) => [...new Set(list)];

const keySet = (key: string | undefined) => Boolean(key) && key !== 'YOUR_API_KEY';

const PROVIDERS: Record<ProviderId, { label: string; apiKey: () => string | undefined; baseURL?: string; models: string[] }> = {
  openai: {
    label: 'OpenAI',
    apiKey: () => process.env.OPENAI_API_KEY,
    models: unique([...MODELS.openai, ...fromEnv(process.env.OPENAI_MODELS)]),
  },
  openrouter: {
    label: 'OpenRouter',
    apiKey: () => process.env.OPENROUTER_API_KEY,
    baseURL: 'https://openrouter.ai/api/v1',
    models: unique([...MODELS.openrouter, ...fromEnv(process.env.OPENROUTER_MODELS)]),
  },
};

const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

export const providerEnabled = (id: ProviderId) => keySet(PROVIDERS[id].apiKey());

export type LlmConfig = {
  providers: { id: ProviderId; label: string; enabled: boolean; models: string[]; prices: Record<string, PriceTier> }[];
  default: { provider: ProviderId; model: string } | null;
};

/** What the page shows in its Provider / Model dropdowns. */
export function llmConfig(): LlmConfig {
  return {
    providers: PROVIDER_IDS.map((id) => ({
      id,
      label: PROVIDERS[id].label,
      enabled: providerEnabled(id),
      models: PROVIDERS[id].models,
      prices: priceMap(PROVIDERS[id].models, textPriceTier),
    })),
    default: defaultChoice(),
  };
}

function defaultChoice(): { provider: ProviderId; model: string } | null {
  const provider = PROVIDER_IDS.find((id) => providerEnabled(id) && PROVIDERS[id].models.length > 0);
  return provider ? { provider, model: PROVIDERS[provider].models[0] } : null;
}

/**
 * The provider + model for a request: the caller's choice if it is a listed model of a
 * provider with a key, otherwise the default. Null when no provider has a key.
 */
export function resolveModel(provider: unknown, model: unknown): { provider: ProviderId; model: string } | null {
  if (
    typeof provider === 'string' &&
    typeof model === 'string' &&
    PROVIDER_IDS.includes(provider as ProviderId) &&
    providerEnabled(provider as ProviderId) &&
    PROVIDERS[provider as ProviderId].models.includes(model)
  ) {
    return { provider: provider as ProviderId, model };
  }
  return defaultChoice();
}

const clients = new Map<ProviderId, OpenAI>();
export function clientFor(id: ProviderId): OpenAI {
  let c = clients.get(id);
  if (!c) {
    const p = PROVIDERS[id];
    c = new OpenAI({ apiKey: p.apiKey(), ...(p.baseURL && { baseURL: p.baseURL }) });
    clients.set(id, c);
  }
  return c;
}

/**
 * OpenAI's own reasoning models accept reasoning settings and return encrypted reasoning
 * items; gpt-4o / gpt-4.1 style models don't. Through OpenRouter this is only sent to
 * OpenAI models ("openai/..."), since other vendors' models don't return those items.
 */
export function supportsReasoning(provider: ProviderId, model: string): boolean {
  let name = model;
  if (provider === 'openrouter') {
    if (!model.startsWith('openai/')) return false;
    name = model.slice('openai/'.length);
  }
  return !/^(gpt-4|gpt-3\.5|chatgpt-4o)/.test(name);
}

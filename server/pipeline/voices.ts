// Text-to-speech providers and their voices, for the page's Voice → Provider / Model / Voice
// dropdowns.
//   elevenlabs  ElevenLabs streaming TTS (needs ELEVENLABS_API_KEY).
//   deepgram    Deepgram Aura TTS (needs DEEPGRAM_API_KEY, the same key as speech-to-text).
//   openrouter  OpenRouter's text-to-speech models (needs OPENROUTER_API_KEY, the same key as
//               the OpenRouter text and speech-to-text models). The caller also picks the
//               model, and each model has its own voices (see OPENROUTER_MODELS below).
//
// ElevenLabs and Deepgram have one voice list per language. Add voices to VOICES below, or
// without a code change through the env vars (comma-separated, optionally labelled "Name:id"):
//   ELEVENLABS_VOICES / ELEVENLABS_VOICES_EN   ElevenLabs voice IDs
//   DEEPGRAM_VOICES   / DEEPGRAM_VOICES_EN     Deepgram model names, e.g. aura-2-thalia-en
// Only listed voices (and models) can be used, so callers can't spend credits on others.
import { DEEPGRAM_API_KEY, ELEVENLABS_API_KEY, OPENROUTER_API_KEY } from '../env.js';
import { ttsPriceTier, type PriceTier } from '../prices.js';

export type Lang = 'ar' | 'en';
export type TtsProviderId = 'elevenlabs' | 'deepgram' | 'openrouter';
export type Voice = { id: string; name: string };

// ---- Voice lists: one per provider and language (first voice = default) ----
const VOICES: Record<'elevenlabs' | 'deepgram', Record<Lang, Voice[]>> = {
  elevenlabs: {
    ar: [
      { name: 'عمر', id: 'EGYKu1CV0vikeTYK5zoc' },
    ],
    en: [
      { name: 'Sam', id: '6YQMyaUWlj0VX652cY1C' },
    ],
  },
  deepgram: {
    ar: [
      // { name: 'Name', id: 'aura-2-xxxx-ar' },
    ],
    en: [
      // { name: 'Thalia', id: 'aura-2-thalia-en' },
    ],
  },
};

// ---- OpenRouter text-to-speech models (first model and first voice = default) ----
// Voice IDs are per model: see each model's `voice` values at
// https://openrouter.ai/api/v1/audio/speech/models. All of these read the language from the
// text. They only speak: the caller's speech and the replies still come from the
// speech-to-text and text models picked above them in the settings.
export type OpenRouterTtsModel = {
  id: string;
  voices: Record<Lang, Voice[]>;
  /** Honours the speed setting (others reject or ignore a speed other than 1). */
  speed?: boolean;
  /** Takes delivery instructions (used to ask for an Egyptian accent; see server/pipeline/tts.ts). */
  instructions?: boolean;
};

const named = (ids: string[], name: (id: string) => string = (id) => id): Voice[] => ids.map((id) => ({ id, name: name(id) }));
const capitalized = (id: string) => id[0].toUpperCase() + id.slice(1);

// Gemini TTS: the same 30 voices speak every language.
const GEMINI_VOICES = named([
  'Kore', 'Puck', 'Zephyr', 'Charon', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe',
  'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Algenib', 'Rasalgethi',
  'Laomedeia', 'Achernar', 'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird',
  'Zubenelgenubi', 'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat',
]);
const HEYGEN_VOICES = named(
  ['nadine', 'tabitha', 'bram', 'gareth', 'noelle', 'meredith', 'sabrina', 'lucian', 'weston', 'vincent'],
  capitalized,
);

const OPENROUTER_MODELS: OpenRouterTtsModel[] = [
  {
    // Fastest to first audio (~0.35 s). Without a voice Fish picks a different speaker on
    // each request (each sentence would sound like someone else), so voices are pinned:
    // public Voice Library voices (https://fish.audio), found by language and tag.
    id: 'fish-audio/s3-pro:free',
    speed: true,
    voices: {
      ar: [
        { name: 'أسماء', id: '14f1000b77d547eeb5f03b474dd29e0f' },
        { name: 'مصرية — صوت دافي', id: 'df8ab71a460d4f73a03b4af2511a3ea5' },
        { name: 'مصري — صوت هادي', id: '67bbe2ef1b404fb38ac060e5bf42d76b' },
      ],
      en: [
        { name: 'Sarah', id: '933563129e564b19a115bedd57b7406a' },
        { name: 'Ethan', id: '536d3a5e000945adb7038665781a4aca' },
      ],
    },
  },
  {
    id: 'heygen/heygen-voice-1-turbo:free',
    voices: { ar: HEYGEN_VOICES, en: HEYGEN_VOICES },
  },
  {
    // Qwen has one Arabic system voice; the English ones are its English catalog.
    id: 'qwen/qwen-audio-3.1-tts-flash',
    speed: true,
    instructions: true,
    voices: {
      ar: [{ name: 'Naseem', id: 'qwen-audio-3.1-tts-flash-naseem_ar' }],
      en: named(
        ['Emily', 'Luna', 'Ava', 'Abby', 'Annie', 'Beth', 'Betty', 'Cally', 'Cindy', 'Donna', 'Eric', 'Luca', 'Andy', 'Brian', 'David'].map(
          (n) => `${n}_v3.1`,
        ),
        (id) => id.replace('_v3.1', ''),
      ),
    },
  },
  // OpenRouter also lists these two as ":batch" variants. Those run through its asynchronous
  // Batch API (results in minutes to hours), so a live call uses the regular models.
  { id: 'google/gemini-3.8-flash-lite-tts', instructions: true, voices: { ar: GEMINI_VOICES, en: GEMINI_VOICES } },
  { id: 'google/gemini-3.8-flash-tts', instructions: true, voices: { ar: GEMINI_VOICES, en: GEMINI_VOICES } },
];

// "عمر:abc123,منى:def456" or just "abc123".
function parseVoices(raw: string | undefined, fallbackName: (i: number) => string): Voice[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry, i) => {
      const sep = entry.lastIndexOf(':');
      return sep === -1
        ? { name: fallbackName(i), id: entry }
        : { name: entry.slice(0, sep).trim(), id: entry.slice(sep + 1).trim() };
    });
}

// Code list first, then env voices (skipping IDs already listed).
function withEnv(list: Voice[], raw: string | undefined, lang: Lang): Voice[] {
  const extra = parseVoices(raw, (i) => (lang === 'ar' ? `صوت ${list.length + i + 1}` : `Voice ${list.length + i + 1}`));
  return [...list, ...extra.filter((v) => !list.some((l) => l.id === v.id))];
}

const hasKey = (key: string) => Boolean(key) && key !== 'YOUR_API_KEY';

// Every provider has a list of models with voices per language. ElevenLabs and Deepgram have
// a single unnamed model (their model is set on the server), so the page shows no Model
// dropdown for them.
type ModelVoices = { id: string; voices: Record<Lang, Voice[]> };
const PROVIDERS: Record<TtsProviderId, { label: string; hasKey: () => boolean; pickModel: boolean; models: ModelVoices[] }> = {
  elevenlabs: {
    label: 'ElevenLabs',
    hasKey: () => hasKey(ELEVENLABS_API_KEY),
    pickModel: false,
    models: [
      {
        id: '',
        voices: {
          ar: withEnv(VOICES.elevenlabs.ar, process.env.ELEVENLABS_VOICES, 'ar'),
          en: withEnv(VOICES.elevenlabs.en, process.env.ELEVENLABS_VOICES_EN, 'en'),
        },
      },
    ],
  },
  deepgram: {
    label: 'Deepgram',
    hasKey: () => hasKey(DEEPGRAM_API_KEY),
    pickModel: false,
    models: [
      {
        id: '',
        voices: {
          ar: withEnv(VOICES.deepgram.ar, process.env.DEEPGRAM_VOICES, 'ar'),
          en: withEnv(VOICES.deepgram.en, process.env.DEEPGRAM_VOICES_EN, 'en'),
        },
      },
    ],
  },
  openrouter: {
    label: 'OpenRouter',
    hasKey: () => hasKey(OPENROUTER_API_KEY),
    pickModel: true,
    models: OPENROUTER_MODELS,
  },
};

const PROVIDER_IDS = Object.keys(PROVIDERS) as TtsProviderId[];

// The provider's models that have voices for this language.
const modelsFor = (id: TtsProviderId, lang: Lang) => PROVIDERS[id].models.filter((m) => m.voices[lang].length > 0);
const usable = (id: TtsProviderId, lang: Lang) => PROVIDERS[id].hasKey() && modelsFor(id, lang).length > 0;

export type TtsConfig = {
  providers: {
    id: TtsProviderId;
    label: string;
    enabled: boolean;
    // Why the provider can't be picked for this language (no key / no voices).
    disabled?: 'no_key' | 'no_voices';
    // True when the page shows a Model dropdown (model id '' otherwise).
    pickModel: boolean;
    models: { id: string; voices: Voice[]; price?: PriceTier }[];
  }[];
  default: { provider: TtsProviderId; model: string; voice: string } | null;
};

/** What the page shows in its Voice → Provider / Model / Voice dropdowns for one language. */
export function ttsConfig(lang: Lang): TtsConfig {
  return {
    providers: PROVIDER_IDS.map((id) => {
      const p = PROVIDERS[id];
      const models = modelsFor(id, lang);
      const disabled = !p.hasKey() ? 'no_key' : models.length === 0 ? 'no_voices' : undefined;
      return {
        id,
        label: p.label,
        enabled: !disabled,
        ...(disabled && { disabled }),
        pickModel: p.pickModel,
        models: models.map((m) => {
          const price = p.pickModel ? ttsPriceTier(m.id) : undefined;
          return { id: m.id, voices: m.voices[lang], ...(price && { price }) };
        }),
      };
    }),
    default: defaultVoice(lang),
  };
}

function defaultVoice(lang: Lang): { provider: TtsProviderId; model: string; voice: string } | null {
  const provider = PROVIDER_IDS.find((id) => usable(id, lang));
  if (!provider) return null;
  const model = modelsFor(provider, lang)[0];
  return { provider, model: model.id, voice: model.voices[lang][0].id };
}

/** True if at least one provider can speak this language. */
export function ttsEnabled(lang: Lang): boolean {
  return PROVIDER_IDS.some((id) => usable(id, lang));
}

/**
 * The provider + model + voice for one sentence: the caller's choice if it is a listed voice
 * of a listed model of a provider with a key, otherwise that model's (or provider's) first
 * one, otherwise the default.
 */
export function resolveVoice(
  lang: Lang,
  provider: unknown,
  model: unknown,
  voiceId: unknown,
): { provider: TtsProviderId; model: string; voice: string } | null {
  const id = provider as TtsProviderId;
  if (typeof provider === 'string' && PROVIDER_IDS.includes(id) && usable(id, lang)) {
    const models = modelsFor(id, lang);
    const m = models.find((x) => x.id === model) ?? models[0];
    const voices = m.voices[lang];
    return { provider: id, model: m.id, voice: (voices.find((v) => v.id === voiceId) ?? voices[0]).id };
  }
  return defaultVoice(lang);
}

/** What a listed OpenRouter text-to-speech model accepts (speed, instructions). */
export function openRouterTtsModel(model: string): OpenRouterTtsModel | undefined {
  return OPENROUTER_MODELS.find((m) => m.id === model);
}

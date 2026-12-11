// The settings panel (⚙️ in the header): language, call mode, and the models and voices of
// each flow. What can be picked comes from the server (/api/config):
//   pipeline  text model (server/pipeline/llm.ts), speech-to-text (stt.ts), voice (voices.ts)
//   realtime  gpt-realtime model and voice (server/realtime/session.ts)
// Providers without an API key are shown but can't be picked. Choices are remembered in the
// browser.
import { currentRestaurant, restaurantList, t } from './restaurant';
import type { PublicBusiness } from '../server/restaurants';
import type { PriceTier } from '../server/prices';
import type { GateStrength } from '../server/timings';

// Values come from the server config, the menu, the order history and the caller's speech, so escape them.
export const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const languageSel = $<HTMLSelectElement>('language');
const modeSel = $<HTMLSelectElement>('call-mode');
const modeHintEl = $('mode-hint');
const realtimeSec = $('realtime-sec');
const pipelineSecs = document.querySelectorAll<HTMLElement>('.pipeline-only');
const rtModelSel = $<HTMLSelectElement>('rt-model');
const rtVoiceSel = $<HTMLSelectElement>('rt-voice');
const providerSel = $<HTMLSelectElement>('provider');
const modelSel = $<HTMLSelectElement>('model');
const sttProviderSel = $<HTMLSelectElement>('stt-provider');
const sttModelSel = $<HTMLSelectElement>('stt-model');
const sttHintEl = $('stt-hint');
const ttsProviderSel = $<HTMLSelectElement>('tts-provider');
const ttsModelField = $('tts-model-field');
const ttsModelSel = $<HTMLSelectElement>('tts-model');
const voiceSel = $<HTMLSelectElement>('voice');
const speedSel = $<HTMLSelectElement>('speed');
const settingsEl = $('settings');
const settingsBackdrop = $('settings-backdrop');
const settingsOpenBtn = $<HTMLButtonElement>('settings-open');
const settingsCloseBtn = $<HTMLButtonElement>('settings-close');
const settingsLockedEl = $('settings-locked');
const bgStrictVad = $<HTMLInputElement>('bg-strict-vad');
const bgGate = $<HTMLInputElement>('bg-gate');
const bgGateStrength = $<HTMLSelectElement>('bg-gate-strength');
const bgSideTalk = $<HTMLInputElement>('bg-side-talk');
const bgTip = $<HTMLInputElement>('bg-tip');

// ---- Server config ----

// Voice providers, their models and voices for one language (server/pipeline/voices.ts).
// Providers without a model choice (pickModel false) have a single model with id ''.
type TtsConfig = {
  providers: {
    id: string;
    label: string;
    enabled: boolean;
    disabled?: 'no_key' | 'no_voices';
    pickModel: boolean;
    models: { id: string; voices: { id: string; name: string }[]; price?: PriceTier }[];
  }[];
  default: { provider: string; model: string; voice: string } | null;
};
// Text-model or speech-to-text providers and their models.
type ProviderList = {
  providers: { id: string; label: string; enabled: boolean; models: string[]; prices?: Record<string, PriceTier> }[];
  default: { provider: string; model: string } | null;
};
type RealtimeConfig = { enabled: boolean; models: string[]; voices: string[]; default: { model: string; voice: string } };
type AppConfig = {
  passcodeRequired: boolean;
  restaurants?: { id: string; language: 'ar' | 'en'; name: string; tts: TtsConfig }[];
  /** Businesses made with "Add your business". */
  businesses?: PublicBusiness[];
  llm?: ProviderList;
  stt?: ProviderList;
  realtime?: RealtimeConfig;
};

let configPromise: Promise<AppConfig> | null = null;
export function getAppConfig(): Promise<AppConfig> {
  configPromise ??= fetch('/api/config')
    .then((r) => r.json())
    .catch((err) => {
      configPromise = null;
      throw err;
    });
  return configPromise;
}

/** Reloads the config (after a business was added or edited). */
export function refreshAppConfig(): Promise<AppConfig> {
  configPromise = null;
  return getAppConfig();
}

/** The business picker: the built-in restaurants and every custom business, with their language. */
export function renderBusinessOptions() {
  const lang = (l: 'ar' | 'en') => (l === 'en' ? t().langNameEn : t().langNameAr);
  languageSel.innerHTML = restaurantList()
    .map((r) => `<option value="${esc(r.id)}">${esc(r.name)} · ${esc(lang(r.language))}</option>`)
    .join('');
  languageSel.value = currentRestaurant().id;
}

const readJson = <T,>(key: string): Partial<T> => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}');
  } catch {
    return {};
  }
};

// Model dropdown options: "model — price: low" when the server knows the model's price level
// (server/prices.ts). The price sits in its own span so it can be drawn smaller; browsers
// without customizable <select> drop the tags and show it as plain text.
function modelOptions(models: string[], priceOf: (model: string) => PriceTier | undefined): string {
  const label = (m: string) => {
    const tier = priceOf(m);
    const name = `<span dir="ltr">${esc(m)}</span>`; // model IDs read left to right, even in Arabic
    return tier ? `${name}<span class="price-tag"> — ${esc(t().price)}: ${esc(t().priceTiers[tier])}</span>` : name;
  };
  return '<button><selectedcontent></selectedcontent></button>' + models.map((m) => `<option value="${esc(m)}">${label(m)}</option>`).join('');
}

// ---- Call mode ----

export type CallMode = 'pipeline' | 'realtime';
const MODE_KEY = 'call-mode';
let realtimeEnabled = false;
const modeListeners: (() => void)[] = [];

export const callMode = (): CallMode => (modeSel.value === 'realtime' && realtimeEnabled ? 'realtime' : 'pipeline');
export const onCallModeChange = (fn: () => void) => modeListeners.push(fn);

// Each flow shows only its own sections.
function renderMode() {
  const realtime = callMode() === 'realtime';
  realtimeSec.hidden = !realtime;
  pipelineSecs.forEach((el) => (el.hidden = realtime));
  modeHintEl.textContent = realtime ? t().modeHintRealtime : t().modeHintPipeline;
}
modeSel.addEventListener('change', () => {
  localStorage.setItem(MODE_KEY, modeSel.value);
  renderMode();
  modeListeners.forEach((fn) => fn());
});

// ---- Realtime (model + voice) ----

const RT_KEY = 'realtime';
function loadRealtime(cfg?: RealtimeConfig) {
  realtimeEnabled = Boolean(cfg?.enabled);
  const rtOption = modeSel.querySelector<HTMLOptionElement>('option[value="realtime"]')!;
  rtOption.disabled = !realtimeEnabled;
  rtOption.textContent = realtimeEnabled ? t().modeRealtime : `${t().modeRealtime} (${t().noKey})`;
  modeSel.value = realtimeEnabled && localStorage.getItem(MODE_KEY) === 'realtime' ? 'realtime' : 'pipeline';
  if (cfg) {
    const last = readJson<{ model: string; voice: string }>(RT_KEY);
    rtModelSel.innerHTML = modelOptions(cfg.models, () => undefined);
    rtVoiceSel.innerHTML = cfg.voices.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    rtModelSel.value = last.model && cfg.models.includes(last.model) ? last.model : cfg.default.model;
    rtVoiceSel.value = last.voice && cfg.voices.includes(last.voice) ? last.voice : cfg.default.voice;
  }
  renderMode();
}
const saveRealtime = () => localStorage.setItem(RT_KEY, JSON.stringify(realtimeChoice()));
rtModelSel.addEventListener('change', saveRealtime);
rtVoiceSel.addEventListener('change', saveRealtime);
export const realtimeChoice = () => ({ model: rtModelSel.value, voice: rtVoiceSel.value });

// ---- Pipeline: voice (Provider / Model / Voice) ----
// Each language has its own voice list per provider, and for OpenRouter per model. The
// choice is remembered per language.

let ttsList: TtsConfig | null = null;
let ttsIsReady = false;
/** A pipeline call needs a voice; false when no TTS provider is set up for this language. */
export const ttsReady = () => ttsIsReady;
const voiceKey = () => `tts-voice:${currentRestaurant().language}`;
const saveVoice = () =>
  localStorage.setItem(voiceKey(), JSON.stringify({ provider: ttsProviderSel.value, model: ttsModelSel.value, voice: voiceSel.value }));
const ttsProvider = (id: string) => ttsList?.providers.find((p) => p.id === id);

function renderVoices(voice?: string) {
  const provider = ttsProvider(ttsProviderSel.value);
  const model = provider?.models.find((m) => m.id === ttsModelSel.value) ?? provider?.models[0];
  const voices = model?.voices ?? [];
  voiceSel.innerHTML = voices.map((v) => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('');
  if (voice !== undefined && voices.some((v) => v.id === voice)) voiceSel.value = voice;
}
// The Model dropdown only shows for providers with a model choice (OpenRouter).
function renderTtsModels(model?: string, voice?: string) {
  const provider = ttsProvider(ttsProviderSel.value);
  const models = provider?.models ?? [];
  ttsModelField.hidden = !provider?.pickModel;
  ttsModelSel.innerHTML = modelOptions(
    models.map((m) => m.id),
    (id) => models.find((m) => m.id === id)?.price,
  );
  if (model && models.some((m) => m.id === model)) ttsModelSel.value = model;
  renderVoices(voice);
}
ttsProviderSel.addEventListener('change', () => {
  renderTtsModels();
  saveVoice();
});
ttsModelSel.addEventListener('change', () => {
  renderVoices();
  saveVoice();
});
voiceSel.addEventListener('change', saveVoice);

function loadVoices(cfg: AppConfig) {
  ttsList = cfg.restaurants?.find((x) => x.id === currentRestaurant().id)?.tts ?? null;
  const providers = ttsList?.providers ?? [];
  ttsProviderSel.innerHTML = providers
    .map((p) => {
      const why = p.disabled === 'no_key' ? t().noKey : p.disabled === 'no_voices' ? t().noVoices : '';
      return `<option value="${esc(p.id)}"${p.enabled ? '' : ' disabled'}>${esc(p.label)}${why ? ` (${esc(why)})` : ''}</option>`;
    })
    .join('');
  ttsIsReady = Boolean(ttsList?.default);
  if (!ttsIsReady) {
    ttsModelField.hidden = true;
    voiceSel.innerHTML = '';
    return;
  }
  const last = readJson<{ provider: string; model: string; voice: string }>(voiceKey());
  const keep = providers.some((p) => p.enabled && p.id === last.provider);
  const choice = keep ? last : ttsList!.default!;
  ttsProviderSel.value = choice.provider!;
  renderTtsModels(choice.model, choice.voice);
}

/** What the TTS player reads for each sentence. */
export const ttsChoice = {
  provider: () => ttsProviderSel.value,
  model: () => (ttsModelField.hidden ? '' : ttsModelSel.value),
  voice: () => voiceSel.value,
  speed: () => Number(speedSel.value),
};

// ---- Pipeline: text model and speech-to-text (Provider / Model) ----

function providerPicker(providerSel: HTMLSelectElement, modelSel: HTMLSelectElement, storageKey: string, onChange?: () => void) {
  let list: ProviderList | null = null;

  const renderModels = (providerId: string, model?: string) => {
    const provider = list?.providers.find((p) => p.id === providerId);
    const models = provider?.models ?? [];
    modelSel.innerHTML = modelOptions(models, (m) => provider?.prices?.[m]);
    if (model && models.includes(model)) modelSel.value = model;
  };
  const save = () => localStorage.setItem(storageKey, JSON.stringify({ provider: providerSel.value, model: modelSel.value }));

  providerSel.addEventListener('change', () => {
    renderModels(providerSel.value);
    save();
    onChange?.();
  });
  modelSel.addEventListener('change', save);

  return {
    load(next: ProviderList) {
      list = next;
      providerSel.innerHTML = next.providers
        .map((p) => `<option value="${esc(p.id)}"${p.enabled ? '' : ' disabled'}>${esc(p.label)}${p.enabled ? '' : ` (${esc(t().noKey)})`}</option>`)
        .join('');
      const last = readJson<{ provider: string; model: string }>(storageKey);
      const keep = next.providers.some((p) => p.enabled && p.id === last.provider);
      const provider = keep ? last.provider! : next.default?.provider ?? '';
      providerSel.value = provider;
      renderModels(provider, keep ? last.model : next.default?.model);
      onChange?.();
    },
    value: () => ({ provider: providerSel.value, model: modelSel.value }),
  };
}

// OpenRouter speech-to-text works per turn (not live), so say what that means.
const updateSttHint = () => {
  sttHintEl.hidden = sttProviderSel.value !== 'openrouter';
};
export const textModel = providerPicker(providerSel, modelSel, 'text-model');
export const sttModel = providerPicker(sttProviderSel, sttModelSel, 'stt-model', updateSttHint);

// ---- Background voices ----
// Four switches against people talking near the caller (each explained in the panel):
//   strictVad     less sensitive voice detection (transcriber.ts, realtime-call.ts)
//   gate          drop turns much quieter than the caller's own voice (speaker-gate.ts)
//   sideTalk      tell the agent to ignore talk that isn't meant for it (caller-info.ts)
//   tip           earphones tip on the call screen (main.ts)
// All on by default.

export type BackgroundVoices = { strictVad: boolean; gate: boolean; gateStrength: GateStrength; sideTalk: boolean; tip: boolean };
const BG_KEY = 'background-voices';
const BG_DEFAULTS: BackgroundVoices = { strictVad: true, gate: true, gateStrength: 'medium', sideTalk: true, tip: true };
const bgListeners: (() => void)[] = [];
let settingsLocked = false; // during a call (lockSettings)

export const backgroundVoices = (): BackgroundVoices => ({
  strictVad: bgStrictVad.checked,
  gate: bgGate.checked,
  gateStrength: bgGateStrength.value as GateStrength,
  sideTalk: bgSideTalk.checked,
  tip: bgTip.checked,
});
export const onBackgroundVoicesChange = (fn: () => void) => bgListeners.push(fn);

function loadBackgroundVoices() {
  const saved = { ...BG_DEFAULTS, ...readJson<BackgroundVoices>(BG_KEY) };
  bgStrictVad.checked = saved.strictVad;
  bgGate.checked = saved.gate;
  bgGateStrength.value = ['light', 'medium', 'strong'].includes(saved.gateStrength) ? saved.gateStrength : BG_DEFAULTS.gateStrength;
  bgSideTalk.checked = saved.sideTalk;
  bgTip.checked = saved.tip;
  bgGateStrength.disabled = !bgGate.checked || settingsLocked;
}
[bgStrictVad, bgGate, bgGateStrength, bgSideTalk, bgTip].forEach((el) =>
  el.addEventListener('change', () => {
    bgGateStrength.disabled = !bgGate.checked || settingsLocked;
    localStorage.setItem(BG_KEY, JSON.stringify(backgroundVoices()));
    bgListeners.forEach((fn) => fn());
  }),
);
loadBackgroundVoices();

// ---- Loading, locking, opening ----

/** Fill every dropdown for the current language (on page load and language change). */
export async function loadSettings(): Promise<void> {
  renderBusinessOptions();
  try {
    const cfg = await getAppConfig();
    loadVoices(cfg);
    if (cfg.llm) textModel.load(cfg.llm);
    if (cfg.stt) sttModel.load(cfg.stt);
    loadRealtime(cfg.realtime);
  } catch (err) {
    console.error('config failed', err);
  }
}

/** The language, mode and models can't change during a call. */
export function lockSettings(locked: boolean) {
  settingsLocked = locked;
  [languageSel, modeSel, rtModelSel, rtVoiceSel, providerSel, modelSel, sttProviderSel, sttModelSel].forEach((el) => (el.disabled = locked));
  // The background-voice switches are read when a call starts; the tip can change any time.
  [bgStrictVad, bgGate, bgSideTalk].forEach((el) => (el.disabled = locked));
  bgGateStrength.disabled = locked || !bgGate.checked;
  settingsLockedEl.hidden = !locked;
}

/** Labels that depend on the language (the rest use data-i18n). */
export function applySettingsLanguage() {
  settingsOpenBtn.title = t().settings;
  settingsOpenBtn.setAttribute('aria-label', t().settings);
  settingsCloseBtn.setAttribute('aria-label', t().close);
  renderMode();
}

function openSettings(open: boolean) {
  settingsEl.classList.toggle('open', open);
  settingsEl.setAttribute('aria-hidden', String(!open));
  settingsBackdrop.hidden = !open;
  if (open) settingsCloseBtn.focus();
}
settingsOpenBtn.addEventListener('click', () => openSettings(true));
settingsCloseBtn.addEventListener('click', () => openSettings(false));
settingsBackdrop.addEventListener('click', () => openSettings(false));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && settingsEl.classList.contains('open')) openSettings(false);
});

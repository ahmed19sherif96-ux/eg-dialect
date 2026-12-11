// Framework-agnostic request handlers, shared by the Express server (server/index.ts,
// used for local dev and on hosts that run a persistent Node process like Render) and
// the Vercel serverless functions (api/*.ts).
import OpenAI, { toFile } from 'openai';
import { clientFor, llmConfig, type LlmConfig } from './pipeline/llm.js';
import { isOpenRouterSttModel, resolveStt, sttConfig, type SttConfig } from './pipeline/stt.js';
import {
  PAYMENT_METHODS,
  isValidEgyptianMobile,
  normalizePhone,
  priceOf,
  type OrderType,
  type PaymentMethod,
} from './menu.js';
import { RESTAURANTS, findItemIn, type PublicBusiness, type Restaurant } from './restaurants.js';
import { listBusinesses, lookupFailure, publicBusiness, resolveRestaurant } from './businesses.js';
import {
  DEMO_PASSCODE,
  TRANSCRIBE_LIMIT,
  DEEPGRAM_API_KEY,
  assertApiKey,
} from './env.js';
import { ttsConfig, ttsEnabled, type TtsConfig } from './pipeline/voices.js';
import { cleanCallId, describeItems, logEvent } from './call-log.js';
import {
  DEEPGRAM_TOKEN_TTL_S,
  DEEPGRAM_UTTERANCE_END_MS,
  NORMAL_SILENCE_MS,
  SESSION_SECRET_TTL_S,
  turnDetection,
} from './timings.js';
import { identifyCustomer, listOrders, saveCall, saveOrder, type KnownCustomer } from './db.js';
import { keywordsFor } from './transcribe-keywords.js';
import { sessionRateLimited as rateLimited } from './rate-limit.js';
import { realtimeConfig, type RealtimeConfig } from './realtime/session.js';

type Result<T> = { status: number; body: T };

let openai: OpenAI | null = null;
function client(): OpenAI {
  assertApiKey();
  if (!openai) openai = new OpenAI();
  return openai;
}

export type AppConfig = {
  passcodeRequired: boolean;
  restaurants: { id: string; language: 'ar' | 'en'; name: string; tts: TtsConfig }[];
  /** Businesses made with "Add your business" (also listed in `restaurants`). */
  businesses: PublicBusiness[];
  llm: LlmConfig;
  stt: SttConfig;
  realtime: RealtimeConfig;
};

/** The page's config, with the custom businesses from the database. */
export async function getConfig(): Promise<AppConfig> {
  const base = getBuiltInConfig();
  let businesses: PublicBusiness[] = [];
  try {
    businesses = (await listBusinesses()).map(publicBusiness);
  } catch (err) {
    console.error('Failed to list businesses:', err); // the built-in restaurants still work
  }
  return {
    ...base,
    businesses,
    restaurants: [
      ...base.restaurants,
      ...businesses.map((b) => ({ id: b.id, language: b.language, name: b.name, tts: ttsConfig(b.language) })),
    ],
  };
}

/** The config for the built-in restaurants only (no database). */
export function getBuiltInConfig(): Omit<AppConfig, 'businesses'> {
  return {
    passcodeRequired: Boolean(DEMO_PASSCODE),
    llm: llmConfig(), // text-model providers and their models, for the page's dropdowns
    stt: sttConfig(), // speech-to-text providers and their models, likewise
    realtime: realtimeConfig(), // speech-to-speech (gpt-realtime) models and voices
    // Each restaurant's voice providers and voices (its language's lists in server/pipeline/voices.ts).
    restaurants: Object.values(RESTAURANTS).map((r) => ({ id: r.id, language: r.language, name: r.name, tts: ttsConfig(r.language) })),
  };
}

// Deepgram live transcription URL for the browser. The browser adds sample_rate (it
// depends on the mic) and sends 16-bit PCM. Keywords go in as keyterm prompts.
function deepgramListenUrl(lang: 'ar' | 'en', model: string, keywords: string[]): string {
  const params = new URLSearchParams({
    model,
    language: lang === 'en' ? 'en' : 'ar-EG',
    encoding: 'linear16',
    channels: '1',
    interim_results: 'true',
    // The caller's turn ends after this much silence (the browser can wait longer, e.g.
    // while they dictate a phone number).
    endpointing: String(NORMAL_SILENCE_MS),
    utterance_end_ms: String(DEEPGRAM_UTTERANCE_END_MS),
    punctuate: 'true',
  });
  for (const k of keywords) params.append('keyterm', k);
  return `wss://api.deepgram.com/v1/listen?${params}`;
}

// A short-lived Deepgram token, so the API key never reaches the browser.
async function createDeepgramSession(lang: 'ar' | 'en', model: string, keywords: string[]) {
  try {
    const res = await fetch('https://api.deepgram.com/v1/auth/grant', {
      method: 'POST',
      headers: { Authorization: `Token ${DEEPGRAM_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl_seconds: DEEPGRAM_TOKEN_TTL_S }),
    });
    if (!res.ok) throw new Error(`deepgram grant failed: ${res.status} ${await res.text()}`);
    const { access_token, expires_in } = (await res.json()) as { access_token: string; expires_in?: number };
    return {
      status: 200,
      body: {
        provider: 'deepgram' as const,
        value: access_token,
        expires_at: Math.floor(Date.now() / 1000) + (expires_in ?? DEEPGRAM_TOKEN_TTL_S),
        url: deepgramListenUrl(lang, model, keywords),
      },
    };
  } catch (err) {
    console.error('Failed to create Deepgram token:', err);
    return { status: 500, body: { error: 'failed_to_create_session' } };
  }
}

// Mint a short-lived client secret for a Realtime *transcription* session: it only turns
// the caller's speech into text (with voice activity detection). Replies come from the
// text model via /api/chat, and ElevenLabs speaks them.
export async function createSession(
  passcode: string | undefined,
  ip: string,
  restaurantId?: unknown,
  sttProvider?: unknown,
  sttModel?: unknown,
): Promise<
  Result<{ error: string } | { provider: 'openai' | 'deepgram' | 'openrouter'; value: string; expires_at: number; url?: string; model?: string }>
> {
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) {
    return { status: 401, body: { error: 'wrong_passcode' } };
  }
  let restaurant: Restaurant;
  try {
    restaurant = await resolveRestaurant(restaurantId);
  } catch (err) {
    return lookupFailure(err, 'a session');
  }
  const lang = restaurant.language;
  const keywords = keywordsFor(restaurant);
  if (!ttsEnabled(lang)) {
    return { status: 503, body: { error: 'tts_not_configured' } };
  }
  if (rateLimited(ip)) {
    return { status: 429, body: { error: 'too_many_calls' } };
  }
  // The speech-to-text provider + model picked in the page's settings.
  const stt = resolveStt(sttProvider, sttModel);
  if (!stt) return { status: 503, body: { error: 'no_speech_to_text' } };
  if (stt.provider === 'deepgram') return createDeepgramSession(lang, stt.model, keywords);
  if (stt.provider === 'openrouter') {
    // Nothing to mint: the browser sends each finished turn to /api/transcribe.
    return { status: 200, body: { provider: 'openrouter', value: '', expires_at: 0, model: stt.model } };
  }
  try {
    const secret = await client().realtime.clientSecrets.create({
      expires_after: { anchor: 'created_at', seconds: SESSION_SECRET_TTL_S },
      session: {
        type: 'transcription',
        audio: {
          input: {
            transcription: {
              model: stt.model,
              language: lang,
              keywords,
            },
            // server_vad with a higher threshold ignores echo/background noise better than
            // semantic_vad, and waits a bit longer before deciding the caller finished.
            // The browser lengthens the silence while the caller dictates a phone number.
            turn_detection: turnDetection(NORMAL_SILENCE_MS),
            noise_reduction: { type: 'near_field' },
          },
        },
      },
    });
    return { status: 200, body: { provider: 'openai', value: secret.value, expires_at: secret.expires_at } };
  } catch (err) {
    console.error('Failed to create client secret:', err);
    return { status: 500, body: { error: 'failed_to_create_session' } };
  }
}

const transcribeHits = new Map<string, number[]>();
function transcribeRateLimited(ip: string): boolean {
  const now = Date.now();
  const hits = (transcribeHits.get(ip) ?? []).filter((t) => now - t < TRANSCRIBE_LIMIT.windowMs);
  if (hits.length >= TRANSCRIBE_LIMIT.max) return true;
  hits.push(now);
  transcribeHits.set(ip, hits);
  return false;
}

// One caller turn with OpenRouter speech-to-text: the browser sends the clip (WAV, base64)
// once the caller stops talking, and gets the text back.
export async function transcribe(
  payload: any,
  passcode: string | undefined,
  ip: string,
  signal?: AbortSignal,
): Promise<Result<{ error: string } | { text: string }>> {
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) return { status: 401, body: { error: 'wrong_passcode' } };
  const model = payload?.model;
  if (!isOpenRouterSttModel(model)) return { status: 400, body: { error: 'invalid_model' } };
  const audio = payload?.audio;
  if (typeof audio !== 'string' || !audio || audio.length > TRANSCRIBE_LIMIT.maxBase64Chars) {
    return { status: 400, body: { error: 'invalid_audio' } };
  }
  if (transcribeRateLimited(ip)) return { status: 429, body: { error: 'too_many_requests' } };

  let restaurant: Restaurant;
  try {
    restaurant = await resolveRestaurant(payload?.restaurant);
  } catch (err) {
    return lookupFailure(err, 'transcription');
  }
  const lang = restaurant.language;
  try {
    const result = await clientFor('openrouter').audio.transcriptions.create(
      {
        model,
        file: await toFile(Buffer.from(audio, 'base64'), 'turn.wav', { type: 'audio/wav' }),
        language: lang,
        // Only OpenAI's models use a vocabulary prompt (it fixed e.g. "Mahdi" -> "Maadi").
        ...(model.startsWith('openai/') && {
          prompt: keywordsFor(restaurant).join(', '),
        }),
      },
      { signal },
    );
    return { status: 200, body: { text: result.text ?? '' } };
  } catch (err) {
    if (!signal?.aborted) console.error('OpenRouter transcription failed:', err);
    return { status: 502, body: { error: 'transcription_failed' } };
  }
}

export async function getMenu(restaurantId?: unknown): Promise<Result<Record<string, unknown>>> {
  let r: Restaurant;
  try {
    r = await resolveRestaurant(restaurantId);
  } catch (err) {
    return lookupFailure(err, 'the menu');
  }
  return { status: 200, body: {
    restaurant: { id: r.id, name: r.name, language: r.language },
    kind: r.catalogKind ?? 'menu',
    menu: r.menu,
    deliveryFee: r.deliveryFee,
    minOrder: r.minOrder,
    openingHours: r.openingHours,
    deliveryAreas: r.deliveryAreas,
    eta: r.eta,
  } };
}

type OrderLine = { itemId: string; size?: string | null; qty: number; notes?: string | null };
type PricedOrderLine = OrderLine & { name: string; unitPrice: number; lineTotal: number };
type Order = {
  id: string;
  restaurantId: string;
  name: string;
  phone: string;
  address: string | null;
  orderType: OrderType;
  paymentMethod: PaymentMethod;
  lines: PricedOrderLine[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  createdAt: string;
};

// Order history contains customer names/phones/addresses, so it's gated behind the same
// demo passcode as starting a call (when one is configured).
export async function getOrders(
  passcode: string | undefined,
  restaurantId?: unknown,
): Promise<Result<{ error: string } | { orders: Order[] }>> {
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) {
    return { status: 401, body: { error: 'wrong_passcode' } };
  }
  let id: string;
  try {
    id = (await resolveRestaurant(restaurantId)).id;
  } catch (err) {
    return lookupFailure(err, 'orders');
  }
  try {
    return { status: 200, body: { orders: (await listOrders(id)) as Order[] } };
  } catch (err) {
    console.error('Failed to load orders:', err);
    return { status: 500, body: { error: 'db_error' } };
  }
}

// The caller types their mobile number before the call starts. This looks it up (name +
// last delivery address) and adds it as a new customer if it isn't known yet. Gated like the
// order history, since it returns a stored address.
export async function getCustomer(
  phone: string | undefined,
  passcode: string | undefined,
  restaurantId?: unknown,
): Promise<Result<{ error: string } | ({ phone: string } & KnownCustomer)>> {
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) {
    return { status: 401, body: { error: 'wrong_passcode' } };
  }
  const normalized = normalizePhone(phone ?? '');
  if (!isValidEgyptianMobile(normalized)) {
    return { status: 400, body: { error: 'invalid Egyptian mobile number' } };
  }
  let id: string;
  try {
    id = (await resolveRestaurant(restaurantId)).id;
  } catch (err) {
    return lookupFailure(err, 'a customer lookup');
  }
  try {
    const customer = await identifyCustomer(id, normalized);
    return { status: 200, body: { phone: normalized, ...customer } };
  } catch (err) {
    console.error('Failed to look up customer:', err);
    return { status: 500, body: { error: 'db_error' } };
  }
}

export async function createOrder(payload: any, callIdHeader?: string): Promise<Result<Record<string, unknown>>> {
  const { name, phone, address, lines, orderType = 'delivery', paymentMethod = 'cash' } = payload ?? {};
  let restaurant: Restaurant;
  try {
    restaurant = await resolveRestaurant(payload?.restaurant);
  } catch (err) {
    return lookupFailure(err, 'an order');
  }
  if (!name || !phone || !Array.isArray(lines) || lines.length === 0) {
    return { status: 400, body: { error: 'name, phone and at least one line are required' } };
  }
  if (orderType !== 'delivery' && orderType !== 'pickup') {
    return { status: 400, body: { error: 'orderType must be delivery or pickup' } };
  }
  if (!Object.hasOwn(PAYMENT_METHODS, paymentMethod)) {
    return { status: 400, body: { error: 'invalid paymentMethod' } };
  }
  if (orderType === 'delivery' && restaurant.offersDelivery === false) {
    return { status: 400, body: { error: 'this business does not deliver; use pickup' } };
  }
  if (orderType === 'delivery' && !address) {
    return { status: 400, body: { error: 'address is required for delivery' } };
  }
  if (!isValidEgyptianMobile(phone)) {
    return { status: 400, body: { error: 'invalid Egyptian mobile number' } };
  }

  // Recompute the total on the server; never trust client prices.
  let subtotal = 0;
  const pricedLines: PricedOrderLine[] = [];
  for (const line of lines as OrderLine[]) {
    const item = findItemIn(restaurant, line.itemId);
    const price = item && priceOf(item, line.size);
    if (!item || price === undefined || !(line.qty > 0)) {
      return { status: 400, body: { error: `invalid line: ${JSON.stringify(line)}` } };
    }
    subtotal += price * line.qty;
    pricedLines.push({ ...line, name: item.name, unitPrice: price, lineTotal: price * line.qty });
  }
  if (subtotal < restaurant.minOrder) {
    return { status: 400, body: { error: `minimum order is ${restaurant.minOrder} EGP` } };
  }
  const deliveryFee = orderType === 'delivery' ? restaurant.deliveryFee : 0;

  const draft = {
    restaurantId: restaurant.id,
    name,
    phone: normalizePhone(phone),
    address: orderType === 'delivery' ? address : null,
    orderType,
    paymentMethod,
    lines: pricedLines,
    subtotal,
    deliveryFee,
    total: subtotal + deliveryFee,
  };
  let order: Order;
  try {
    order = (await saveOrder(draft, cleanCallId(callIdHeader))) as Order;
  } catch (err) {
    console.error('Failed to save order:', err);
    return { status: 500, body: { error: 'db_error' } };
  }
  logEvent('order_placed', { callId: cleanCallId(callIdHeader), order });
  return {
    status: 200,
    body: { orderId: order.id, total: order.total, orderType, etaMinutes: restaurant.eta[orderType as OrderType] },
  };
}

// The browser reports the end of a call (hang-up button, idle timeout, tab closed) with
// the full transcript, so each call has one summary entry in the logs.
const MAX_TRANSCRIPT_ITEMS = 400;
export async function logCallEnd(payload: any, passcode: string | undefined, callIdHeader?: string): Promise<Result<{ ok: boolean } | { error: string }>> {
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) {
    return { status: 401, body: { error: 'wrong_passcode' } };
  }
  const { reason, durationSec, orderId, items } = payload ?? {};
  let restaurantId: string;
  try {
    restaurantId = (await resolveRestaurant(payload?.restaurant)).id;
  } catch (err) {
    return lookupFailure(err, 'call-end');
  }
  const call = {
    callId: cleanCallId(callIdHeader ?? payload?.callId),
    restaurantId,
    reason: typeof reason === 'string' ? reason.slice(0, 200) : null,
    durationSec: Number.isFinite(durationSec) ? durationSec : null,
    orderId: typeof orderId === 'string' ? orderId.slice(0, 20) : null,
    transcript: Array.isArray(items) ? describeItems(items.slice(0, MAX_TRANSCRIPT_ITEMS)) : [],
  };
  logEvent('call_end', call);
  try {
    await saveCall(call);
  } catch (err) {
    console.error('Failed to save call:', err);
  }
  return { status: 200, body: { ok: true } };
}

// Framework-agnostic request handlers, shared by the Express server (server/index.ts,
// used for local dev and on hosts that run a persistent Node process like Render) and
// the Vercel serverless functions (api/*.ts).
import OpenAI from 'openai';
import {
  PAYMENT_METHODS,
  isValidEgyptianMobile,
  normalizePhone,
  priceOf,
  type OrderType,
  type PaymentMethod,
} from './menu.js';
import { RESTAURANTS, findItemIn, getRestaurant, type Restaurant } from './restaurants.js';
import {
  DEMO_PASSCODE,
  SESSION_LIMIT,
  TRANSCRIBE_MODEL,
  assertApiKey,
  elevenLabsEnabled,
  voicesFor,
} from './env.js';
import { cleanCallId, describeItems, logEvent } from './call-log.js';
import { findCustomer, listOrders, saveCall, saveOrder, type KnownCustomer } from './db.js';

type Result<T> = { status: number; body: T };

let openai: OpenAI | null = null;
function client(): OpenAI {
  assertApiKey();
  if (!openai) openai = new OpenAI();
  return openai;
}

export type TtsConfig = { provider: 'openai' } | { provider: 'elevenlabs'; voices: { id: string; name: string }[] };

function ttsConfig(lang: 'ar' | 'en'): TtsConfig {
  return elevenLabsEnabled(lang) ? { provider: 'elevenlabs', voices: voicesFor(lang) } : { provider: 'openai' };
}

export function getConfig(): {
  passcodeRequired: boolean;
  tts: TtsConfig;
  restaurants: { id: string; language: 'ar' | 'en'; name: string; tts: TtsConfig }[];
} {
  return {
    passcodeRequired: Boolean(DEMO_PASSCODE),
    tts: ttsConfig('ar'), // the original restaurant's voices (kept for older clients)
    restaurants: Object.values(RESTAURANTS).map((r) => ({ id: r.id, language: r.language, name: r.name, tts: ttsConfig(r.language) })),
  };
}

// Simple in-memory rate limit: max N new calls per IP per window.
// Note: on serverless hosts (Vercel) this only limits hits within one warm instance,
// not globally across all instances — a best-effort guard, not a hard cap.
const sessionHits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const hits = (sessionHits.get(ip) ?? []).filter((t) => now - t < SESSION_LIMIT.windowMs);
  if (hits.length >= SESSION_LIMIT.max) return true;
  hits.push(now);
  sessionHits.set(ip, hits);
  return false;
}

// Words the transcription model should expect (Egyptian phrasing, menu items, areas).
// Passed as `keywords` rather than a long free-text prompt: a prompt full of menu words
// biases the model into writing those words even when the caller didn't say them.
const TRANSCRIBE_KEYWORDS = [
  'عايز', 'عايزة', 'كشري', 'فول', 'طعمية', 'شاورما فراخ', 'شاورما لحمة', 'فطير مشلتت', 'فطير حلو',
  'بيبسي', 'مية', 'ليمون نعناع', 'رز بلبن', 'صغير', 'وسط', 'كبير', 'سوبر', 'من غير بصل',
  'توصيل', 'تيك أواي', 'كاش', 'فيزا', 'مدينة نصر', 'المعادي', 'الدقي', 'رقم الموبايل',
  'صفر', 'واحد', 'اتنين', 'تلاتة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'تمانية', 'تسعة',
  // Callers group phone digits in pairs ("خمسة وتلاتين") and say the prefix "صفر مية وعشرة".
  'عشرة', 'حداشر', 'اتناشر', 'تلتاشر', 'أربعتاشر', 'خمستاشر', 'ستاشر', 'سبعتاشر', 'تمنتاشر', 'تسعتاشر',
  'عشرين', 'تلاتين', 'أربعين', 'خمسين', 'ستين', 'سبعين', 'تمانين', 'تسعين', 'مية', 'ميتين',
];

// The same idea for the English burger restaurant: menu words, areas, order words.
const TRANSCRIBE_KEYWORDS_EN = [
  'smash burger', 'cheese smash', 'BBQ beef bacon', 'crispy chicken', 'veggie burger', 'single', 'double',
  'fries', 'cheese fries', 'onion rings', 'nuggets', 'milkshake', 'vanilla', 'chocolate', 'strawberry',
  'soft drink', 'brownie', 'delivery', 'pickup', 'cash', 'card', 'mobile number',
  'Nasr City', 'Heliopolis', 'Maadi', 'Dokki', 'Mohandessin', 'Zamalek', 'Downtown', 'New Cairo',
];

// Default pause before the caller's turn counts as finished (the browser lengthens it
// while the caller dictates a phone number).
const NORMAL_SILENCE_MS = 700;

// Mint a short-lived client secret for a Realtime *transcription* session: it only turns
// the caller's speech into text (with voice activity detection). Replies come from the
// text model via /api/chat, and ElevenLabs speaks them.
export async function createSession(
  passcode: string | undefined,
  ip: string,
  restaurantId?: unknown,
): Promise<Result<{ error: string } | { value: string; expires_at: number }>> {
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) {
    return { status: 401, body: { error: 'wrong_passcode' } };
  }
  const lang = getRestaurant(restaurantId).language;
  if (!elevenLabsEnabled(lang)) {
    return { status: 503, body: { error: 'tts_not_configured' } };
  }
  if (rateLimited(ip)) {
    return { status: 429, body: { error: 'too_many_calls' } };
  }
  try {
    const secret = await client().realtime.clientSecrets.create({
      expires_after: { anchor: 'created_at', seconds: 600 },
      session: {
        type: 'transcription',
        audio: {
          input: {
            transcription: {
              model: TRANSCRIBE_MODEL,
              language: lang,
              keywords: lang === 'en' ? TRANSCRIBE_KEYWORDS_EN : TRANSCRIBE_KEYWORDS,
            },
            // server_vad with a higher threshold ignores echo/background noise better than
            // semantic_vad, and waits a bit longer before deciding the caller finished.
            turn_detection: {
              type: 'server_vad',
              threshold: 0.6,
              prefix_padding_ms: 300,
              silence_duration_ms: NORMAL_SILENCE_MS,
            },
            noise_reduction: { type: 'near_field' },
          },
        },
      },
    });
    return { status: 200, body: { value: secret.value, expires_at: secret.expires_at } };
  } catch (err) {
    console.error('Failed to create client secret:', err);
    return { status: 500, body: { error: 'failed_to_create_session' } };
  }
}

export function getMenu(restaurantId?: unknown) {
  const r = getRestaurant(restaurantId);
  return {
    restaurant: { id: r.id, name: r.name, language: r.language },
    menu: r.menu,
    deliveryFee: r.deliveryFee,
    minOrder: r.minOrder,
    openingHours: r.openingHours,
    deliveryAreas: r.deliveryAreas,
    eta: r.eta,
  };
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
  try {
    return { status: 200, body: { orders: (await listOrders(getRestaurant(restaurantId).id)) as Order[] } };
  } catch (err) {
    console.error('Failed to load orders:', err);
    return { status: 500, body: { error: 'db_error' } };
  }
}

// Returning caller lookup by mobile number (name + last delivery address). Gated like the
// order history, since it returns a stored address.
export async function getCustomer(
  phone: string | undefined,
  passcode: string | undefined,
  restaurantId?: unknown,
): Promise<Result<{ error: string } | { found: false } | ({ found: true } & KnownCustomer)>> {
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) {
    return { status: 401, body: { error: 'wrong_passcode' } };
  }
  const normalized = normalizePhone(phone ?? '');
  if (!isValidEgyptianMobile(normalized)) {
    return { status: 400, body: { error: 'invalid Egyptian mobile number' } };
  }
  try {
    const customer = await findCustomer(getRestaurant(restaurantId).id, normalized);
    return { status: 200, body: customer ? { found: true, ...customer } : { found: false } };
  } catch (err) {
    console.error('Failed to look up customer:', err);
    return { status: 500, body: { error: 'db_error' } };
  }
}

export async function createOrder(payload: any, callIdHeader?: string): Promise<Result<Record<string, unknown>>> {
  const { name, phone, address, lines, orderType = 'delivery', paymentMethod = 'cash' } = payload ?? {};
  const restaurant: Restaurant = getRestaurant(payload?.restaurant);
  if (!name || !phone || !Array.isArray(lines) || lines.length === 0) {
    return { status: 400, body: { error: 'name, phone and at least one line are required' } };
  }
  if (orderType !== 'delivery' && orderType !== 'pickup') {
    return { status: 400, body: { error: 'orderType must be delivery or pickup' } };
  }
  if (!Object.hasOwn(PAYMENT_METHODS, paymentMethod)) {
    return { status: 400, body: { error: 'invalid paymentMethod' } };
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
  const call = {
    callId: cleanCallId(callIdHeader ?? payload?.callId),
    restaurantId: getRestaurant(payload?.restaurant).id,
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

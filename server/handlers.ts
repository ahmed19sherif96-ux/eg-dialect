// Framework-agnostic request handlers, shared by the Express server (server/index.ts,
// used for local dev and on hosts that run a persistent Node process like Render) and
// the Vercel serverless functions (api/*.ts).
import OpenAI from 'openai';
import {
  DELIVERY_FEE,
  ETA_MINUTES,
  MENU,
  MIN_ORDER,
  PAYMENT_METHODS,
  findItem,
  isValidEgyptianMobile,
  normalizePhone,
  priceOf,
  type OrderType,
  type PaymentMethod,
} from './menu.js';
import { DEMO_PASSCODE, ELEVENLABS_VOICES, MODEL, SESSION_LIMIT, assertApiKey, elevenLabsEnabled } from './env.js';

type Result<T> = { status: number; body: T };

let openai: OpenAI | null = null;
function client(): OpenAI {
  assertApiKey();
  if (!openai) openai = new OpenAI();
  return openai;
}

export type TtsConfig = { provider: 'openai' } | { provider: 'elevenlabs'; voices: { id: string; name: string }[] };

export function getConfig(): { passcodeRequired: boolean; tts: TtsConfig } {
  const tts: TtsConfig = elevenLabsEnabled()
    ? { provider: 'elevenlabs', voices: ELEVENLABS_VOICES }
    : { provider: 'openai' };
  return { passcodeRequired: Boolean(DEMO_PASSCODE), tts };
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

// Mint a short-lived client secret so the browser never sees the real API key.
export async function createSession(
  passcode: string | undefined,
  ip: string,
): Promise<Result<{ error: string } | { value: string; model: string; expires_at: number }>> {
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) {
    return { status: 401, body: { error: 'wrong_passcode' } };
  }
  if (rateLimited(ip)) {
    return { status: 429, body: { error: 'too_many_calls' } };
  }
  try {
    const secret = await client().realtime.clientSecrets.create({
      expires_after: { anchor: 'created_at', seconds: 600 },
      session: { type: 'realtime', model: MODEL },
    });
    return { status: 200, body: { value: secret.value, model: MODEL, expires_at: secret.expires_at } };
  } catch (err) {
    console.error('Failed to create client secret:', err);
    return { status: 500, body: { error: 'failed_to_create_session' } };
  }
}

export function getMenu() {
  return { menu: MENU, deliveryFee: DELIVERY_FEE };
}

type OrderLine = { itemId: string; size?: string | null; qty: number; notes?: string | null };
type PricedOrderLine = OrderLine & { name: string; unitPrice: number; lineTotal: number };
type Order = {
  id: string;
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

const orders: Order[] = [];

// Order history contains customer names/phones/addresses, so it's gated behind the same
// demo passcode as starting a call (when one is configured).
export function getOrders(passcode: string | undefined): Result<{ error: string } | { orders: Order[] }> {
  if (DEMO_PASSCODE && passcode !== DEMO_PASSCODE) {
    return { status: 401, body: { error: 'wrong_passcode' } };
  }
  return { status: 200, body: { orders: [...orders].reverse() } };
}

export function createOrder(payload: any): Result<Record<string, unknown>> {
  const { name, phone, address, lines, orderType = 'delivery', paymentMethod = 'cash' } = payload ?? {};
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
    const item = findItem(line.itemId);
    const price = item && priceOf(item, line.size);
    if (!item || price === undefined || !(line.qty > 0)) {
      return { status: 400, body: { error: `invalid line: ${JSON.stringify(line)}` } };
    }
    subtotal += price * line.qty;
    pricedLines.push({ ...line, name: item.name, unitPrice: price, lineTotal: price * line.qty });
  }
  if (subtotal < MIN_ORDER) {
    return { status: 400, body: { error: `minimum order is ${MIN_ORDER} EGP` } };
  }
  const deliveryFee = orderType === 'delivery' ? DELIVERY_FEE : 0;

  const order: Order = {
    id: String(1000 + orders.length + 1),
    name,
    phone: normalizePhone(phone),
    address: orderType === 'delivery' ? address : null,
    orderType,
    paymentMethod,
    lines: pricedLines,
    subtotal,
    deliveryFee,
    total: subtotal + deliveryFee,
    createdAt: new Date().toISOString(),
  };
  orders.push(order);
  console.log('New order:', JSON.stringify(order, null, 2));
  return {
    status: 200,
    body: { orderId: order.id, total: order.total, orderType, etaMinutes: ETA_MINUTES[orderType as OrderType] },
  };
}

import 'dotenv/config';
import express from 'express';
import OpenAI from 'openai';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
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

const PORT = Number(process.env.PORT ?? 3001);
const MODEL = process.env.REALTIME_MODEL ?? 'gpt-realtime-2.1-mini';
// When set, callers must enter this code before a call can start (protects your OpenAI credit).
const DEMO_PASSCODE = process.env.DEMO_PASSCODE ?? '';
const SESSION_LIMIT = { max: 5, windowMs: 10 * 60 * 1000 }; // per IP

if (!process.env.OPENAI_API_KEY || process.env.OPENAI_API_KEY === 'YOUR_API_KEY') {
  console.error('Missing OPENAI_API_KEY. Copy .env.example to .env and set your key.');
  process.exit(1);
}

const openai = new OpenAI();
const app = express();
app.set('trust proxy', 1); // behind Render's proxy, so req.ip is the real caller
app.use(express.json({ limit: '50kb' }));

// Simple in-memory rate limit: max N new calls per IP per window.
const sessionHits = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const hits = (sessionHits.get(ip) ?? []).filter((t) => now - t < SESSION_LIMIT.windowMs);
  if (hits.length >= SESSION_LIMIT.max) return true;
  hits.push(now);
  sessionHits.set(ip, hits);
  return false;
}

app.get('/api/config', (_req, res) => res.json({ passcodeRequired: Boolean(DEMO_PASSCODE) }));

// Mint a short-lived client secret so the browser never sees the real API key.
app.post('/session', async (req, res) => {
  if (DEMO_PASSCODE && req.get('x-demo-passcode') !== DEMO_PASSCODE) {
    return res.status(401).json({ error: 'wrong_passcode' });
  }
  if (rateLimited(req.ip ?? 'unknown')) {
    return res.status(429).json({ error: 'too_many_calls' });
  }
  try {
    const secret = await openai.realtime.clientSecrets.create({
      expires_after: { anchor: 'created_at', seconds: 600 },
      session: { type: 'realtime', model: MODEL },
    });
    res.json({ value: secret.value, model: MODEL, expires_at: secret.expires_at });
  } catch (err) {
    console.error('Failed to create client secret:', err);
    res.status(500).json({ error: 'failed_to_create_session' });
  }
});

app.get('/api/menu', (_req, res) => {
  res.json({ menu: MENU, deliveryFee: DELIVERY_FEE });
});

type OrderLine = { itemId: string; size?: string | null; qty: number; notes?: string | null };
type Order = {
  id: string;
  name: string;
  phone: string;
  address: string | null;
  orderType: OrderType;
  paymentMethod: PaymentMethod;
  lines: OrderLine[];
  total: number;
  createdAt: string;
};

const orders: Order[] = [];

app.post('/api/orders', (req, res) => {
  const { name, phone, address, lines, orderType = 'delivery', paymentMethod = 'cash' } = req.body ?? {};
  if (!name || !phone || !Array.isArray(lines) || lines.length === 0) {
    return res.status(400).json({ error: 'name, phone and at least one line are required' });
  }
  if (orderType !== 'delivery' && orderType !== 'pickup') {
    return res.status(400).json({ error: 'orderType must be delivery or pickup' });
  }
  if (!Object.hasOwn(PAYMENT_METHODS, paymentMethod)) {
    return res.status(400).json({ error: 'invalid paymentMethod' });
  }
  if (orderType === 'delivery' && !address) {
    return res.status(400).json({ error: 'address is required for delivery' });
  }
  if (!isValidEgyptianMobile(phone)) {
    return res.status(400).json({ error: 'invalid Egyptian mobile number' });
  }

  // Recompute the total on the server; never trust client prices.
  let subtotal = 0;
  for (const line of lines as OrderLine[]) {
    const item = findItem(line.itemId);
    const price = item && priceOf(item, line.size);
    if (!item || price === undefined || !(line.qty > 0)) {
      return res.status(400).json({ error: `invalid line: ${JSON.stringify(line)}` });
    }
    subtotal += price * line.qty;
  }
  if (subtotal < MIN_ORDER) {
    return res.status(400).json({ error: `minimum order is ${MIN_ORDER} EGP` });
  }
  const deliveryFee = orderType === 'delivery' ? DELIVERY_FEE : 0;

  const order: Order = {
    id: String(1000 + orders.length + 1),
    name,
    phone: normalizePhone(phone),
    address: orderType === 'delivery' ? address : null,
    orderType,
    paymentMethod,
    lines,
    total: subtotal + deliveryFee,
    createdAt: new Date().toISOString(),
  };
  orders.push(order);
  console.log('New order:', JSON.stringify(order, null, 2));
  res.json({ orderId: order.id, total: order.total, orderType, etaMinutes: ETA_MINUTES[orderType as OrderType] });
});

// Order list is only exposed in local dev (it contains customer names/phones).
if (process.env.NODE_ENV !== 'production') {
  app.get('/api/orders', (_req, res) => res.json({ orders }));
}

// In production, serve the built web page from the same server (one service, one URL).
const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
if (process.env.NODE_ENV === 'production' && existsSync(distDir)) {
  app.use(express.static(distDir));
}

app.listen(PORT, () => {
  console.log(`Server on http://localhost:${PORT} (model: ${MODEL})`);
});

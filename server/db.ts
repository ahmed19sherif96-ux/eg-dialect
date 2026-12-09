// Neon Postgres storage (Vercel Marketplace -> Storage -> Neon sets DATABASE_URL).
// Without DATABASE_URL everything falls back to in-memory (fine for local dev, but data
// is lost on restart and on serverless cold starts).
import { neon } from '@neondatabase/serverless';
import { RESTAURANTS } from './restaurants.js';

const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL ?? '';
export const dbEnabled = Boolean(url);

const sql = dbEnabled ? neon(url) : null;

let schemaReady: Promise<void> | null = null;
function ensureSchema(): Promise<void> {
  schemaReady ??= (async () => {
    if (!sql) return;
    await sql`CREATE SEQUENCE IF NOT EXISTS order_id_seq START 1001`;
    await sql`CREATE TABLE IF NOT EXISTS orders (
      id            TEXT PRIMARY KEY,
      call_id       TEXT,
      name          TEXT NOT NULL,
      phone         TEXT NOT NULL,
      address       TEXT,
      order_type    TEXT NOT NULL,
      payment_method TEXT NOT NULL,
      lines         JSONB NOT NULL,
      subtotal      INTEGER NOT NULL,
      delivery_fee  INTEGER NOT NULL,
      total         INTEGER NOT NULL,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS orders_created_at_idx ON orders (created_at DESC)`;
    await sql`CREATE INDEX IF NOT EXISTS orders_phone_idx ON orders (phone, created_at DESC)`;
    await sql`CREATE TABLE IF NOT EXISTS calls (
      call_id      TEXT PRIMARY KEY,
      reason       TEXT,
      duration_sec NUMERIC,
      order_id     TEXT,
      transcript   JSONB NOT NULL,
      ended_at     TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    // Multiple restaurants: every order and call belongs to one. Rows saved before this
    // column existed belong to the original restaurant (Abu Tarek) via the default.
    await sql`CREATE TABLE IF NOT EXISTS restaurants (
      id       TEXT PRIMARY KEY,
      name     TEXT NOT NULL,
      language TEXT NOT NULL
    )`;
    for (const r of Object.values(RESTAURANTS)) {
      await sql`INSERT INTO restaurants (id, name, language) VALUES (${r.id}, ${r.name}, ${r.language})
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, language = EXCLUDED.language`;
    }
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS restaurant_id TEXT NOT NULL
      DEFAULT 'abu-tarek' REFERENCES restaurants(id)`;
    await sql`ALTER TABLE calls ADD COLUMN IF NOT EXISTS restaurant_id TEXT NOT NULL
      DEFAULT 'abu-tarek' REFERENCES restaurants(id)`;
    await sql`CREATE INDEX IF NOT EXISTS orders_restaurant_created_idx ON orders (restaurant_id, created_at DESC)`;
    await sql`CREATE INDEX IF NOT EXISTS orders_restaurant_phone_idx ON orders (restaurant_id, phone, created_at DESC)`;
  })().catch((err) => {
    schemaReady = null; // retry on the next request
    throw err;
  });
  return schemaReady;
}

export type StoredOrder = {
  id: string;
  restaurantId: string;
  name: string;
  phone: string;
  address: string | null;
  orderType: 'delivery' | 'pickup';
  paymentMethod: string;
  lines: unknown[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  createdAt: string;
};

const memOrders: StoredOrder[] = [];

export async function saveOrder(order: Omit<StoredOrder, 'id' | 'createdAt'>, callId: string): Promise<StoredOrder> {
  if (!sql) {
    const o: StoredOrder = { ...order, id: String(1000 + memOrders.length + 1), createdAt: new Date().toISOString() };
    memOrders.push(o);
    return o;
  }
  await ensureSchema();
  const rows = await sql`
    INSERT INTO orders (id, restaurant_id, call_id, name, phone, address, order_type, payment_method, lines, subtotal, delivery_fee, total)
    VALUES (nextval('order_id_seq')::text, ${order.restaurantId}, ${callId}, ${order.name}, ${order.phone}, ${order.address}, ${order.orderType},
            ${order.paymentMethod}, ${JSON.stringify(order.lines)}::jsonb, ${order.subtotal}, ${order.deliveryFee}, ${order.total})
    RETURNING id, created_at`;
  return { ...order, id: rows[0].id, createdAt: new Date(rows[0].created_at).toISOString() };
}

export async function listOrders(restaurantId: string, limit = 200): Promise<StoredOrder[]> {
  if (!sql) return memOrders.filter((o) => o.restaurantId === restaurantId).reverse();
  await ensureSchema();
  const rows = await sql`SELECT * FROM orders WHERE restaurant_id = ${restaurantId} ORDER BY created_at DESC LIMIT ${limit}`;
  return rows.map((r) => ({
    id: r.id,
    restaurantId: r.restaurant_id,
    name: r.name,
    phone: r.phone,
    address: r.address,
    orderType: r.order_type,
    paymentMethod: r.payment_method,
    lines: r.lines,
    subtotal: r.subtotal,
    deliveryFee: r.delivery_fee,
    total: r.total,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

/** A returning caller: the name and latest delivery address from their previous orders. */
export type KnownCustomer = { name: string; lastAddress: string | null; orderCount: number };

export async function findCustomer(restaurantId: string, phone: string): Promise<KnownCustomer | null> {
  if (!sql) {
    const mine = memOrders.filter((o) => o.restaurantId === restaurantId && o.phone === phone);
    if (mine.length === 0) return null;
    const lastDelivery = [...mine].reverse().find((o) => o.address);
    return { name: mine[mine.length - 1].name, lastAddress: lastDelivery?.address ?? null, orderCount: mine.length };
  }
  await ensureSchema();
  const rows = await sql`
    SELECT
      (SELECT name FROM orders WHERE restaurant_id = ${restaurantId} AND phone = ${phone}
         ORDER BY created_at DESC LIMIT 1) AS name,
      (SELECT address FROM orders WHERE restaurant_id = ${restaurantId} AND phone = ${phone} AND address IS NOT NULL
         ORDER BY created_at DESC LIMIT 1) AS last_address,
      (SELECT count(*)::int FROM orders WHERE restaurant_id = ${restaurantId} AND phone = ${phone}) AS order_count`;
  const r = rows[0];
  if (!r || !r.order_count) return null;
  return { name: r.name, lastAddress: r.last_address ?? null, orderCount: r.order_count };
}

export async function saveCall(call: {
  callId: string;
  restaurantId: string;
  reason: string | null;
  durationSec: number | null;
  orderId: string | null;
  transcript: unknown[];
}): Promise<void> {
  if (!sql) return;
  await ensureSchema();
  await sql`
    INSERT INTO calls (call_id, restaurant_id, reason, duration_sec, order_id, transcript)
    VALUES (${call.callId}, ${call.restaurantId}, ${call.reason}, ${call.durationSec}, ${call.orderId}, ${JSON.stringify(call.transcript)}::jsonb)
    ON CONFLICT (call_id) DO UPDATE SET restaurant_id = EXCLUDED.restaurant_id, reason = EXCLUDED.reason, duration_sec = EXCLUDED.duration_sec,
      order_id = EXCLUDED.order_id, transcript = EXCLUDED.transcript, ended_at = now()`;
}

// Neon Postgres storage (Vercel Marketplace -> Storage -> Neon sets DATABASE_URL).
// Without DATABASE_URL everything falls back to in-memory (fine for local dev, but data
// is lost on restart and on serverless cold starts).
import { neon } from '@neondatabase/serverless';
import { RESTAURANTS } from './restaurants.js';

const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL ?? '';
export const dbEnabled = Boolean(url);

export const sql = dbEnabled ? neon(url) : null;

let schemaReady: Promise<void> | null = null;
export function ensureSchema(): Promise<void> {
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
    // Every caller who started a call, by the mobile number typed in before the call. The
    // name is filled in when they place their first order.
    await sql`CREATE TABLE IF NOT EXISTS customers (
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
      phone         TEXT NOT NULL,
      name          TEXT,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (restaurant_id, phone)
    )`;
    // Businesses made with "Add your business" (server/businesses.ts). Each one also has a
    // row in restaurants, so its orders, calls and customers keep their foreign keys.
    await sql`CREATE TABLE IF NOT EXISTS businesses (
      id              TEXT PRIMARY KEY REFERENCES restaurants(id),
      name            TEXT NOT NULL,
      business_type   TEXT NOT NULL,
      language        TEXT NOT NULL,
      agent_name      TEXT NOT NULL,
      greeting        TEXT NOT NULL,
      greeting_by_name TEXT NOT NULL,
      description     TEXT NOT NULL DEFAULT '',
      documents       JSONB NOT NULL DEFAULT '[]',
      sample_calls    JSONB NOT NULL DEFAULT '[]',
      prompt_template TEXT NOT NULL,
      variables       JSONB NOT NULL DEFAULT '[]',
      catalog         JSONB,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    // What callers asked for (take_request tool): bookings, callbacks, inquiries.
    await sql`CREATE TABLE IF NOT EXISTS requests (
      id             BIGSERIAL PRIMARY KEY,
      restaurant_id  TEXT NOT NULL REFERENCES restaurants(id),
      call_id        TEXT,
      phone          TEXT NOT NULL,
      name           TEXT,
      need           TEXT NOT NULL,
      details        TEXT,
      preferred_time TEXT,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS requests_restaurant_created_idx ON requests (restaurant_id, created_at DESC)`;
    // A booked service, with its price copied from the owner's price list (never from the agent).
    await sql`ALTER TABLE requests ADD COLUMN IF NOT EXISTS service TEXT`;
    await sql`ALTER TABLE requests ADD COLUMN IF NOT EXISTS price NUMERIC`;
    await sql`ALTER TABLE requests ADD COLUMN IF NOT EXISTS price_max NUMERIC`;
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
    await saveCustomerName(order.restaurantId, order.phone, order.name);
    return o;
  }
  await ensureSchema();
  const rows = await sql`
    INSERT INTO orders (id, restaurant_id, call_id, name, phone, address, order_type, payment_method, lines, subtotal, delivery_fee, total)
    VALUES (nextval('order_id_seq')::text, ${order.restaurantId}, ${callId}, ${order.name}, ${order.phone}, ${order.address}, ${order.orderType},
            ${order.paymentMethod}, ${JSON.stringify(order.lines)}::jsonb, ${order.subtotal}, ${order.deliveryFee}, ${order.total})
    RETURNING id, created_at`;
  try {
    await saveCustomerName(order.restaurantId, order.phone, order.name);
  } catch (err) {
    console.error('Failed to save customer name:', err); // the order itself is saved
  }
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

/** The caller behind a mobile number: their name and latest delivery address, if known. */
export type KnownCustomer = { isNew: boolean; name: string | null; lastAddress: string | null; orderCount: number };

const memCustomers = new Map<string, { name: string | null }>();
const memKey = (restaurantId: string, phone: string) => `${restaurantId}:${phone}`;

/**
 * Looks up the caller by mobile number at the start of a call, and adds the number as a new
 * customer if it isn't known yet. Callers who ordered before the customers table existed
 * are found through their orders.
 */
export async function identifyCustomer(restaurantId: string, phone: string): Promise<KnownCustomer> {
  if (!sql) {
    const mine = memOrders.filter((o) => o.restaurantId === restaurantId && o.phone === phone);
    const key = memKey(restaurantId, phone);
    const stored = memCustomers.get(key);
    const name = stored?.name ?? mine.at(-1)?.name ?? null;
    if (!stored) memCustomers.set(key, { name });
    const lastDelivery = [...mine].reverse().find((o) => o.address);
    return {
      isNew: !stored && mine.length === 0,
      name,
      lastAddress: lastDelivery?.address ?? null,
      orderCount: mine.length,
    };
  }
  await ensureSchema();
  const rows = await sql`
    SELECT
      (SELECT name FROM customers WHERE restaurant_id = ${restaurantId} AND phone = ${phone}) AS customer_name,
      EXISTS (SELECT 1 FROM customers WHERE restaurant_id = ${restaurantId} AND phone = ${phone}) AS in_customers,
      (SELECT name FROM orders WHERE restaurant_id = ${restaurantId} AND phone = ${phone}
         ORDER BY created_at DESC LIMIT 1) AS order_name,
      (SELECT address FROM orders WHERE restaurant_id = ${restaurantId} AND phone = ${phone} AND address IS NOT NULL
         ORDER BY created_at DESC LIMIT 1) AS last_address,
      (SELECT count(*)::int FROM orders WHERE restaurant_id = ${restaurantId} AND phone = ${phone}) AS order_count`;
  const r = rows[0];
  const name: string | null = r.customer_name ?? r.order_name ?? null;
  if (!r.in_customers) {
    await sql`INSERT INTO customers (restaurant_id, phone, name) VALUES (${restaurantId}, ${phone}, ${name})
      ON CONFLICT (restaurant_id, phone) DO NOTHING`;
  }
  return {
    isNew: !r.in_customers && !r.order_count,
    name,
    lastAddress: r.last_address ?? null,
    orderCount: r.order_count ?? 0,
  };
}

/** Keeps the customer's name up to date with the one given in their latest order. */
async function saveCustomerName(restaurantId: string, phone: string, name: string): Promise<void> {
  if (!sql) {
    memCustomers.set(memKey(restaurantId, phone), { name });
    return;
  }
  await sql`INSERT INTO customers (restaurant_id, phone, name) VALUES (${restaurantId}, ${phone}, ${name})
    ON CONFLICT (restaurant_id, phone) DO UPDATE SET name = EXCLUDED.name`;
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

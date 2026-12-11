// Businesses made with "Add your business": stored in Postgres (or in memory without
// DATABASE_URL), cached here, and registered in the shared restaurant registry
// (server/restaurants.ts) so the rest of the server treats them like the built-in ones.
import { randomUUID } from 'node:crypto';
import type { MenuItem } from './menu.js';
import { ensureSchema, sql } from './db.js';
import {
  RESTAURANTS,
  getRestaurant,
  isKnownRestaurant,
  registerCustom,
  unregisterCustom,
  CATALOG_KINDS,
  type Catalog,
  type CatalogKind,
  type Language,
  type PublicBusiness,
  type Restaurant,
} from './restaurants.js';
import { VARIABLE_KEY_RE, RESERVED_KEYS, unknownKeys, type PromptVariable } from './business/prompt.js';

/** Text taken from an uploaded file or typed in. */
export type BusinessDoc = { name: string; kind: string; text: string };

export type Business = {
  id: string;
  name: string;
  businessType: string;
  language: Language;
  agentName: string;
  greeting: string;
  greetingByName: string;
  description: string;
  documents: BusinessDoc[];
  sampleCalls: BusinessDoc[];
  promptTemplate: string;
  variables: PromptVariable[];
  catalog: Catalog | null;
  createdAt: string;
  updatedAt: string;
};

export type BusinessInput = Omit<Business, 'id' | 'createdAt' | 'updatedAt'>;

export const LIMITS = {
  name: 100,
  businessType: 60,
  agentName: 40,
  greeting: 400,
  description: 20_000,
  docs: 30,
  docName: 200,
  docText: 100_000,
  allDocsText: 400_000,
  promptTemplate: 40_000,
  variables: 60,
  variableValue: 4_000,
  variableHint: 400,
  catalogItems: 300,
};

export const publicBusiness = (b: Business): PublicBusiness => ({
  id: b.id,
  name: b.name,
  businessType: b.businessType,
  language: b.language,
  greeting: b.greeting,
  greetingByName: b.greetingByName,
  catalog: b.catalog,
  updatedAt: b.updatedAt,
});

// ---- Validation ----

const str = (v: unknown, max: number, min = 0): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length >= min && s.length <= max ? s : null;
};
const num = (v: unknown, min: number, max: number): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;

function cleanDocs(v: unknown, field: string): BusinessDoc[] | string {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > LIMITS.docs) return `${field}: at most ${LIMITS.docs} entries`;
  const docs: BusinessDoc[] = [];
  for (const d of v) {
    const name = str(d?.name, LIMITS.docName, 1);
    const kind = str(d?.kind, 20, 1);
    const text = typeof d?.text === 'string' ? d.text.slice(0, LIMITS.docText) : null;
    if (!name || !kind || text === null) return `${field}: each entry needs a name, kind and text`;
    docs.push({ name, kind, text });
  }
  return docs;
}

const ITEM_ID_RE = /^[a-z0-9_]{1,40}$/;

export function cleanCatalog(v: unknown): Catalog | null | string {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'object') return 'catalog: invalid';
  const c = v as Record<string, any>;
  if (c.kind !== undefined && !CATALOG_KINDS.includes(c.kind)) return 'catalog: kind must be menu, products or services';
  const kind: CatalogKind = c.kind ?? 'menu';
  const services = kind === 'services';
  if (!Array.isArray(c.items) || c.items.length === 0) return 'price list: add at least one item, or turn the price list off';
  if (c.items.length > LIMITS.catalogItems) return `catalog: at most ${LIMITS.catalogItems} items`;
  const ids = new Set<string>();
  const items: MenuItem[] = [];
  for (const it of c.items) {
    const id = str(it?.id, 40, 1);
    const name = str(it?.name, 120, 1);
    const category = str(it?.category, 60) ?? '';
    if (!id || !ITEM_ID_RE.test(id)) return `catalog: item id "${it?.id}" must be lowercase letters, digits or _`;
    if (ids.has(id)) return `catalog: duplicate item id "${id}"`;
    if (!name) return `catalog: item "${id}" needs a name`;
    ids.add(id);
    const item: MenuItem = { id, name, category: category || '—' };
    if (it.sizes && typeof it.sizes === 'object' && Object.keys(it.sizes).length > 0) {
      const sizes: Record<string, number> = {};
      for (const [s, p] of Object.entries(it.sizes)) {
        const size = str(s, 40, 1);
        const price = num(p, 0, 1_000_000);
        if (!size || price === null) return `catalog: item "${id}" has an invalid size or price`;
        sizes[size] = price;
      }
      if (Object.keys(sizes).length > 12) return `catalog: item "${id}" has too many sizes`;
      item.sizes = sizes;
    } else {
      const price = num(it.price, 0, 1_000_000);
      if (price === null) return `catalog: item "${id}" needs a price`;
      item.price = price;
      // A service may have a fixed range ("from 300 to 800"); ordered items have one price.
      if (services && it.maxPrice !== undefined && it.maxPrice !== null && it.maxPrice !== '') {
        const max = num(it.maxPrice, 0, 1_000_000);
        if (max === null || max < price) return `catalog: item "${id}": the maximum price must be at least the price`;
        if (max > price) item.maxPrice = max;
      }
    }
    items.push(item);
  }
  const offersDelivery = !services && Boolean(c.offersDelivery);
  const areas = services ? [] : Array.isArray(c.deliveryAreas)
    ? c.deliveryAreas.map((a: unknown) => str(a, 80, 1)).filter((a: string | null): a is string => Boolean(a)).slice(0, 100)
    : [];
  return {
    kind,
    items,
    offersDelivery,
    deliveryFee: offersDelivery ? num(c.deliveryFee, 0, 100_000) ?? 0 : 0,
    minOrder: services ? 0 : num(c.minOrder, 0, 1_000_000) ?? 0,
    deliveryAreas: areas,
    eta: {
      delivery: Math.round(num(c.eta?.delivery, 0, 10_000) ?? 45),
      pickup: Math.round(num(c.eta?.pickup, 0, 10_000) ?? 20),
    },
    openingHours: str(c.openingHours, 300) ?? '',
  };
}

export function cleanVariables(v: unknown): PromptVariable[] | string {
  if (!Array.isArray(v) || v.length > LIMITS.variables) return `variables: at most ${LIMITS.variables}`;
  const keys = new Set<string>();
  const out: PromptVariable[] = [];
  for (const x of v) {
    const key = str(x?.key, 40, 1);
    if (!key || !VARIABLE_KEY_RE.test(key)) return `variable "${x?.key}": use lowercase letters, digits and _ (starting with a letter)`;
    if (RESERVED_KEYS.has(key)) return `variable "${key}" is built in; remove it from the list`;
    if (keys.has(key)) return `variable "${key}" is defined twice`;
    keys.add(key);
    const value = typeof x?.value === 'string' ? x.value.slice(0, LIMITS.variableValue) : '';
    const hint = typeof x?.hint === 'string' ? x.hint.slice(0, LIMITS.variableHint) : '';
    out.push({ key, value, hint });
  }
  return out;
}

/** Checks a business from the editor. Returns the cleaned business, or an error message. */
export function validateBusiness(p: any): BusinessInput | string {
  const name = str(p?.name, LIMITS.name, 1);
  if (!name) return 'name is required';
  const businessType = str(p?.businessType, LIMITS.businessType, 1);
  if (!businessType) return 'business type is required';
  const language = p?.language === 'en' ? 'en' : p?.language === 'ar' ? 'ar' : null;
  if (!language) return 'language must be ar or en';
  const agentName = str(p?.agentName, LIMITS.agentName, 1);
  if (!agentName) return 'agent name is required';
  const greeting = str(p?.greeting, LIMITS.greeting, 1);
  if (!greeting) return 'greeting is required';
  const greetingByName = str(p?.greetingByName, LIMITS.greeting) || greeting;
  const description = str(p?.description ?? '', LIMITS.description);
  if (description === null) return `description: at most ${LIMITS.description} characters`;
  const documents = cleanDocs(p?.documents, 'documents');
  if (typeof documents === 'string') return documents;
  const sampleCalls = cleanDocs(p?.sampleCalls, 'sample calls');
  if (typeof sampleCalls === 'string') return sampleCalls;
  const allText = [...documents, ...sampleCalls].reduce((n, d) => n + d.text.length, description.length);
  if (allText > LIMITS.allDocsText) return 'the documents and sample calls are too long in total';
  const promptTemplate = str(p?.promptTemplate, LIMITS.promptTemplate, 1);
  if (!promptTemplate) return `the prompt is required (at most ${LIMITS.promptTemplate} characters)`;
  const variables = cleanVariables(p?.variables ?? []);
  if (typeof variables === 'string') return variables;
  const unknown = unknownKeys(promptTemplate, variables);
  if (unknown.length) return `the prompt uses undefined variables: ${unknown.map((k) => `{{${k}}}`).join(', ')}`;
  const catalog = cleanCatalog(p?.catalog);
  if (typeof catalog === 'string') return catalog;
  return { name, businessType, language, agentName, greeting, greetingByName, description, documents, sampleCalls, promptTemplate, variables, catalog };
}

// ---- Storage ----

const mem = new Map<string, Business>();
// Cached copies (with when they were read), so a call doesn't read the database every turn.
// Short-lived, because on serverless another instance may have saved a newer version.
const cache = new Map<string, { b: Business; at: number }>();
const CACHE_MS = 30_000;

const toIso = (v: unknown) => new Date(v as string).toISOString();
function fromRow(r: Record<string, any>): Business {
  return {
    id: r.id,
    name: r.name,
    businessType: r.business_type,
    language: r.language === 'en' ? 'en' : 'ar',
    agentName: r.agent_name,
    greeting: r.greeting,
    greetingByName: r.greeting_by_name,
    description: r.description,
    documents: r.documents ?? [],
    sampleCalls: r.sample_calls ?? [],
    promptTemplate: r.prompt_template,
    variables: r.variables ?? [],
    catalog: r.catalog ?? null,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function remember(b: Business): Business {
  cache.set(b.id, { b, at: Date.now() });
  registerCustom(publicBusiness(b));
  return b;
}

export async function getBusiness(id: string, fresh = false): Promise<Business | null> {
  if (Object.hasOwn(RESTAURANTS, id)) return null;
  const hit = cache.get(id);
  if (hit && !fresh && Date.now() - hit.at < CACHE_MS) return hit.b;
  if (!sql) {
    const b = mem.get(id);
    return b ? remember(b) : null;
  }
  await ensureSchema();
  const rows = await sql`SELECT * FROM businesses WHERE id = ${id}`;
  return rows[0] ? remember(fromRow(rows[0])) : null;
}

export async function listBusinesses(): Promise<Business[]> {
  if (!sql) return [...mem.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(remember);
  await ensureSchema();
  const rows = await sql`SELECT * FROM businesses ORDER BY updated_at DESC LIMIT 200`;
  return rows.map((r) => remember(fromRow(r)));
}

const newId = () => `biz-${randomUUID().replace(/-/g, '').slice(0, 10)}`;

export async function createBusiness(input: BusinessInput): Promise<Business> {
  const now = new Date().toISOString();
  const b: Business = { ...input, id: newId(), createdAt: now, updatedAt: now };
  if (!sql) {
    mem.set(b.id, b);
    return remember(b);
  }
  await ensureSchema();
  await sql`INSERT INTO restaurants (id, name, language) VALUES (${b.id}, ${b.name}, ${b.language})`;
  const rows = await sql`
    INSERT INTO businesses (id, name, business_type, language, agent_name, greeting, greeting_by_name, description,
                            documents, sample_calls, prompt_template, variables, catalog)
    VALUES (${b.id}, ${b.name}, ${b.businessType}, ${b.language}, ${b.agentName}, ${b.greeting}, ${b.greetingByName}, ${b.description},
            ${JSON.stringify(b.documents)}::jsonb, ${JSON.stringify(b.sampleCalls)}::jsonb, ${b.promptTemplate},
            ${JSON.stringify(b.variables)}::jsonb, ${b.catalog ? JSON.stringify(b.catalog) : null}::jsonb)
    RETURNING *`;
  return remember(fromRow(rows[0]));
}

export async function updateBusiness(id: string, input: BusinessInput): Promise<Business | null> {
  if (!sql) {
    const old = mem.get(id);
    if (!old) return null;
    const b: Business = { ...input, id, createdAt: old.createdAt, updatedAt: new Date().toISOString() };
    mem.set(id, b);
    return remember(b);
  }
  await ensureSchema();
  const rows = await sql`
    UPDATE businesses SET name = ${input.name}, business_type = ${input.businessType}, language = ${input.language},
      agent_name = ${input.agentName}, greeting = ${input.greeting}, greeting_by_name = ${input.greetingByName},
      description = ${input.description}, documents = ${JSON.stringify(input.documents)}::jsonb,
      sample_calls = ${JSON.stringify(input.sampleCalls)}::jsonb, prompt_template = ${input.promptTemplate},
      variables = ${JSON.stringify(input.variables)}::jsonb, catalog = ${input.catalog ? JSON.stringify(input.catalog) : null}::jsonb,
      updated_at = now()
    WHERE id = ${id}
    RETURNING *`;
  if (!rows[0]) return null;
  await sql`UPDATE restaurants SET name = ${input.name}, language = ${input.language} WHERE id = ${id}`;
  return remember(fromRow(rows[0]));
}

/** A custom business id that isn't saved (anymore): never answered with another business. */
export class BusinessNotFoundError extends Error {
  constructor(readonly id: string) {
    super(`business not found: ${id}`);
    this.name = 'BusinessNotFoundError';
  }
}

export const isCustomId = (id: unknown): id is string => typeof id === 'string' && id.startsWith('biz-');

/** The response for a failed business lookup: 404 when it doesn't exist, 500 otherwise. */
export function lookupFailure(err: unknown, what: string): { status: number; body: { error: string } } {
  if (err instanceof BusinessNotFoundError) return { status: 404, body: { error: 'business_not_found' } };
  console.error(`Failed to load the business for ${what}:`, err);
  return { status: 500, body: { error: 'db_error' } };
}

/**
 * The restaurant or business for an id from a request. Built-in restaurants are returned
 * right away; a custom business is loaded (and cached) first. A custom business id that
 * isn't saved throws BusinessNotFoundError: every business is isolated, so it must never
 * fall back to another business's prompt, menu or records. Missing ids (and other unknown
 * ids) still mean Abu Tarek, as before custom businesses existed.
 */
export async function resolveRestaurant(id: unknown): Promise<Restaurant> {
  if (isCustomId(id)) {
    if (id.length > 40) throw new BusinessNotFoundError(id.slice(0, 40));
    const cached = cache.get(id);
    if (!cached || Date.now() - cached.at >= CACHE_MS) {
      let found: Business | null;
      try {
        found = await getBusiness(id);
      } catch (err) {
        // Database down: keep using the copy loaded earlier (the same business), if any.
        console.error('Failed to load business', id, err);
        if (!isKnownRestaurant(id)) throw err;
        found = cached?.b ?? null;
      }
      if (!found) {
        cache.delete(id);
        unregisterCustom(id);
        throw new BusinessNotFoundError(id);
      }
    }
    const r = getRestaurant(id);
    if (r.id !== id) throw new BusinessNotFoundError(id);
    return r;
  }
  return getRestaurant(id);
}

// ---- Caller requests (take_request tool) ----

export type CallerRequest = {
  id: string;
  restaurantId: string;
  callId: string | null;
  phone: string;
  name: string | null;
  need: string;
  details: string | null;
  preferredTime: string | null;
  /** The booked service (and option), from the business's price list. */
  service: string | null;
  /** Its price from the price list (with priceMax when it is a range). */
  price: number | null;
  priceMax: number | null;
  createdAt: string;
};

const memRequests: CallerRequest[] = [];

export async function saveRequest(r: Omit<CallerRequest, 'id' | 'createdAt'>): Promise<CallerRequest> {
  if (!sql) {
    const saved = { ...r, id: String(memRequests.length + 1), createdAt: new Date().toISOString() };
    memRequests.push(saved);
    return saved;
  }
  await ensureSchema();
  const rows = await sql`
    INSERT INTO requests (restaurant_id, call_id, phone, name, need, details, preferred_time, service, price, price_max)
    VALUES (${r.restaurantId}, ${r.callId}, ${r.phone}, ${r.name}, ${r.need}, ${r.details}, ${r.preferredTime},
            ${r.service}, ${r.price}, ${r.priceMax})
    RETURNING id, created_at`;
  return { ...r, id: String(rows[0].id), createdAt: toIso(rows[0].created_at) };
}

export async function listRequests(restaurantId: string, limit = 200): Promise<CallerRequest[]> {
  if (!sql) return memRequests.filter((r) => r.restaurantId === restaurantId).reverse();
  await ensureSchema();
  const rows = await sql`SELECT * FROM requests WHERE restaurant_id = ${restaurantId} ORDER BY created_at DESC LIMIT ${limit}`;
  return rows.map((r) => ({
    id: String(r.id),
    restaurantId: r.restaurant_id,
    callId: r.call_id,
    phone: r.phone,
    name: r.name,
    need: r.need,
    details: r.details,
    preferredTime: r.preferred_time,
    service: r.service ?? null,
    price: r.price === null || r.price === undefined ? null : Number(r.price),
    priceMax: r.price_max === null || r.price_max === undefined ? null : Number(r.price_max),
    createdAt: toIso(r.created_at),
  }));
}

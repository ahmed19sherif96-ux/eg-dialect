// Request handlers for "Add your business", shared by the Express server (server/index.ts)
// and the Vercel functions (api/business-*.ts, api/businesses.ts, api/requests.ts).
// Everything but saving a caller's request needs the demo passcode (when one is set): these
// endpoints spend API credit and show what other owners wrote.
import { DEMO_PASSCODE } from '../env.js';
import { cleanCallId, logEvent } from '../call-log.js';
import { isValidEgyptianMobile, normalizePhone } from '../menu.js';
import {
  createBusiness,
  getBusiness,
  listBusinesses,
  listRequests,
  publicBusiness,
  lookupFailure,
  resolveRestaurant,
  saveRequest,
  updateBusiness,
  validateBusiness,
  LIMITS,
  type Business,
  type BusinessDoc,
  type CallerRequest,
} from '../businesses.js';
import { EXTRACT_LIMIT, extractFiles } from './extract.js';
import { generateAgent } from './generate.js';
import { findItemIn, kindForBusinessType, type PublicBusiness, type Restaurant } from '../restaurants.js';

type Result<T> = { status: number; body: T };
type Err = { error: string; message?: string };

const denied = (passcode: string | undefined) => Boolean(DEMO_PASSCODE) && passcode !== DEMO_PASSCODE;
const UNAUTHORIZED: Result<Err> = { status: 401, body: { error: 'wrong_passcode' } };

// Generating and extracting cost API credit: a few per IP per window.
const hits = new Map<string, number[]>();
function limited(kind: string, ip: string, max: number, windowMs = 10 * 60_000): boolean {
  const key = `${kind}:${ip}`;
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) return true;
  list.push(now);
  hits.set(key, list);
  return false;
}

const lang = (v: unknown): 'ar' | 'en' => (v === 'en' ? 'en' : 'ar');

/** Uploaded files (base64) to text. */
export async function extractHandler(payload: any, passcode: string | undefined, ip: string) {
  if (denied(passcode)) return UNAUTHORIZED;
  const files = payload?.files;
  if (!Array.isArray(files) || files.length === 0 || files.length > EXTRACT_LIMIT.maxFiles) {
    return { status: 400, body: { error: 'invalid_files', message: `Send 1 to ${EXTRACT_LIMIT.maxFiles} files.` } };
  }
  const decoded: { name: string; mime: string; data: Buffer }[] = [];
  let total = 0;
  for (const f of files) {
    if (typeof f?.name !== 'string' || typeof f?.data !== 'string') return { status: 400, body: { error: 'invalid_files' } };
    const data = Buffer.from(f.data, 'base64');
    if (data.length > EXTRACT_LIMIT.maxFileBytes) {
      return { status: 413, body: { error: 'file_too_large', message: `${f.name}: files can be at most ${EXTRACT_LIMIT.maxFileBytes / 1024 / 1024} MB.` } };
    }
    total += data.length;
    decoded.push({ name: f.name.slice(0, LIMITS.docName), mime: typeof f.mime === 'string' ? f.mime : '', data });
  }
  if (total > EXTRACT_LIMIT.maxTotalBytes) return { status: 413, body: { error: 'too_large' } };
  if (limited('extract', ip, 40)) return { status: 429, body: { error: 'too_many_requests' } };
  return { status: 200, body: await extractFiles(decoded, lang(payload?.language)) };
}

function docs(v: unknown): BusinessDoc[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((d) => typeof d?.text === 'string' && d.text.trim())
    .slice(0, LIMITS.docs)
    .map((d) => ({ name: String(d.name ?? 'text').slice(0, LIMITS.docName), kind: String(d.kind ?? 'text').slice(0, 20), text: d.text.slice(0, LIMITS.docText) }));
}

/** The AI reads the material and writes the prompt, variables and catalog (not saved yet). */
export async function generateHandler(payload: any, passcode: string | undefined, ip: string) {
  if (denied(passcode)) return UNAUTHORIZED;
  const name = typeof payload?.name === 'string' ? payload.name.trim().slice(0, LIMITS.name) : '';
  const businessType = typeof payload?.businessType === 'string' ? payload.businessType.trim().slice(0, LIMITS.businessType) : '';
  if (!name || !businessType) return { status: 400, body: { error: 'name_and_type_required' } };
  if (limited('generate', ip, 15)) return { status: 429, body: { error: 'too_many_requests' } };
  try {
    const agent = await generateAgent({
      name,
      businessType,
      language: lang(payload?.language),
      description: typeof payload?.description === 'string' ? payload.description.slice(0, LIMITS.description) : '',
      documents: docs(payload?.documents),
      sampleCalls: docs(payload?.sampleCalls),
      kind: kindForBusinessType(typeof payload?.businessTypeKey === 'string' ? payload.businessTypeKey : ''),
    });
    logEvent('business_generated', { name, businessType, variables: agent.variables.length, catalogItems: agent.catalog?.items.length ?? 0 });
    return { status: 200, body: agent };
  } catch (err) {
    console.error('Business prompt generation failed:', err);
    return { status: 502, body: { error: 'generation_failed', message: (err as Error).message?.slice(0, 300) } };
  }
}

export async function listBusinessesHandler(passcode: string | undefined): Promise<Result<Err | { businesses: PublicBusiness[] }>> {
  if (denied(passcode)) return UNAUTHORIZED;
  try {
    return { status: 200, body: { businesses: (await listBusinesses()).map(publicBusiness) } };
  } catch (err) {
    console.error('Failed to list businesses:', err);
    return { status: 500, body: { error: 'db_error' } };
  }
}

/** The full business (prompt, variables, documents), for the editor. */
export async function getBusinessHandler(id: unknown, passcode: string | undefined): Promise<Result<Err | { business: Business }>> {
  if (denied(passcode)) return UNAUTHORIZED;
  if (typeof id !== 'string' || !id.startsWith('biz-')) return { status: 404, body: { error: 'not_found' } };
  try {
    const b = await getBusiness(id, true);
    return b ? { status: 200, body: { business: b } } : { status: 404, body: { error: 'not_found' } };
  } catch (err) {
    console.error('Failed to load business:', err);
    return { status: 500, body: { error: 'db_error' } };
  }
}

/** Create (no id) or update (id) a business. */
export async function saveBusinessHandler(
  payload: any,
  passcode: string | undefined,
  id?: unknown,
): Promise<Result<Err | { business: PublicBusiness }>> {
  if (denied(passcode)) return UNAUTHORIZED;
  const input = validateBusiness(payload);
  if (typeof input === 'string') return { status: 400, body: { error: 'invalid_business', message: input } };
  try {
    if (id !== undefined && id !== null && id !== '') {
      if (typeof id !== 'string' || !id.startsWith('biz-')) return { status: 404, body: { error: 'not_found' } };
      const b = await updateBusiness(id, input);
      if (!b) return { status: 404, body: { error: 'not_found' } };
      logEvent('business_updated', { id: b.id, name: b.name });
      return { status: 200, body: { business: publicBusiness(b) } };
    }
    const b = await createBusiness(input);
    logEvent('business_created', { id: b.id, name: b.name, language: b.language });
    return { status: 200, body: { business: publicBusiness(b) } };
  } catch (err) {
    console.error('Failed to save business:', err);
    return { status: 500, body: { error: 'db_error' } };
  }
}

const optional = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/**
 * The service a booking is for, with its price taken from the owner's price list: the
 * agent only names the service (by id), it never sets the price.
 */
function bookedService(
  r: Restaurant,
  serviceId: unknown,
  option: unknown,
): { service: string | null; price: number | null; priceMax: number | null } | { error: string } {
  const none = { service: null, price: null, priceMax: null };
  if (serviceId === undefined || serviceId === null || serviceId === '') return none;
  if (r.catalogKind !== 'services') return none;
  const item = typeof serviceId === 'string' ? findItemIn(r, serviceId) : undefined;
  const en = r.language === 'en';
  if (!item) return { error: en ? 'Unknown service id: use an id from the price list' : 'الـ id ده مش في قايمة الأسعار: استخدم id من القايمة' };
  if (item.sizes) {
    const options = Object.keys(item.sizes);
    const picked = typeof option === 'string' ? options.find((o) => o.trim().toLowerCase() === option.trim().toLowerCase()) : undefined;
    if (!picked) {
      return { error: (en ? `Ask which option the caller wants: ${options.join(', ')}` : `اسأل العميل عايز أنهي اختيار: ${options.join('، ')}`) };
    }
    return { service: `${item.name} (${picked})`, price: item.sizes[picked], priceMax: null };
  }
  return { service: item.name, price: item.price ?? null, priceMax: item.maxPrice ?? null };
}

/** take_request from a call: what the caller wants the team to follow up on. */
export async function createRequestHandler(payload: any, callIdHeader?: string): Promise<Result<Err | { ok: true; requestId: string }>> {
  const phone = normalizePhone(typeof payload?.phone === 'string' ? payload.phone : '');
  if (!isValidEgyptianMobile(phone)) return { status: 400, body: { error: 'invalid Egyptian mobile number' } };
  const need = optional(payload?.need, 500);
  if (!need) return { status: 400, body: { error: 'need is required' } };
  let restaurant: Restaurant;
  try {
    restaurant = await resolveRestaurant(payload?.restaurant);
  } catch (err) {
    return lookupFailure(err, 'a request');
  }
  const booked = bookedService(restaurant, payload?.serviceId, payload?.option);
  if ('error' in booked) return { status: 400, body: { error: booked.error } };
  try {
    const saved = await saveRequest({
      restaurantId: restaurant.id,
      ...booked,
      callId: cleanCallId(callIdHeader),
      phone,
      name: optional(payload?.name, 120),
      need,
      details: optional(payload?.details, 2000),
      preferredTime: optional(payload?.preferredTime, 200),
    });
    logEvent('request_saved', { callId: cleanCallId(callIdHeader), request: saved });
    return {
      status: 200,
      body: { ok: true, requestId: saved.id, ...(saved.service && { service: saved.service, price: saved.price, priceMax: saved.priceMax }) },
    };
  } catch (err) {
    console.error('Failed to save request:', err);
    return { status: 500, body: { error: 'db_error' } };
  }
}

/** Caller requests for one business (names and phones, so passcode-gated like orders). */
export async function listRequestsHandler(passcode: string | undefined, restaurantId: unknown): Promise<Result<Err | { requests: CallerRequest[] }>> {
  if (denied(passcode)) return UNAUTHORIZED;
  let id: string;
  try {
    id = (await resolveRestaurant(restaurantId)).id;
  } catch (err) {
    return lookupFailure(err, 'requests');
  }
  try {
    return { status: 200, body: { requests: await listRequests(id) } };
  } catch (err) {
    console.error('Failed to load requests:', err);
    return { status: 500, body: { error: 'db_error' } };
  }
}

// The restaurants this app serves. Shared by the server and the browser.
// Each restaurant has its own language, menu, prices, delivery areas, prompt and voice.
import * as abuTarek from './menu.js';
import * as burger from './burger.js';
import { normalizePhone, isValidEgyptianMobile, phoneProblem, priceOf, type MenuItem } from './menu.js';
import { phoneReadbackEn } from './spoken-numbers.js';

export type Language = 'ar' | 'en';

export type Restaurant = {
  id: string;
  language: Language;
  name: string;
  /** Said word for word the moment a call starts (no model round, so no wait). */
  greeting: string;
  /** The greeting for a returning caller whose name we know. */
  greetingByName: (name: string) => string;
  menu: MenuItem[];
  deliveryFee: number;
  deliveryAreas: string[];
  minOrder: number;
  eta: { delivery: number; pickup: number };
  openingHours: string;
  paymentLabels: { cash: string; card_on_delivery: string };
  /** False for a business that only does pickup (custom businesses can turn delivery off). */
  offersDelivery?: boolean;
  /** Set for businesses made with "Add your business" (stored in the database). */
  custom?: { businessType: string; updatedAt: string };
  /** What `menu` is for a custom business: a menu, products, or bookable services. Built-ins: menu. */
  catalogKind?: CatalogKind;
};

/**
 * The kind of fixed price list a business has. Menu and products are ordered (cart and order
 * tools); services are booked (take_request records the service and its price).
 */
export type CatalogKind = 'menu' | 'products' | 'services';
export const CATALOG_KINDS: CatalogKind[] = ['menu', 'products', 'services'];

/** The price list's kind for a business type picked in the form; null for "something else". */
export function kindForBusinessType(key: string): CatalogKind | null {
  if (key === 'restaurant') return 'menu';
  if (key === 'pharmacy' || key === 'shop' || key === 'supermarket') return 'products';
  if (['clinic', 'salon', 'car_service', 'education', 'travel', 'real_estate'].includes(key)) return 'services';
  return null;
}

/** True when callers order from the price list (cart and order tools), false for services. */
export const takesOrders = (r: Restaurant) => r.menu.length > 0 && r.catalogKind !== 'services';

export const DEFAULT_RESTAURANT_ID = 'abu-tarek';

export const RESTAURANTS: Record<string, Restaurant> = {
  'abu-tarek': {
    id: 'abu-tarek',
    language: 'ar',
    name: abuTarek.RESTAURANT_NAME,
    greeting: `أهلاً بيك في ${abuTarek.RESTAURANT_NAME}، معاك عمر. أَقْدَر أساعْدَك إزّاي؟`,
    greetingByName: (name) => `أهلاً يا ${name}، نَوَّرْتِنا تاني في ${abuTarek.RESTAURANT_NAME}! معاك عمر. أَقْدَر أساعْدَك إزّاي؟`,
    menu: abuTarek.MENU,
    deliveryFee: abuTarek.DELIVERY_FEE,
    deliveryAreas: abuTarek.DELIVERY_AREAS,
    minOrder: abuTarek.MIN_ORDER,
    eta: abuTarek.ETA_MINUTES,
    openingHours: abuTarek.OPENING_HOURS,
    paymentLabels: abuTarek.PAYMENT_METHODS,
  },
  burger: {
    id: 'burger',
    language: 'en',
    name: burger.RESTAURANT_NAME,
    greeting: `Hi, thanks for calling ${burger.RESTAURANT_NAME}, this is Sam. How can I help you?`,
    greetingByName: (name) => `Hi ${name}, welcome back to ${burger.RESTAURANT_NAME}! This is Sam. How can I help you?`,
    menu: burger.MENU,
    deliveryFee: burger.DELIVERY_FEE,
    deliveryAreas: burger.DELIVERY_AREAS,
    minOrder: burger.MIN_ORDER,
    eta: burger.ETA_MINUTES,
    openingHours: burger.OPENING_HOURS,
    paymentLabels: burger.PAYMENT_METHODS,
  },
};

/** The greeting for this caller: by name when we know them from an earlier order. */
export function greetingFor(r: Restaurant, name: string | null): string {
  return name ? r.greetingByName(name) : r.greeting;
}

// Businesses made with "Add your business". The server fills this from the database
// (server/businesses.ts), the browser from /api/config (web/restaurant.ts).
const CUSTOM = new Map<string, Restaurant>();

/** What the page and the server need to know about a custom business to run a call. */
export type PublicBusiness = {
  id: string;
  name: string;
  businessType: string;
  language: Language;
  greeting: string;
  /** The greeting for a returning caller; {{caller_name}} is replaced by their name. */
  greetingByName: string;
  catalog: Catalog | null;
  updatedAt: string;
};

/**
 * The business's fixed price list. Only the owner edits it (in the form); the agent quotes
 * it as is and can't change it. Menu/products switch on the order tools; services are booked.
 */
export type Catalog = {
  /** Missing in businesses saved before kinds existed: those are menus. */
  kind?: CatalogKind;
  items: MenuItem[];
  offersDelivery: boolean;
  deliveryFee: number;
  minOrder: number;
  deliveryAreas: string[];
  eta: { delivery: number; pickup: number };
  openingHours: string;
};

const DEFAULT_PAYMENT_LABELS: Record<Language, { cash: string; card_on_delivery: string }> = {
  ar: { cash: 'كاش', card_on_delivery: 'فيزا مع المندوب' },
  en: { cash: 'Cash', card_on_delivery: 'Card on delivery' },
};

export function customRestaurant(b: PublicBusiness): Restaurant {
  const raw = b.catalog;
  const kind: CatalogKind = raw?.kind ?? 'menu';
  // Services are booked, not delivered: no delivery facts even if old data has some.
  const c = raw && kind === 'services' ? { ...raw, offersDelivery: false, minOrder: 0, deliveryAreas: [] } : raw;
  return {
    id: b.id,
    language: b.language,
    name: b.name,
    greeting: b.greeting,
    greetingByName: (name) => (b.greetingByName || b.greeting).replaceAll('{{caller_name}}', name),
    menu: c?.items ?? [],
    deliveryFee: c?.offersDelivery ? c.deliveryFee : 0,
    deliveryAreas: c?.offersDelivery ? c.deliveryAreas : [],
    minOrder: c?.minOrder ?? 0,
    eta: c?.eta ?? { delivery: 0, pickup: 0 },
    openingHours: c?.openingHours ?? '',
    paymentLabels: DEFAULT_PAYMENT_LABELS[b.language],
    offersDelivery: Boolean(c?.offersDelivery),
    custom: { businessType: b.businessType, updatedAt: b.updatedAt },
    catalogKind: kind,
  };
}

/** Adds (or replaces) a custom business so getRestaurant finds it. */
export function registerCustom(b: PublicBusiness): Restaurant {
  const r = customRestaurant(b);
  CUSTOM.set(r.id, r);
  return r;
}

/** Forgets a custom business that no longer exists. */
export const unregisterCustom = (id: string) => CUSTOM.delete(id);

/**
 * Makes the registered custom businesses exactly `list`: adds or refreshes each one and
 * forgets any that aren't in it (e.g. lost when a server without a database restarted).
 */
export function syncCustom(list: PublicBusiness[]) {
  const keep = new Set(list.map((b) => b.id));
  for (const id of CUSTOM.keys()) if (!keep.has(id)) CUSTOM.delete(id);
  for (const b of list) registerCustom(b);
}

export const customRestaurants = () => [...CUSTOM.values()];

/** True when the id is one of the built-in restaurants or a custom business already loaded. */
export const isKnownRestaurant = (id: unknown) =>
  typeof id === 'string' && (Object.hasOwn(RESTAURANTS, id) || CUSTOM.has(id));

/** The restaurant for an id from a request; unknown or missing ids mean Abu Tarek. */
export function getRestaurant(id: unknown): Restaurant {
  return (
    (typeof id === 'string' && Object.hasOwn(RESTAURANTS, id) && RESTAURANTS[id]) ||
    (typeof id === 'string' && CUSTOM.get(id)) ||
    RESTAURANTS[DEFAULT_RESTAURANT_ID]
  );
}

export function findItemIn(r: Restaurant, id: string): MenuItem | undefined {
  return r.menu.find((m) => m.id === id);
}

export { priceOf, normalizePhone, isValidEgyptianMobile };

/** Area from our delivery list mentioned in `text` (case-insensitive), or undefined. */
export function matchArea(r: Restaurant, text: string): string | undefined {
  const clean = text.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!clean) return undefined;
  return r.deliveryAreas.find((a) => {
    const area = a.toLowerCase();
    return clean.includes(area) || area.includes(clean);
  });
}

/** What is wrong with a phone number, in the restaurant's language (null = valid). */
export function phoneProblemFor(r: Restaurant, phone: string, readback?: string): string | null {
  if (r.language === 'ar') return phoneProblem(phone, readback);
  const d = normalizePhone(phone);
  if (isValidEgyptianMobile(d)) return null;
  const said = readback ?? phoneReadbackEn(d);
  if (d.length < 11) return `The number has only ${d.length} digits (${said}); a mobile number needs 11. The caller may not have finished, or a digit was missed.`;
  if (d.length > 11) return `The number has ${d.length} digits (${said}), more than 11. Ask the caller to repeat it.`;
  return `The number must start with 010, 011, 012 or 015; this one starts with ${d.slice(0, 3)}.`;
}

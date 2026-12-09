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
};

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

/** The restaurant for an id from a request; unknown or missing ids mean Abu Tarek. */
export function getRestaurant(id: unknown): Restaurant {
  return (typeof id === 'string' && Object.hasOwn(RESTAURANTS, id) && RESTAURANTS[id]) || RESTAURANTS[DEFAULT_RESTAURANT_ID];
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

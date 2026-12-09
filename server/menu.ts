// Mock menu for the POC. Prices in EGP.
export type MenuItem = {
  id: string;
  name: string; // Arabic name the agent will say
  category: string;
  sizes?: Record<string, number>; // size -> price
  price?: number; // single price when no sizes
};

export const RESTAURANT_NAME = 'مطعم أبو طارق';

export const MENU: MenuItem[] = [
  { id: 'koshary', name: 'كشري', category: 'أطباق رئيسية', sizes: { صغير: 45, وسط: 60, كبير: 80 } },
  { id: 'ful', name: 'فول', category: 'فطار', sizes: { ساندوتش: 15, طبق: 30 } },
  { id: 'taameya', name: 'طعمية', category: 'فطار', sizes: { ساندوتش: 15, طبق: 30 } },
  { id: 'shawerma_chicken', name: 'شاورما فراخ', category: 'ساندوتشات', sizes: { عادي: 70, سوبر: 95 } },
  { id: 'shawerma_meat', name: 'شاورما لحمة', category: 'ساندوتشات', sizes: { عادي: 90, سوبر: 120 } },
  { id: 'feteer', name: 'فطير مشلتت', category: 'فطير', price: 110 },
  { id: 'feteer_sweet', name: 'فطير حلو بالسكر والقشطة', category: 'فطير', price: 95 },
  { id: 'pepsi', name: 'بيبسي', category: 'مشروبات', price: 20 },
  { id: 'water', name: 'مية', category: 'مشروبات', price: 10 },
  { id: 'lemon_mint', name: 'ليمون نعناع', category: 'مشروبات', price: 35 },
  { id: 'rice_pudding', name: 'رز بلبن', category: 'حلويات', price: 40 },
];

export const DELIVERY_FEE = 20;

export function findItem(id: string): MenuItem | undefined {
  return MENU.find((m) => m.id === id);
}

export function priceOf(item: MenuItem, size?: string | null): number | undefined {
  if (item.sizes) {
    if (!size) return undefined;
    return item.sizes[size];
  }
  return item.price;
}

// ---- Restaurant policy (DEMO VALUES — replace with the real restaurant's details) ----
export const OPENING_HOURS = 'من ١٢ الضهر لحد ٢ بالليل، كل يوم';
export const DELIVERY_AREAS = ['مدينة نصر', 'مصر الجديدة', 'المعادي', 'الدقي', 'المهندسين', 'الزمالك', 'وسط البلد'];
export const MIN_ORDER = 50; // EGP, before delivery fee
export const ETA_MINUTES = { delivery: 45, pickup: 20 };
export const PAYMENT_METHODS = { cash: 'كاش عند الاستلام', card_on_delivery: 'فيزا مع المندوب' } as const;
export type PaymentMethod = keyof typeof PAYMENT_METHODS;
export type OrderType = 'delivery' | 'pickup';

// Accepts Arabic-Indic digits, spaces, and +20; returns 01XXXXXXXXX form.
export function normalizePhone(phone: string): string {
  let d = phone
    .replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)))
    .replace(/[۰-۹]/g, (c) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c)))
    .replace(/\D/g, '')
    .replace(/^00(?=20)/, '')
    .replace(/^20(?=1\d{9}$)/, '0');
  // Caller dropped the leading zero: "1012345678" -> "01012345678".
  if (/^1[0125]\d{8}$/.test(d)) d = '0' + d;
  return d;
}

// Egyptian mobile: 11 digits starting 010/011/012/015.
export function isValidEgyptianMobile(phone: string): boolean {
  return /^01[0125]\d{8}$/.test(normalizePhone(phone));
}

const DIGIT_WORDS = ['صفر', 'واحد', 'اتنين', 'تلاتة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'تمانية', 'تسعة'];
const PREFIX_WORDS: Record<string, string> = {
  '010': 'صفر مية وعشرة',
  '011': 'صفر مية وحداشر',
  '012': 'صفر مية واتناشر',
  '015': 'صفر مية وخمستاشر',
};

// How the agent should read a normalized number back, in Egyptian words, grouped 3-4-4.
export function phoneReadback(digits: string): string {
  const words = (s: string) => [...s].map((c) => DIGIT_WORDS[Number(c)]).join(' ');
  const prefix = PREFIX_WORDS[digits.slice(0, 3)] ?? words(digits.slice(0, 3));
  return [prefix, words(digits.slice(3, 7)), words(digits.slice(7))].filter(Boolean).join('، ');
}

// Explain what is wrong with a number, so the agent can tell the caller precisely.
export function phoneProblem(phone: string): string | null {
  const d = normalizePhone(phone);
  if (isValidEgyptianMobile(d)) return null;
  if (d.length < 11) return `الرقم طلع ${d.length} أرقام بس (${phoneReadback(d)})، والموبايل لازم ١١ رقم. يمكن العميل لسه مكملش، أو في رقم وقع.`;
  if (d.length > 11) return `الرقم طلع ${d.length} رقم (${phoneReadback(d)})، ده أكتر من ١١. اطلبي منه يعيده.`;
  return `الرقم لازم يبدأ بـ 010 أو 011 أو 012 أو 015، والرقم ده بيبدأ بـ ${d.slice(0, 3)}.`;
}

// The restaurant (and so the language) the caller picked. Every request to the server
// carries its id, and the page's labels come from the matching string table below.
import { RESTAURANTS, getRestaurant, type Restaurant } from '../server/restaurants';

const STORAGE_KEY = 'restaurant';
// The page opens in English (the burger restaurant) until the user picks another language.
// The server's own default for requests without a restaurant stays Abu Tarek.
const DEFAULT_UI_RESTAURANT = 'burger';

let current: Restaurant = getRestaurant(localStorage.getItem(STORAGE_KEY) ?? DEFAULT_UI_RESTAURANT);
const listeners: ((r: Restaurant) => void)[] = [];

export const currentRestaurant = () => current;
export const isEnglish = () => current.language === 'en';
export const restaurantList = () => Object.values(RESTAURANTS);

export function setRestaurant(id: string) {
  const next = getRestaurant(id);
  if (next.id === current.id) return;
  current = next;
  localStorage.setItem(STORAGE_KEY, next.id);
  listeners.forEach((fn) => fn(next));
}

export function onRestaurantChange(fn: (r: Restaurant) => void) {
  listeners.push(fn);
}

const STRINGS = {
  ar: {
    subtitle: 'المساعد الصوتي للطلبات — نسخة تجريبية',
    tabCall: '🎙️ المكالمة',
    tabMenu: '📋 المنيو',
    tabHistory: '🧾 سجل الطلبات',
    start: '▶️ ابدأ المكالمة',
    end: '⏹️ إنهاء',
    language: 'اللغة',
    voice: 'الصوت',
    speed: 'السرعة',
    slower: 'أبطأ',
    normal: 'عادي',
    ready: 'جاهز',
    currentOrder: '🧺 الأوردر الحالي',
    emptyTranscript: 'اضغط «ابدأ المكالمة» وابدأ الكلام 🎙️',
    historyTitle: 'سجل الطلبات',
    historySub: 'كل الطلبات اللي اتسجلت، بالاسم والعنوان والسعر',
    refresh: '🔄 تحديث',
    menuTitle: 'المنيو',
    menuSub: 'الأصناف والأسعار بالجنيه المصري',
    noItems: 'لسه مفيش أصناف',
    delivery: 'التوصيل',
    deliveryShort: 'توصيل',
    pickup: 'تيك أواي',
    total: 'الإجمالي',
    currency: 'ج',
    orderPlaced: (id: string, eta: number) => `✅ تم تسجيل الأوردر رقم ${id} — جاهز خلال ${eta} دقيقة`,
    transfer: (reason: string) => `👤 طلب تحويل لمشرف: ${reason}`,
    noOrders: 'لسه مفيش أي طلبات مسجلة',
    orderNo: (id: string) => `أوردر #${id}`,
    wrongPasscodeRefresh: 'كود الديمو غلط — دوس تحديث وجرب تاني',
    ordersFailed: 'مقدرناش نجيب سجل الطلبات',
    menuFailed: 'مقدرناش نجيب المنيو',
    passcodePrompt: 'اكتب كود الديمو:',
    needElevenLabs: 'لازم تضبط ElevenLabs في .env (ELEVENLABS_API_KEY و ELEVENLABS_VOICES)',
    noMic: 'المتصفح مش سامح بالمايك — لازم تفتح الصفحة بـ https',
    connecting: 'جاري الاتصال...',
    needPasscode: 'محتاج كود الديمو عشان تبدأ',
    wrongPasscode: 'الكود غلط، جرب تاني',
    tooManyCalls: 'مكالمات كتير ورا بعض، استنى شوية وجرب تاني',
    live: 'المكالمة شغالة — اتكلم براحتك',
    connectFailed: 'مقدرناش نوصل. اتأكد إن السيرفر شغال والمفتاح صح.',
    agentError: 'حصل خطأ — بص على الـ console',
    callEnded: 'المكالمة خلصت',
    idleHangup: 'المكالمة اتقفلت لعدم الرد',
    deliveryFeeLbl: 'رسوم التوصيل',
    minOrderLbl: 'الحد الأدنى للأوردر',
    hoursLbl: 'مواعيد الشغل',
    areasLbl: 'مناطق التوصيل',
    dateLocale: 'ar-EG',
  },
  en: {
    subtitle: 'Voice ordering assistant — demo',
    tabCall: '🎙️ Call',
    tabMenu: '📋 Menu',
    tabHistory: '🧾 Order history',
    start: '▶️ Start call',
    end: '⏹️ End',
    language: 'Language',
    voice: 'Voice',
    speed: 'Speed',
    slower: 'Slower',
    normal: 'Normal',
    ready: 'Ready',
    currentOrder: '🧺 Current order',
    emptyTranscript: 'Press “Start call” and start talking 🎙️',
    historyTitle: 'Order history',
    historySub: 'Every placed order, with name, address and price',
    refresh: '🔄 Refresh',
    menuTitle: 'Menu',
    menuSub: 'Items and prices in Egyptian pounds',
    noItems: 'No items yet',
    delivery: 'Delivery',
    deliveryShort: 'Delivery',
    pickup: 'Pickup',
    total: 'Total',
    currency: 'EGP',
    orderPlaced: (id: string, eta: number) => `✅ Order #${id} placed — ready in ${eta} minutes`,
    transfer: (reason: string) => `👤 Transfer to a supervisor requested: ${reason}`,
    noOrders: 'No orders yet',
    orderNo: (id: string) => `Order #${id}`,
    wrongPasscodeRefresh: 'Wrong demo code — press Refresh and try again',
    ordersFailed: "Couldn't load the order history",
    menuFailed: "Couldn't load the menu",
    passcodePrompt: 'Enter the demo code:',
    needElevenLabs: 'Set up ElevenLabs in .env (ELEVENLABS_API_KEY and ELEVENLABS_VOICES_EN)',
    noMic: "The browser won't allow the microphone — open the page over https",
    connecting: 'Connecting...',
    needPasscode: 'You need the demo code to start',
    wrongPasscode: 'Wrong code, try again',
    tooManyCalls: 'Too many calls in a row, wait a bit and try again',
    live: 'Call in progress — go ahead and talk',
    connectFailed: "Couldn't connect. Check that the server is running and the key is right.",
    agentError: 'Something went wrong — check the console',
    callEnded: 'Call ended',
    idleHangup: 'Call ended because there was no answer',
    deliveryFeeLbl: 'Delivery fee',
    minOrderLbl: 'Minimum order',
    hoursLbl: 'Opening hours',
    areasLbl: 'Delivery areas',
    dateLocale: 'en-GB',
  },
};

export type UiStrings = (typeof STRINGS)['ar'];
export const t = (): UiStrings => STRINGS[current.language];

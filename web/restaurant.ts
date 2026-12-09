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
    provider: 'المزود',
    model: 'الموديل',
    noKey: 'مفيش مفتاح',
    noVoices: 'مفيش أصوات',
    price: 'السعر',
    priceTiers: { free: 'مجاني', 'very-low': 'رخيص جدًا', low: 'رخيص', medium: 'متوسط', high: 'غالي' },
    settings: 'الإعدادات',
    close: 'إغلاق',
    callMode: '📞 طريقة المكالمة',
    modePipeline: 'كلام ← نص ← موديل ← صوت',
    modeRealtime: 'Realtime (كلام لكلام)',
    modeHintPipeline: 'تحويل الكلام لنص، وموديل نص بيكتب الرد، وصوت بيقراه. كل جزء بتختاره تحت.',
    modeHintRealtime: 'موديل واحد من OpenAI بيسمع العميل ويرد بصوته على طول، من غير تحويل لنص في النص.',
    realtimeSec: '⚡ Realtime',
    textModel: '🧠 موديل الرد',
    speechToText: '🎤 تحويل الكلام لنص',
    agentVoice: '🔊 صوت الموظف',
    sttHint: 'OpenRouter بيحوّل كل جملة لنص بعد ما تخلص كلام، فالرد بيتأخر حوالي ثانية.',
    settingsLocked: 'الإعدادات دي مقفولة لحد ما المكالمة تخلص.',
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
    needVoice: 'لازم تضبط صوت: مفتاح ElevenLabs أو Deepgram أو OpenRouter في .env، وأصوات للعربي في server/pipeline/voices.ts',
    noMic: 'المتصفح مش سامح بالمايك — لازم تفتح الصفحة بـ https',
    connecting: 'جاري الاتصال...',
    needPasscode: 'محتاج كود الديمو عشان تبدأ',
    wrongPasscode: 'الكود غلط، جرب تاني',
    tooManyCalls: 'مكالمات كتير ورا بعض، استنى شوية وجرب تاني',
    ttsError: 'الصوت مش شغال',
    realtimeError: 'مشكلة في الاتصال',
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
    provider: 'Provider',
    model: 'Model',
    noKey: 'no key',
    noVoices: 'no voices',
    price: 'price',
    priceTiers: { free: 'free', 'very-low': 'very low', low: 'low', medium: 'medium', high: 'high' },
    settings: 'Settings',
    close: 'Close',
    callMode: '📞 Call mode',
    modePipeline: 'Speech → text → model → voice',
    modeRealtime: 'Realtime (speech to speech)',
    modeHintPipeline: 'Speech-to-text, a text model writes the reply, and a voice reads it. Pick each part below.',
    modeHintRealtime: 'One OpenAI model hears the caller and answers in its own voice, with no text step in between.',
    realtimeSec: '⚡ Realtime',
    textModel: '🧠 Text model',
    speechToText: '🎤 Speech to text',
    agentVoice: '🔊 Agent voice',
    sttHint: 'OpenRouter transcribes each turn after you stop talking, so replies come about a second later.',
    settingsLocked: 'These settings are locked until the call ends.',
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
    needVoice: 'Set up a voice: an ElevenLabs, Deepgram or OpenRouter key in .env, and English voices in server/pipeline/voices.ts',
    noMic: "The browser won't allow the microphone — open the page over https",
    connecting: 'Connecting...',
    needPasscode: 'You need the demo code to start',
    wrongPasscode: 'Wrong code, try again',
    tooManyCalls: 'Too many calls in a row, wait a bit and try again',
    ttsError: 'Voice failed',
    realtimeError: 'Connection problem',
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

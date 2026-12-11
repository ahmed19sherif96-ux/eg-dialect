// The restaurant (and so the language) the caller picked. Every request to the server
// carries its id, and the page's labels come from the matching string table below.
import { RESTAURANTS, customRestaurants, getRestaurant, isKnownRestaurant, syncCustom, type PublicBusiness, type Restaurant } from '../server/restaurants';

const STORAGE_KEY = 'restaurant';
// The page opens in English (the burger restaurant) until the user picks another language.
// The server's own default for requests without a restaurant stays Abu Tarek.
const DEFAULT_UI_RESTAURANT = 'burger';

// A custom business picked last time is only known once /api/config has loaded
// (registerBusinesses); until then the page shows the default restaurant.
const savedId = localStorage.getItem(STORAGE_KEY) ?? DEFAULT_UI_RESTAURANT;
let current: Restaurant = getRestaurant(isKnownRestaurant(savedId) ? savedId : DEFAULT_UI_RESTAURANT);
const listeners: ((r: Restaurant) => void)[] = [];

export const currentRestaurant = () => current;
export const isEnglish = () => current.language === 'en';
export const restaurantList = () => [...Object.values(RESTAURANTS), ...customRestaurants()];

/**
 * Adds the custom businesses from /api/config. Switches to the one picked last time once
 * it is known, and refreshes the current one if it was edited.
 */
export function registerBusinesses(list: PublicBusiness[]) {
  // Exactly the server's list: a business it no longer has is dropped, never kept as a
  // stale copy (the page would greet as that business while the server can't answer for it).
  syncCustom(list);
  const wanted = localStorage.getItem(STORAGE_KEY);
  if (wanted && wanted !== current.id && isKnownRestaurant(wanted)) return setRestaurant(wanted);
  if (current.custom && !isKnownRestaurant(current.id)) {
    current = getRestaurant(DEFAULT_UI_RESTAURANT);
    localStorage.setItem(STORAGE_KEY, current.id);
    listeners.forEach((fn) => fn(current));
    return;
  }
  if (current.custom) {
    const fresh = getRestaurant(current.id);
    if (fresh !== current) {
      current = fresh;
      listeners.forEach((fn) => fn(fresh));
    }
  }
}

export function setRestaurant(id: string) {
  const next = getRestaurant(id);
  if (next === current) return;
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
    tabProducts: '🛍️ المنتجات',
    tabServices: '🩺 الخدمات والأسعار',
    productsTitle: 'المنتجات',
    servicesTitle: 'الخدمات والأسعار',
    tabHistory: '🧾 سجل الطلبات',
    start: '▶️ ابدأ المكالمة',
    callerPhone: 'رقم موبايلك',
    callerPhoneHint: 'لازم تكتب رقم موبايلك قبل ما تبدأ المكالمة',
    callerPhoneInvalid: 'رقم موبايل مصري غلط — لازم يكون ١١ رقم ويبدأ بـ 010 أو 011 أو 012 أو 015',
    lookingUpCaller: 'بندوّر على رقمك...',
    lookupFailed: 'مقدرناش نتأكد من رقم الموبايل، جرب تاني',
    end: '⏹️ إنهاء',
    language: 'النشاط واللغة',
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
    bgSec: '🎧 الأصوات اللي حواليك',
    bgIntro: 'الموظف مش بيعرف يفرّق صوتك عن صوت حد بيتكلم جنبك. الاختيارات دي بتقلل ده، وكل واحد تقدر تقفله لوحده. بتتطبق من أول المكالمة الجاية.',
    bgStrictVad: 'مايك أقل حساسية',
    bgStrictVadHint: 'الكلام الواضح والقريب من المايك بس هو اللي بيتحسب إنه كلامك، فالأصوات البعيدة والدوشة بتتجاهل أكتر. اقفله لو صوتك واطي والموظف مش سامعك.',
    bgGate: 'تجاهل الأصوات الأوطى من صوتك',
    bgGateHint: 'بيتعلم صوتك عالي قد إيه من أول ردّين ليك، وأي صوت أوطى منه بكتير (زي حد بيتكلم في آخر الأوضة) بيتشال. «قوي» بيشيل أكتر بس ممكن يفوّت ردود واطية زي «أيوه».',
    bgGateLight: 'خفيف',
    bgGateMedium: 'متوسط',
    bgGateStrong: 'قوي',
    bgSideTalk: 'الموظف يتجاهل الكلام الجانبي',
    bgSideTalkHint: 'بيقول للموظف: لو سمع كلام مش موجّه له (حد بيكلمك، تليفزيون) مايتصرفش على أساسه. يكمّل أو يسألك «حضرتك بتكلمني؟»، وعمره ما يغيّر الأوردر بسببه.',
    bgTip: 'نصيحة السماعات',
    bgTipHint: 'بيظهر نصيحة في شاشة المكالمة إنك تستخدم سماعات أو تتكلم من مكان هادي. السماعات أكتر حاجة بتفرق لوحدها.',
    earphonesTip: '🎧 لأحسن نتيجة: استخدم سماعات أو اتكلم من مكان هادي.',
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
    menuSub: 'الأسعار بالجنيه المصري، ثابتة ومحدش يغيرها غير صاحب النشاط',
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
    tabAddBusiness: '➕ ضيف نشاطك',
    editBusiness: '✏️ تعديل النشاط',
    callNotes: '📝 ملاحظات المكالمة',
    noRequestsYet: 'أي طلب العميل يطلبه من الفريق (حجز، حد يكلمه، استفسار) هيظهر هنا',
    requestSaved: (need: string) => `📝 اتسجل طلب للفريق: ${need}`,
    requestsTitle: '📝 طلبات العملاء للفريق',
    noRequests: 'لسه مفيش طلبات',
    requestsFailed: 'مقدرناش نجيب الطلبات',
    requestNo: (id: string) => `طلب #${id}`,
    preferredTime: 'الميعاد',
    customHistorySub: 'الطلبات والأوردرات اللي اتسجلت من المكالمات',
    langNameAr: 'عربي',
    langNameEn: 'English',
    businessGone: (name: string) => `النشاط «${name}» مش موجود على السيرفر دلوقتي (يمكن السيرفر اتعمله restart من غير قاعدة بيانات). ضيفه تاني أو اختار نشاط تاني.`,
  },
  en: {
    subtitle: 'Voice ordering assistant — demo',
    tabCall: '🎙️ Call',
    tabMenu: '📋 Menu',
    tabProducts: '🛍️ Products',
    tabServices: '🩺 Services & prices',
    productsTitle: 'Products',
    servicesTitle: 'Services & prices',
    tabHistory: '🧾 Order history',
    start: '▶️ Start call',
    callerPhone: 'Your mobile number',
    callerPhoneHint: 'Enter your mobile number before starting the call',
    callerPhoneInvalid: 'Not a valid Egyptian mobile — 11 digits starting with 010, 011, 012 or 015',
    lookingUpCaller: 'Looking up your number...',
    lookupFailed: "Couldn't verify the mobile number, try again",
    end: '⏹️ End',
    language: 'Business & language',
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
    bgSec: '🎧 Voices around you',
    bgIntro: "The agent can't tell your voice from someone talking next to you. These options reduce that; each one can be turned off on its own. They apply from the next call.",
    bgStrictVad: 'Less sensitive mic',
    bgStrictVadHint: "Only clear speech close to the mic counts as you talking, so distant voices and noise are ignored more often. Turn it off if you speak quietly and the agent doesn't hear you.",
    bgGate: 'Ignore voices quieter than yours',
    bgGateHint: 'Learns how loud you speak from your first two answers, then drops any voice much quieter than that (like someone across the room). "Strong" drops more but may miss soft replies like "yes".',
    bgGateLight: 'Light',
    bgGateMedium: 'Medium',
    bgGateStrong: 'Strong',
    bgSideTalk: 'Agent ignores side talk',
    bgSideTalkHint: 'Tells the agent: if what it hears isn\'t meant for it (someone talking to you, a TV), don\'t act on it. It carries on or asks "are you talking to me?", and never changes the order because of it.',
    bgTip: 'Earphones tip',
    bgTipHint: 'Shows a tip on the call screen to use earphones or a quiet place. Earphones make the biggest difference on their own.',
    earphonesTip: '🎧 For best results, use earphones or talk from a quiet place.',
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
    menuSub: 'Prices in Egyptian pounds. They are fixed: only the business owner can change them',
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
    tabAddBusiness: '➕ Add your business',
    editBusiness: '✏️ Edit business',
    callNotes: '📝 Call notes',
    noRequestsYet: 'Anything the caller asks the team for (a booking, a callback, an inquiry) shows up here',
    requestSaved: (need: string) => `📝 Request saved for the team: ${need}`,
    requestsTitle: '📝 Caller requests for the team',
    noRequests: 'No requests yet',
    requestsFailed: "Couldn't load the requests",
    requestNo: (id: string) => `Request #${id}`,
    preferredTime: 'When',
    customHistorySub: 'Requests and orders saved from calls',
    langNameAr: 'عربي',
    langNameEn: 'English',
    businessGone: (name: string) => `"${name}" is no longer on the server (it may have restarted without a database). Add it again or pick another business.`,
  },
};

export type UiStrings = (typeof STRINGS)['ar'];
export const t = (): UiStrings => STRINGS[current.language];

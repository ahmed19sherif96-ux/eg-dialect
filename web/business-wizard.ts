// "Add your business": a step-by-step form that collects what a business owner knows about
// their business, has the AI write the call-center prompt (server/business/generate.ts), and
// lets the owner edit the prompt, its {{variables}} and the catalog before saving.
//   1 Business   name, type, language, description (typed or uploaded)
//   2 Documents  anything that describes what they do (typed or uploaded)
//   3 Calls      samples of real calls (typed, uploaded, or recordings)
//   4 Generate   the AI writes the prompt
//   5 Review     edit and save; then the page switches to the new business's call screen
// The same form edits a saved business (opens at step 5). The draft is kept in
// sessionStorage, so reloading the page doesn't lose it.
import { isEnglish } from './restaurant';
import { esc } from './settings';
import {
  BUILTIN_VARIABLES,
  CALLER_INFO_HINT,
  RESERVED_KEYS,
  RUNTIME_VARIABLES,
  VARIABLE_KEY_RE,
  systemRules,
  templateKeys,
  unknownKeys,
  type PromptVariable,
} from '../server/business/prompt';
import { CATALOG_KINDS, kindForBusinessType, type Catalog, type CatalogKind, type Language } from '../server/restaurants';
import type { MenuItem } from '../server/menu';

type Doc = { name: string; kind: string; text: string };
type Upload = { id: string; name: string; status: 'busy' | 'failed'; error?: string };
type DocField = 'descriptionFiles' | 'documents' | 'sampleCalls';

type Draft = {
  editingId: string | null;
  step: number;
  name: string;
  businessType: string;
  businessTypeOther: string;
  language: Language;
  description: string;
  descriptionFiles: Doc[];
  documents: Doc[];
  documentsText: string;
  sampleCalls: Doc[];
  callsText: string;
  generated: boolean;
  truncated: boolean;
  agentName: string;
  greeting: string;
  greetingByName: string;
  promptTemplate: string;
  variables: PromptVariable[];
  catalog: Catalog | null;
};

export type WizardHost = {
  /** The demo passcode (prompts for it when needed); null when the user cancelled. */
  getPasscode: () => Promise<string | null>;
  /** Called after saving, with the business id. */
  onSaved: (id: string) => void;
};

// ---- Strings (the page's language, not the business's) ----

const W = {
  ar: {
    steps: ['النشاط', 'المستندات', 'مكالمات حقيقية', 'كتابة الـprompt', 'المراجعة والحفظ'],
    s1Title: 'عرّفنا بنشاطك',
    s1Lead: 'اسم النشاط ونوعه ولغة المكالمات، ووصف قصير لشغلك. تقدر تكتب الوصف أو ترفعه في ملف.',
    name: 'اسم النشاط / المحل',
    type: 'نوع النشاط',
    typeOther: 'اكتب نوع النشاط',
    language: 'لغة المكالمات',
    langAr: 'عربي مصري',
    langEn: 'English',
    langHint: 'الموظف الآلي هيرد على العملاء باللغة دي، والـprompt هيتكتب بيها.',
    description: 'وصف النشاط',
    descriptionPh: 'إنتوا بتعملوا إيه؟ بتبيعوا إيه أو بتقدموا خدمات إيه؟ مواعيدكم، فروعكم، أسعاركم، سياساتكم...',
    s2Title: 'مستندات عن شغلك',
    s2Lead: 'أي حاجة بتشرح شغلك أكتر: قائمة أسعار، منيو، كتالوج، أسئلة متكررة، سياسة الاسترجاع، العروض... ارفع ملفات أو اكتب. الخطوة دي اختيارية.',
    docsText: 'أو اكتب هنا',
    docsPh: 'مثلاً: الأسعار، الخدمات، الأسئلة اللي العملاء بيسألوها دايماً وإجابتها...',
    s3Title: 'عينة من مكالمات حقيقية',
    s3Lead: 'مكالمات حصلت فعلاً بين موظفينك والعملاء، عشان الـAI يتعلم أسلوبكم وأكتر حاجات العملاء بتسأل عنها. ارفع تسجيلات صوتية (بتتحول لنص) أو نص المكالمات، أو اكتبها. اختيارية بس بتفرق جامد.',
    callsText: 'أو اكتب/الصق مكالمة',
    callsPh: 'العميل: ألو، عندكم ميعاد بكرة؟\nالموظف: أيوه يا فندم، الساعة كام يناسبك؟ ...',
    drop: '📎 اسحب الملفات هنا أو دوس للاختيار',
    dropDocs: 'PDF أو Word (DOCX) أو TXT — لحد 8 ميجا للملف',
    dropCalls: 'تسجيلات (MP3 / WAV / M4A) أو PDF / DOCX / TXT — لحد 8 ميجا للملف',
    reading: 'بيتقري...',
    transcribing: 'بيتحول لنص...',
    remove: 'شيل',
    chars: (n: number) => `${n.toLocaleString('ar-EG')} حرف`,
    fileErrors: {
      unsupported_type: 'نوع الملف ده مش مدعوم',
      no_text_in_pdf: 'الـPDF ده مفيهوش نص (ممكن يكون صورة متسكانة)',
      empty: 'الملف فاضي',
      transcription_failed: 'مقدرناش نحوّل التسجيل لنص',
      unreadable: 'مقدرناش نقرا الملف',
      file_too_large: 'الملف أكبر من 8 ميجا',
      too_large: 'الملفات كبيرة أوي',
      failed: 'حصلت مشكلة في الرفع',
    } as Record<string, string>,
    kinds: { pdf: 'PDF', docx: 'Word', text: 'نص', audio: '🎙️ تسجيل', typed: 'مكتوب' } as Record<string, string>,
    back: '→ رجوع',
    next: 'التالي ←',
    skip: 'تخطي ←',
    generate: '✨ اكتب الـprompt',
    startOver: 'ابدأ من الأول',
    startOverConfirm: 'هتمسح كل اللي كتبته في الفورم ده. متأكد؟',
    needName: 'اكتب اسم النشاط',
    needType: 'اختار نوع النشاط',
    waitUploads: 'استنى لحد ما الملفات تخلص',
    genTitle: 'الـAI بيقرا بيانات نشاطك وبيكتب الـprompt...',
    genSub: 'ده ممكن ياخد دقيقة أو اتنين.',
    genFailed: 'مقدرناش نكتب الـprompt',
    retry: '🔄 جرب تاني',
    s5Title: 'راجع الـprompt وعدّله',
    s5Lead: 'ده الكلام اللي الموظف الآلي هيمشي عليه في المكالمات. أي حاجة بين {{ }} متغير: قيمته بتتكتب في قايمة المتغيرات تحت، وبتتحط مكانه وقت المكالمة. عدّل القيمة من هناك بدل ما تدور عليها في الـprompt.',
    truncated: 'البيانات كانت كتير، فاتقص جزء منها قبل ما الـAI يقراها. راجع إن مفيش حاجة مهمة ناقصة.',
    notGenerated: 'لسه الـprompt ماتكتبش. ارجع للخطوة ٣ ودوس «اكتب الـprompt».',
    agentName: 'اسم الموظف الآلي',
    greeting: 'جملة الترحيب',
    greetingHint: 'بتتقال حرفياً أول ما المكالمة تبدأ.',
    greetingByName: 'الترحيب للعميل القديم',
    greetingByNameHint: 'لما العميل يكون كلم قبل كده ونعرف اسمه. {{caller_name}} مكان اسمه.',
    prompt: 'الـprompt',
    usedVars: 'المتغيرات المستخدمة:',
    unknownVar: 'مش متعرف',
    unusedVar: 'مش مستخدم',
    varsTitle: '🔤 المتغيرات',
    varsLead: 'قيمة كل متغير بتتحط مكان {{اسمه}} في الـprompt وقت المكالمة.',
    insert: 'حط في الـprompt',
    addVar: '➕ متغير جديد',
    newKey: 'اسم المتغير (إنجليزي، مثلاً: branch_address)',
    newValue: 'القيمة',
    newHint: 'وصف قصير (اختياري)',
    add: 'ضيف',
    badKey: 'اسم المتغير لازم يكون حروف إنجليزي صغيرة وأرقام و _ ويبدأ بحرف',
    reservedKey: 'الاسم ده محجوز لمتغير جاهز',
    dupKey: 'في متغير بنفس الاسم',
    builtinTitle: '🔒 متغيرات جاهزة (بتتملى لوحدها)',
    runtimeTitle: '⏱️ متغيرات وقت المكالمة',
    runtimeValue: 'بتتحسب وقت المكالمة',
    catalogTitle: { menu: '📋 المنيو (أسعار ثابتة)', products: '🛍️ المنتجات (أسعار ثابتة)', services: '🩺 الخدمات والأسعار (ثابتة)' },
    catalogToggle: 'النشاط ليه أسعار ثابتة',
    catalogHint: {
      menu: 'الموظف بياخد الطلبات من المنيو ده: بيضيف الأصناف، والإجمالي بيتحسب على السيرفر، والطلب بيظهر في «سجل الطلبات».',
      products: 'الموظف بياخد الطلبات من قايمة المنتجات دي: بيضيف المنتجات، والإجمالي بيتحسب على السيرفر، والطلب بيظهر في «سجل الطلبات».',
      services: 'الموظف بيقول أسعار الخدمات دي بالظبط وبيحجزها؛ الحجز بيتسجل ومعاه الخدمة وسعرها من القايمة دي.',
    },
    fixedNote: '🔒 دي أسعار ثابتة: إنت بس اللي تقدر تغيرها من هنا. الموظف بيقولها زي ما هي، ومايقدرش يغيرها ولا يعمل خصم ولا يقول سعر لحاجة مش هنا. «اكتب الـprompt تاني» مش بيغيرها.',
    catalogKind: 'نوع القايمة',
    kindNames: { menu: 'منيو (مطعم/كافيه)', products: 'منتجات (محل/صيدلية/سوبر ماركت)', services: 'خدمات بتتحجز (عيادة/صالون/صيانة...)' },
    itemMaxPrice: 'لحد (لو رينج)',
    itemOptions: 'اختيارات (اختيار=سعر، ...)',
    itemId: 'id',
    itemName: 'الاسم',
    itemCategory: 'القسم',
    itemPrice: 'السعر',
    itemSizes: 'أحجام (حجم=سعر، ...)',
    addItem: '➕ صنف',
    offersDelivery: 'فيه توصيل',
    deliveryFee: 'رسوم التوصيل',
    minOrder: 'الحد الأدنى للطلب',
    etaDelivery: 'وقت التوصيل (دقيقة)',
    etaPickup: 'وقت الاستلام (دقيقة)',
    areas: 'مناطق التوصيل (افصل بفاصلة)',
    areasHint: 'سيبها فاضية لو بتوصل لأي مكان.',
    openingHours: 'مواعيد الشغل (بتظهر في المنيو)',
    rulesTitle: '🔒 قواعد السيستم (بتتضاف تلقائياً بعد الـprompt ومش بتتعدل)',
    regenerate: '✨ اكتب الـprompt من جديد',
    regenerateConfirm: 'الـAI هيكتب prompt جديد ومتغيرات جديدة، وتعديلاتك عليهم هتضيع (قايمة الأسعار هتفضل زي ما هي). متأكد؟',
    save: '💾 احفظ وابدأ مكالمة',
    saving: 'بيتحفظ...',
    saveFailed: 'مقدرناش نحفظ',
    fixUnknown: (keys: string) => `الـprompt فيه متغيرات مش متعرفة: ${keys}. ضيفها في قايمة المتغيرات أو شيلها من الـprompt.`,
    needAgent: 'اكتب اسم الموظف وجملة الترحيب',
    wrongPasscode: 'كود الديمو غلط',
    tooMany: 'طلبات كتير ورا بعض، استنى شوية وجرب تاني',
    editing: (name: string) => `بتعدّل: ${name}`,
    loadFailed: 'مقدرناش نفتح النشاط ده',
    businessTypes: [
      ['restaurant', 'مطعم / كافيه'],
      ['clinic', 'عيادة / مركز طبي'],
      ['pharmacy', 'صيدلية'],
      ['salon', 'صالون / تجميل'],
      ['shop', 'محل / متجر'],
      ['supermarket', 'سوبر ماركت'],
      ['real_estate', 'عقارات'],
      ['car_service', 'صيانة عربيات'],
      ['education', 'تعليم / كورسات'],
      ['travel', 'سياحة / فنادق'],
      ['other', 'حاجة تانية'],
    ],
  },
  en: {
    steps: ['Business', 'Documents', 'Real calls', 'Write the prompt', 'Review & save'],
    s1Title: 'Tell us about your business',
    s1Lead: 'Its name and type, the language of the calls, and a short description of what you do. Type the description or upload it as a file.',
    name: 'Business / shop name',
    type: 'Type of business',
    typeOther: 'Type of business',
    language: 'Call language',
    langAr: 'Egyptian Arabic',
    langEn: 'English',
    langHint: 'The agent answers callers in this language, and the prompt is written in it.',
    description: 'Description',
    descriptionPh: 'What do you do? What do you sell or what services do you offer? Hours, branches, prices, policies...',
    s2Title: 'Documents about your business',
    s2Lead: 'Anything that explains what you do: price lists, a menu, a catalog, FAQs, the return policy, offers... Upload files or type. This step is optional.',
    docsText: 'Or type here',
    docsPh: 'For example: prices, services, the questions customers always ask and their answers...',
    s3Title: 'Samples of real calls',
    s3Lead: 'Calls that really happened between your staff and customers, so the AI learns your style and what customers ask most. Upload recordings (they are transcribed) or call transcripts, or type them. Optional, but it makes a big difference.',
    callsText: 'Or type / paste a call',
    callsPh: 'Customer: Hi, do you have an appointment tomorrow?\nStaff: Yes, what time suits you? ...',
    drop: '📎 Drop files here or click to choose',
    dropDocs: 'PDF, Word (DOCX) or TXT — up to 8 MB per file',
    dropCalls: 'Recordings (MP3 / WAV / M4A) or PDF / DOCX / TXT — up to 8 MB per file',
    reading: 'Reading...',
    transcribing: 'Transcribing...',
    remove: 'Remove',
    chars: (n: number) => `${n.toLocaleString('en-GB')} characters`,
    fileErrors: {
      unsupported_type: 'This file type is not supported',
      no_text_in_pdf: 'This PDF has no text (it may be a scanned image)',
      empty: 'The file is empty',
      transcription_failed: "Couldn't transcribe the recording",
      unreadable: "Couldn't read the file",
      file_too_large: 'The file is larger than 8 MB',
      too_large: 'The files are too large',
      failed: 'Upload failed',
    } as Record<string, string>,
    kinds: { pdf: 'PDF', docx: 'Word', text: 'Text', audio: '🎙️ Recording', typed: 'Typed' } as Record<string, string>,
    back: '← Back',
    next: 'Next →',
    skip: 'Next →',
    generate: '✨ Write the prompt',
    startOver: 'Start over',
    startOverConfirm: 'This clears everything in this form. Are you sure?',
    needName: 'Enter the business name',
    needType: 'Choose the type of business',
    waitUploads: 'Wait for the files to finish',
    genTitle: 'The AI is reading your business details and writing the prompt...',
    genSub: 'This can take a minute or two.',
    genFailed: "Couldn't write the prompt",
    retry: '🔄 Try again',
    s5Title: 'Review and edit the prompt',
    s5Lead: 'This is what the agent follows on calls. Anything between {{ }} is a variable: its value is set in the list below and put in its place during the call. Change values there instead of hunting for them in the prompt.',
    truncated: 'There was a lot of material, so part of it was cut before the AI read it. Check that nothing important is missing.',
    notGenerated: 'The prompt has not been written yet. Go back to step 3 and press "Write the prompt".',
    agentName: 'Agent name',
    greeting: 'Greeting',
    greetingHint: 'Said word for word the moment the call starts.',
    greetingByName: 'Greeting for a returning caller',
    greetingByNameHint: 'When the caller has called before and we know their name. {{caller_name}} is where the name goes.',
    prompt: 'Prompt',
    usedVars: 'Variables used:',
    unknownVar: 'not defined',
    unusedVar: 'not used',
    varsTitle: '🔤 Variables',
    varsLead: 'Each value replaces its {{name}} in the prompt during the call.',
    insert: 'Insert in prompt',
    addVar: '➕ New variable',
    newKey: 'Variable name (e.g. branch_address)',
    newValue: 'Value',
    newHint: 'Short description (optional)',
    add: 'Add',
    badKey: 'Use lowercase letters, digits and _, starting with a letter',
    reservedKey: 'This name is taken by a built-in variable',
    dupKey: 'A variable with this name already exists',
    builtinTitle: '🔒 Built-in variables (filled automatically)',
    runtimeTitle: '⏱️ Call-time variables',
    runtimeValue: 'Filled in during the call',
    catalogTitle: { menu: '📋 Menu (fixed prices)', products: '🛍️ Products (fixed prices)', services: '🩺 Services & prices (fixed)' },
    catalogToggle: 'The business has fixed prices',
    catalogHint: {
      menu: 'The agent takes orders from this menu: it adds items, the server works out the total, and the order shows in Order history.',
      products: 'The agent takes orders from this product list: it adds products, the server works out the total, and the order shows in Order history.',
      services: 'The agent quotes these prices exactly and books the services; each booking is saved with the service and its price from this list.',
    },
    fixedNote: '🔒 These prices are fixed: only you can change them, here. The agent quotes them as they are; it can\'t change them, give discounts, or quote a price for anything not listed. "Write the prompt again" leaves them as they are.',
    catalogKind: 'Kind of list',
    kindNames: { menu: 'Menu (restaurant / café)', products: 'Products (shop / pharmacy / supermarket)', services: 'Booked services (clinic / salon / repairs...)' },
    itemMaxPrice: 'Up to (if a range)',
    itemOptions: 'Options (option=price, ...)',
    itemId: 'id',
    itemName: 'Name',
    itemCategory: 'Category',
    itemPrice: 'Price',
    itemSizes: 'Sizes (size=price, ...)',
    addItem: '➕ Item',
    offersDelivery: 'Offers delivery',
    deliveryFee: 'Delivery fee',
    minOrder: 'Minimum order',
    etaDelivery: 'Delivery time (min)',
    etaPickup: 'Pickup time (min)',
    areas: 'Delivery areas (comma-separated)',
    areasHint: 'Leave empty if you deliver anywhere.',
    openingHours: 'Opening hours (shown on the Menu tab)',
    rulesTitle: '🔒 System rules (added after the prompt automatically; not editable)',
    regenerate: '✨ Write the prompt again',
    regenerateConfirm: 'The AI will write a new prompt and new variables, and your edits to them will be lost (the price list stays as it is). Are you sure?',
    save: '💾 Save and start a call',
    saving: 'Saving...',
    saveFailed: "Couldn't save",
    fixUnknown: (keys: string) => `The prompt uses undefined variables: ${keys}. Add them to the variables list or remove them from the prompt.`,
    needAgent: 'Enter the agent name and the greeting',
    wrongPasscode: 'Wrong demo code',
    tooMany: 'Too many requests in a row, wait a bit and try again',
    editing: (name: string) => `Editing: ${name}`,
    loadFailed: "Couldn't open this business",
    businessTypes: [
      ['restaurant', 'Restaurant / café'],
      ['clinic', 'Clinic / medical center'],
      ['pharmacy', 'Pharmacy'],
      ['salon', 'Salon / beauty'],
      ['shop', 'Shop / store'],
      ['supermarket', 'Supermarket'],
      ['real_estate', 'Real estate'],
      ['car_service', 'Car service'],
      ['education', 'Education / courses'],
      ['travel', 'Travel / hotel'],
      ['other', 'Something else'],
    ],
  },
};
const w = () => (isEnglish() ? W.en : W.ar);

// ---- Draft ----

const DRAFT_KEY = 'business-draft';
const emptyDraft = (): Draft => ({
  editingId: null,
  step: 1,
  name: '',
  businessType: '',
  businessTypeOther: '',
  language: isEnglish() ? 'en' : 'ar',
  description: '',
  descriptionFiles: [],
  documents: [],
  documentsText: '',
  sampleCalls: [],
  callsText: '',
  generated: false,
  truncated: false,
  agentName: '',
  greeting: '',
  greetingByName: '',
  promptTemplate: '',
  variables: [],
  catalog: null,
});

function loadDraft(): Draft {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (raw) return { ...emptyDraft(), ...JSON.parse(raw) };
  } catch {
    /* ignore a broken draft */
  }
  return emptyDraft();
}

let draft: Draft = loadDraft();
const uploads: Record<DocField, Upload[]> = { descriptionFiles: [], documents: [], sampleCalls: [] };
let generating = false;
let genError = '';
let saving = false;
let host: WizardHost;
let root: HTMLElement;

/**
 * Replaces the whole draft (new business, edit another one, start over, after saving).
 * Pending uploads belong to the old draft: they are dropped, and an upload still running
 * sees that its draft is gone and discards its text, so nothing from one business ends up
 * in another.
 */
function replaceDraft(next: Draft) {
  draft = next;
  uploads.descriptionFiles = [];
  uploads.documents = [];
  uploads.sampleCalls = [];
  genError = '';
  saveError = '';
  stepError = '';
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function persist() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {
      /* too large for sessionStorage: the draft just isn't kept across reloads */
    }
  }, 300);
}

/** The business type as sent to the AI and saved: the label, or what was typed for "other". */
function businessTypeLabel(): string {
  if (draft.businessType === 'other') return draft.businessTypeOther.trim();
  const all = [...W.ar.businessTypes, ...W.en.businessTypes];
  const lang = draft.language === 'en' ? W.en : W.ar;
  return lang.businessTypes.find(([k]) => k === draft.businessType)?.[1] ?? all.find(([k]) => k === draft.businessType)?.[1] ?? draft.businessType;
}

const typedDoc = (name: string, text: string): Doc[] => (text.trim() ? [{ name, kind: 'typed', text: text.trim() }] : []);
const allDocuments = () => [...draft.descriptionFiles, ...draft.documents, ...typedDoc(isEnglish() ? 'Typed notes' : 'ملاحظات مكتوبة', draft.documentsText)];
const allCalls = () => [...draft.sampleCalls, ...typedDoc(isEnglish() ? 'Typed call' : 'مكالمة مكتوبة', draft.callsText)];

// ---- Server calls ----

async function api(path: string, init: RequestInit & { json?: unknown } = {}): Promise<{ ok: boolean; status: number; data: any }> {
  const passcode = await host.getPasscode();
  if (passcode === null) return { ok: false, status: 401, data: { error: 'wrong_passcode' } };
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-demo-passcode': passcode, ...(init.headers ?? {}) },
    ...(init.json !== undefined && { body: JSON.stringify(init.json) }),
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = { error: `HTTP ${res.status}` };
  }
  if (res.status === 401) sessionStorage.removeItem('demo-passcode');
  return { ok: res.ok, status: res.status, data };
}

function errorMessage(r: { status: number; data: any }, fallback: string): string {
  if (r.status === 401) return w().wrongPasscode;
  if (r.status === 429) return w().tooMany;
  return `${fallback}${r.data?.message ? `: ${r.data.message}` : r.data?.error ? ` (${r.data.error})` : ''}`;
}

const MAX_FILE_BYTES = 8 * 1024 * 1024;

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function uploadFiles(field: DocField, files: FileList | File[]) {
  for (const file of Array.from(files)) {
    const up: Upload = { id: crypto.randomUUID(), name: file.name, status: 'busy' };
    const owner = draft; // the draft this file was dropped into
    uploads[field].push(up);
    const fail = (error: string) => {
      up.status = 'failed';
      up.error = error;
    };
    render();
    void (async () => {
      try {
        if (file.size > MAX_FILE_BYTES) return fail('file_too_large');
        const data = await readBase64(file);
        const r = await api('/api/business-extract', {
          method: 'POST',
          json: { language: draft.language, files: [{ name: file.name, mime: file.type, data }] },
        });
        if (!r.ok) return fail(r.status === 401 ? 'wrong_passcode' : r.data?.error ?? 'failed');
        const got: Doc | undefined = r.data.files?.[0];
        if (!got) return fail(r.data.failed?.[0]?.error ?? 'failed');
        if (draft !== owner) return; // the form moved on to another business meanwhile
        draft[field].push({ name: got.name, kind: got.kind, text: got.text });
        uploads[field] = uploads[field].filter((u) => u !== up);
        persist();
      } catch (err) {
        console.error('upload failed', err);
        fail('failed');
      } finally {
        render();
      }
    })();
  }
}

const anyUploadBusy = () => Object.values(uploads).some((l) => l.some((u) => u.status === 'busy'));

async function generate() {
  generating = true;
  genError = '';
  draft.step = 4;
  render();
  const owner = draft;
  const r = await api('/api/business-generate', {
    method: 'POST',
    json: {
      name: draft.name.trim(),
      businessType: businessTypeLabel(),
      businessTypeKey: draft.businessType,
      language: draft.language,
      description: draft.description,
      documents: allDocuments(),
      sampleCalls: allCalls(),
    },
  }).catch((err) => ({ ok: false, status: 0, data: { message: String(err) } }));
  generating = false;
  if (draft !== owner) return render(); // another business was opened meanwhile: not for it
  if (!r.ok) {
    genError = errorMessage(r, w().genFailed);
    render();
    return;
  }
  const g = r.data;
  // The price list is the owner's fixed data: once there is one, writing the prompt again
  // doesn't replace it. Only the first draft is filled in from the material.
  const keepCatalog = draft.generated && draft.catalog !== null && draft.catalog.items.length > 0;
  Object.assign(draft, {
    generated: true,
    truncated: Boolean(g.truncated),
    agentName: g.agentName,
    greeting: g.greeting,
    greetingByName: g.greetingByName,
    promptTemplate: g.promptTemplate,
    variables: g.variables,
    catalog: keepCatalog ? draft.catalog : g.catalog,
    step: 5,
  });
  persist();
  render();
}

let saveError = '';
async function save() {
  saveError = '';
  const unknown = unknownKeys(draft.promptTemplate, draft.variables);
  if (unknown.length) saveError = w().fixUnknown(unknown.map((k) => `{{${k}}}`).join(', '));
  else if (!draft.agentName.trim() || !draft.greeting.trim()) saveError = w().needAgent;
  if (saveError) return render();
  saving = true;
  render();
  const body = {
    name: draft.name.trim(),
    businessType: businessTypeLabel(),
    language: draft.language,
    agentName: draft.agentName.trim(),
    greeting: draft.greeting.trim(),
    greetingByName: draft.greetingByName.trim(),
    description: draft.description,
    documents: [...draft.descriptionFiles, ...draft.documents, ...typedDoc(isEnglish() ? 'Typed notes' : 'ملاحظات مكتوبة', draft.documentsText)],
    sampleCalls: allCalls(),
    promptTemplate: draft.promptTemplate,
    variables: draft.variables,
    catalog: draft.catalog,
  };
  const r = await api(draft.editingId ? `/api/businesses?id=${encodeURIComponent(draft.editingId)}` : '/api/businesses', {
    method: draft.editingId ? 'PUT' : 'POST',
    json: body,
  }).catch((err) => ({ ok: false, status: 0, data: { message: String(err) } }));
  saving = false;
  if (!r.ok) {
    saveError = errorMessage(r, w().saveFailed);
    render();
    return;
  }
  const id: string = r.data.business.id;
  replaceDraft(emptyDraft());
  sessionStorage.removeItem(DRAFT_KEY);
  render();
  host.onSaved(id);
}

// ---- Rendering ----

const field = (label: string, input: string, opts: { required?: boolean; hint?: string } = {}) =>
  `<label class="f"><span>${esc(label)}${opts.required ? ' <span class="req">*</span>' : ''}</span>${input}${opts.hint ? `<span class="hint">${esc(opts.hint)}</span>` : ''}</label>`;

const promptDir = () => (draft.language === 'en' ? 'ltr' : 'rtl');

function docsList(field: DocField): string {
  const L = w();
  const done = draft[field]
    .map(
      (d, i) => `
      <details class="doc">
        <summary>📄 <span>${esc(d.name)}</span> <span class="meta">${esc(L.kinds[d.kind] ?? d.kind)} · ${esc(L.chars(d.text.length))}</span>
          <button type="button" class="btn-ghost btn-small x" data-remove-doc="${field}:${i}">✕ ${esc(L.remove)}</button></summary>
        <pre dir="auto">${esc(d.text)}</pre>
      </details>`,
    )
    .join('');
  const pending = uploads[field]
    .map((u) =>
      u.status === 'busy'
        ? `<div class="doc busy"><summary><span class="spinner"></span> ${esc(u.name)} <span class="meta">${esc(/\.(mp3|wav|m4a|ogg|webm|flac|aac|mp4)$/i.test(u.name) ? L.transcribing : L.reading)}</span></summary></div>`
        : `<div class="doc failed"><summary>⚠️ ${esc(u.name)} <span class="meta">${esc(L.fileErrors[u.error ?? 'failed'] ?? u.error ?? '')}</span>
            <button type="button" class="btn-ghost btn-small x" data-dismiss-upload="${field}:${u.id}">✕</button></summary></div>`,
    )
    .join('');
  return `<div class="docs">${done}${pending}</div>`;
}

const dropZone = (field: DocField, accept: string, hint: string) => `
  <label class="drop" data-drop="${field}">
    <input type="file" multiple accept="${accept}" data-upload="${field}" />
    <div>${esc(w().drop)}</div><div class="hint">${esc(hint)}</div>
  </label>${docsList(field)}`;

const DOC_ACCEPT = '.pdf,.docx,.txt,.md,.csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain';
const CALL_ACCEPT = `${DOC_ACCEPT},audio/*,.mp3,.wav,.m4a,.ogg,.webm`;

function stepsBar(): string {
  return `<ol class="wiz-steps">${w()
    .steps.map((s, i) => {
      const n = i + 1;
      const cls = n === draft.step ? 'now' : n < draft.step || (n === 5 && draft.generated) ? 'done' : '';
      return `<li class="${cls}">${n}. ${esc(s)}</li>`;
    })
    .join('')}</ol>`;
}

function step1(): string {
  const L = w();
  const types = L.businessTypes.map(([k, label]) => `<option value="${k}"${draft.businessType === k ? ' selected' : ''}>${esc(label)}</option>`).join('');
  return `
    <section class="card">
      <h2>${esc(L.s1Title)}</h2>
      <p class="lead">${esc(L.s1Lead)}</p>
      ${field(L.name, `<input type="text" dir="auto" maxlength="100" data-bind="name" value="${esc(draft.name)}" />`, { required: true })}
      <div class="row2">
        ${field(L.type, `<select data-bind="businessType"><option value="" disabled${draft.businessType ? '' : ' selected'}>—</option>${types}</select>`, { required: true })}
        ${draft.businessType === 'other' ? field(L.typeOther, `<input type="text" dir="auto" maxlength="60" data-bind="businessTypeOther" value="${esc(draft.businessTypeOther)}" />`, { required: true }) : '<div></div>'}
      </div>
      <div class="f"><span>${esc(L.language)} <span class="req">*</span></span>
        <span class="seg">
          <button type="button" data-lang="ar" class="${draft.language === 'ar' ? 'on' : ''}">${esc(L.langAr)}</button>
          <button type="button" data-lang="en" class="${draft.language === 'en' ? 'on' : ''}">${esc(L.langEn)}</button>
        </span>
        <span class="hint">${esc(L.langHint)}</span>
      </div>
      ${field(L.description, `<textarea dir="auto" rows="6" maxlength="20000" data-bind="description" placeholder="${esc(L.descriptionPh)}">${esc(draft.description)}</textarea>`)}
      ${dropZone('descriptionFiles', DOC_ACCEPT, L.dropDocs)}
    </section>`;
}

function step2(): string {
  const L = w();
  return `
    <section class="card">
      <h2>${esc(L.s2Title)}</h2>
      <p class="lead">${esc(L.s2Lead)}</p>
      ${dropZone('documents', DOC_ACCEPT, L.dropDocs)}
      <div style="height:14px"></div>
      ${field(L.docsText, `<textarea dir="auto" rows="7" data-bind="documentsText" placeholder="${esc(L.docsPh)}">${esc(draft.documentsText)}</textarea>`)}
    </section>`;
}

function step3(): string {
  const L = w();
  return `
    <section class="card">
      <h2>${esc(L.s3Title)}</h2>
      <p class="lead">${esc(L.s3Lead)}</p>
      ${dropZone('sampleCalls', CALL_ACCEPT, L.dropCalls)}
      <div style="height:14px"></div>
      ${field(L.callsText, `<textarea dir="auto" rows="8" data-bind="callsText" placeholder="${esc(L.callsPh)}">${esc(draft.callsText)}</textarea>`)}
    </section>`;
}

function step4(): string {
  const L = w();
  if (generating) {
    return `<section class="card gen-wait"><div class="spinner"></div><h2>${esc(L.genTitle)}</h2><p class="lead">${esc(L.genSub)}</p></section>`;
  }
  return `<section class="card gen-wait"><h2>⚠️ ${esc(genError || L.genFailed)}</h2>
    <button type="button" class="btn-primary" data-act="generate">${esc(L.retry)}</button></section>`;
}

function chipsHtml(): string {
  const L = w();
  const used = templateKeys(draft.promptTemplate);
  const defined = new Set(draft.variables.map((v) => v.key));
  const chips = used.map((k) => {
    const bad = !defined.has(k) && !RESERVED_KEYS.has(k);
    return `<span class="chip${bad ? ' bad' : ''}" title="${bad ? esc(L.unknownVar) : ''}">{{${esc(k)}}}${bad ? ` · ${esc(L.unknownVar)}` : ''}</span>`;
  });
  const unused = draft.variables
    .filter((v) => !used.includes(v.key))
    .map((v) => `<span class="chip unused">{{${esc(v.key)}}} · ${esc(L.unusedVar)}</span>`);
  return `<span class="hint">${esc(L.usedVars)}</span> ${[...chips, ...unused].join('')}`;
}

function variablesHtml(): string {
  const L = w();
  return draft.variables
    .map(
      (v, i) => `
      <div class="var">
        <div class="var-head"><code>{{${esc(v.key)}}}</code>
          <span class="acts">
            <button type="button" class="btn-ghost btn-small" data-insert="${esc(v.key)}">${esc(L.insert)}</button>
            <button type="button" class="btn-ghost btn-small" data-remove-var="${i}">✕</button>
          </span>
        </div>
        <textarea dir="auto" rows="${Math.min(6, Math.max(1, Math.ceil(v.value.length / 80)))}" data-var="${i}">${esc(v.value)}</textarea>
        ${v.hint ? `<span class="hint">💡 ${esc(v.hint)}</span>` : ''}
      </div>`,
    )
    .join('');
}

function readOnlyVars(): string {
  const L = w();
  const lang = isEnglish() ? 'en' : 'ar';
  const builtinValue: Record<string, string> = {
    business_name: draft.name,
    business_type: businessTypeLabel(),
    agent_name: draft.agentName,
    greeting: draft.greeting,
  };
  const row = (key: string, value: string, hint: string) => `
    <div class="var ro"><div class="var-head"><code>{{${esc(key)}}}</code>
      <span class="acts"><button type="button" class="btn-ghost btn-small" data-insert="${esc(key)}">${esc(L.insert)}</button></span></div>
      <div dir="auto" style="font-size:.86rem">${esc(value)}</div><span class="hint">💡 ${esc(hint)}</span></div>`;
  return `
    <h3 style="margin-top:18px">${esc(L.builtinTitle)}</h3>
    <div class="vars">${BUILTIN_VARIABLES.map((v) => row(v.key, builtinValue[v.key] ?? '', v.hint[lang])).join('')}</div>
    <h3 style="margin-top:18px">${esc(L.runtimeTitle)}</h3>
    <div class="vars">${RUNTIME_VARIABLES.map((v) => row(v.key, L.runtimeValue, v.hint[lang])).join('')}</div>
    <p class="hint">📞 ${esc(CALLER_INFO_HINT[lang])}</p>`;
}

const sizesText = (m: MenuItem) => (m.sizes ? Object.entries(m.sizes).map(([s, p]) => `${s}=${p}`).join(', ') : '');

/** The price list's kind: the one for the business type picked in step 1, else what's set. */
const draftKind = (): CatalogKind => kindForBusinessType(draft.businessType) ?? draft.catalog?.kind ?? 'products';

function catalogHtml(): string {
  const L = w();
  const c = draft.catalog;
  const kind: CatalogKind = c?.kind ?? draftKind();
  const services = kind === 'services';
  const toggle = `<label class="check"><input type="checkbox" data-act="toggle-catalog"${c ? ' checked' : ''} /> ${esc(L.catalogToggle)}</label><p class="hint">${esc(L.catalogHint[kind])}</p>`;
  if (!c) return toggle;
  const kindSel = field(
    L.catalogKind,
    `<select data-cat="kind">${CATALOG_KINDS.map((k) => `<option value="${k}"${k === kind ? ' selected' : ''}>${esc(L.kindNames[k])}</option>`).join('')}</select>`,
  );
  const rows = c.items
    .map(
      (m, i) => `<tr>
        <td><input type="text" dir="ltr" data-item="${i}:id" value="${esc(m.id)}" style="width:110px" /></td>
        <td><input type="text" dir="auto" data-item="${i}:name" value="${esc(m.name)}" /></td>
        <td><input type="text" dir="auto" data-item="${i}:category" value="${esc(m.category)}" style="width:120px" /></td>
        <td><input type="number" min="0" data-item="${i}:price" value="${m.sizes ? '' : esc(m.price ?? '')}" style="width:90px" /></td>
        ${services ? `<td><input type="number" min="0" data-item="${i}:maxPrice" value="${m.sizes ? '' : esc(m.maxPrice ?? '')}" style="width:90px" /></td>` : ''}
        <td><input type="text" dir="auto" data-item="${i}:sizes" value="${esc(sizesText(m))}" placeholder="${services ? 'session=300, package=1200' : 'small=40, large=60'}" /></td>
        <td><button type="button" class="btn-ghost btn-small" data-remove-item="${i}">✕</button></td>
      </tr>`,
    )
    .join('');
  const num = (label: string, key: string, value: number) =>
    field(label, `<input type="number" min="0" data-cat="${key}" value="${esc(value)}" />`);
  const head = `<th>${esc(L.itemId)}</th><th>${esc(L.itemName)}</th><th>${esc(L.itemCategory)}</th><th>${esc(L.itemPrice)}</th>${services ? `<th>${esc(L.itemMaxPrice)}</th>` : ''}<th>${esc(services ? L.itemOptions : L.itemSizes)}</th><th></th>`;
  const list = `${toggle}
    <p class="notice">${esc(L.fixedNote)}</p>
    ${kindSel}
    <div class="cat-wrap"><table class="cat-table">
      <thead><tr>${head}</tr></thead>
      <tbody>${rows}</tbody></table></div>
    <button type="button" class="btn-ghost btn-small" data-act="add-item" style="margin:8px 0 16px">${esc(L.addItem)}</button>`;
  // Services are booked, not delivered or ordered: no delivery, minimum or ready times.
  if (services) return `${list}
    ${field(L.openingHours, `<input type="text" dir="auto" data-cat="openingHours" value="${esc(c.openingHours)}" />`)}`;
  return `${list}
    <label class="check"><input type="checkbox" data-cat="offersDelivery"${c.offersDelivery ? ' checked' : ''} /> ${esc(L.offersDelivery)}</label>
    <div class="row3">
      ${c.offersDelivery ? num(L.deliveryFee, 'deliveryFee', c.deliveryFee) : ''}
      ${num(L.minOrder, 'minOrder', c.minOrder)}
      ${c.offersDelivery ? num(L.etaDelivery, 'eta.delivery', c.eta.delivery) : ''}
      ${num(L.etaPickup, 'eta.pickup', c.eta.pickup)}
    </div>
    ${c.offersDelivery ? field(L.areas, `<input type="text" dir="auto" data-cat="deliveryAreas" value="${esc(c.deliveryAreas.join(', '))}" />`, { hint: L.areasHint }) : ''}
    ${field(L.openingHours, `<input type="text" dir="auto" data-cat="openingHours" value="${esc(c.openingHours)}" />`)}`;
}

function rulesText(): string {
  return systemRules({ language: draft.language, greeting: draft.greeting, catalog: draft.catalog }, 'pipeline').trim();
}

function step5(): string {
  const L = w();
  if (!draft.generated) return `<section class="card"><p class="notice">${esc(L.notGenerated)}</p></section>`;
  return `
    <section class="card">
      <h2>${esc(L.s5Title)}</h2>
      <p class="lead">${esc(L.s5Lead)}</p>
      ${draft.truncated ? `<p class="notice">⚠️ ${esc(L.truncated)}</p>` : ''}
      <div class="row2">
        ${field(L.agentName, `<input type="text" dir="auto" maxlength="40" data-bind="agentName" value="${esc(draft.agentName)}" />`, { required: true })}
        <div></div>
      </div>
      ${field(L.greeting, `<textarea dir="${promptDir()}" rows="2" maxlength="400" data-bind="greeting">${esc(draft.greeting)}</textarea>`, { required: true, hint: L.greetingHint })}
      ${field(L.greetingByName, `<textarea dir="${promptDir()}" rows="2" maxlength="400" data-bind="greetingByName">${esc(draft.greetingByName)}</textarea>`, { hint: L.greetingByNameHint })}
      <label class="f"><span>${esc(L.prompt)} <span class="req">*</span></span>
        <textarea class="prompt" dir="${promptDir()}" data-bind="promptTemplate" id="wiz-prompt">${esc(draft.promptTemplate)}</textarea>
      </label>
      <div class="chips" id="wiz-chips">${chipsHtml()}</div>
    </section>

    <section class="card">
      <h3>${esc(L.varsTitle)}</h3>
      <p class="hint" style="margin:-6px 0 12px">${esc(L.varsLead)}</p>
      <div class="vars" id="wiz-vars">${variablesHtml()}</div>
      <details style="margin-top:12px">
        <summary class="btn-ghost btn-small" style="display:inline-flex;cursor:pointer;border-radius:999px">${esc(L.addVar)}</summary>
        <div class="var" style="margin-top:10px">
          <div class="row2">
            <input type="text" dir="ltr" id="new-var-key" placeholder="${esc(L.newKey)}" maxlength="40" />
            <input type="text" dir="auto" id="new-var-hint" placeholder="${esc(L.newHint)}" maxlength="400" />
          </div>
          <textarea dir="auto" rows="2" id="new-var-value" placeholder="${esc(L.newValue)}" style="margin-top:8px"></textarea>
          <div class="wiz-actions" style="margin-top:8px"><span class="err" id="new-var-err"></span>
            <button type="button" class="btn-ghost btn-small" data-act="add-var">${esc(L.add)}</button></div>
        </div>
      </details>
      ${readOnlyVars()}
    </section>

    <section class="card">
      <h3 id="wiz-catalog-title">${esc(L.catalogTitle[draft.catalog?.kind ?? draftKind()])}</h3>
      <div id="wiz-catalog">${catalogHtml()}</div>
    </section>

    <section class="card">
      <details class="rules" id="wiz-rules"><summary>${esc(L.rulesTitle)}</summary><pre dir="${promptDir()}">${esc(rulesText())}</pre></details>
    </section>`;
}

function actions(): string {
  const L = w();
  const s = draft.step;
  const back = s > 1 && !generating ? `<button type="button" class="btn-ghost" data-act="back">${esc(L.back)}</button>` : '';
  let main = '';
  if (s === 1) main = `<button type="button" class="btn-primary" data-act="next">${esc(L.next)}</button>`;
  if (s === 2) main = `<button type="button" class="btn-primary" data-act="next">${esc(draft.documents.length || draft.documentsText.trim() ? L.next : L.skip)}</button>`;
  if (s === 3) main = `<button type="button" class="btn-primary" data-act="generate">${esc(L.generate)}</button>`;
  if (s === 5 && draft.generated) {
    main = `<button type="button" class="btn-ghost" data-act="regenerate">${esc(L.regenerate)}</button>
      <button type="button" class="btn-go" data-act="save"${saving ? ' disabled' : ''}>${esc(saving ? L.saving : L.save)}</button>`;
  }
  const startOver = s !== 4 ? `<button type="button" class="btn-ghost btn-small" data-act="start-over">${esc(L.startOver)}</button>` : '';
  return `<div class="wiz-actions">${back}<span class="grow"></span><span class="err" id="wiz-err">${esc(stepError || (s === 5 ? saveError : ''))}</span>${startOver}${main}</div>`;
}

let stepError = '';

function render() {
  if (!root) return;
  const L = w();
  const body = [step1, step2, step3, step4, step5][draft.step - 1]?.() ?? '';
  root.innerHTML = `<div class="wiz">
    ${draft.editingId ? `<p class="notice">✏️ ${esc(L.editing(draft.name))}</p>` : ''}
    ${stepsBar()}${body}${actions()}</div>`;
}

// ---- Events (delegated, so re-rendering doesn't need re-binding) ----

function setStep(n: number) {
  stepError = '';
  draft.step = n;
  persist();
  render();
  root.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function validateStep1(): string {
  if (!draft.name.trim()) return w().needName;
  if (!draft.businessType || (draft.businessType === 'other' && !draft.businessTypeOther.trim())) return w().needType;
  return '';
}

function refreshChips() {
  const el = root.querySelector('#wiz-chips');
  if (el) el.innerHTML = chipsHtml();
}

function refreshRules() {
  const pre = root.querySelector('#wiz-rules pre');
  if (pre) pre.textContent = rulesText();
}

function insertAtCursor(key: string) {
  const ta = root.querySelector<HTMLTextAreaElement>('#wiz-prompt');
  if (!ta) return;
  const text = `{{${key}}}`;
  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? start;
  ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
  ta.focus();
  ta.selectionStart = ta.selectionEnd = start + text.length;
  draft.promptTemplate = ta.value;
  persist();
  refreshChips();
}

function parseSizes(text: string): Record<string, number> | null {
  const sizes: Record<string, number> = {};
  for (const part of text.split(/[,،]/)) {
    const [s, p] = part.split('=').map((x) => x?.trim());
    if (s && p !== undefined && p !== '' && Number.isFinite(Number(p))) sizes[s] = Number(p);
  }
  return Object.keys(sizes).length ? sizes : null;
}

function refreshCatalog() {
  const el = root.querySelector('#wiz-catalog');
  if (el) el.innerHTML = catalogHtml();
  const title = root.querySelector('#wiz-catalog-title');
  if (title) title.textContent = w().catalogTitle[draft.catalog?.kind ?? draftKind()];
}

function setCatalogKind(kind: CatalogKind) {
  const c = draft.catalog;
  if (!c) return;
  c.kind = kind;
  if (kind === 'services') {
    c.offersDelivery = false;
    c.minOrder = 0;
    c.deliveryAreas = [];
  } else {
    for (const m of c.items) delete m.maxPrice; // ranges are for services only
  }
  persist();
  refreshCatalog();
  refreshRules();
}

function onInput(e: Event) {
  const el = e.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  const bind = el.dataset.bind as keyof Draft | undefined;
  if (stepError) {
    // The message was about what is being fixed now.
    stepError = '';
    const errEl = root.querySelector('#wiz-err');
    if (errEl) errEl.textContent = '';
  }
  if (bind) {
    (draft as any)[bind] = el.value;
    persist();
    if (bind === 'promptTemplate') refreshChips();
    if (bind === 'greeting') refreshRules();
    if (bind === 'businessType') {
      // The price list follows the business type (a clinic's is services, a restaurant's a menu).
      const k = kindForBusinessType(draft.businessType);
      if (k && draft.catalog) setCatalogKind(k);
      render();
    }
    return;
  }
  if (el.dataset.var !== undefined) {
    draft.variables[Number(el.dataset.var)].value = el.value;
    persist();
    return;
  }
  const c = draft.catalog;
  if (el.dataset.item !== undefined && c) {
    const [i, key] = el.dataset.item.split(':');
    const item = c.items[Number(i)];
    if (key === 'price') {
      item.price = el.value === '' ? undefined : Number(el.value);
    } else if (key === 'maxPrice') {
      if (el.value === '') delete item.maxPrice;
      else item.maxPrice = Number(el.value);
    } else if (key === 'sizes') {
      const sizes = parseSizes(el.value);
      if (sizes) item.sizes = sizes;
      else delete item.sizes;
    } else {
      (item as any)[key] = el.value;
    }
    persist();
    refreshRules();
    return;
  }
  if (el.dataset.cat !== undefined && c) {
    const key = el.dataset.cat;
    if (key === 'kind') {
      setCatalogKind(el.value as CatalogKind);
      return;
    }
    if (key === 'offersDelivery') {
      c.offersDelivery = (el as HTMLInputElement).checked;
      persist();
      root.querySelector('#wiz-catalog')!.innerHTML = catalogHtml();
    } else if (key === 'deliveryAreas') c.deliveryAreas = el.value.split(/[,،]/).map((a) => a.trim()).filter(Boolean);
    else if (key === 'openingHours') c.openingHours = el.value;
    else if (key === 'eta.delivery') c.eta.delivery = Number(el.value) || 0;
    else if (key === 'eta.pickup') c.eta.pickup = Number(el.value) || 0;
    else (c as any)[key] = Number(el.value) || 0;
    persist();
    refreshRules();
  }
}

function addVariable() {
  const L = w();
  const keyEl = root.querySelector<HTMLInputElement>('#new-var-key')!;
  const errEl = root.querySelector<HTMLElement>('#new-var-err')!;
  const key = keyEl.value.trim();
  if (!VARIABLE_KEY_RE.test(key)) return void (errEl.textContent = L.badKey);
  if (RESERVED_KEYS.has(key)) return void (errEl.textContent = L.reservedKey);
  if (draft.variables.some((v) => v.key === key)) return void (errEl.textContent = L.dupKey);
  draft.variables.push({
    key,
    value: root.querySelector<HTMLTextAreaElement>('#new-var-value')!.value,
    hint: root.querySelector<HTMLInputElement>('#new-var-hint')!.value.trim(),
  });
  persist();
  render();
}

function onClick(e: Event) {
  const target = e.target as HTMLElement;
  const btn = target.closest<HTMLElement>('[data-act], [data-lang], [data-remove-doc], [data-dismiss-upload], [data-insert], [data-remove-var], [data-remove-item]');
  if (!btn) return;
  if (btn.dataset.lang) {
    draft.language = btn.dataset.lang as Language;
    persist();
    return render();
  }
  if (btn.dataset.removeDoc) {
    e.preventDefault();
    const [f, i] = btn.dataset.removeDoc.split(':');
    draft[f as DocField].splice(Number(i), 1);
    persist();
    return render();
  }
  if (btn.dataset.dismissUpload) {
    e.preventDefault();
    const [f, id] = btn.dataset.dismissUpload.split(':');
    uploads[f as DocField] = uploads[f as DocField].filter((u) => u.id !== id);
    return render();
  }
  if (btn.dataset.insert) return insertAtCursor(btn.dataset.insert);
  if (btn.dataset.removeVar) {
    draft.variables.splice(Number(btn.dataset.removeVar), 1);
    persist();
    root.querySelector('#wiz-vars')!.innerHTML = variablesHtml();
    return refreshChips();
  }
  if (btn.dataset.removeItem && draft.catalog) {
    draft.catalog.items.splice(Number(btn.dataset.removeItem), 1);
    persist();
    root.querySelector('#wiz-catalog')!.innerHTML = catalogHtml();
    return refreshRules();
  }
  const L = w();
  switch (btn.dataset.act) {
    case 'next': {
      if (draft.step === 1) stepError = validateStep1();
      if (!stepError && anyUploadBusy()) stepError = L.waitUploads;
      if (stepError) return render();
      return setStep(draft.step + 1);
    }
    case 'back':
      return setStep(draft.step === 5 ? 3 : draft.step - 1);
    case 'generate': {
      stepError = validateStep1();
      if (stepError) return setStep(1);
      if (anyUploadBusy()) {
        stepError = L.waitUploads;
        return render();
      }
      return void generate();
    }
    case 'regenerate':
      if (confirm(L.regenerateConfirm)) void generate();
      return;
    case 'save':
      return void save();
    case 'start-over':
      if (!confirm(L.startOverConfirm)) return;
      replaceDraft(emptyDraft());
      sessionStorage.removeItem(DRAFT_KEY);
      return setStep(1);
    case 'add-var':
      return addVariable();
    case 'toggle-catalog': {
      const on = (btn as HTMLInputElement).checked;
      draft.catalog = on
        ? { kind: draftKind(), items: [], offersDelivery: false, deliveryFee: 0, minOrder: 0, deliveryAreas: [], eta: { delivery: 45, pickup: 20 }, openingHours: draft.variables.find((v) => v.key === 'opening_hours')?.value ?? '' }
        : null;
      persist();
      refreshCatalog();
      return refreshRules();
    }
    case 'add-item': {
      const c = draft.catalog!;
      let n = c.items.length + 1;
      while (c.items.some((m) => m.id === `item_${n}`)) n++;
      c.items.push({ id: `item_${n}`, name: '', category: c.items.at(-1)?.category ?? '', price: 0 });
      persist();
      root.querySelector('#wiz-catalog')!.innerHTML = catalogHtml();
      return;
    }
  }
}

function onChange(e: Event) {
  const el = e.target as HTMLInputElement;
  if (el.dataset.upload && el.files?.length) {
    void uploadFiles(el.dataset.upload as DocField, el.files);
    el.value = '';
  }
}

function onDrag(e: DragEvent) {
  const zone = (e.target as HTMLElement).closest<HTMLElement>('[data-drop]');
  if (!zone) return;
  e.preventDefault();
  zone.classList.toggle('over', e.type === 'dragover');
  if (e.type === 'drop' && e.dataTransfer?.files.length) void uploadFiles(zone.dataset.drop as DocField, e.dataTransfer.files);
}

// ---- Public ----

export function initBusinessWizard(el: HTMLElement, h: WizardHost) {
  root = el;
  host = h;
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('click', onClick);
  root.addEventListener('dragover', onDrag);
  root.addEventListener('dragleave', onDrag);
  root.addEventListener('drop', onDrag);
  render();
}

/** "Add your business": resume a new-business draft, or start one. */
export function openNewBusiness() {
  if (draft.editingId) {
    replaceDraft(emptyDraft());
    persist();
  }
  render();
}

/** "Edit business": load a saved business into the form, at the review step. */
export async function openEditBusiness(id: string): Promise<boolean> {
  if (draft.editingId === id && draft.generated) {
    render();
    return true;
  }
  const r = await api(`/api/businesses?id=${encodeURIComponent(id)}`).catch(() => ({ ok: false, status: 0, data: null }));
  if (!r.ok) {
    alert(errorMessage(r, w().loadFailed));
    return false;
  }
  const b = r.data.business;
  const known = [...W.ar.businessTypes, ...W.en.businessTypes].find(([, label]) => label === b.businessType)?.[0];
  replaceDraft({
    ...emptyDraft(),
    editingId: b.id,
    step: 5,
    name: b.name,
    businessType: known ?? 'other',
    businessTypeOther: known ? '' : b.businessType,
    language: b.language,
    description: b.description,
    documents: b.documents,
    sampleCalls: b.sampleCalls,
    generated: true,
    agentName: b.agentName,
    greeting: b.greeting,
    greetingByName: b.greetingByName,
    promptTemplate: b.promptTemplate,
    variables: b.variables,
    catalog: b.catalog,
  });
  persist();
  render();
  return true;
}

/** Re-render in the page's new language. */
export const renderBusinessWizard = () => render();

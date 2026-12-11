// The page: call start/end, the transcript, the current order, the Menu and Order history
// tabs. A call runs through one of two flows, picked in the settings panel (settings.ts):
//   pipeline  web/pipeline/  speech-to-text -> text model -> text-to-speech
//   realtime  web/realtime/  gpt-realtime hears and speaks (speech to speech)
// Both implement CallFlow (call-flow.ts), so everything here works the same for both.
import { getCallId, noteOrder, noteTransfer, sendCallEnd, startCallLog } from './call-log';
import { itemText, type CallFlow, type CallFlowEvents, type Item } from './call-flow';
import { cart } from './order-state';
import { digitizeNumbers } from '../server/spoken-numbers';
import { PipelineCall } from './pipeline/pipeline-call';
import { unlockMicCapture, type SessionInfo } from './pipeline/transcriber';
import { TtsPlayer } from './pipeline/tts-player';
import { RealtimeCall, unlockRealtimeAudio, type RealtimeSessionInfo } from './realtime/realtime-call';
import { currentRestaurant, isEnglish, onRestaurantChange, registerBusinesses, setRestaurant, t } from './restaurant';
import { initBusinessWizard, openEditBusiness, openNewBusiness, renderBusinessWizard } from './business-wizard';
import { greetingFor, isValidEgyptianMobile, matchArea, normalizePhone, takesOrders as restaurantTakesOrders, type CatalogKind } from '../server/restaurants';
import type { CallerInfo } from '../server/caller-info';
import {
  applySettingsLanguage,
  backgroundVoices,
  callMode,
  esc,
  getAppConfig,
  loadSettings,
  lockSettings,
  onBackgroundVoicesChange,
  onCallModeChange,
  realtimeChoice,
  refreshAppConfig,
  renderBusinessOptions,
  sttModel,
  textModel,
  ttsChoice,
  ttsReady,
} from './settings';
import type { MenuItem } from '../server/menu';
import { IDLE_HANGUP_MS, SNACKBAR_MS } from '../server/timings';

const startBtn = document.getElementById('start') as HTMLButtonElement;
const endBtn = document.getElementById('end') as HTMLButtonElement;
const statusEl = document.getElementById('status')!;
const phoneInput = document.getElementById('caller-phone') as HTMLInputElement;
const phoneHintEl = document.getElementById('caller-phone-hint')!;
const transcriptEl = document.getElementById('transcript')!;
const earphonesTipEl = document.getElementById('earphones-tip')!;
const orderEl = document.getElementById('order')!;
const ordersListEl = document.getElementById('orders-list')!;
const ordersCountEl = document.getElementById('orders-count')!;
const refreshOrdersBtn = document.getElementById('refresh-orders') as HTMLButtonElement;
const languageSel = document.getElementById('language') as HTMLSelectElement;
const restaurantNameEl = document.getElementById('restaurant-name')!;
const menuListEl = document.getElementById('menu-list')!;
const menuFactsEl = document.getElementById('menu-facts')!;
const tabBtns = document.querySelectorAll<HTMLButtonElement>('.tab-btn[data-tab]');
const menuTabBtn = document.querySelector<HTMLButtonElement>('.tab-btn[data-tab="menu"]')!;
const menuTabLabelEl = menuTabBtn.querySelector<HTMLElement>('[data-i18n]')!;
const menuTitleEl = document.querySelector<HTMLElement>('[data-i18n="menuTitle"]')!;
const addBusinessBtn = document.getElementById('add-business') as HTMLButtonElement;
const editBusinessBtn = document.getElementById('edit-business') as HTMLButtonElement;
const orderTitleEl = document.getElementById('order-title')!;
const requestsSecEl = document.getElementById('requests-sec')!;
const requestsListEl = document.getElementById('requests-list')!;
const historySubEl = document.getElementById('history-sub')!;
const panels = {
  call: document.getElementById('panel-call')!,
  menu: document.getElementById('panel-menu')!,
  history: document.getElementById('panel-history')!,
  business: document.getElementById('panel-business')!,
};
let activeTab: keyof typeof panels = 'call';

/** The call in progress (null between calls). */
let flow: CallFlow | null = null;
// Live text of what the caller is saying right now (before the transcript is final).
let partialTranscript = '';
let micStream: MediaStream | null = null;
let callPasscode = '';

// Pipeline flow: speaks the text model's replies (ElevenLabs, Deepgram or OpenRouter). Made
// once here because it must be unlocked inside the Start button's tap handler.
const tts = new TtsPlayer({
  getProvider: ttsChoice.provider,
  getModel: ttsChoice.model,
  getVoiceId: ttsChoice.voice,
  getSpeed: ttsChoice.speed,
  getPasscode: () => callPasscode,
  onSpeakingStart: () => clearIdleTimer(),
  onIdle: () => {
    if (!flow?.busy) armIdleTimer();
  },
  onError: (message) => showSnackbar(`${t().ttsError}: ${message}`),
});

/** "Ready", or what is missing before a call can start in the picked mode. */
function idleStatus(): string {
  return callMode() === 'pipeline' && !ttsReady() ? t().needVoice : t().ready;
}
onCallModeChange(() => {
  if (!flow) setStatus(idleStatus());
});

// ---- Idle hang-up and turn-taking ----

let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

function armIdleTimer() {
  clearIdleTimer();
  if (!flow) return;
  idleTimer = setTimeout(() => {
    console.info(`[no caller speech for ${IDLE_HANGUP_MS / 1000}s — hanging up]`);
    endCall(t().idleHangup);
  }, IDLE_HANGUP_MS);
}

// Spoken numbers in the caller's speech become digit groups ("خمسة وتلاتين" -> "35") when
// they are phone-length runs, so "اتنين كشري" stays as words. (The caller's own mobile is
// typed in before the call, so the agent never takes it by voice.) English transcribers
// write digits already.
function digitizeCaller(text: string): string {
  return isEnglish() ? text : digitizeNumbers(text, 5);
}

// ---- Caller's mobile number (mandatory before a call can start) ----

/** The typed number, normalized, or null while it isn't a valid Egyptian mobile. */
function typedPhone(): string | null {
  const phone = normalizePhone(phoneInput.value);
  return isValidEgyptianMobile(phone) ? phone : null;
}

let starting = false;
/** Start is only enabled between calls, and only with a valid mobile number typed in. */
function refreshStartButton() {
  startBtn.disabled = starting || flow !== null || typedPhone() === null;
}

function renderPhoneHint() {
  // Only complain once they've typed something that can't be a mobile number.
  const invalid = phoneInput.value.trim() !== '' && typedPhone() === null;
  phoneInput.classList.toggle('invalid', invalid);
  phoneInput.setAttribute('aria-invalid', String(invalid));
  phoneHintEl.classList.toggle('error', invalid);
  phoneHintEl.textContent = invalid ? t().callerPhoneInvalid : t().callerPhoneHint;
}

phoneInput.addEventListener('input', () => {
  renderPhoneHint();
  refreshStartButton();
});
phoneInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !startBtn.disabled) startCall();
});

function lockCall(locked: boolean) {
  lockSettings(locked);
  phoneInput.disabled = locked;
  // Adding or editing a business switches the page to it, which can't happen mid-call.
  addBusinessBtn.disabled = locked;
  editBusinessBtn.disabled = locked;
}

/**
 * Looks the caller up by the typed number before the call (the server adds new numbers), so
 * the agent can welcome a returning caller by name and never has to ask for the number.
 */
// The server doesn't have the picked business (anymore): reload the list, which drops it and
// switches to a business that exists, and say what happened. Never call as another business.
async function businessGone(): Promise<string> {
  const message = t().businessGone(currentRestaurant().name);
  try {
    registerBusinesses((await refreshAppConfig()).businesses ?? []);
    renderBusinessOptions();
  } catch (err) {
    console.error('config failed', err);
  }
  showSnackbar(message);
  return message;
}

async function identifyCaller(passcode: string, phone: string): Promise<{ ok: true; caller: CallerInfo } | { ok: false; status: string }> {
  const r = currentRestaurant();
  const res = await fetch('/api/customer', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-demo-passcode': passcode },
    body: JSON.stringify({ phone, restaurant: r.id }),
  });
  if (res.status === 401) {
    sessionStorage.removeItem('demo-passcode');
    return { ok: false, status: t().wrongPasscode };
  }
  if (res.status === 400) return { ok: false, status: t().callerPhoneInvalid };
  if (res.status === 404) return { ok: false, status: await businessGone() };
  if (!res.ok) return { ok: false, status: t().lookupFailed };
  const data: { phone: string; name: string | null; lastAddress: string | null } = await res.json();
  const lastAddress = data.lastAddress ?? null;
  return {
    ok: true,
    caller: {
      phone: data.phone,
      name: data.name?.trim() || null,
      lastAddress,
      // Whether we still deliver to the area in the saved address (null = not recognized).
      lastAddressArea: lastAddress ? matchArea(r, lastAddress) ?? null : null,
    },
  };
}

// ---- Snackbar: errors pop up at the bottom for a few seconds ----
const snackbarEl = document.getElementById('snackbar')!;
let snackbarTimer: ReturnType<typeof setTimeout> | undefined;
function showSnackbar(text: string) {
  // The same error for every sentence of a reply just keeps the one snackbar up.
  snackbarEl.textContent = text;
  snackbarEl.classList.add('show');
  clearTimeout(snackbarTimer);
  snackbarTimer = setTimeout(() => snackbarEl.classList.remove('show'), SNACKBAR_MS);
}
snackbarEl.addEventListener('click', () => snackbarEl.classList.remove('show'));

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  const msg = (err as { message?: unknown; error?: { message?: unknown } })?.error?.message ?? (err as any)?.message;
  return typeof msg === 'string' ? msg : '';
}

function setStatus(text: string, live = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('live', live);
}

// The page is RTL, so the bidi algorithm lays out space-separated digit groups right to
// left: "010 35 47 12 89" would show as "89 12 47 35 010". Wrapping each run of number
// groups in a left-to-right isolate (LRI ... PDI) keeps it in the order it was said.
const NUMBER_RUN = /\+?[0-9٠-٩]+(?:[ \-][0-9٠-٩]+)+/g;
function isolateNumberRuns(text: string): string {
  return text.replace(NUMBER_RUN, (run) => `⁦${run}⁩`);
}

function renderTranscript(history: Item[] = flow?.items ?? []) {
  transcriptEl.innerHTML = '';
  const addLine = (role: string, text: string) => {
    const div = document.createElement('div');
    div.className = `msg ${role}`;
    div.textContent = isEnglish() ? text : isolateNumberRuns(text);
    transcriptEl.appendChild(div);
  };
  for (const item of history) {
    const text = itemText(item).trim();
    if (text) addLine(item.role, text);
  }
  if (partialTranscript) addLine('user', `🎤 ${digitizeCaller(partialTranscript)}`);
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

// A custom business without a catalog takes no orders: its side panel lists the requests
// saved for the team during the call (take_request) instead.
const takesOrders = () => restaurantTakesOrders(currentRestaurant());

function renderOrder() {
  const s = cart.summary();
  const L = t();
  if (!takesOrders()) {
    orderEl.innerHTML = `<p class="muted">${L.noRequestsYet}</p>`;
    return;
  }
  if (s.lines.length === 0) {
    orderEl.innerHTML = `<p class="muted">${L.noItems}</p>`;
    return;
  }
  orderEl.innerHTML = `
    <ul>${s.lines
      .map(
        (l) =>
          `<li>${l.qty} × ${esc(l.name)}${l.size ? ` (${esc(l.size)})` : ''}${l.notes ? ` — ${esc(l.notes)}` : ''}<span>${l.lineTotal} ${L.currency}</span></li>`,
      )
      .join('')}</ul>
    <div class="row"><span>${s.orderType === 'delivery' ? L.delivery : L.pickup}</span><span>${s.deliveryFee} ${L.currency}</span></div>
    <div class="row total"><span>${L.total}</span><span>${s.total} ${L.currency}</span></div>`;
}

cart.onChange(renderOrder);
renderOrder();

window.addEventListener('order-placed', (e) => {
  const { orderId, etaMinutes } = (e as CustomEvent).detail;
  noteOrder(orderId);
  const div = document.createElement('div');
  div.className = 'placed';
  div.textContent = t().orderPlaced(orderId, etaMinutes);
  orderEl.appendChild(div);
  loadOrders();
});

window.addEventListener('request-saved', (e) => {
  const { need } = (e as CustomEvent).detail;
  orderEl.querySelector('.muted')?.remove();
  const div = document.createElement('div');
  div.className = 'placed';
  div.textContent = t().requestSaved(need);
  orderEl.appendChild(div);
  loadOrders();
});

window.addEventListener('transfer-requested', (e) => {
  const { reason } = (e as CustomEvent).detail;
  noteTransfer(reason);
  const div = document.createElement('div');
  div.className = 'placed transfer';
  div.textContent = t().transfer(reason);
  orderEl.appendChild(div);
});

// Ask for the demo passcode once per browser tab (only when the server requires one).
// `promptIfMissing: false` lets background refreshes (e.g. after placing an order) fail
// silently instead of popping a prompt the caller didn't ask for.
async function getPasscode(promptIfMissing = true): Promise<string | null> {
  const { passcodeRequired } = await getAppConfig();
  if (!passcodeRequired) return '';
  const saved = sessionStorage.getItem('demo-passcode');
  if (saved) return saved;
  if (!promptIfMissing) return null;
  const code = prompt(t().passcodePrompt);
  if (code) sessionStorage.setItem('demo-passcode', code);
  return code;
}

type ServerOrderLine = { itemId: string; size: string | null; qty: number; name: string; lineTotal: number };
type ServerOrder = {
  id: string;
  name: string;
  phone: string;
  address: string | null;
  orderType: 'delivery' | 'pickup';
  paymentMethod: 'cash' | 'card_on_delivery';
  lines: ServerOrderLine[];
  total: number;
  createdAt: string;
};

function formatOrderDate(iso: string): string {
  return new Date(iso).toLocaleString(t().dateLocale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function renderOrders(orders: ServerOrder[]) {
  const L = t();
  const paymentLabels: Record<string, string> = currentRestaurant().paymentLabels;
  ordersCountEl.textContent = String(orders.length);
  if (orders.length === 0) {
    ordersListEl.innerHTML = `<p class="muted">${L.noOrders}</p>`;
    return;
  }
  ordersListEl.innerHTML = orders
    .map((o) => {
      const typeLabel = o.orderType === 'delivery' ? L.deliveryShort : L.pickup;
      const addressRow = o.address
        ? `<div class="detail"><span class="ic">📍</span><span>${esc(o.address)}</span></div>`
        : '';
      const itemsHtml = o.lines
        .map(
          (l) =>
            `<div class="it"><span class="nm">${l.qty} × ${esc(l.name)}${l.size ? ` (${esc(l.size)})` : ''}</span><span class="pr">${l.lineTotal} ${L.currency}</span></div>`,
        )
        .join('');
      return `
        <article class="order-card">
          <div class="oc-head">
            <div>
              <div class="oc-id">${L.orderNo(esc(o.id))}</div>
              <div class="oc-time">${formatOrderDate(o.createdAt)}</div>
            </div>
            <span class="pill ${o.orderType}">${typeLabel}</span>
          </div>
          <div class="oc-customer">
            <div class="name">👤 ${esc(o.name)}</div>
            <div class="detail"><span class="ic">📞</span><span>${esc(o.phone)}</span></div>
            ${addressRow}
          </div>
          <div class="oc-items">${itemsHtml}</div>
          <div class="oc-foot">
            <span class="pay">${esc(paymentLabels[o.paymentMethod] ?? o.paymentMethod)}</span>
            <span class="total">${o.total} ${L.currency}</span>
          </div>
        </article>`;
    })
    .join('');
}

type ServerRequest = {
  id: string;
  name: string | null;
  phone: string;
  need: string;
  details: string | null;
  preferredTime: string | null;
  service?: string | null;
  price?: number | null;
  priceMax?: number | null;
  createdAt: string;
};

const priceText = (price: number, max?: number | null) =>
  max ? `${price}–${max} ${t().currency}` : `${price} ${t().currency}`;

function renderRequests(requests: ServerRequest[]) {
  const L = t();
  if (requests.length === 0) {
    requestsListEl.innerHTML = `<p class="muted">${L.noRequests}</p>`;
    return;
  }
  requestsListEl.innerHTML = requests
    .map(
      (r) => `
        <article class="order-card">
          <div class="oc-head">
            <div>
              <div class="oc-id">${L.requestNo(esc(r.id))}</div>
              <div class="oc-time">${formatOrderDate(r.createdAt)}</div>
            </div>
          </div>
          <div class="oc-customer">
            ${r.name ? `<div class="name">👤 ${esc(r.name)}</div>` : ''}
            <div class="detail"><span class="ic">📞</span><span>${esc(r.phone)}</span></div>
            ${r.preferredTime ? `<div class="detail"><span class="ic">🕒</span><span>${esc(L.preferredTime)}: ${esc(r.preferredTime)}</span></div>` : ''}
            ${r.service ? `<div class="detail"><span class="ic">🩺</span><span dir="auto">${esc(r.service)}${r.price !== null && r.price !== undefined ? ` · <b>${esc(priceText(r.price, r.priceMax))}</b>` : ''}</span></div>` : ''}
          </div>
          <div class="oc-items">
            <div class="req-need" dir="auto">${esc(r.need)}</div>
            ${r.details ? `<div class="req-details" dir="auto">${esc(r.details)}</div>` : ''}
          </div>
        </article>`,
    )
    .join('');
}

// Custom businesses only: the requests callers left for the team. Returns how many there are.
async function loadRequests(passcode: string, restaurantId: string, promptIfMissing: boolean): Promise<number> {
  try {
    const res = await fetch(`/api/requests?restaurant=${encodeURIComponent(restaurantId)}`, { headers: { 'x-demo-passcode': passcode } });
    if (!res.ok) throw new Error(`requests request failed: ${res.status}`);
    const { requests } = await res.json();
    if (restaurantId !== currentRestaurant().id) return 0;
    renderRequests(requests);
    return requests.length;
  } catch (err) {
    console.error(err);
    if (promptIfMissing) requestsListEl.innerHTML = `<p class="muted">${t().requestsFailed}</p>`;
    return 0;
  }
}

let ordersLoaded = false;
async function loadOrders(promptIfMissing = false) {
  const passcode = await getPasscode(promptIfMissing);
  if (passcode === null) return;
  try {
    const restaurantId = currentRestaurant().id;
    const requestCount = currentRestaurant().custom ? loadRequests(passcode, restaurantId, promptIfMissing) : Promise.resolve(0);
    const res = await fetch(`/api/orders?restaurant=${encodeURIComponent(restaurantId)}`, {
      headers: { 'x-demo-passcode': passcode },
    });
    if (res.status === 401) {
      sessionStorage.removeItem('demo-passcode');
      if (promptIfMissing) ordersListEl.innerHTML = `<p class="muted">${t().wrongPasscodeRefresh}</p>`;
      return;
    }
    if (!res.ok) throw new Error(`orders request failed: ${res.status}`);
    const { orders } = await res.json();
    if (restaurantId !== currentRestaurant().id) return; // language switched meanwhile
    ordersLoaded = true;
    renderOrders(orders);
    const requests = await requestCount;
    if (restaurantId === currentRestaurant().id && currentRestaurant().custom) ordersCountEl.textContent = String(orders.length + requests);
  } catch (err) {
    console.error(err);
    if (promptIfMissing) ordersListEl.innerHTML = `<p class="muted">${t().ordersFailed}</p>`;
  }
}

// ---- Menu tab ----
type MenuResponse = {
  restaurant: { id: string };
  kind: CatalogKind;
  menu: MenuItem[];
  deliveryFee: number;
  minOrder: number;
  openingHours: string;
  deliveryAreas: string[];
};

let menuLoadedFor: string | null = null;
async function loadMenu() {
  const restaurantId = currentRestaurant().id;
  try {
    const res = await fetch(`/api/menu?restaurant=${encodeURIComponent(restaurantId)}`);
    if (!res.ok) throw new Error(`menu request failed: ${res.status}`);
    const data: MenuResponse = await res.json();
    if (restaurantId !== currentRestaurant().id) return;
    menuLoadedFor = restaurantId;
    renderMenu(data);
  } catch (err) {
    console.error(err);
    menuListEl.innerHTML = `<p class="muted">${t().menuFailed}</p>`;
  }
}

function renderMenu(data: MenuResponse) {
  const L = t();
  const sep = isEnglish() ? ', ' : '، ';
  // Services are booked, not delivered: only the opening hours apply. Empty facts are hidden.
  const facts: [string, string][] =
    data.kind === 'services'
      ? [[L.hoursLbl, data.openingHours]]
      : [
          [L.deliveryFeeLbl, data.deliveryFee ? `${data.deliveryFee} ${L.currency}` : ''],
          [L.minOrderLbl, data.minOrder ? `${data.minOrder} ${L.currency}` : ''],
          [L.hoursLbl, data.openingHours],
          [L.areasLbl, data.deliveryAreas.join(sep)],
        ];
  menuFactsEl.innerHTML = facts
    .filter(([, value]) => value)
    .map(([label, value]) => `<div class="fact"><b>${esc(label)}</b>${esc(value)}</div>`)
    .join('');
  const categories = [...new Set(data.menu.map((m) => m.category))];
  menuListEl.innerHTML = categories
    .map((cat) => {
      const items = data.menu
        .filter((m) => m.category === cat)
        .map((m) => {
          const price = m.price !== undefined ? `<span class="pr">${esc(priceText(m.price, m.maxPrice))}</span>` : '';
          const sizes = m.sizes
            ? `<div class="mi-sizes">${Object.entries(m.sizes)
                .map(([size, p]) => `<span>${esc(size)} · ${p} ${L.currency}</span>`)
                .join('')}</div>`
            : '';
          return `<div class="menu-item"><div class="mi-name"><span>${esc(m.name)}</span>${price}</div>${sizes}</div>`;
        })
        .join('');
      return `<section class="card menu-cat"><h3>${esc(cat)}</h3>${items}</section>`;
    })
    .join('');
}

refreshOrdersBtn.addEventListener('click', () => loadOrders(true));

function showTab(tab: keyof typeof panels) {
  tabBtns.forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  activeTab = tab;
  (Object.keys(panels) as (keyof typeof panels)[]).forEach((k) => panels[k].classList.toggle('active', k === tab));
  if (tab === 'history' && !ordersLoaded) loadOrders(true);
  if (tab === 'menu' && menuLoadedFor !== currentRestaurant().id) loadMenu();
}

tabBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab as keyof typeof panels;
    if (tab === 'business') openNewBusiness();
    showTab(tab);
  });
});

// ---- Add / edit your business (business-wizard.ts) ----
initBusinessWizard(document.getElementById('business-wizard')!, {
  getPasscode: () => getPasscode(true),
  async onSaved(id) {
    // Load the saved business into the page, switch to it, and go to its call screen.
    const cfg = await refreshAppConfig();
    registerBusinesses(cfg.businesses ?? []);
    setRestaurant(id);
    renderBusinessOptions();
    showTab('call');
    phoneInput.focus();
  },
});

editBusinessBtn.addEventListener('click', async () => {
  const r = currentRestaurant();
  if (!r.custom || flow) return;
  showTab('business');
  tabBtns.forEach((b) => b.classList.remove('active'));
  if (!(await openEditBusiness(r.id))) showTab('call');
});

// Custom businesses from the server: shown in the business picker; the one picked last time
// is reopened once it is known.
void getAppConfig()
  .then((cfg) => {
    registerBusinesses(cfg.businesses ?? []);
    renderBusinessOptions();
  })
  .catch((err) => console.error('config failed', err));

// ---- Language / restaurant ----
// Arabic = مطعم أبو طارق (Egyptian dialect), English = the burger restaurant. The whole page,
// the agent's prompt, the menu, the transcription language and the voice follow the choice.
function applyLanguage() {
  const r = currentRestaurant();
  const L = t();
  document.documentElement.lang = r.language;
  document.documentElement.dir = r.language === 'en' ? 'ltr' : 'rtl';
  document.title = r.language === 'en' ? `${r.name} — Customer service` : `${r.name} — خدمة العملاء`;
  restaurantNameEl.textContent = r.name;
  // Custom businesses: Edit button; the Menu tab only when there is a catalog; the side panel
  // and the history show requests for the team.
  editBusinessBtn.hidden = !r.custom;
  menuTabBtn.hidden = r.menu.length === 0;
  // The price list's tab and title follow its kind: menu, products, or services and prices.
  const kind = r.catalogKind ?? 'menu';
  menuTabLabelEl.dataset.i18n = kind === 'services' ? 'tabServices' : kind === 'products' ? 'tabProducts' : 'tabMenu';
  menuTitleEl.dataset.i18n = kind === 'services' ? 'servicesTitle' : kind === 'products' ? 'productsTitle' : 'menuTitle';
  if (menuTabBtn.hidden && activeTab === 'menu') showTab('call');
  requestsSecEl.hidden = !r.custom;
  orderTitleEl.dataset.i18n = takesOrders() ? 'currentOrder' : 'callNotes';
  historySubEl.dataset.i18n = r.custom ? 'customHistorySub' : 'historySub';
  renderBusinessWizard();
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const value = L[el.dataset.i18n as keyof typeof L];
    if (typeof value === 'string') el.textContent = value;
  });
  transcriptEl.dataset.empty = L.emptyTranscript;
  applySettingsLanguage();
  renderPhoneHint();
  renderOrder();
  if (!flow) setStatus(L.ready);
  void loadSettings().then(() => {
    if (!flow) setStatus(idleStatus());
  });
}

languageSel.addEventListener('change', () => setRestaurant(languageSel.value));

onRestaurantChange(() => {
  cart.clear();
  renderTranscript([]);
  ordersLoaded = false;
  menuLoadedFor = null;
  ordersListEl.innerHTML = '';
  menuListEl.innerHTML = '';
  menuFactsEl.innerHTML = '';
  applyLanguage();
  loadOrders(activeTab === 'history');
  if (activeTab === 'menu') loadMenu();
});

applyLanguage();

// Refresh the badge count in the background; never pop the passcode prompt for this.
loadOrders(false);

// What a flow reports during a call.
const flowEvents: CallFlowEvents = {
  onHistory(history) {
    renderTranscript(history);
  },
  onPartial(text) {
    partialTranscript = text;
    renderTranscript();
  },
  onCallerSpeechStart: () => clearIdleTimer(),
  onCallerSpeechStop: () => armIdleTimer(),
  onAgentBusy: () => clearIdleTimer(),
  onAgentIdle: () => {
    if (!flow?.busy) armIdleTimer();
  },
  onError(kind, err) {
    console.error(kind === 'agent' ? 'Agent error' : 'Realtime error', err);
    if (kind === 'agent') setStatus(t().agentError, true);
    const label = kind === 'agent' ? t().agentError : t().realtimeError;
    showSnackbar(`${label}: ${errorText(err) || '?'}`);
  },
};

type SessionResult = { ok: true; session: unknown } | { ok: false; status: string };

// Asks the server for the call's session in the picked mode.
async function requestSession(passcode: string): Promise<SessionResult> {
  const restaurant = currentRestaurant().id;
  let url: string;
  if (callMode() === 'realtime') {
    const rt = realtimeChoice();
    url = `/api/realtime-session?${new URLSearchParams({ restaurant, model: rt.model, voice: rt.voice })}`;
  } else {
    const stt = sttModel.value();
    url = `/api/session?${new URLSearchParams({ restaurant, stt: stt.provider, sttModel: stt.model })}`;
  }
  const res = await fetch(url, { method: 'POST', headers: { 'x-demo-passcode': passcode, 'x-call-id': getCallId() } });
  if (res.status === 401) {
    sessionStorage.removeItem('demo-passcode');
    return { ok: false, status: t().wrongPasscode };
  }
  if (res.status === 429) return { ok: false, status: t().tooManyCalls };
  if (res.status === 404 && (await res.clone().json().catch(() => null))?.error === 'business_not_found') {
    return { ok: false, status: await businessGone() };
  }
  if (!res.ok) throw new Error(`session request failed: ${res.status}`);
  return { ok: true, session: await res.json() };
}

function createFlow(session: unknown): CallFlow {
  if (callMode() === 'realtime') {
    return new RealtimeCall(
      {
        session: session as RealtimeSessionInfo,
        language: currentRestaurant().language,
        digitize: digitizeCaller,
        background: backgroundVoices(),
      },
      flowEvents,
    );
  }
  return new PipelineCall(
    {
      session: session as SessionInfo,
      tts,
      restaurant: currentRestaurant().id,
      getPasscode: () => callPasscode,
      getModel: textModel.value,
      digitize: digitizeCaller,
      background: backgroundVoices(),
    },
    flowEvents,
  );
}

async function startCall() {
  // The caller's mobile number is mandatory: no call without a valid one.
  const phone = typedPhone();
  if (!phone || starting || flow) {
    renderPhoneHint();
    phoneInput.focus();
    return;
  }
  starting = true;
  refreshStartButton();
  // These must run inside the tap handler on mobile.
  tts.unlock();
  unlockMicCapture(); // mic capture used by Deepgram / OpenRouter speech-to-text
  unlockRealtimeAudio();
  const giveUp = (status: string) => {
    setStatus(status);
    starting = false;
    refreshStartButton();
    lockCall(false);
  };
  if (!navigator.mediaDevices?.getUserMedia) return giveUp(t().noMic);
  lockCall(true);
  setStatus(t().connecting);
  let next: CallFlow | null = null;
  try {
    await getAppConfig();
    if (callMode() === 'pipeline' && !ttsReady()) return giveUp(t().needVoice);
    const passcode = await getPasscode();
    if (passcode === null) return giveUp(t().needPasscode);

    // First thing: check the number against the customer records (new numbers are added).
    setStatus(t().lookingUpCaller);
    const identified = await identifyCaller(passcode, phone);
    if (!identified.ok) return giveUp(identified.status);
    const caller = identified.caller;
    setStatus(t().connecting);

    startCallLog();
    const result = await requestSession(passcode);
    if (!result.ok) return giveUp(result.status);

    cart.clear();
    cart.phone = caller.phone; // place_order uses it; the agent never asks for it
    callPasscode = passcode;
    partialTranscript = '';

    // Our own mic stream with echo cancellation, so the agent's voice coming out of the
    // speakers isn't heard as the caller talking (which cut the agent off mid-sentence).
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });

    // Pipeline: play the agent's voice as WebRTC call audio, so the phone's echo canceller
    // removes it from the mic (see pipeline/echo-safe-output.ts). Realtime already is.
    if (callMode() === 'pipeline') await tts.prepareEchoSafeOutput();

    next = createFlow(result.session);
    await next.connect(micStream);
    flow = next;
    starting = false;
    refreshStartButton();
    setStatus(t().live, true);
    endBtn.disabled = false;
    renderTranscript([]);
    // A returning caller is welcomed by name.
    flow.greet(greetingFor(currentRestaurant(), caller.name), caller);
  } catch (err) {
    console.error(err);
    showSnackbar(`${t().connectFailed}: ${errorText(err) || '?'}`);
    next?.close();
    flow = null;
    stopMic();
    giveUp(t().connectFailed);
  }
}

function stopMic() {
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
}

function endCall(reason = t().callEnded) {
  clearIdleTimer();
  const ending = flow;
  flow = null; // first, so nothing re-arms the idle timer while the call closes
  if (ending) {
    ending.close();
    sendCallEnd(reason, ending.items, callPasscode);
  }
  partialTranscript = '';
  stopMic();
  setStatus(reason);
  endBtn.disabled = true;
  refreshStartButton();
  lockCall(false);
}

// "Earphones tip" switch in the settings panel.
const renderEarphonesTip = () => (earphonesTipEl.hidden = !backgroundVoices().tip);
onBackgroundVoicesChange(renderEarphonesTip);
renderEarphonesTip();

startBtn.addEventListener('click', startCall);
refreshStartButton();
endBtn.addEventListener('click', () => endCall());
// Phones suspend audio when the page goes to the background (screen lock, notification
// shade, switching apps). Resume it when the caller comes back, or the call goes silent.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !flow) return;
  tts.unlock();
  if (callMode() === 'realtime') unlockRealtimeAudio();
  else unlockMicCapture();
});
// Closing or reloading the tab mid-call still logs the call's end.
window.addEventListener('pagehide', () => {
  if (flow) endCall('tab_closed');
});

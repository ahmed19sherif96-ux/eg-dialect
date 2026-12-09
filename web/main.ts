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
import { currentRestaurant, isEnglish, onRestaurantChange, setRestaurant, t } from './restaurant';
import {
  applySettingsLanguage,
  callMode,
  esc,
  getAppConfig,
  loadSettings,
  lockSettings,
  onCallModeChange,
  realtimeChoice,
  sttModel,
  textModel,
  ttsChoice,
  ttsReady,
} from './settings';
import type { MenuItem } from '../server/menu';
import { IDLE_HANGUP_MS, NORMAL_SILENCE_MS, PHONE_SILENCE_MS, SNACKBAR_MS } from '../server/timings';

const startBtn = document.getElementById('start') as HTMLButtonElement;
const endBtn = document.getElementById('end') as HTMLButtonElement;
const statusEl = document.getElementById('status')!;
const transcriptEl = document.getElementById('transcript')!;
const orderEl = document.getElementById('order')!;
const ordersListEl = document.getElementById('orders-list')!;
const ordersCountEl = document.getElementById('orders-count')!;
const refreshOrdersBtn = document.getElementById('refresh-orders') as HTMLButtonElement;
const languageSel = document.getElementById('language') as HTMLSelectElement;
const restaurantNameEl = document.getElementById('restaurant-name')!;
const menuListEl = document.getElementById('menu-list')!;
const menuFactsEl = document.getElementById('menu-facts')!;
const tabBtns = document.querySelectorAll<HTMLButtonElement>('.tab-btn');
const panels = {
  call: document.getElementById('panel-call')!,
  menu: document.getElementById('panel-menu')!,
  history: document.getElementById('panel-history')!,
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

// Silence lengths for turn-taking are in server/timings.ts.
let currentSilenceMs = NORMAL_SILENCE_MS;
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

function setSilence(ms: number) {
  if (!flow || ms === currentSilenceMs) return;
  currentSilenceMs = ms;
  flow.setSilence(ms);
}

// Spoken numbers in the caller's speech become digit groups ("خمسة وتلاتين" -> "35"), so the
// transcript shows digits and the model gets the number exactly as grouped. While taking the
// phone number every number counts (the caller may say it in pieces); otherwise only
// phone-length runs are converted, so "اتنين كشري" stays as words.
let takingPhone = false;
// English: the transcriber usually writes digits already; while taking the phone number,
// turn any spelled-out digits ("zero one zero") into digits too.
const EN_DIGIT_WORDS: Record<string, string> = {
  zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
};
function digitizeCaller(text: string): string {
  if (isEnglish()) {
    if (!takingPhone) return text;
    return text.replace(/\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/gi, (w) => EN_DIGIT_WORDS[w.toLowerCase()]);
  }
  return digitizeNumbers(text, takingPhone ? 1 : 5);
}

// The agent just asked for (or about) the mobile and it isn't saved yet -> be patient.
function updatePhonePatience(history: Item[]) {
  const last = [...history].reverse().find((i) => i.type === 'message' && i.role === 'assistant');
  if (!last) return;
  // The agent writes tashkeel on some words ("أَيْوَه"), so match on the bare letters.
  const text = itemText(last).replace(/[\u064B-\u0652]/g, '');
  const askingForPhone = !cart.phone && (isEnglish() ? /phone|mobile|number|go ahead/i : /موبايل|تليفون|الرقم|كمّل|كمل/).test(text);
  // Right after the readback ("... مظبوط؟" / "Is that right?") the caller may correct a piece of it.
  const confirmingPhone = !!cart.phone && (isEnglish() ? /right\?|correct\?/i : /مظبوط|صح؟/).test(text);
  takingPhone = askingForPhone || confirmingPhone;
  setSilence(askingForPhone ? PHONE_SILENCE_MS : NORMAL_SILENCE_MS);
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

function renderOrder() {
  const s = cart.summary();
  const L = t();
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

window.addEventListener('phone-saved', () => setSilence(NORMAL_SILENCE_MS));

window.addEventListener('order-placed', (e) => {
  const { orderId, etaMinutes } = (e as CustomEvent).detail;
  noteOrder(orderId);
  const div = document.createElement('div');
  div.className = 'placed';
  div.textContent = t().orderPlaced(orderId, etaMinutes);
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

let ordersLoaded = false;
async function loadOrders(promptIfMissing = false) {
  const passcode = await getPasscode(promptIfMissing);
  if (passcode === null) return;
  try {
    const restaurantId = currentRestaurant().id;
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
  } catch (err) {
    console.error(err);
    if (promptIfMissing) ordersListEl.innerHTML = `<p class="muted">${t().ordersFailed}</p>`;
  }
}

// ---- Menu tab ----
type MenuResponse = {
  restaurant: { id: string };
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
  menuFactsEl.innerHTML = [
    [L.deliveryFeeLbl, `${data.deliveryFee} ${L.currency}`],
    [L.minOrderLbl, `${data.minOrder} ${L.currency}`],
    [L.hoursLbl, data.openingHours],
    [L.areasLbl, data.deliveryAreas.join(sep)],
  ]
    .map(([label, value]) => `<div class="fact"><b>${esc(label)}</b>${esc(value)}</div>`)
    .join('');
  const categories = [...new Set(data.menu.map((m) => m.category))];
  menuListEl.innerHTML = categories
    .map((cat) => {
      const items = data.menu
        .filter((m) => m.category === cat)
        .map((m) => {
          const price = m.price !== undefined ? `<span class="pr">${m.price} ${L.currency}</span>` : '';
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

tabBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    tabBtns.forEach((b) => b.classList.toggle('active', b === btn));
    const tab = btn.dataset.tab as keyof typeof panels;
    activeTab = tab;
    (Object.keys(panels) as (keyof typeof panels)[]).forEach((k) => panels[k].classList.toggle('active', k === tab));
    if (tab === 'history' && !ordersLoaded) loadOrders(true);
    if (tab === 'menu' && menuLoadedFor !== currentRestaurant().id) loadMenu();
  });
});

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
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const value = L[el.dataset.i18n as keyof typeof L];
    if (typeof value === 'string') el.textContent = value;
  });
  transcriptEl.dataset.empty = L.emptyTranscript;
  applySettingsLanguage();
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
    updatePhonePatience(history);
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
  if (!res.ok) throw new Error(`session request failed: ${res.status}`);
  return { ok: true, session: await res.json() };
}

function createFlow(session: unknown): CallFlow {
  if (callMode() === 'realtime') {
    return new RealtimeCall({ session: session as RealtimeSessionInfo, digitize: digitizeCaller }, flowEvents);
  }
  return new PipelineCall(
    {
      session: session as SessionInfo,
      tts,
      restaurant: currentRestaurant().id,
      getPasscode: () => callPasscode,
      getModel: textModel.value,
      digitize: digitizeCaller,
    },
    flowEvents,
  );
}

async function startCall() {
  startBtn.disabled = true;
  // These must run inside the tap handler on mobile.
  tts.unlock();
  unlockMicCapture(); // mic capture used by Deepgram / OpenRouter speech-to-text
  unlockRealtimeAudio();
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus(t().noMic);
    startBtn.disabled = false;
    return;
  }
  lockSettings(true);
  setStatus(t().connecting);
  const giveUp = (status: string) => {
    setStatus(status);
    startBtn.disabled = false;
    lockSettings(false);
  };
  let next: CallFlow | null = null;
  try {
    await getAppConfig();
    if (callMode() === 'pipeline' && !ttsReady()) return giveUp(t().needVoice);
    const passcode = await getPasscode();
    if (passcode === null) return giveUp(t().needPasscode);

    startCallLog();
    const result = await requestSession(passcode);
    if (!result.ok) return giveUp(result.status);

    cart.clear();
    takingPhone = false;
    callPasscode = passcode;
    partialTranscript = '';
    currentSilenceMs = NORMAL_SILENCE_MS;

    // Our own mic stream with echo cancellation, so the agent's voice coming out of the
    // speakers isn't heard as the caller talking (which cut the agent off mid-sentence).
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });

    next = createFlow(result.session);
    await next.connect(micStream);
    flow = next;
    setStatus(t().live, true);
    endBtn.disabled = false;
    renderTranscript([]);
    flow.greet(currentRestaurant().greeting);
  } catch (err) {
    console.error(err);
    setStatus(t().connectFailed);
    showSnackbar(`${t().connectFailed}: ${errorText(err) || '?'}`);
    next?.close();
    flow = null;
    stopMic();
    startBtn.disabled = false;
    lockSettings(false);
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
  startBtn.disabled = false;
  lockSettings(false);
}

startBtn.addEventListener('click', startCall);
endBtn.addEventListener('click', () => endCall());
// Closing or reloading the tab mid-call still logs the call's end.
window.addEventListener('pagehide', () => {
  if (flow) endCall('tab_closed');
});

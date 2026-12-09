import { noteOrder, noteTransfer, sendCallEnd, startCallLog } from './call-log';
import { Conversation, itemText, type Item } from './conversation';
import { cart } from './order-state';
import { digitizeNumbers } from '../server/spoken-numbers';
import { Transcriber } from './transcriber';
import { TtsPlayer } from './tts-player';
import { currentRestaurant, isEnglish, onRestaurantChange, setRestaurant, t } from './restaurant';
import type { MenuItem } from '../server/menu';

const startBtn = document.getElementById('start') as HTMLButtonElement;
const endBtn = document.getElementById('end') as HTMLButtonElement;
const statusEl = document.getElementById('status')!;
const transcriptEl = document.getElementById('transcript')!;
const orderEl = document.getElementById('order')!;
const voiceSel = document.getElementById('voice') as HTMLSelectElement;
const speedSel = document.getElementById('speed') as HTMLSelectElement;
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

// Values come from the menu, the order history and the caller's speech, so escape them.
const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

let transcriber: Transcriber | null = null;
let conversation: Conversation | null = null;
// Live text of what the caller is saying right now (before the transcript is final).
let partialTranscript = '';
let micStream: MediaStream | null = null;

type TtsConfig = { provider: 'openai' } | { provider: 'elevenlabs'; voices: { id: string; name: string }[] };
type AppConfig = {
  passcodeRequired: boolean;
  tts: TtsConfig;
  restaurants?: { id: string; language: 'ar' | 'en'; name: string; tts: TtsConfig }[];
};
let configPromise: Promise<AppConfig> | null = null;
function getAppConfig(): Promise<AppConfig> {
  configPromise ??= fetch('/api/config')
    .then((r) => r.json())
    .catch((err) => {
      configPromise = null;
      throw err;
    });
  return configPromise;
}

// The text model replies in text and this player speaks it with ElevenLabs.
let ttsReady = false;
let callPasscode = '';
const tts = new TtsPlayer({
  getVoiceId: () => voiceSel.value,
  getSpeed: () => Number(speedSel.value),
  getPasscode: () => callPasscode,
  onSpeakingStart: () => clearIdleTimer(),
  onIdle: () => {
    if (!conversation?.busy) armIdleTimer();
  },
});

// Swap the OpenAI voice list for the ElevenLabs voices configured on the server for the
// selected restaurant's language (ELEVENLABS_VOICES or ELEVENLABS_VOICES_EN).
function loadVoices() {
  getAppConfig()
    .then((cfg) => {
      const r = currentRestaurant();
      const tts = cfg.restaurants?.find((x) => x.id === r.id)?.tts ?? (r.language === 'ar' ? cfg.tts : { provider: 'openai' as const });
      if (tts.provider !== 'elevenlabs') {
        ttsReady = false;
        voiceSel.innerHTML = '';
        setStatus(t().needElevenLabs);
        return;
      }
      ttsReady = true;
      voiceSel.innerHTML = tts.voices.map((v) => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('');
      if (!transcriber) setStatus(t().ready);
    })
    .catch((err) => console.error('config failed', err));
}

// Normal turn-taking: answer ~0.7s after the caller stops talking.
const NORMAL_SILENCE_MS = 700;
// While the caller dictates a phone number they pause between digit groups
// ("صفر مية وعشرة ... تلاتة أربعة خمسة ..."), so wait longer before treating it as done.
const PHONE_SILENCE_MS = 1800;
let currentSilenceMs = NORMAL_SILENCE_MS;

// Hang up when the caller stays silent this long after the agent finished talking.
const IDLE_HANGUP_MS = 40_000;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

function armIdleTimer() {
  clearIdleTimer();
  if (!transcriber) return;
  idleTimer = setTimeout(() => {
    console.info('[no caller speech for 20s — hanging up]');
    endCall(t().idleHangup);
  }, IDLE_HANGUP_MS);
}

function setSilence(ms: number) {
  if (!transcriber || ms === currentSilenceMs) return;
  currentSilenceMs = ms;
  // Partial update: only turn detection changes; transcription settings stay as minted.
  transcriber.send({
    type: 'session.update',
    session: {
      type: 'transcription',
      audio: {
        input: {
          turn_detection: { type: 'server_vad', threshold: 0.6, prefix_padding_ms: 300, silence_duration_ms: ms },
        },
      },
    },
  });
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

function renderTranscript(history: Item[] = conversation?.items ?? []) {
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
  languageSel.value = r.id;
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const value = L[el.dataset.i18n as keyof typeof L];
    if (typeof value === 'string') el.textContent = value;
  });
  transcriptEl.dataset.empty = L.emptyTranscript;
  if (!transcriber) setStatus(L.ready);
  renderOrder();
  loadVoices();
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

// Events from the transcription session (caller's speech).
function onTranscriberEvent(ev: any) {
  switch (ev.type) {
    case 'input_audio_buffer.speech_started': // caller started talking: barge in
      clearIdleTimer();
      tts.stop();
      conversation?.cancel();
      partialTranscript = '…';
      renderTranscript();
      break;
    case 'input_audio_buffer.speech_stopped':
      armIdleTimer(); // covers noise that produces no transcript
      break;
    case 'conversation.item.input_audio_transcription.delta':
      partialTranscript = (partialTranscript === '…' ? '' : partialTranscript) + ev.delta;
      renderTranscript();
      break;
    case 'conversation.item.input_audio_transcription.completed': {
      partialTranscript = '';
      const text = digitizeCaller(String(ev.transcript ?? '').trim());
      if (text) {
        conversation?.addUserText(text);
        conversation?.respond();
      } else {
        renderTranscript();
        // Only noise, but it cut the agent off: let the agent finish its reply.
        if (conversation?.interrupted) conversation.respond();
      }
      break;
    }
    case 'conversation.item.input_audio_transcription.failed':
      console.warn('Transcription failed', ev.error);
      partialTranscript = '';
      renderTranscript();
      break;
    case 'error':
      console.error('Realtime error', ev);
      break;
  }
}

async function startCall() {
  startBtn.disabled = true;
  tts.unlock(); // must run inside the tap handler on mobile
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus(t().noMic);
    startBtn.disabled = false;
    return;
  }
  languageSel.disabled = true;
  setStatus(t().connecting);
  try {
    await getAppConfig();
    if (!ttsReady) {
      languageSel.disabled = false;
      setStatus(t().needElevenLabs);
      startBtn.disabled = false;
      return;
    }
    const passcode = await getPasscode();
    if (passcode === null) {
      setStatus(t().needPasscode);
      startBtn.disabled = false;
      languageSel.disabled = false;
      return;
    }
    const res = await fetch(`/api/session?restaurant=${encodeURIComponent(currentRestaurant().id)}`, {
      method: 'POST',
      headers: { 'x-demo-passcode': passcode },
    });
    if (res.status === 401) {
      sessionStorage.removeItem('demo-passcode');
      setStatus(t().wrongPasscode);
      startBtn.disabled = false;
      languageSel.disabled = false;
      return;
    }
    if (res.status === 429) {
      setStatus(t().tooManyCalls);
      startBtn.disabled = false;
      languageSel.disabled = false;
      return;
    }
    if (!res.ok) throw new Error(`session request failed: ${res.status}`);
    const { value } = await res.json();

    cart.clear();
    startCallLog();
    takingPhone = false;
    callPasscode = passcode;
    partialTranscript = '';

    // Our own mic stream with echo cancellation, so the agent's voice coming out of the
    // speakers isn't heard as the caller talking (which cut the agent off mid-sentence).
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });

    conversation = new Conversation({
      getPasscode: () => callPasscode,
      onTurnStart: () => clearIdleTimer(),
      onText: (turnId, delta) => tts.pushDelta(turnId, delta),
      onTextDone: (turnId) => tts.endResponse(turnId),
      onTurnEnd: () => {
        if (!tts.isBusy) armIdleTimer(); // e.g. a reply with nothing to say
      },
      onHistory: (history) => {
        renderTranscript(history);
        updatePhonePatience(history);
      },
      onError: (err) => {
        console.error('Agent error', err);
        setStatus(t().agentError, true);
      },
    });

    currentSilenceMs = NORMAL_SILENCE_MS;
    transcriber = new Transcriber(onTranscriberEvent);
    await transcriber.connect(value, micStream);
    setStatus(t().live, true);
    endBtn.disabled = false;
    renderTranscript([]);

    // Make the agent greet the caller first, like a real call center.
    conversation.respond();
  } catch (err) {
    console.error(err);
    setStatus(t().connectFailed);
    transcriber?.close();
    transcriber = null;
    conversation = null;
    stopMic();
    startBtn.disabled = false;
    languageSel.disabled = false;
  }
}

function stopMic() {
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
}

function endCall(reason = t().callEnded) {
  clearIdleTimer();
  tts.stop();
  conversation?.cancel();
  if (conversation) sendCallEnd(reason, conversation.items, callPasscode);
  conversation = null;
  transcriber?.close(); // closes the WebRTC connection, which ends the transcription session
  transcriber = null;
  partialTranscript = '';
  stopMic();
  setStatus(reason);
  endBtn.disabled = true;
  startBtn.disabled = false;
  languageSel.disabled = false;
}

startBtn.addEventListener('click', startCall);
endBtn.addEventListener('click', () => endCall());
// Closing or reloading the tab mid-call still logs the call's end.
window.addEventListener('pagehide', () => {
  if (conversation) endCall('tab_closed');
});

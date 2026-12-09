import { noteOrder, noteTransfer, sendCallEnd, startCallLog } from './call-log';
import { Conversation, itemText, type Item } from './conversation';
import { cart } from './order-state';
import { digitizeNumbers } from '../server/spoken-numbers';
import { Transcriber } from './transcriber';
import { TtsPlayer } from './tts-player';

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
const tabBtns = document.querySelectorAll<HTMLButtonElement>('.tab-btn');
const panels = {
  call: document.getElementById('panel-call')!,
  history: document.getElementById('panel-history')!,
};

let transcriber: Transcriber | null = null;
let conversation: Conversation | null = null;
// Live text of what the caller is saying right now (before the transcript is final).
let partialTranscript = '';
let micStream: MediaStream | null = null;

type AppConfig = {
  passcodeRequired: boolean;
  tts: { provider: 'openai' } | { provider: 'elevenlabs'; voices: { id: string; name: string }[] };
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

// Swap the OpenAI voice list for the ElevenLabs voices configured on the server.
getAppConfig()
  .then((cfg) => {
    if (cfg.tts.provider !== 'elevenlabs') {
      setStatus('لازم تضبط ElevenLabs في .env (ELEVENLABS_API_KEY و ELEVENLABS_VOICES)');
      return;
    }
    ttsReady = true;
    voiceSel.innerHTML = cfg.tts.voices
      .map((v) => `<option value="${v.id}">${v.name}</option>`)
      .join('');
  })
  .catch((err) => console.error('config failed', err));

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
    endCall('المكالمة اتقفلت لعدم الرد');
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
function digitizeCaller(text: string): string {
  return digitizeNumbers(text, takingPhone ? 1 : 5);
}

// The agent just asked for (or about) the mobile and it isn't saved yet -> be patient.
function updatePhonePatience(history: Item[]) {
  const last = [...history].reverse().find((i) => i.type === 'message' && i.role === 'assistant');
  if (!last) return;
  // The agent writes tashkeel on some words ("أَيْوَه"), so match on the bare letters.
  const text = itemText(last).replace(/[\u064B-\u0652]/g, '');
  const askingForPhone = !cart.phone && /موبايل|تليفون|الرقم|كمّل|كمل/.test(text);
  // Right after the readback ("... مظبوط؟") the caller may correct a piece of it.
  const confirmingPhone = !!cart.phone && /مظبوط|صح؟/.test(text);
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
    div.textContent = isolateNumberRuns(text);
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
  if (s.lines.length === 0) {
    orderEl.innerHTML = '<p class="muted">لسه مفيش أصناف</p>';
    return;
  }
  orderEl.innerHTML = `
    <ul>${s.lines
      .map(
        (l) =>
          `<li>${l.qty} × ${l.name}${l.size ? ` (${l.size})` : ''}${l.notes ? ` — ${l.notes}` : ''}<span>${l.lineTotal} ج</span></li>`,
      )
      .join('')}</ul>
    <div class="row"><span>${s.orderType === 'delivery' ? 'التوصيل' : 'تيك أواي'}</span><span>${s.deliveryFee} ج</span></div>
    <div class="row total"><span>الإجمالي</span><span>${s.total} ج</span></div>`;
}

cart.onChange(renderOrder);
renderOrder();

window.addEventListener('phone-saved', () => setSilence(NORMAL_SILENCE_MS));

window.addEventListener('order-placed', (e) => {
  const { orderId, etaMinutes } = (e as CustomEvent).detail;
  noteOrder(orderId);
  const div = document.createElement('div');
  div.className = 'placed';
  div.textContent = `✅ تم تسجيل الأوردر رقم ${orderId} — جاهز خلال ${etaMinutes} دقيقة`;
  orderEl.appendChild(div);
  loadOrders();
});

window.addEventListener('transfer-requested', (e) => {
  const { reason } = (e as CustomEvent).detail;
  noteTransfer(reason);
  const div = document.createElement('div');
  div.className = 'placed transfer';
  div.textContent = `👤 طلب تحويل لمشرف: ${reason}`;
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
  const code = prompt('اكتب كود الديمو:');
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

const PAYMENT_LABELS: Record<string, string> = { cash: 'كاش عند الاستلام', card_on_delivery: 'فيزا مع المندوب' };

function formatOrderDate(iso: string): string {
  return new Date(iso).toLocaleString('ar-EG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function renderOrders(orders: ServerOrder[]) {
  ordersCountEl.textContent = String(orders.length);
  if (orders.length === 0) {
    ordersListEl.innerHTML = '<p class="muted">لسه مفيش أي طلبات مسجلة</p>';
    return;
  }
  ordersListEl.innerHTML = orders
    .map((o) => {
      const typeLabel = o.orderType === 'delivery' ? 'توصيل' : 'تيك أواي';
      const addressRow = o.address
        ? `<div class="detail"><span class="ic">📍</span><span>${o.address}</span></div>`
        : '';
      const itemsHtml = o.lines
        .map(
          (l) =>
            `<div class="it"><span class="nm">${l.qty} × ${l.name}</span><span class="pr">${l.lineTotal} ج</span></div>`,
        )
        .join('');
      return `
        <article class="order-card">
          <div class="oc-head">
            <div>
              <div class="oc-id">أوردر #${o.id}</div>
              <div class="oc-time">${formatOrderDate(o.createdAt)}</div>
            </div>
            <span class="pill ${o.orderType}">${typeLabel}</span>
          </div>
          <div class="oc-customer">
            <div class="name">👤 ${o.name}</div>
            <div class="detail"><span class="ic">📞</span><span>${o.phone}</span></div>
            ${addressRow}
          </div>
          <div class="oc-items">${itemsHtml}</div>
          <div class="oc-foot">
            <span class="pay">${PAYMENT_LABELS[o.paymentMethod] ?? o.paymentMethod}</span>
            <span class="total">${o.total} ج</span>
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
    const res = await fetch('/api/orders', { headers: { 'x-demo-passcode': passcode } });
    if (res.status === 401) {
      sessionStorage.removeItem('demo-passcode');
      if (promptIfMissing) ordersListEl.innerHTML = '<p class="muted">كود الديمو غلط — دوس تحديث وجرب تاني</p>';
      return;
    }
    if (!res.ok) throw new Error(`orders request failed: ${res.status}`);
    const { orders } = await res.json();
    ordersLoaded = true;
    renderOrders(orders);
  } catch (err) {
    console.error(err);
    if (promptIfMissing) ordersListEl.innerHTML = '<p class="muted">مقدرناش نجيب سجل الطلبات</p>';
  }
}

refreshOrdersBtn.addEventListener('click', () => loadOrders(true));

tabBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    tabBtns.forEach((b) => b.classList.toggle('active', b === btn));
    const tab = btn.dataset.tab as keyof typeof panels;
    panels.call.classList.toggle('active', tab === 'call');
    panels.history.classList.toggle('active', tab === 'history');
    if (tab === 'history' && !ordersLoaded) loadOrders(true);
  });
});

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
    setStatus('المتصفح مش سامح بالمايك — لازم تفتح الصفحة بـ https');
    startBtn.disabled = false;
    return;
  }
  setStatus('جاري الاتصال...');
  try {
    await getAppConfig();
    if (!ttsReady) {
      setStatus('لازم تضبط ElevenLabs في .env (ELEVENLABS_API_KEY و ELEVENLABS_VOICES)');
      startBtn.disabled = false;
      return;
    }
    const passcode = await getPasscode();
    if (passcode === null) {
      setStatus('محتاج كود الديمو عشان تبدأ');
      startBtn.disabled = false;
      return;
    }
    const res = await fetch('/api/session', { method: 'POST', headers: { 'x-demo-passcode': passcode } });
    if (res.status === 401) {
      sessionStorage.removeItem('demo-passcode');
      setStatus('الكود غلط، جرب تاني');
      startBtn.disabled = false;
      return;
    }
    if (res.status === 429) {
      setStatus('مكالمات كتير ورا بعض، استنى شوية وجرب تاني');
      startBtn.disabled = false;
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
        setStatus('حصل خطأ — بص على الـ console', true);
      },
    });

    currentSilenceMs = NORMAL_SILENCE_MS;
    transcriber = new Transcriber(onTranscriberEvent);
    await transcriber.connect(value, micStream);
    setStatus('المكالمة شغالة — اتكلم براحتك', true);
    endBtn.disabled = false;
    renderTranscript([]);

    // Make the agent greet the caller first, like a real call center.
    conversation.respond();
  } catch (err) {
    console.error(err);
    setStatus('مقدرناش نوصل. اتأكد إن السيرفر شغال والمفتاح صح.');
    transcriber?.close();
    transcriber = null;
    conversation = null;
    stopMic();
    startBtn.disabled = false;
  }
}

function stopMic() {
  micStream?.getTracks().forEach((t) => t.stop());
  micStream = null;
}

function endCall(reason = 'المكالمة خلصت') {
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
}

startBtn.addEventListener('click', startCall);
endBtn.addEventListener('click', () => endCall());
// Closing or reloading the tab mid-call still logs the call's end.
window.addEventListener('pagehide', () => {
  if (conversation) endCall('tab_closed');
});

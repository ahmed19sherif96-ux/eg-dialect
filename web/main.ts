import { OpenAIRealtimeWebRTC, RealtimeSession, type RealtimeItem } from '@openai/agents/realtime';
import { createRestaurantAgent } from './agent';
import { cart } from './order-state';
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

let session: RealtimeSession | null = null;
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

// ElevenLabs mode: the Realtime model replies in text and this player speaks it.
let useElevenLabs = false;
let callPasscode = '';
const tts = new TtsPlayer({
  getVoiceId: () => voiceSel.value,
  getSpeed: () => Number(speedSel.value),
  getPasscode: () => callPasscode,
  onSpeakingStart: () => clearIdleTimer(),
  onIdle: () => armIdleTimer(),
});

// Swap the OpenAI voice list for the ElevenLabs voices configured on the server.
getAppConfig()
  .then((cfg) => {
    if (cfg.tts.provider !== 'elevenlabs') return;
    useElevenLabs = true;
    voiceSel.innerHTML = cfg.tts.voices
      .map((v) => `<option value="${v.id}">${v.name}</option>`)
      .join('');
  })
  .catch((err) => console.error('config failed', err));

// Words the transcription model should expect (Egyptian phrasing, menu items, areas).
// Passed as `keywords` rather than a long free-text prompt: a prompt full of menu words
// biases the model into writing those words even when the caller didn't say them.
const TRANSCRIBE_KEYWORDS = [
  'عايز', 'عايزة', 'كشري', 'فول', 'طعمية', 'شاورما فراخ', 'شاورما لحمة', 'فطير مشلتت', 'فطير حلو',
  'بيبسي', 'مية', 'ليمون نعناع', 'رز بلبن', 'صغير', 'وسط', 'كبير', 'سوبر', 'من غير بصل',
  'توصيل', 'تيك أواي', 'كاش', 'فيزا', 'مدينة نصر', 'المعادي', 'الدقي', 'رقم الموبايل',
  'صفر', 'واحد', 'اتنين', 'تلاتة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'تمانية', 'تسعة',
  
];

// Normal turn-taking: answer ~0.7s after the caller stops talking.
const NORMAL_SILENCE_MS = 700;
// While the caller dictates a phone number they pause between digit groups
// ("صفر مية وعشرة ... تلاتة أربعة خمسة ..."), so wait longer before treating it as done.
const PHONE_SILENCE_MS = 1800;
let currentSilenceMs = NORMAL_SILENCE_MS;

// Hang up when the caller stays silent this long after the agent finished talking.
const IDLE_HANGUP_MS = 20_000;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

function armIdleTimer() {
  clearIdleTimer();
  if (!session) return;
  idleTimer = setTimeout(() => {
    console.info('[no caller speech for 20s — hanging up]');
    endCall('المكالمة اتقفلت لعدم الرد');
  }, IDLE_HANGUP_MS);
}

// Pause the countdown while either side is talking (or the agent is preparing a reply),
// restart it once the floor is free again.
function trackIdle(type: string) {
  switch (type) {
    case 'input_audio_buffer.speech_started': // caller talking
    case 'response.created': // agent preparing / running tools
    case 'output_audio_buffer.started': // agent talking
      clearIdleTimer();
      break;
    case 'input_audio_buffer.speech_stopped': // caller done (covers noise with no reply)
    case 'output_audio_buffer.stopped': // agent finished speaking
    case 'output_audio_buffer.cleared': // agent cut off
      armIdleTimer();
      break;
    case 'response.done': // ElevenLabs mode: a reply with nothing to say (e.g. only a tool call)
      if (useElevenLabs && !tts.isBusy) armIdleTimer();
      break;
  }
}

function setSilence(ms: number) {
  if (!session || ms === currentSilenceMs) return;
  currentSilenceMs = ms;
  // Raw partial session.update: the SDK's updateSessionConfig() would reset voice and
  // transcription to defaults, so only turn_detection is sent here.
  session.transport.sendEvent({
    type: 'session.update',
    session: {
      type: 'realtime',
      audio: {
        input: {
          turn_detection: {
            type: 'server_vad',
            threshold: 0.6,
            prefix_padding_ms: 300,
            silence_duration_ms: ms,
            create_response: true,
            interrupt_response: true,
          },
        },
      },
    },
  } as any);
}

// The agent just asked for (or about) the mobile and it isn't saved yet -> be patient.
function updatePhonePatience(history: RealtimeItem[]) {
  const last = [...history].reverse().find((i) => i.type === 'message' && i.role === 'assistant');
  if (!last || last.type !== 'message') return;
  const text = last.content.map((c: any) => c.transcript ?? c.text ?? '').join(' ');
  const askingForPhone = !cart.phone && /موبايل|تليفون|الرقم|كمّل|كمل/.test(text);
  setSilence(askingForPhone ? PHONE_SILENCE_MS : NORMAL_SILENCE_MS);
}

function setStatus(text: string, live = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('live', live);
}

function renderTranscript(history: RealtimeItem[]) {
  transcriptEl.innerHTML = '';
  for (const item of history) {
    if (item.type !== 'message' || item.role === 'system') continue;
    const text = item.content
      .map((c: any) => c.transcript ?? c.text ?? '')
      .join(' ')
      .trim();
    const pending = !text && item.role === 'user';
    if (!text && !pending) continue;
    const div = document.createElement('div');
    div.className = `msg ${item.role}`;
    div.textContent = pending ? '🎤 …' : text;
    transcriptEl.appendChild(div);
  }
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
  const div = document.createElement('div');
  div.className = 'placed';
  div.textContent = `✅ تم تسجيل الأوردر رقم ${orderId} — جاهز خلال ${etaMinutes} دقيقة`;
  orderEl.appendChild(div);
  loadOrders();
});

window.addEventListener('transfer-requested', (e) => {
  const { reason } = (e as CustomEvent).detail;
  const div = document.createElement('div');
  div.className = 'placed transfer';
  div.textContent = `👤 طلب تحويل لمشرف: ${reason}`;
  orderEl.appendChild(div);
});

// One audio element, unlocked during the tap, so iPhone/Android allow the agent's voice to play.
const speaker = document.createElement('audio');
speaker.autoplay = true;
speaker.setAttribute('playsinline', '');
document.body.appendChild(speaker);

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

async function startCall() {
  startBtn.disabled = true;
  speaker.play().catch(() => {}); // must run inside the tap handler on mobile
  tts.unlock(); // same for the ElevenLabs audio context
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus('المتصفح مش سامح بالمايك — لازم تفتح الصفحة بـ https');
    startBtn.disabled = false;
    return;
  }
  setStatus('جاري الاتصال...');
  try {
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
    const { value, model } = await res.json();

    cart.clear();
    callPasscode = passcode;

    // Our own mic stream with echo cancellation, so the agent's voice coming out of the
    // speakers isn't heard as the caller talking (which cut the agent off mid-sentence).
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });

    // In ElevenLabs mode the agent's voice param is unused; OpenAI only sends text.
    const agent = useElevenLabs ? createRestaurantAgent('marin', true) : createRestaurantAgent(voiceSel.value);
    session = new RealtimeSession(agent, {
      model,
      transport: new OpenAIRealtimeWebRTC({ mediaStream: micStream, audioElement: speaker }),
      config: {
        outputModalities: useElevenLabs ? ['text'] : ['audio'],
        audio: {
          input: {
            // Transcription is a separate model; it only feeds the on-screen text.
            transcription: { model: 'gpt-transcribe', language: 'ar', keywords: TRANSCRIBE_KEYWORDS },
            // server_vad with a higher threshold ignores echo/background noise better than
            // semantic_vad, and waits a bit longer before deciding the caller finished.
            turnDetection: {
              type: 'server_vad',
              threshold: 0.6,
              prefixPaddingMs: 300,
              silenceDurationMs: NORMAL_SILENCE_MS,
              interruptResponse: true,
            },
            noiseReduction: { type: 'near_field' },
          },
          output: { speed: Number(speedSel.value) },
        },
      },
    });

    currentSilenceMs = NORMAL_SILENCE_MS;
    session.on('history_updated', (history) => {
      renderTranscript(history);
      updatePhonePatience(history);
    });
    session.on('audio_interrupted', () => console.info('[agent was interrupted by caller audio]'));
    session.on('error', (err) => {
      console.error('Realtime error', err);
      setStatus('حصل خطأ — بص على الـ console');
    });
    session.on('transport_event', (ev: any) => {
      trackIdle(ev.type);
      if (useElevenLabs) {
        if (ev.type === 'input_audio_buffer.speech_started') tts.stop(); // caller barged in
        else if (ev.type === 'response.output_text.delta') tts.pushDelta(ev.response_id, ev.delta);
        else if (ev.type === 'response.output_text.done') tts.endResponse(ev.response_id);
      }
      if (ev.type === 'conversation.item.input_audio_transcription.failed') {
        console.warn('Transcription failed', ev.error);
      }
      if (ev.type === 'error') console.error('Server error', ev);
    });

    await session.connect({ apiKey: value });
    setStatus('المكالمة شغالة — اتكلم براحتك', true);
    endBtn.disabled = false;
    armIdleTimer(); // fallback in case the greeting never starts

    // Make the agent greet the caller first, like a real call center.
    session.transport.sendEvent({ type: 'response.create' } as any);
  } catch (err) {
    console.error(err);
    setStatus('مقدرناش نوصل. اتأكد إن السيرفر شغال والمفتاح صح.');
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
  session?.close(); // closes the WebRTC connection, which ends the Realtime API session
  session = null;
  stopMic();
  setStatus(reason);
  endBtn.disabled = true;
  startBtn.disabled = false;
}

startBtn.addEventListener('click', startCall);
endBtn.addEventListener('click', () => endCall());

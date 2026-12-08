import { OpenAIRealtimeWebRTC, RealtimeSession, type RealtimeItem } from '@openai/agents/realtime';
import { createRestaurantAgent } from './agent';
import { cart } from './order-state';

const startBtn = document.getElementById('start') as HTMLButtonElement;
const endBtn = document.getElementById('end') as HTMLButtonElement;
const statusEl = document.getElementById('status')!;
const transcriptEl = document.getElementById('transcript')!;
const orderEl = document.getElementById('order')!;
const voiceSel = document.getElementById('voice') as HTMLSelectElement;
const speedSel = document.getElementById('speed') as HTMLSelectElement;

let session: RealtimeSession | null = null;
let micStream: MediaStream | null = null;

// Helps the transcription model with Egyptian words and menu items.
const TRANSCRIBE_PROMPT =
  'مكالمة تليفون لطلب أكل من مطعم مصري باللهجة المصرية العامية. كلمات متوقعة: عايز، عايزة، كشري، فول، طعمية، شاورما فراخ، شاورما لحمة، فطير مشلتت، بيبسي، ليمون نعناع، رز بلبن، صغير، وسط، كبير، سوبر، من غير بصل، العنوان، مدينة نصر، المعادي، الدقي، رقم الموبايل.';

function setStatus(text: string) {
  statusEl.textContent = text;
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

window.addEventListener('order-placed', (e) => {
  const { orderId, etaMinutes } = (e as CustomEvent).detail;
  const div = document.createElement('div');
  div.className = 'placed';
  div.textContent = `✅ تم تسجيل الأوردر رقم ${orderId} — جاهز خلال ${etaMinutes} دقيقة`;
  orderEl.appendChild(div);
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
async function getPasscode(): Promise<string | null> {
  const { passcodeRequired } = await fetch('/api/config').then((r) => r.json());
  if (!passcodeRequired) return '';
  const saved = sessionStorage.getItem('demo-passcode');
  if (saved) return saved;
  const code = prompt('اكتب كود الديمو:');
  if (code) sessionStorage.setItem('demo-passcode', code);
  return code;
}

async function startCall() {
  startBtn.disabled = true;
  speaker.play().catch(() => {}); // must run inside the tap handler on mobile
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

    // Our own mic stream with echo cancellation, so the agent's voice coming out of the
    // speakers isn't heard as the caller talking (which cut the agent off mid-sentence).
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });

    session = new RealtimeSession(createRestaurantAgent(voiceSel.value), {
      model,
      transport: new OpenAIRealtimeWebRTC({ mediaStream: micStream, audioElement: speaker }),
      config: {
        audio: {
          input: {
            // Transcription is a separate model; it only feeds the on-screen text.
            transcription: { model: 'gpt-4o-transcribe', language: 'ar', prompt: TRANSCRIBE_PROMPT },
            // server_vad with a higher threshold ignores echo/background noise better than
            // semantic_vad, and waits a bit longer before deciding the caller finished.
            turnDetection: {
              type: 'server_vad',
              threshold: 0.6,
              prefixPaddingMs: 300,
              silenceDurationMs: 700,
              interruptResponse: true,
            },
            noiseReduction: { type: 'near_field' },
          },
          output: { speed: Number(speedSel.value) },
        },
      },
    });

    session.on('history_updated', renderTranscript);
    session.on('audio_interrupted', () => console.info('[agent was interrupted by caller audio]'));
    session.on('error', (err) => {
      console.error('Realtime error', err);
      setStatus('حصل خطأ — بص على الـ console');
    });
    session.on('transport_event', (ev: any) => {
      if (ev.type === 'conversation.item.input_audio_transcription.failed') {
        console.warn('Transcription failed', ev.error);
      }
      if (ev.type === 'error') console.error('Server error', ev);
    });

    await session.connect({ apiKey: value });
    setStatus('🟢 المكالمة شغالة — اتكلم براحتك');
    endBtn.disabled = false;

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

function endCall() {
  session?.close();
  session = null;
  stopMic();
  setStatus('المكالمة خلصت');
  endBtn.disabled = true;
  startBtn.disabled = false;
}

startBtn.addEventListener('click', startCall);
endBtn.addEventListener('click', endCall);

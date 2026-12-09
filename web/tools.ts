// The agent's tools, run in the browser because they update the cart for this call.
// Their schemas (what the model sees) are in server/agent.ts — keep the two in sync.
import { getCallId } from './call-log';
import {
  DELIVERY_AREAS,
  MIN_ORDER,
  isValidEgyptianMobile,
  normalizePhone,
  phoneProblem,
  phoneReadback,
} from '../server/menu';
import { groupReadback } from '../server/spoken-numbers';
import { cart } from './order-state';

type Args = Record<string, any>;

// Compact cart view for the model. Tool outputs stay in the history and are re-sent on
// every later request, so this keeps only what the agent needs to talk about the order.
function orderForModel() {
  const s = cart.summary();
  return {
    type: s.orderType,
    lines: s.lines.map((l) => `${l.name}${l.size ? ` ${l.size}` : ''} ×${l.qty} = ${l.lineTotal}${l.notes ? ` (${l.notes})` : ''}`),
    subtotal: s.subtotal,
    deliveryFee: s.deliveryFee,
    total: s.total,
    meetsMinimum: s.meetsMinimum,
  };
}

const TOOLS: Record<string, (args: Args) => unknown | Promise<unknown>> = {
  set_order_type({ order_type }) {
    cart.setOrderType(order_type);
    return { ok: true };
  },

  check_delivery_area({ area }) {
    const clean = String(area).replace(/\s+/g, ' ').trim();
    const match = DELIVERY_AREAS.find((a) => clean.includes(a) || a.includes(clean));
    return match
      ? { delivers: true, area: match }
      : { delivers: false, suggestion: 'offer pickup' };
  },

  add_item({ item_id, size, qty, notes }) {
    const r = cart.add({ itemId: item_id, size, qty, notes });
    return r.ok ? { ok: true, order: orderForModel() } : r;
  },

  remove_item({ item_id, size, qty }) {
    const ok = cart.remove(item_id, size, qty);
    return ok ? { ok: true, order: orderForModel() } : { ok: false, error: 'الصنف ده مش في الأوردر' };
  },

  get_order_summary() {
    return orderForModel();
  },

  save_phone({ groups }) {
    // Groups exactly as the caller said them, e.g. ["010","35","47","12","89"].
    const parts = (Array.isArray(groups) ? groups : [String(groups ?? '')])
      .map((g: unknown) => normalizePhone(String(g)))
      .filter(Boolean);
    const joined = parts.join('');
    const phone = normalizePhone(joined);
    // Read back in the caller's grouping, unless normalizing changed the digits (+20, missing 0).
    const readback = phone === joined && parts.length ? groupReadback(parts) : phoneReadback(phone);
    const problem = phoneProblem(phone, readback);
    if (problem) {
      cart.phone = null;
      return { ok: false, error: problem };
    }
    cart.phone = phone;
    window.dispatchEvent(new CustomEvent('phone-saved', { detail: cart.phone }));
    return { ok: true, phone: cart.phone, readback };
  },

  // Returning caller: looks up the number saved with save_phone in past orders.
  async lookup_customer() {
    if (!cart.phone) return { ok: false, error: 'لازم تسجلي رقم الموبايل الأول بـ save_phone' };
    const res = await fetch(`/api/customer?phone=${encodeURIComponent(cart.phone)}`, {
      headers: { 'x-demo-passcode': sessionStorage.getItem('demo-passcode') ?? '' },
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data.error ?? 'مش قادرين نوصل للبيانات دلوقتي' };
    if (!data.found) return { ok: true, found: false };
    const address: string | null = data.lastAddress;
    const area = address ? DELIVERY_AREAS.find((a) => address.includes(a)) ?? null : null;
    return {
      ok: true,
      found: true,
      name: data.name,
      lastAddress: address,
      // Whether we still deliver to the area in the saved address (null = area not recognized).
      lastAddressArea: area,
    };
  },

  async place_order({ name, phone: spoken, address, payment_method }) {
    const s = cart.summary();
    const phone = cart.phone ?? spoken ?? '';
    if (s.lines.length === 0) return { ok: false, error: 'الأوردر فاضي' };
    if (!s.meetsMinimum) return { ok: false, error: `الأوردر أقل من الحد الأدنى ${MIN_ORDER} جنيه` };
    if (!isValidEgyptianMobile(phone)) return { ok: false, error: phoneProblem(phone) ?? 'رقم الموبايل مش مظبوط' };
    if (cart.orderType === 'delivery' && !address) return { ok: false, error: 'محتاجين العنوان للتوصيل' };

    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-call-id': getCallId() },
      body: JSON.stringify({
        name,
        phone: normalizePhone(phone),
        address,
        orderType: cart.orderType,
        paymentMethod: payment_method,
        lines: cart.lines,
      }),
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data.error };
    window.dispatchEvent(new CustomEvent('order-placed', { detail: data }));
    return { ok: true, ...data };
  },

  transfer_to_human({ reason }) {
    window.dispatchEvent(new CustomEvent('transfer-requested', { detail: { reason } }));
    return { ok: true, message: 'تم تحويل المكالمة لمشرف، هيرد عليه خلال دقيقة' };
  },
};

/** Runs one function call from the model and returns its output as a JSON string. */
export async function runTool(name: string, argsJson: string): Promise<string> {
  const tool = TOOLS[name];
  if (!tool) return JSON.stringify({ ok: false, error: `unknown tool ${name}` });
  try {
    return JSON.stringify(await tool(JSON.parse(argsJson || '{}')));
  } catch (err) {
    console.error(`tool ${name} failed`, err);
    return JSON.stringify({ ok: false, error: 'حصلت مشكلة، جربي تاني' });
  }
}

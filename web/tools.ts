// The agent's tools, run in the browser because they update the cart for this call.
// Their schemas (what the model sees) are in server/agent.ts — keep the two in sync.
import { getCallId } from './call-log';
import { isValidEgyptianMobile, normalizePhone, phoneReadback } from '../server/menu';
import { matchArea, phoneProblemFor } from '../server/restaurants';
import { groupReadback, groupReadbackEn, phoneReadbackEn } from '../server/spoken-numbers';
import { cart } from './order-state';
import { currentRestaurant, isEnglish } from './restaurant';

// Tool error messages in the language the agent speaks.
const msg = (ar: string, en: string) => (isEnglish() ? en : ar);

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
    const match = matchArea(currentRestaurant(), String(area));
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
    return ok ? { ok: true, order: orderForModel() } : { ok: false, error: msg('الصنف ده مش في الأوردر', 'That item is not in the order') };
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
    const asSaid = phone === joined && parts.length > 0;
    const readback = isEnglish()
      ? asSaid ? groupReadbackEn(parts) : phoneReadbackEn(phone)
      : asSaid ? groupReadback(parts) : phoneReadback(phone);
    const problem = phoneProblemFor(currentRestaurant(), phone, readback);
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
    if (!cart.phone) return { ok: false, error: msg('لازم تسجلي رقم الموبايل الأول بـ save_phone', 'Save the mobile number with save_phone first') };
    const restaurant = encodeURIComponent(currentRestaurant().id);
    const res = await fetch(`/api/customer?phone=${encodeURIComponent(cart.phone)}&restaurant=${restaurant}`, {
      headers: { 'x-demo-passcode': sessionStorage.getItem('demo-passcode') ?? '' },
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data.error ?? msg('مش قادرين نوصل للبيانات دلوقتي', "Can't reach the customer records right now") };
    if (!data.found) return { ok: true, found: false };
    const address: string | null = data.lastAddress;
    const area = address ? matchArea(currentRestaurant(), address) ?? null : null;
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
    const r = currentRestaurant();
    if (s.lines.length === 0) return { ok: false, error: msg('الأوردر فاضي', 'The order is empty') };
    if (!s.meetsMinimum) {
      return { ok: false, error: msg(`الأوردر أقل من الحد الأدنى ${r.minOrder} جنيه`, `The order is below the ${r.minOrder} EGP minimum`) };
    }
    if (!isValidEgyptianMobile(phone)) {
      return { ok: false, error: phoneProblemFor(r, phone) ?? msg('رقم الموبايل مش مظبوط', 'The mobile number is not valid') };
    }
    if (cart.orderType === 'delivery' && !address) {
      return { ok: false, error: msg('محتاجين العنوان للتوصيل', 'A delivery address is needed') };
    }

    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-call-id': getCallId() },
      body: JSON.stringify({
        restaurant: r.id,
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
    return {
      ok: true,
      message: msg('تم تحويل المكالمة لمشرف، هيرد عليه خلال دقيقة', 'Call transferred to a supervisor, who will answer within a minute'),
    };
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
    return JSON.stringify({ ok: false, error: msg('حصلت مشكلة، جربي تاني', 'Something went wrong, try again') });
  }
}

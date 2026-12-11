// The agent's tools, run in the browser because they update the cart for this call.
// Their schemas (what the model sees) are in server/agent.ts — keep the two in sync.
import { getCallId } from './call-log';
import { isValidEgyptianMobile, normalizePhone } from '../server/menu';
import { matchArea, phoneProblemFor } from '../server/restaurants';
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

  async place_order({ name, address, payment_method }) {
    const s = cart.summary();
    // Typed in (and verified) before the call started.
    const phone = cart.phone ?? '';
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

  // Custom businesses ("Add your business"): something the caller wants the team to follow up on.
  async take_request({ name, need, details, preferred_time, service_id, option }) {
    const phone = cart.phone ?? '';
    if (!need) return { ok: false, error: msg('لازم تكتب العميل عايز إيه', 'Say what the caller needs') };
    const res = await fetch('/api/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-call-id': getCallId() },
      // service_id only names the service: the server adds its price from the price list.
      body: JSON.stringify({ restaurant: currentRestaurant().id, phone, name, need, details, preferredTime: preferred_time, serviceId: service_id, option }),
    });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: data.error };
    window.dispatchEvent(new CustomEvent('request-saved', { detail: { need, requestId: data.requestId } }));
    return {
      ok: true,
      requestId: data.requestId,
      ...(data.service && { service: data.service, price: data.price, ...(data.priceMax && { priceMax: data.priceMax }) }),
      message: msg('الطلب اتسجل، والفريق هيكلم العميل على رقم موبايله', "Saved; the team will contact the caller on their mobile number"),
    };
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

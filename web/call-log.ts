// Identifies the current call in the server logs (Vercel Runtime Logs): every /api/chat
// and /api/orders request carries it as `x-call-id`, and the call's end is reported with
// its transcript to /api/call-end.
import type { Item } from './conversation';
import { currentRestaurant } from './restaurant';

let callId = '';
let startedAt = 0;
let orderId: string | null = null;
let transfer: string | null = null;

export function startCallLog(): void {
  callId = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  startedAt = Date.now();
  orderId = null;
  transfer = null;
}

export const getCallId = () => callId;
export const noteOrder = (id: string) => (orderId = String(id));
export const noteTransfer = (reason: string) => (transfer = reason);

/** Report the end of the call once; keepalive lets it finish even when the tab is closing. */
export function sendCallEnd(reason: string, items: Item[], passcode: string): void {
  if (!callId) return;
  // Reasoning items are encrypted blobs: no use in a log, and keepalive bodies are capped at 64 KB.
  const transcript = items.filter((i) => i.type !== 'reasoning');
  const restaurant = currentRestaurant().id;
  let body = JSON.stringify({
    restaurant,
    reason: transfer ? `${reason} (transfer: ${transfer})` : reason,
    durationSec: Math.round((Date.now() - startedAt) / 1000),
    orderId,
    items: transcript,
  });
  if (body.length > 60_000) {
    body = JSON.stringify({ restaurant, reason, durationSec: Math.round((Date.now() - startedAt) / 1000), orderId, items: [] });
  }
  fetch('/api/call-end', {
    method: 'POST',
    keepalive: true,
    headers: { 'content-type': 'application/json', 'x-demo-passcode': passcode, 'x-call-id': callId },
    body,
  }).catch((err) => console.warn('call-end log failed', err));
  callId = '';
}

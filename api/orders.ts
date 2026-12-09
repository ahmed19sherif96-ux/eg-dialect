import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createOrder, getOrders } from '../server/handlers.js';

export default function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'GET') {
    const passcode = req.headers['x-demo-passcode'];
    const { status, body } = getOrders(Array.isArray(passcode) ? passcode[0] : passcode);
    return res.status(status).json(body);
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const callId = req.headers['x-call-id'];
  const { status, body } = createOrder(req.body, Array.isArray(callId) ? callId[0] : callId);
  res.status(status).json(body);
}

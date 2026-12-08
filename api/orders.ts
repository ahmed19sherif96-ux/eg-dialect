import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createOrder } from '../server/handlers.js';

export default function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const { status, body } = createOrder(req.body);
  res.status(status).json(body);
}

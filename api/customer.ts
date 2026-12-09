import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getCustomer } from '../server/handlers.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });
  const passcode = req.headers['x-demo-passcode'];
  const phone = req.query.phone;
  const { status, body } = await getCustomer(
    Array.isArray(phone) ? phone[0] : phone,
    Array.isArray(passcode) ? passcode[0] : passcode,
    req.query.restaurant,
  );
  res.status(status).json(body);
}

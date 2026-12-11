import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getCustomer } from '../../server/handlers.js';

// The caller's mobile number, typed in before the call: look it up, or add it if new.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const passcode = req.headers['x-demo-passcode'];
  const phone = req.body?.phone;
  const { status, body } = await getCustomer(
    typeof phone === 'string' ? phone : undefined,
    Array.isArray(passcode) ? passcode[0] : passcode,
    req.body?.restaurant,
  );
  res.status(status).json(body);
}

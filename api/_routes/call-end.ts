import type { VercelRequest, VercelResponse } from '@vercel/node';
import { logCallEnd } from '../../server/handlers.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const passcode = req.headers['x-demo-passcode'];
  const callId = req.headers['x-call-id'];
  const { status, body } = await logCallEnd(
    req.body,
    Array.isArray(passcode) ? passcode[0] : passcode,
    Array.isArray(callId) ? callId[0] : callId,
  );
  res.status(status).json(body);
}

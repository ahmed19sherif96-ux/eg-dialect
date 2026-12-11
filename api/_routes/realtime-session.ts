import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createRealtimeSession } from '../../server/realtime/session.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });

  const header = (name: string) => {
    const v = req.headers[name];
    return Array.isArray(v) ? v[0] : v;
  };
  const ip = header('x-forwarded-for')?.split(',')[0]?.trim() ?? req.socket?.remoteAddress ?? 'unknown';

  const { status, body } = await createRealtimeSession(
    header('x-demo-passcode'),
    ip,
    req.query.restaurant,
    req.query.model,
    req.query.voice,
    header('x-call-id'),
  );
  res.status(status).json(body);
}

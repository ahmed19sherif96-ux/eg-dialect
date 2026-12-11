import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createRequestHandler, listRequestsHandler } from '../../server/business/handlers.js';

const header = (req: VercelRequest, name: string) => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};
const clientIp = (req: VercelRequest) => header(req, 'x-forwarded-for')?.split(',')[0]?.trim() ?? req.socket?.remoteAddress ?? 'unknown';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'GET') {
    const { status, body } = await listRequestsHandler(header(req, 'x-demo-passcode'), req.query.restaurant);
    return res.status(status).json(body);
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const { status, body } = await createRequestHandler(req.body, header(req, 'x-call-id'));
  res.status(status).json(body);
}

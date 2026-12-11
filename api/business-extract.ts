import type { VercelRequest, VercelResponse } from '@vercel/node';
import { extractHandler } from '../server/business/handlers.js';

const header = (req: VercelRequest, name: string) => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};
const clientIp = (req: VercelRequest) => header(req, 'x-forwarded-for')?.split(',')[0]?.trim() ?? req.socket?.remoteAddress ?? 'unknown';

// Note: Vercel caps request bodies at about 4.5 MB, so large files (long call recordings)
// need the Express server (npm start, e.g. on Render).
export const config = { maxDuration: 300 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  const { status, body } = await extractHandler(req.body, header(req, 'x-demo-passcode'), clientIp(req));
  res.status(status).json(body);
}

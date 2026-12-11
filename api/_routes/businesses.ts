import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getBusinessHandler, listBusinessesHandler, saveBusinessHandler } from '../../server/business/handlers.js';

const header = (req: VercelRequest, name: string) => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};
const clientIp = (req: VercelRequest) => header(req, 'x-forwarded-for')?.split(',')[0]?.trim() ?? req.socket?.remoteAddress ?? 'unknown';

// GET (list, or one with ?id=), POST (create), PUT ?id= (update).
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const passcode = header(req, 'x-demo-passcode');
  const id = Array.isArray(req.query.id) ? req.query.id[0] : req.query.id;
  let result;
  if (req.method === 'GET') result = id ? await getBusinessHandler(id, passcode) : await listBusinessesHandler(passcode);
  else if (req.method === 'POST') result = await saveBusinessHandler(req.body, passcode);
  else if (req.method === 'PUT') result = await saveBusinessHandler(req.body, passcode, id ?? '');
  else return res.status(405).json({ error: 'method_not_allowed' });
  res.status(result.status).json(result.body);
}

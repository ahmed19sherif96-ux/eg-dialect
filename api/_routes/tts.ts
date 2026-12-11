import type { VercelRequest, VercelResponse } from '@vercel/node';
import { sendTts, synthesize } from '../../server/pipeline/tts.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });

  const passcodeHeader = req.headers['x-demo-passcode'];
  const passcode = Array.isArray(passcodeHeader) ? passcodeHeader[0] : passcodeHeader;
  const forwardedFor = req.headers['x-forwarded-for'];
  const ip =
    (Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor)?.split(',')[0]?.trim() ??
    req.socket?.remoteAddress ??
    'unknown';

  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const result = await synthesize(req.body ?? {}, passcode, ip, abort.signal);
  await sendTts(result, res);
}

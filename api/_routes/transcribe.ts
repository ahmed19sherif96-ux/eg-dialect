import type { VercelRequest, VercelResponse } from '@vercel/node';
import { transcribe } from '../../server/handlers.js';

// One caller turn of audio (base64 WAV) for OpenRouter speech-to-text.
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
  const { status, body } = await transcribe(req.body ?? {}, passcode, ip, abort.signal);
  if (!res.writableEnded) res.status(status).json(body);
}

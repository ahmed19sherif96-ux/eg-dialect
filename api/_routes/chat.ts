import type { VercelRequest, VercelResponse } from '@vercel/node';
import { chat } from '../../server/pipeline/chat.js';
import { sendTts } from '../../server/pipeline/tts.js';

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
  const callIdHeader = req.headers['x-call-id'];
  const callId = Array.isArray(callIdHeader) ? callIdHeader[0] : callIdHeader;
  const result = await chat(req.body ?? {}, passcode, ip, abort.signal, callId);
  await sendTts(result, res);
}

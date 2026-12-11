import type { VercelRequest, VercelResponse } from '@vercel/node';
import businesses from './_routes/businesses.js';
import callEnd from './_routes/call-end.js';
import chat from './_routes/chat.js';
import config from './_routes/config.js';
import customer from './_routes/customer.js';
import menu from './_routes/menu.js';
import orders from './_routes/orders.js';
import realtimeSession from './_routes/realtime-session.js';
import requests from './_routes/requests.js';
import session from './_routes/session.js';
import transcribe from './_routes/transcribe.js';
import tts from './_routes/tts.js';

// One serverless function for every /api/<route> endpoint, so the deployment
// stays under the Hobby plan's 12-function limit. Files under api/_routes are
// not deployed as functions of their own. business-extract and
// business-generate stay separate because they need a longer maxDuration.
const routes: Record<string, (req: VercelRequest, res: VercelResponse) => unknown> = {
  businesses,
  'call-end': callEnd,
  chat,
  config,
  customer,
  menu,
  orders,
  'realtime-session': realtimeSession,
  requests,
  session,
  transcribe,
  tts,
};

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const route = Array.isArray(req.query.route) ? req.query.route[0] : req.query.route;
  const target = route ? routes[route] : undefined;
  if (!target) return res.status(404).json({ error: 'not_found' });
  await target(req, res);
}

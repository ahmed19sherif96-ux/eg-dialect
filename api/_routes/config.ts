import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getConfig } from '../../server/handlers.js';

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  res.status(200).json(await getConfig());
}

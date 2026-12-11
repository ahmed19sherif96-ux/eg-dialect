import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getMenu } from '../../server/handlers.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const { status, body } = await getMenu(req.query.restaurant);
  res.status(status).json(body);
}

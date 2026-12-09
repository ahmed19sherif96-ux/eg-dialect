import 'dotenv/config';
import express from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { MODEL, PORT, assertApiKey } from './env.js';
import { createOrder, createSession, getConfig, getMenu, getOrders } from './handlers.js';
import { sendTts, synthesize } from './tts.js';

try {
  assertApiKey();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const app = express();
app.set('trust proxy', 1); // behind Render's proxy, so req.ip is the real caller
app.use(express.json({ limit: '50kb' }));

app.get('/api/config', (_req, res) => res.json(getConfig()));

app.post('/api/session', async (req, res) => {
  const { status, body } = await createSession(req.get('x-demo-passcode'), req.ip ?? 'unknown');
  res.status(status).json(body);
});

// Speaks one sentence with ElevenLabs; aborted when the caller interrupts (browser cancels the fetch).
app.post('/api/tts', async (req, res) => {
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const result = await synthesize(req.body, req.get('x-demo-passcode'), req.ip ?? 'unknown', abort.signal);
  await sendTts(result, res);
});

app.get('/api/menu', (_req, res) => res.json(getMenu()));

app.post('/api/orders', (req, res) => {
  const { status, body } = createOrder(req.body);
  res.status(status).json(body);
});

// Order history contains customer names/phones/addresses, so it's gated behind the demo passcode.
app.get('/api/orders', (req, res) => {
  const { status, body } = getOrders(req.get('x-demo-passcode'));
  res.status(status).json(body);
});

// In production, serve the built web page from the same server (one service, one URL).
const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
if (process.env.NODE_ENV === 'production' && existsSync(distDir)) {
  app.use(express.static(distDir));
}

app.listen(PORT, () => {
  console.log(`Server on http://localhost:${PORT} (model: ${MODEL}, voice: ${getConfig().tts.provider})`);
});

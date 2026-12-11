import 'dotenv/config';
import express from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { PORT, assertApiKey } from './env.js';
import { llmConfig } from './pipeline/llm.js';
import { sttConfig } from './pipeline/stt.js';
import { chat } from './pipeline/chat.js';
import { createOrder, createSession, getBuiltInConfig, getConfig, getCustomer, getMenu, getOrders, logCallEnd, transcribe } from './handlers.js';
import { sendTts, synthesize } from './pipeline/tts.js';
import { createRealtimeSession, realtimeConfig } from './realtime/session.js';
import {
  createRequestHandler,
  extractHandler,
  generateHandler,
  getBusinessHandler,
  listBusinessesHandler,
  listRequestsHandler,
  saveBusinessHandler,
} from './business/handlers.js';
import { EXTRACT_LIMIT } from './business/extract.js';

try {
  assertApiKey();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const app = express();
app.set('trust proxy', 1); // behind Render's proxy, so req.ip is the real caller

// The chat history grows during a call, so /api/chat gets a larger body limit.
app.use('/api/chat', express.json({ limit: '1mb' }));
app.use('/api/call-end', express.json({ limit: '1mb' }));
// One caller turn of audio (base64 WAV) for OpenRouter speech-to-text.
app.use('/api/transcribe', express.json({ limit: '2mb' }));
// "Add your business": uploaded files (base64) and the owner's documents and prompt.
app.use('/api/business-extract', express.json({ limit: Math.ceil((EXTRACT_LIMIT.maxTotalBytes * 4) / 3) + 1_000_000 }));
app.use('/api/business-generate', express.json({ limit: '3mb' }));
app.use('/api/businesses', express.json({ limit: '3mb' }));
app.use(express.json({ limit: '50kb' }));

app.get('/api/config', async (_req, res) => res.json(await getConfig()));

app.post('/api/session', async (req, res) => {
  const { status, body } = await createSession(
    req.get('x-demo-passcode'),
    req.ip ?? 'unknown',
    req.query.restaurant,
    req.query.stt,
    req.query.sttModel,
  );
  res.status(status).json(body);
});

// Realtime flow: mints a gpt-realtime session (prompt, tools and voice set here).
app.post('/api/realtime-session', async (req, res) => {
  const { status, body } = await createRealtimeSession(
    req.get('x-demo-passcode'),
    req.ip ?? 'unknown',
    req.query.restaurant,
    req.query.model,
    req.query.voice,
    req.get('x-call-id'),
  );
  res.status(status).json(body);
});

// Turns one caller turn into text with the OpenRouter speech-to-text model picked in settings.
app.post('/api/transcribe', async (req, res) => {
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const { status, body } = await transcribe(req.body, req.get('x-demo-passcode'), req.ip ?? 'unknown', abort.signal);
  if (!res.writableEnded) res.status(status).json(body);
});

// Speaks one sentence with the picked voice (ElevenLabs, Deepgram or OpenRouter); aborted when the caller interrupts (browser cancels the fetch).
app.post('/api/tts', async (req, res) => {
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const result = await synthesize(req.body, req.get('x-demo-passcode'), req.ip ?? 'unknown', abort.signal);
  await sendTts(result, res);
});

// One reply from the text model, streamed; aborted when the caller interrupts.
app.post('/api/chat', async (req, res) => {
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const result = await chat(req.body, req.get('x-demo-passcode'), req.ip ?? 'unknown', abort.signal, req.get('x-call-id'));
  await sendTts(result, res);
});

app.get('/api/menu', async (req, res) => {
  const { status, body } = await getMenu(req.query.restaurant);
  res.status(status).json(body);
});

// ---- "Add your business" ----
// Uploaded files -> text (PDF, DOCX, TXT, call recordings).
app.post('/api/business-extract', async (req, res) => {
  const { status, body } = await extractHandler(req.body, req.get('x-demo-passcode'), req.ip ?? 'unknown');
  res.status(status).json(body);
});
// The AI writes the agent's prompt, variables and catalog from the owner's material.
app.post('/api/business-generate', async (req, res) => {
  const { status, body } = await generateHandler(req.body, req.get('x-demo-passcode'), req.ip ?? 'unknown');
  res.status(status).json(body);
});
// List (no id) or read one (?id=) business; create (POST) or update (PUT ?id=) one.
app.get('/api/businesses', async (req, res) => {
  const passcode = req.get('x-demo-passcode');
  const { status, body } = req.query.id ? await getBusinessHandler(req.query.id, passcode) : await listBusinessesHandler(passcode);
  res.status(status).json(body);
});
app.post('/api/businesses', async (req, res) => {
  const { status, body } = await saveBusinessHandler(req.body, req.get('x-demo-passcode'));
  res.status(status).json(body);
});
app.put('/api/businesses', async (req, res) => {
  const { status, body } = await saveBusinessHandler(req.body, req.get('x-demo-passcode'), req.query.id ?? '');
  res.status(status).json(body);
});
// What callers asked the team for (take_request tool), per business.
app.post('/api/requests', async (req, res) => {
  const { status, body } = await createRequestHandler(req.body, req.get('x-call-id'));
  res.status(status).json(body);
});
app.get('/api/requests', async (req, res) => {
  const { status, body } = await listRequestsHandler(req.get('x-demo-passcode'), req.query.restaurant);
  res.status(status).json(body);
});

app.post('/api/orders', async (req, res) => {
  const { status, body } = await createOrder(req.body, req.get('x-call-id'));
  res.status(status).json(body);
});

// Summary of a finished call (with its transcript), written to the logs.
app.post('/api/call-end', async (req, res) => {
  const { status, body } = await logCallEnd(req.body, req.get('x-demo-passcode'), req.get('x-call-id'));
  res.status(status).json(body);
});

// Order history contains customer names/phones/addresses, so it's gated behind the demo passcode.
app.get('/api/orders', async (req, res) => {
  const { status, body } = await getOrders(req.get('x-demo-passcode'), req.query.restaurant);
  res.status(status).json(body);
});

// The caller's mobile number, typed in before the call: look it up, or add it if new.
app.post('/api/customer', async (req, res) => {
  const phone = typeof req.body?.phone === 'string' ? req.body.phone : undefined;
  const { status, body } = await getCustomer(phone, req.get('x-demo-passcode'), req.body?.restaurant);
  res.status(status).json(body);
});

// In production, serve the built web page from the same server (one service, one URL).
const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
if (process.env.NODE_ENV === 'production' && existsSync(distDir)) {
  app.use(express.static(distDir));
}

app.listen(PORT, () => {
  const text = llmConfig().providers.filter((p) => p.enabled).map((p) => `${p.id}: ${p.models.join(', ')}`).join('; ');
  const stt = sttConfig().providers.filter((p) => p.enabled).map((p) => p.id).join(', ');
  const voices = getBuiltInConfig().restaurants.map((r) => `${r.language}: ${r.tts.providers.filter((p) => p.enabled).map((p) => p.id).join('+') || 'none'}`).join(', ');
  const realtime = realtimeConfig().enabled ? realtimeConfig().models.join(', ') : 'none';
  console.log(`Server on http://localhost:${PORT} (text: ${text || 'none'}, speech-to-text: ${stt || 'none'}, voice: ${voices || 'none'}, realtime: ${realtime})`);
});

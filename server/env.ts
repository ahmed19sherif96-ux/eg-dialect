export const PORT = Number(process.env.PORT ?? 3001);
// Text model that writes the agent's replies and calls the tools (cheap, text only).
export const TEXT_MODEL = process.env.TEXT_MODEL ?? 'gpt-6-luna';
// 'none' keeps replies fast; raise to 'low' if the agent makes ordering mistakes.
export const TEXT_REASONING_EFFORT = (process.env.TEXT_REASONING_EFFORT ?? 'none') as
  | 'none' | 'low' | 'medium' | 'high';
// Speech-to-text model for the caller's voice (OpenAI Realtime transcription session).
export const TRANSCRIBE_MODEL = process.env.TRANSCRIBE_MODEL ?? 'gpt-transcribe';
export const CHAT_LIMIT = { max: 300, windowMs: 10 * 60 * 1000, maxItems: 400, maxTextChars: 2000 }; // per IP
// When set, callers must enter this code before a call can start (protects your OpenAI credit).
export const DEMO_PASSCODE = process.env.DEMO_PASSCODE ?? '';
export const SESSION_LIMIT = { max: 5, windowMs: 2 * 60 * 1000 }; // per IP

export function assertApiKey(): void {
  if (!process.env.OPENAI_API_KEY || process.env.OPENAI_API_KEY === 'YOUR_API_KEY') {
    throw new Error('Missing OPENAI_API_KEY. Set it in .env locally, or in your host\'s dashboard.');
  }function rateLimited(ip: string): boolean {
  const now = Date.now();
  const hits = (sessionHits.get(ip) ?? []).filter((t) => now - t < SESSION_LIMIT.windowMs);
  if (hits.length >= SESSION_LIMIT.max) return true;
  hits.push(now);
  sessionHits.set(ip, hits);
  return false;
}

}

// ElevenLabs text-to-speech: speaks the text model's replies. Required, since the
// text model has no voice of its own.
export const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY ?? '';
export const ELEVENLABS_MODEL = process.env.ELEVENLABS_MODEL ?? 'eleven_flash_v2_5';
// Comma-separated voice IDs, optionally labelled: "عمر:abc123,منى:def456" or just "abc123".
export const ELEVENLABS_VOICES = (process.env.ELEVENLABS_VOICES ?? '')
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean)
  .map((entry, i) => {
    const sep = entry.lastIndexOf(':');
    return sep === -1
      ? { name: `صوت ${i + 1}`, id: entry }
      : { name: entry.slice(0, sep).trim(), id: entry.slice(sep + 1).trim() };
  });
export const TTS_LIMIT = { max: 400, windowMs: 10 * 60 * 1000, maxChars: 500 }; // per IP

export function elevenLabsEnabled(): boolean {
  return Boolean(ELEVENLABS_API_KEY) && ELEVENLABS_API_KEY !== 'YOUR_API_KEY' && ELEVENLABS_VOICES.length > 0;
}

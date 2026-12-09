export const PORT = Number(process.env.PORT ?? 3001);
export const MODEL = process.env.REALTIME_MODEL ?? 'gpt-realtime-2.1-mini';
// When set, callers must enter this code before a call can start (protects your OpenAI credit).
export const DEMO_PASSCODE = process.env.DEMO_PASSCODE ?? '';
export const SESSION_LIMIT = { max: 5, windowMs: 10 * 60 * 1000 }; // per IP

export function assertApiKey(): void {
  if (!process.env.OPENAI_API_KEY || process.env.OPENAI_API_KEY === 'YOUR_API_KEY') {
    throw new Error('Missing OPENAI_API_KEY. Set it in .env locally, or in your host\'s dashboard.');
  }
}

// ElevenLabs text-to-speech. When ELEVENLABS_API_KEY is set, the Realtime model only
// writes text and ElevenLabs speaks it; otherwise the model's built-in OpenAI voice is used.
export const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY ?? '';
export const ELEVENLABS_MODEL = process.env.ELEVENLABS_MODEL ?? 'eleven_flash_v2_5';
// Comma-separated voice IDs, optionally labelled: "سارة:abc123,منى:def456" or just "abc123".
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

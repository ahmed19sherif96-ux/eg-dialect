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

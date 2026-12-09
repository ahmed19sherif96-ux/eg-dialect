import { SESSION_LIMIT } from './env.js';

// Simple in-memory rate limit: max N new calls per IP per window, shared by both
// call flows (pipeline /api/session and /api/realtime-session).
// Note: on serverless hosts (Vercel) this only limits hits within one warm instance,
// not globally across all instances — a best-effort guard, not a hard cap.
const sessionHits = new Map<string, number[]>();
export function sessionRateLimited(ip: string): boolean {
  const now = Date.now();
  const hits = (sessionHits.get(ip) ?? []).filter((t) => now - t < SESSION_LIMIT.windowMs);
  if (hits.length >= SESSION_LIMIT.max) return true;
  hits.push(now);
  sessionHits.set(ip, hits);
  return false;
}

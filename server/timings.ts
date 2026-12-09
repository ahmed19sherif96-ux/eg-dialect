// Every timing value in the app, in one place. Shared by the server and the browser
// (web/ imports it too), so it must not use any Node-only APIs.
// Suffixes: _MS = milliseconds, _S = seconds.

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;

// ---- Turn-taking (caller's speech, OpenAI Realtime voice activity detection) ----

/** Normal turn-taking: the caller's turn ends after this much silence. */
export const NORMAL_SILENCE_MS = 700;
/**
 * While the caller dictates a phone number they pause between digit groups
 * ("صفر مية وعشرة ... تلاتة أربعة خمسة ..."), so wait longer before treating it as done.
 */
export const PHONE_SILENCE_MS = 1800;
/** Audio kept from just before speech was detected, so the first syllable isn't cut. */
export const VAD_PREFIX_PADDING_MS = 300;
/** Speech-detection sensitivity (0–1). Higher ignores echo and background noise better. */
export const VAD_THRESHOLD = 0.6;

/** Turn-detection settings for the transcription session, with the given silence length. */
export function turnDetection(silenceMs: number) {
  return {
    type: 'server_vad' as const,
    threshold: VAD_THRESHOLD,
    prefix_padding_ms: VAD_PREFIX_PADDING_MS,
    silence_duration_ms: silenceMs,
  };
}

// ---- Call ----

/** Hang up when the caller stays silent this long after the agent finished talking. */
export const IDLE_HANGUP_MS = 40 * SECOND_MS;
/** Lifetime of the short-lived Realtime client secret minted for each call. */
export const SESSION_SECRET_TTL_S = 10 * 60;

// ---- Agent voice (ElevenLabs TTS) ----

/** Delay before retrying a sentence ElevenLabs rejected as busy (409); grows per attempt. */
export const TTS_RETRY_BASE_MS = 300;
/** Audio is scheduled in pieces at least this long, to avoid crackles. */
export const TTS_MIN_CHUNK_MS = 100;
/** Small lead before the first piece plays, so it is never scheduled in the past. */
export const TTS_START_LEAD_S = 0.05;
/** Rough speaking time per character, used to guess where an interrupted sentence was cut. */
export const TTS_SECONDS_PER_CHAR = 0.07;

// ---- Rate-limit windows (per IP) ----

export const CHAT_LIMIT_WINDOW_MS = 10 * MINUTE_MS;
export const SESSION_LIMIT_WINDOW_MS = 2 * MINUTE_MS;
export const TTS_LIMIT_WINDOW_MS = 10 * MINUTE_MS;

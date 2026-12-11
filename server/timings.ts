// Every timing value in the app, in one place. Shared by the server and the browser
// (web/ imports it too), so it must not use any Node-only APIs.
// Suffixes: _MS = milliseconds, _S = seconds.

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;

// ---- Turn-taking (caller's speech, OpenAI Realtime voice activity detection) ----

/** Normal turn-taking: the caller's turn ends after this much silence. */
export const NORMAL_SILENCE_MS = 700;
/** Audio kept from just before speech was detected, so the first syllable isn't cut. */
export const VAD_PREFIX_PADDING_MS = 300;
/** Speech-detection sensitivity (0–1). Higher ignores echo and background noise better. */
export const VAD_THRESHOLD = 0.6;
/**
 * "Less sensitive mic" setting: only clear, close speech counts. A voice farther from the
 * mic (someone talking next to the caller) is quieter and is ignored more often.
 */
export const VAD_THRESHOLD_STRICT = 0.75;

/**
 * Barge-in confirmation: while the agent is talking, the caller must keep talking this long
 * before the agent stops. Shorter sounds (a cough, a bump, the agent's own voice leaking
 * back from the phone's speaker) no longer cut the agent off mid-sentence. A short real
 * reply ("لا", "أيوه") still gets through: once its transcript arrives it interrupts then.
 */
export const BARGE_IN_CONFIRM_MS = 450;

/**
 * Turn-detection settings for the transcription session, with the given silence length.
 * `strict` is the "Less sensitive mic" setting.
 */
export function turnDetection(silenceMs: number, strict = false) {
  return {
    type: 'server_vad' as const,
    threshold: strict ? VAD_THRESHOLD_STRICT : VAD_THRESHOLD,
    prefix_padding_ms: VAD_PREFIX_PADDING_MS,
    silence_duration_ms: silenceMs,
  };
}

// ---- Call ----

/** Hang up when the caller stays silent this long after the agent finished talking. */
export const IDLE_HANGUP_MS = 40 * SECOND_MS;
/** Lifetime of the short-lived Realtime client secret minted for each call. */
export const SESSION_SECRET_TTL_S = 10 * 60;
/** Lifetime of the Deepgram token; it only has to be valid when the WebSocket opens. */
export const DEEPGRAM_TOKEN_TTL_S = 60;
/**
 * Deepgram's backup end-of-turn signal: this long after the last recognized word
 * (minimum 1000). The main signal is endpointing after NORMAL_SILENCE_MS of silence.
 */
export const DEEPGRAM_UTTERANCE_END_MS = 1000;

// ---- Turn-taking for OpenRouter speech-to-text (voice detection in the browser) ----
// OpenRouter transcribes finished clips, so the browser itself decides when the caller
// starts and stops talking, from the mic's loudness (after echo cancellation).

/** Loudness (RMS, 0–1) that counts as speech, at the least. */
export const LOCAL_VAD_MIN_RMS = 0.02;
/** ...and it must also be this many times louder than the background noise. */
export const LOCAL_VAD_NOISE_RATIO = 3;
/** Speech must last this long before it counts (so a click or cough doesn't barge in). */
export const LOCAL_VAD_START_MS = 200;
/** A clip shorter than this (in speech) is dropped as noise instead of transcribed. */
export const LOCAL_VAD_MIN_CLIP_MS = 300;
/** "Less sensitive mic" setting: the same two values, stricter. */
export const LOCAL_VAD_MIN_RMS_STRICT = 0.03;
export const LOCAL_VAD_NOISE_RATIO_STRICT = 4;
/** Longest clip sent for transcription; a longer turn is cut and sent in pieces. */
export const LOCAL_VAD_MAX_CLIP_MS = 30 * SECOND_MS;

// ---- "Ignore quieter voices" setting (web/speaker-gate.ts) ----
// The browser learns how loud the caller's own turns are; a turn much quieter than that is
// someone else in the room and is dropped.

/** How often the mic's loudness is sampled. */
export const GATE_SAMPLE_MS = 50;
/** Loudness just before a turn is detected also counts (speech starts before detection). */
export const GATE_LOOKBACK_MS = 1500;
/** The caller's first turns are always accepted, to learn how loud they speak. */
export const GATE_WARMUP_TURNS = 2;
/** A turn is background when its loudest point is below this share of the caller's usual. */
export const GATE_RATIO = { light: 0.3, medium: 0.4, strong: 0.55 } as const;
export type GateStrength = keyof typeof GATE_RATIO;

// ---- Agent voice (ElevenLabs TTS) ----

/**
 * Delay before retrying a sentence ElevenLabs rejected as busy (409) or OpenRouter as rate
 * limited (429); grows per attempt.
 */
export const TTS_RETRY_BASE_MS = 300;
/** Audio is scheduled in pieces at least this long, to avoid crackles. */
export const TTS_MIN_CHUNK_MS = 100;
/**
 * When no audio is queued ahead (start of a reply, or the network fell behind), collect at
 * least this much before playing. A slow mobile connection then gives one short pause
 * instead of choppy 100 ms bursts with gaps between them.
 */
export const TTS_REBUFFER_MS = 250;
/** Small lead before the first piece plays, so it is never scheduled in the past. */
export const TTS_START_LEAD_S = 0.05;
/** Rough speaking time per character, used to guess where an interrupted sentence was cut. */
export const TTS_SECONDS_PER_CHAR = 0.07;

// ---- Rate-limit windows (per IP) ----

export const CHAT_LIMIT_WINDOW_MS = 10 * MINUTE_MS;
export const SESSION_LIMIT_WINDOW_MS = 2 * MINUTE_MS;
export const TTS_LIMIT_WINDOW_MS = 10 * MINUTE_MS;
export const TRANSCRIBE_LIMIT_WINDOW_MS = 10 * MINUTE_MS;

// How long an error snackbar stays on screen (web/main.ts).
export const SNACKBAR_MS = 6_000;

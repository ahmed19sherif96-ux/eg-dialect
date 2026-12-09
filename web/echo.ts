// Echo detection. On phones whose echo cancellation is weak (it differs a lot between
// devices), the agent's own voice comes out of the speaker, goes back into the mic, and is
// transcribed as if the caller had said it. The agent then stops mid-sentence and answers
// its own words. A "caller" transcript made up almost entirely of words the agent just said
// is treated as that echo and dropped.

// Fewer words than this can't be told apart from a real short answer ("لا", "أيوه تمام").
const MIN_ECHO_WORDS = 3;
// Share of the transcript's words that must appear in the agent's recent speech.
const ECHO_WORD_SHARE = 0.75;

/** Lower-cased words with Arabic diacritics, letter variants and punctuation folded away. */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '') // tashkeel, tatweel
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** True when `heard` (the caller's transcript) looks like an echo of `agentSaid`. */
export function looksLikeEcho(heard: string, agentSaid: string): boolean {
  const heardWords = words(heard);
  if (heardWords.length < MIN_ECHO_WORDS) return false;
  const said = new Set(words(agentSaid));
  if (said.size === 0) return false;
  const matched = heardWords.filter((w) => said.has(w)).length;
  return matched / heardWords.length >= ECHO_WORD_SHARE;
}

import type { ExampleCall, ExampleCategory } from './types.js';
import { PART_1 } from './part1.js';
import { PART_2 } from './part2.js';
import { PART_3 } from './part3.js';
import { PART_4 } from './part4.js';
import { RETURNING } from './returning.js';

export type { ExampleCall, ExampleCategory };

export const EXAMPLE_CALLS: ExampleCall[] = [...PART_1, ...PART_2, ...PART_3, ...PART_4];

// The prompt is re-sent every turn, so only a sample of examples goes into the
// instructions (more examples = more input tokens per turn). Raise this to
// include more (100 = all).
export const EXAMPLES_IN_PROMPT = 6;

// How many prompt slots each category gets (share of EXAMPLES_IN_PROMPT).
// Happy-path calls get the biggest share: they teach the normal flow end to end.
// The call steps in the instructions already define the flow, so a few varied
// examples are enough to set the tone (each one costs ~500 tokens on every request).
const CATEGORY_WEIGHT: Record<ExampleCategory, number> = {
  happy_path: 0.5,
  edits: 0.17,
  policy: 0.17,
  escalation: 0.17,
};

// These start with the agent making a mistake (then recovering). Good to keep as
// reference, but kept out of the prompt so the model doesn't copy the mistake.
const NOT_IN_PROMPT = new Set([40, 43, 44]);

// Take evenly spaced examples from each category so the sample covers every kind of call.
export function pickExamples(n = EXAMPLES_IN_PROMPT): ExampleCall[] {
  const cats = Object.keys(CATEGORY_WEIGHT) as ExampleCategory[];
  const picked = cats.flatMap((cat) => {
    const list = EXAMPLE_CALLS.filter((e) => e.category === cat && !NOT_IN_PROMPT.has(e.id));
    const k = Math.min(Math.round(n * CATEGORY_WEIGHT[cat]), list.length);
    return Array.from({ length: k }, (_, i) => list[Math.floor((i * list.length) / k)]);
  });
  return picked.slice(0, n).sort((a, b) => a.id - b.id);
}

// Always in the prompt, on top of the sample: the only examples that show the
// "new or returning caller?" step and the saved-address lookup.
export const ALWAYS_IN_PROMPT: ExampleCall[] = RETURNING;

export function renderExamples(examples: ExampleCall[] = [...pickExamples(), ...ALWAYS_IN_PROMPT]): string {
  return examples
    .map((ex, i) => `## مثال ${i + 1}: ${ex.title}\n${ex.dialogue.trim()}`)
    .join('\n\n');
}

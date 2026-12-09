import type { ExampleCall, ExampleCategory } from './types';
import { PART_1 } from './part1';
import { PART_2 } from './part2';
import { PART_3 } from './part3';
import { PART_4 } from './part4';

export type { ExampleCall, ExampleCategory };

export const EXAMPLE_CALLS: ExampleCall[] = [...PART_1, ...PART_2, ...PART_3, ...PART_4];

// The realtime model's context window is small (~32k tokens) and the prompt is
// re-sent every turn, so only a sample goes into the instructions. Raise this to
// include more (100 = all, which will not fit in gpt-realtime's context).
export const EXAMPLES_IN_PROMPT = 16;

// How many prompt slots each category gets (share of EXAMPLES_IN_PROMPT).
// Happy-path calls get the biggest share: they teach the normal flow end to end.
const CATEGORY_WEIGHT: Record<ExampleCategory, number> = {
  happy_path: 0.45,
  edits: 0.2,
  policy: 0.2,
  escalation: 0.2,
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

export function renderExamples(examples: ExampleCall[] = pickExamples()): string {
  return examples
    .map((ex, i) => `## مثال ${i + 1}: ${ex.title}\n${ex.dialogue.trim()}`)
    .join('\n\n');
}

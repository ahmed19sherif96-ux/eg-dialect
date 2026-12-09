// A full example call the agent learns from (few-shot).
// `dialogue` lines:
//   العميل: ...            caller turn
//   سارة: ...              agent turn
//   >> tool_name(args)     tool call the agent makes at that point
//   << short result        what the tool returned (only when it matters)
export type ExampleCall = {
  id: number;
  category: ExampleCategory;
  title: string; // short scenario name in Arabic
  dialogue: string;
};

export type ExampleCategory =
  | 'happy_path' // normal delivery / pickup orders
  | 'edits' // changes, corrections, missing info, tool errors
  | 'policy' // discounts, payment safety, allergies, off-topic, honesty, out of area
  | 'escalation'; // complaints, humans, angry callers, complex calls

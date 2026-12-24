// A topic is one revision-checked wiki record: changing the evidence and
// retiring its old conclusion must be a single write. No second fact store.
export const sampleFields = {
  contrary: "boolean",
  event: "text",
  report: "text",
  workspace: "text",
  conversation: "text",
  entry: "text",
  question: "text",
};
export type Sample = {
  contrary: boolean;
  event: string;
  report: string;
  workspace: string;
  conversation: string;
  entry: string;
  question?: string;
};
export const sensitive =
  /(?:BEGIN [^\n]*PRIVATE KEY|password\s*[:=]|api[_ -]?key\s*[:=]|\/sign-in\/owner\/|bearer\s+\S+)/i;
const clean = (s: unknown, n: number): s is string =>
  typeof s === "string" &&
  !!s.trim() &&
  s.length <= n &&
  !/[\x00-\x1f<>]/.test(s) &&
  !sensitive.test(s);
const key = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const minimum = 3;
const limit = 6;
export function independent(samples: Sample[]) {
  if (!Array.isArray(samples) || samples.length > limit) return false;
  const events = new Set(),
    reports = new Set(),
    sources = new Set();
  for (const s of samples) {
    if (
      !s ||
      typeof s.contrary !== "boolean" ||
      !clean(s.event, 60) ||
      !clean(s.report, 180) ||
      !clean(s.workspace, 128) ||
      !clean(s.conversation, 128) ||
      !clean(s.entry, 128)
    )
      return false;
    const event = key(s.event),
      report = key(s.report),
      source = JSON.stringify([s.workspace, s.conversation, s.entry]);
    if (
      !event ||
      !report ||
      events.has(event) ||
      reports.has(report) ||
      sources.has(source)
    )
      return false;
    events.add(event);
    reports.add(report);
    sources.add(source);
  }
  return true;
}
export function visible(v: {
  basis: string;
  statement: string;
  suppressed: boolean;
  samples?: Sample[];
}) {
  if (v.suppressed || !clean(v.statement, 240)) return false;
  if (v.basis === "inference")
    return (
      !!v.samples &&
      v.samples.length >= minimum &&
      independent(v.samples) &&
      v.samples.every((s) => !s.contrary)
    );
  return ["preference", "goal", "circumstance"].includes(v.basis);
}
export function observe(
  previous: Sample[],
  source: Omit<Sample, "event" | "report" | "contrary">,
  p: {
    event: unknown;
    statement: unknown;
    hypothesis?: unknown;
    supports?: unknown;
    contrary?: unknown;
  },
) {
  if (!clean(p.event, 60) || !clean(p.statement, 180) || !independent(previous))
    return;
  const all = [
    ...previous,
    {
      ...source,
      event: p.event,
      report: p.statement,
      contrary: p.contrary === true,
    },
  ];
  // Check even the item about to leave the rolling window for replay.
  if (previous.length === limit && !independent([previous[0]!, all.at(-1)!]))
    return;
  const samples = all.slice(-limit);
  if (!independent(samples)) return;
  // A new report invalidates the previous hypothesis by default. Require
  // explicit support from the entire window, not a cherry-picked subset.
  const support = p.supports;
  const eligible =
    samples.every((s) => !s.contrary) &&
    samples.length >= minimum &&
    clean(p.hypothesis, 240) &&
    p.contrary === false &&
    Array.isArray(support) &&
    support.length === samples.length &&
    samples.every((_, i) => support.includes(i));
  return {
    basis: eligible ? "inference" : "observations",
    statement: eligible ? p.hypothesis : "",
    samples,
  };
}
export const patternInstructions = `Alternatively, learn from a concrete human report of a completed choice, outcome or behavior with a distinguishable occasion. No planned or hypothetical actions. Reuse an existing topic id for related reports. Never convert an observation into an explicit preference. Return {"id":"stable-topic","title":"Neutral topic","basis":"observation","event":"short unique occasion label","statement":"one factual paraphrase of this occasion only","quote":"exact human substring"}. Skip repeated accounts of the same event, even with new wording. No raw quotes in the paraphrase. Event <=60 characters; paraphrase <=180. Use prior reports only as observations, not the assistant's suggestions or previous hypotheses. If a new example contradicts a pattern, still record it and set contrary:true. Only when at least three independent occasions support a useful, scoped, tentative association across ALL examples may you add hypothesis (<=240 characters), contrary:false, and supports (zero-based indexes in the last six reports including the new one). Never infer causes, identity, sensitive attributes, health, diagnosis, dislike or general traits from choices. For a correction of a report or rejection of an interpretation return {"id":"existing-topic","basis":"withdraw","quote":"exact human substring"}; this suppresses that topic. A direct durable statement has priority over inferred patterns.`;

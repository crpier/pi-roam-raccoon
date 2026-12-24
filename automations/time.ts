import type { Spec } from "./contract.ts";
const day = 86400000;
// Encode local calendar parts as UTC solely for arithmetic. Keep the
// original anchor so a skipped spring-forward hour never shifts later runs.
function local(ms: number, zone: string) {
  const pieces = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(ms);
  const p = Object.fromEntries(pieces.map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
}
export function dates(s: Spec, after?: number) {
  const start = Date.parse(s.first);
  if (
    !Number.isFinite(start) ||
    new Date(start).toISOString() !==
      s.first.replace(/(\d\d:\d\d:\d\d)Z$/, "$1.000Z") ||
    start % 1000 !== 0 ||
    start < Date.UTC(2020, 0) ||
    start > Date.UTC(2100, 0) ||
    !s.prompt.trim() ||
    !s.reason.trim() ||
    !s.objective.trim() ||
    !s.evidence.trim() ||
    (s.repeat === "once" && s.runs !== 1)
  )
    throw Error("invalid schedule");
  const base = local(start, s.zone);
  const out: number[] = after === undefined ? [start] : [];
  const count = s.runs || 1;
  const step = s.repeat === "weekly" ? 7 : 1;
  const begin =
    after === undefined
      ? 1
      : Math.floor((local(after, s.zone) - base) / (step * day)) + 1;
  for (let i = begin; out.length < count && i <= begin + count + 2; i++) {
    const wall = base + day * step * i;
    const candidates = [wall - day, wall + day]
      .map((t) => wall - (local(t, s.zone) - t))
      .filter((t) => local(t, s.zone) === wall);
    if (candidates.length) out.push(Math.min(...candidates));
  }
  if (out.length !== count) throw Error("calendar unavailable");
  return out;
}

import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { Spec } from "./contract.ts";
import { dates } from "./time.ts";
export type Status = "active" | "paused" | "cancelled" | "exhausted";
type Event = {
  at: number;
  revision: number;
  action: string;
  actor?: Job["origin"];
  spec?: Spec;
  due?: number;
  requestId?: string;
  skipped?: number;
  reason?: string;
  task?: string;
};
export type Job = {
  id: string;
  workspace: WorkspaceId;
  origin: "owner" | "agent";
  revision: number;
  status: Status;
  spec: Spec;
  remaining: number[];
  events: Event[];
  ack?: number;
  ackAt?: number;
  pending?: { due: number; requestId: string; lease: number };
};
export type Action = "ack" | "pause" | "resume" | "cancel" | "edit";
function log(j: Job, at: number, action: string, extra: Partial<Event> = {}) {
  j.events.push({ at, action, revision: ++j.revision, ...extra });
}
export function draft(
  id: string,
  workspace: WorkspaceId,
  origin: Job["origin"],
  spec: Spec,
  now: number,
): Job {
  const j: Job = {
    id,
    workspace,
    origin,
    spec,
    status: "active",
    remaining: dates(spec),
    revision: 0,
    events: [],
  };
  log(j, now, "created", { spec, actor: origin });
  return j;
}
export function change(
  j: Job,
  revision: number,
  action: Action,
  now: number,
  spec?: Spec,
  actor: Job["origin"] = "owner",
) {
  if (j.revision !== revision) return "revision conflict";
  if (action === "ack") {
    j.ack = j.revision;
    j.ackAt = now;
    log(j, now, "acknowledged", { actor });
    return null;
  }
  if (j.status === "cancelled" || j.status === "exhausted") return "closed";
  if (j.pending && action !== "cancel") return "delivery in progress";
  if (action === "edit" && spec) {
    if (j.events.filter((e) => e.action === "edit").length >= 20)
      return "pilot edit limit";
    const planned = dates(spec);
    const calendarChanged =
      Date.parse(spec.first) !== Date.parse(j.spec.first) ||
      spec.repeat !== j.spec.repeat ||
      spec.runs !== j.spec.runs ||
      spec.zone !== j.spec.zone;
    if (actor === "owner" || calendarChanged) {
      if (actor === "agent" && planned[0]! <= now)
        return "use a future first when changing timing";
      j.remaining = planned;
    }
    j.spec = spec;
    if (actor === "owner") j.status = "active";
  } else if (action === "resume" && j.status === "paused") j.status = "active";
  else if (action === "pause" && j.status === "active") j.status = "paused";
  else if (action === "cancel") j.status = "cancelled";
  else return "invalid transition";
  log(j, now, action, { actor, ...(spec ? { spec } : {}) });
  return null;
}
// Coalesce missed slots into the latest, rather than flooding a conversation.
export function claim(j: Job, now: number) {
  if (j.status !== "active" || !j.remaining.length || j.remaining[0]! > now)
    return false;
  if (j.pending) {
    if (j.pending.lease > now) return false;
    j.pending.lease = now + 60000;
    return true;
  }
  if (j.spec.runs === 0) {
    // Materialize only the next unelapsed slot. The original anchor keeps
    // the local hour stable through DST changes and skipped calendar days.
    let last = j.remaining.at(-1)!;
    while (last <= now) {
      last = dates(j.spec, last)[0]!;
      j.remaining.push(last);
    }
  }
  const count = j.remaining.filter((t) => t <= now).length;
  const due = j.remaining[count - 1]!,
    requestId = `${j.id}:${j.revision}:${due}`;
  j.remaining.splice(0, count - 1);
  j.pending = { due, requestId, lease: now + 60000 };
  log(j, now, "claimed", { due, requestId, skipped: count - 1 });
  return true;
}
export function finish(
  j: Job,
  requestId: string,
  outcome: "submitted" | "blocked" | "uncertain",
  now: number,
) {
  if (j.pending?.requestId !== requestId) return;
  const { due } = j.pending;
  delete j.pending;
  log(j, now, outcome, { due, requestId });
  if (outcome === "submitted") j.remaining.shift();
  if (j.status === "cancelled") return;
  if (outcome === "uncertain")
    j.status = "cancelled"; // don't blindly resend ambiguous work via resume
  else if (outcome === "blocked") j.status = "paused";
  else if (!j.remaining.length) j.status = "exhausted";
}

// A fast worker may finish before the server records submission. Keep both
// events and correlate by the original claim, never by arrival order.
export type Result = {
  requestId: string;
  action: "answered" | "failed" | "terminated";
  reason: string;
  task: string;
};
export function record(j: Job, result: Result, now: number) {
  const events = j.events.filter((e) => e.requestId === result.requestId);
  if (!events.some((e) => e.action === "claimed") || events.some((e) => e.task))
    return false;
  log(j, now, result.action, {
    requestId: result.requestId,
    reason: result.reason,
    task: result.task,
  });
  return true;
}
export function activity(j: Job, now: number) {
  const runs = new Map<string, Event>();
  let issue: Event | undefined;
  for (const e of j.events) {
    if (!e.requestId) continue;
    const old = runs.get(e.requestId);
    if (!old?.task) runs.set(e.requestId, e);
  }
  let latest: Event | undefined;
  for (const e of runs.values()) {
    latest = e;
    if (
      e.revision <= (j.ack ?? 0) &&
      !["claimed", "submitted"].includes(e.action)
    )
      continue;
    if (
      ["blocked", "uncertain", "failed", "terminated"].includes(e.action) ||
      (e.action === "answered" && e.reason !== "answer")
    )
      issue = e;
    if (
      ["submitted", "claimed"].includes(e.action) &&
      now - e.at >= 900000 &&
      e.at + 900000 > (j.ackAt ?? 0)
    )
      issue = { ...e, action: "unconfirmed" };
  }
  return {
    outcome: latest?.action,
    problem: issue?.action,
    reason: issue?.reason,
    problemAt: issue?.at,
  };
}

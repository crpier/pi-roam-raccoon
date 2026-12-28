import type { WorkspaceId } from "@earendil-works/pi-roam/v1";

const minute = 60_000;
export const never = Number.MAX_SAFE_INTEGER;
export type Review = {
  workflow?: "follow";
  id: string;
  workspace: WorkspaceId;
  zone: string;
  at: string;
  revision: number;
  wake: number;
  state: "armed" | "sending" | "awaiting" | "paused";
  batch?: string;
  attempts: number;
  submissions: number;
  lastSent?: number;
  issue?: "access" | "uncertain" | "unresolved";
};
export type Batch = { token: string; workspace: WorkspaceId; ids: string[] };
export type Gate = { last?: string; times: number[] };

function hour(zone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  });
}
// Step through actual instants so daylight-saving transitions are respected.
export function allowedAt(ms: number, zone: string) {
  const fmt = hour(zone);
  let t = ms;
  for (let n = 0; n < 28; n++) {
    const [h, m] = fmt.format(t).split(":").map(Number);
    if (h! >= 8 && h! < 22) return t;
    t = Math.floor(t / minute) * minute + (60 - m!) * minute;
  }
  throw new RangeError("no local daytime found");
}

export function arm(
  raw: string,
  id: string,
  revision: number,
  workspace: WorkspaceId,
) {
  if (raw.length > 1500) throw new RangeError("invalid review");
  let v;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new RangeError("invalid JSON");
  }
  if (
    !v ||
    typeof v !== "object" ||
    Object.keys(v).length !== 3 ||
    typeof v.at !== "string" ||
    typeof v.reason !== "string" ||
    typeof v.zone !== "string" ||
    !v.zone ||
    v.zone.length > 80 ||
    /^[+-]/.test(v.zone) ||
    !Number.isFinite(Date.parse(v.at))
  )
    throw new RangeError("arm requires {at,reason,zone} with IANA zone");
  const { at, reason, zone } = v;
  // Metadata is also validated by the same registry as ordinary wiki saves.
  const wake = allowedAt(Date.parse(at), zone);
  const review: Review = {
    id,
    workspace,
    zone,
    at,
    revision,
    wake,
    state: "armed",
    attempts: 0,
    submissions: 0,
  };
  return { review, attention: { at, reason } };
}

export function pause(r: Review, issue: NonNullable<Review["issue"]>) {
  r.state = "paused";
  r.issue = issue;
  r.wake = never;
  delete r.batch;
}

// Gate the whole owner's queue, including across sessions and restarts.
// Retrying a crashed delivery uses its previous request ID and slot.
export function claim(
  rows: Review[],
  gate: Gate,
  now: number,
  newToken: string,
) {
  let batch: Batch | undefined;
  gate.times = gate.times.filter((t) => t > now - 86400000);
  const next = Math.max(
    (gate.times.at(-1) ?? 0) + 15 * minute,
    gate.times.length >= 8 ? gate.times[0]! + 86400000 : 0,
  );
  for (const r of rows) {
    if (r.wake > now || r.state === "paused") continue;
    if (r.state === "awaiting" && r.submissions >= 2) {
      pause(r, "unresolved");
      continue;
    }
    const retry = r.state === "sending";
    if (retry && r.attempts >= 3) {
      pause(r, "uncertain");
      continue;
    }
    const token = retry ? r.batch! : newToken;
    const when = allowedAt(
      gate.last === token ? now : Math.max(now, next),
      r.zone,
    );
    if (when > now) {
      r.wake = when;
      continue;
    }
    if (!batch) batch = { token, workspace: r.workspace, ids: [] };
    if (
      batch.workspace !== r.workspace ||
      batch.token !== token ||
      batch.ids.length >= 8
    )
      continue;
    batch.ids.push(r.id);
    r.attempts = retry ? r.attempts + 1 : 1;
    r.state = "sending";
    r.batch = token;
    r.wake = now + 2 * minute;
  }
  if (batch && gate.last !== batch.token) {
    gate.times.push(now);
    gate.last = batch.token;
  }
  return batch;
}

export function finish(
  r: Review,
  token: string,
  outcome: "blocked" | "submitted",
  now: number,
) {
  if (r.state !== "sending" || r.batch !== token) return;
  if (outcome === "blocked") {
    pause(r, "access");
    return;
  }
  r.submissions++;
  r.lastSent = now;
  r.state = "awaiting";
  // Lack of disposition gets one recovery review, not an endless reminder loop.
  r.wake = allowedAt(now + 60 * minute, r.zone);
}

export function summary(r: Review) {
  const { batch, wake, ...rest } = r;
  return {
    ...rest,
    next: wake === never ? null : new Date(wake).toISOString(),
  };
}

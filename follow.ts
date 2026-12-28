// An opt-in recipe over ordinary records. No behavior is inferred from field
// names, deadlines, prose, or the presence of these collections.
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { allowedAt, arm, type Review } from "./attention.ts";
import { accepts } from "./fields.ts";
import { validate } from "./schema.ts";

type Obj = Record<string, unknown>;
type Input = {
  id: string;
  revision: number;
  body: string;
  workspace: WorkspaceId;
  now: number;
  previous?: string;
  review?: Review;
};
type Lookup = (id: string, pin?: number) => Promise<Obj | undefined>;
const object = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string =>
  typeof v === "string" && !!v.trim() && v.length <= 500;
const instant = (v: unknown): v is string => accepts("datetime", v);
const slug = (v: unknown): v is string => accepts("ref", v);
function requireThat(value: unknown, message: string): asserts value {
  if (!value) throw new RangeError(message);
}
const events = [
  "agreed",
  "check",
  "progress",
  "missed",
  "rescheduled",
  "done",
  "stop",
  "withdraw",
];
export const guide = {
  setup:
    "Use only for explicit accountability, not an ordinary reminder or aspiration. Find existing collections. With permission, save these two ordinary templates under suitable unused IDs (or use compatible existing collections). Never overwrite, import or migrate silently. One independently resolvable record per action. No setup writes on this read.",
  actions: {
    kind: "collection",
    title: "Agreed actions",
    description:
      "Explicit agreements and outcomes. Use wiki follow and the linked history; open past due does not mean missed.",
    fields: {
      objective: "ref",
      history: "ref",
      status: { $enum: ["open", "done", "withdrawn"] },
      original_due: "datetime",
      due: "datetime",
      zone: "text",
      checks: "number",
      replans: "number",
      completed_at: "datetime",
    },
    fieldDescriptions: {
      checks:
        "Consecutive check-in decisions without a recorded owner update, not proof of delivery or misses.",
      due: "Current agreed deadline. Absent when a new plan is needed.",
      original_due: "First agreement; never move this when replanning.",
    },
  },
  history: {
    kind: "collection",
    title: "Action history",
    mutation: "correctable",
    description:
      "One linked observation per decision or report. occurredAt is logging time. Check means an intended nudge, not delivery, silence or failure.",
    fields: {
      action: "ref",
      event: { $enum: events },
      report: "text",
      prior_due: "datetime",
      next_due: "datetime",
      completed_at: "datetime",
      step: "number",
    },
  },
  use: "wiki op follow, action id, expected revision, body JSON. Check error and read after conflicts, never blindly retry. First revision 0: {event:'agreed',collection:actionsId,history:historyId,title,due,zone,report,objective?:recordId}. Future due is offset datetime, zone IANA. Report is a brief faithful summary of the owner's explicit statement and any reason, not a guess or transcript. No secrets.",
  updates:
    "At current revision: {event,report}. progress means partial, not done. missed requires a passed deadline and explicit confirmation; optionally include a newly agreed future due. rescheduled requires due and does not imply a miss. done optionally includes completed_at only if known, not the report time. stop ends nudges without closing the action; withdraw ends the agreement. An active review keeps its destination. Changing due does not revive stopped, paused or exhausted nudges. Only with renewed consent include resume:true and a future due on rescheduled or missed to restart here.",
  automatic:
    "For an active follow review only: {event:'check',token} from due. No report or inferred miss. Commit before the nudge. No contact on stale token or error. Up to three check decisions per unanswered sequence: revisit after 30 min, then 2 hours, then stop nudging but keep open. Quiet hours and shared limits apply.",
  learning:
    "Use query on the history collection with action eq ID, sort $occurredAt desc, select event/report/prior_due/next_due. Check corrections and current record. Count only explicit missed events as confirmed misses. Keep repeated delays on one item separate from patterns across distinct actions. Compare similar actions including successes before suggesting one change, tentatively, not an enduring trait. No automatic personality memory.",
};

const extras: Record<string, string[]> = {
  agreed: ["collection", "history", "title", "due", "zone", "objective"],
  check: ["token"],
  progress: [],
  missed: ["due", "resume"],
  rescheduled: ["due", "resume"],
  done: ["completed_at"],
  stop: [],
  withdraw: [],
};

export async function planFollow(input: Input, lookup: Lookup) {
  const { id, revision, body, workspace, now, previous, review } = input;
  requireThat(body.length <= 3000, "follow body too large");
  let b: unknown;
  try {
    b = JSON.parse(body);
  } catch {
    throw new RangeError("invalid follow JSON");
  }
  requireThat(
    object(b) && typeof b.event === "string" && Object.hasOwn(extras, b.event),
    "unknown event; read wiki accountability",
  );
  const event = b.event;
  const keys = [
    "event",
    ...(event === "check" ? [] : ["report"]),
    ...extras[event]!,
  ];
  requireThat(
    Object.keys(b).every((k) => keys.includes(k)),
    "unexpected follow field",
  );
  if (event !== "check")
    requireThat(text(b.report), "owner report required (1–500 characters)");
  const fresh = event === "agreed";
  requireThat(fresh === !previous, "use agreed only on a new action");
  if (fresh || event === "rescheduled" || b.due !== undefined)
    requireThat(
      instant(b.due) && Date.parse(b.due) > now,
      "agree a future deadline with offset",
    );
  if (b.resume !== undefined)
    requireThat(
      b.resume === true && b.due !== undefined,
      "resume requires true and a new deadline",
    );
  if (fresh)
    requireThat(
      text(b.title) &&
        slug(b.collection) &&
        slug(b.history) &&
        text(b.zone) &&
        (b.objective === undefined || slug(b.objective)),
      "invalid agreement",
    );
  const doc = previous
    ? JSON.parse(previous)
    : {
        kind: "record",
        collection: b.collection,
        title: b.title,
        values: {
          history: { id: b.history },
          objective: b.objective ? { id: b.objective } : undefined,
          status: "open",
          original_due: b.due,
          due: b.due,
          zone: b.zone,
          checks: 0,
          replans: 0,
        },
      };
  const v = doc.values;
  requireThat(
    doc.kind === "record" &&
      v?.status === "open" &&
      slug(v.history?.id) &&
      instant(v.original_due) &&
      text(v.zone) &&
      Number.isSafeInteger(v.checks) &&
      v.checks >= 0 &&
      Number.isSafeInteger(v.replans) &&
      v.replans >= 0,
    "expected an open follow-through action",
  );
  const history = v.history.id;
  const ledger = await lookup(history);
  requireThat(
    ledger?.kind === "collection" && ledger.mutation === "correctable",
    "expected a correctable history collection",
  );
  const schema = await lookup(doc.collection);
  requireThat(
    schema?.kind === "collection" &&
      (schema.mutation ?? "editable") === "editable",
    "expected editable actions",
  );
  // Check the whole recipe before the first agreement: an incompatible
  // ledger might accept "agreed" but fail when a later outcome is reported.
  if (fresh) {
    for (const [fields, required] of [
      [schema.fields, guide.actions.fields],
      [ledger.fields, guide.history.fields],
    ] as const) {
      requireThat(object(fields), "missing collection schema");
      for (const [name, type] of Object.entries(required)) {
        const field = fields[name];
        const compatible =
          typeof type === "string"
            ? field === type
            : object(field) &&
              Array.isArray(field.$enum) &&
              type.$enum.every((option) =>
                (field.$enum as unknown[]).includes(option),
              );
        requireThat(compatible, "incompatible follow field: " + name);
      }
    }
  }
  const prior = fresh ? undefined : v.due;
  let next: number | undefined;
  let destination = workspace;
  if (event === "check") {
    requireThat(
      review?.workflow === "follow" &&
        review.batch &&
        review.batch === b.token &&
        review.workspace === workspace &&
        allowedAt(now, review.zone) === now &&
        v.checks < 3,
      "stale or unauthorized check",
    );
    v.checks++;
    if (v.checks < 3) next = now + (v.checks === 1 ? 30 : 120) * 60000;
  } else if (event === "done") {
    if (b.completed_at !== undefined) {
      requireThat(
        instant(b.completed_at) && Date.parse(b.completed_at) <= now,
        "unknown or future completion time",
      );
      v.completed_at = b.completed_at;
    }
    v.status = "done";
  } else if (event === "withdraw") v.status = "withdrawn";
  else if (event !== "stop") {
    if (event === "missed") {
      requireThat(
        instant(prior) && Date.parse(prior) <= now,
        "a confirmed miss requires an elapsed deadline",
      );
      delete v.due;
    }
    if (!fresh && b.due !== undefined) {
      v.due = b.due;
      v.replans++;
    }
    // Progress without active consent cannot restart a stopped or paused review.
    const active = review?.workflow === "follow" && review.state !== "paused";
    if (fresh || b.resume === true || active) {
      if (active) destination = review.workspace;
      next =
        instant(v.due) && Date.parse(v.due) > now
          ? Date.parse(v.due)
          : now + 120 * 60000;
    }
  }
  if (event !== "check") v.checks = 0;
  const scheduled =
    next === undefined
      ? undefined
      : arm(
          JSON.stringify({
            at: new Date(next).toISOString(),
            zone: v.zone,
            reason: v.due ? "Check the agreed action" : "Ask about a new plan",
          }),
          id,
          revision + 1,
          destination,
        );
  const action = await validate(
    "save",
    JSON.stringify({
      ...doc,
      semantics: { attention: scheduled?.attention ?? null },
    }),
    previous,
    lookup,
  );
  const entry = await validate(
    "save",
    JSON.stringify({
      kind: "record",
      collection: history,
      title: "Action: " + event,
      occurredAt: now,
      values: {
        action: { id },
        event,
        step: revision + 1,
        report: b.report,
        prior_due: prior,
        next_due: b.due,
        completed_at: b.completed_at,
      },
    }),
    undefined,
    async (target, pin) =>
      target === id && !pin ? action : lookup(target, pin),
  );
  return {
    action,
    entry,
    history,
    review: scheduled
      ? { ...scheduled.review, workflow: "follow" as const }
      : undefined,
    result: {
      event,
      status: v.status,
      checks: v.checks,
      replans: v.replans,
      original_due: v.original_due,
      due: v.due,
      advice:
        event !== "check"
          ? v.status === "open" && !scheduled && event !== "stop"
            ? "No active review. Confirm permission before restarting."
            : undefined
          : v.checks === 3
            ? "Last check. Leave open without more nudges; revisit when relevant."
            : v.replans >= 2
              ? "Ask what blocked the plan; suggest changing timing or scope."
              : v.checks === 2
                ? "Offer a smaller first step instead of repeating the same nudge."
                : "Ask briefly what is done and what remains.",
    },
  };
}

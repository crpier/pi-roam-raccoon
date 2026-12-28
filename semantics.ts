// The catalog and validators share one registry. Never interpret values by name.
type Fields = Record<string, unknown>;
const fields = (x: unknown): x is Fields =>
  !!x && typeof x === "object" && !Array.isArray(x);

function instant(at: unknown) {
  if (typeof at !== "string") return false;
  const match =
    /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      at,
    );
  if (!match) return false;
  const day = new Date(match[1] + "T00:00:00Z");
  return (
    Number.isFinite(day.getTime()) && day.toISOString().startsWith(match[1])
  );
}

type Attribute = {
  scope: "editable record" | "collection";
  shape: Fields;
  effect: string;
  valid: (value: unknown) => boolean;
};

const registry: Record<string, Attribute> = {
  attention: {
    scope: "editable record",
    shape: {
      at: "YYYY-MM-DDTHH:mm:ss[.SSS] with Z or numeric ±HH:mm offset",
      reason: "nonblank text, max 500 characters",
    },
    effect:
      "Does not schedule on save. Explicit wiki arm on an editable record schedules a model review in this session; no guaranteed notification.",
    valid: (v) =>
      fields(v) &&
      Object.keys(v).length === 2 &&
      instant(v.at) &&
      typeof v.reason === "string" &&
      !!v.reason.trim() &&
      v.reason.length <= 500,
  },
};

export const catalog = {
  attributes: Object.entries(registry).map(
    ([name, { scope, shape, effect }]) => ({ name, scope, shape, effect }),
  ),
  usage:
    "Inspect via wiki read. On a full save or file with expected revision, set top-level semantics:{name:value} using a listed key. Omitted keys persist; use null for a key to remove it. Ordinary values are inert. With owner agreement, op arm with current revision and JSON body {at,reason,zone} (IANA zone) to start or replace a review. Op close clears it with current revision and empty body. Both advance revision. List via reviews (empty id/body, revision 0).",
};

export function applySemantics(
  doc: Fields,
  old: Fields | undefined,
  editable: boolean,
) {
  const prior = old?.semantics;
  const patch = doc.semantics;
  if (patch === undefined && prior === undefined) return;
  if (patch !== undefined && !fields(patch))
    throw new RangeError("semantics must be an object");
  const merged: Fields = { ...(fields(prior) ? prior : {}), ...patch };
  for (const [name, value] of Object.entries(merged)) {
    if (!Object.hasOwn(registry, name))
      throw new RangeError("unknown semantic attribute; use wiki semantics");
    const rule = registry[name];
    if (
      rule.scope !==
      (doc.kind === "collection"
        ? "collection"
        : editable
          ? "editable record"
          : null)
    )
      throw new RangeError(name + " requires " + rule.scope);
    if (value === null) delete merged[name];
    else if (!rule.valid(value))
      throw new RangeError(
        "invalid " + name + ": " + JSON.stringify(rule.shape),
      );
  }
  if (Object.keys(merged).length) doc.semantics = merged;
  else delete doc.semantics;
}

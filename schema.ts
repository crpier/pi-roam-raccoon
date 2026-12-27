import { applySemantics } from "./semantics.ts";

type Obj = Record<string, unknown>;
const object = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);
function requireValid(ok: unknown, message = "invalid document"): asserts ok {
  if (!ok) throw new RangeError(message);
}
export async function validate(
  op: "save" | "correct" | "file",
  raw: string,
  previous: string | undefined,
  lookup: (id: string, pin?: number) => Promise<Obj | undefined>,
) {
  requireValid(raw.length <= 8000, "body exceeds 8000 characters");
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch {
    throw new RangeError("invalid JSON");
  }
  requireValid(
    object(doc) && typeof doc.title === "string" && doc.title.trim(),
  );
  let budget = 256;
  function shape(s: unknown, depth = 0) {
    requireValid(depth <= 6 && --budget >= 0, "schema too complex");
    if (Array.isArray(s)) {
      requireValid(s.length === 1);
      shape(s[0], depth + 1);
    } else if (object(s)) {
      for (const [k, v] of Object.entries(s)) {
        requireValid(
          /^[a-z][a-z0-9_]*$/.test(k),
          `invalid field name ${k.slice(0, 64)}: use lowercase snake_case starting with a letter`,
        );
        shape(v, depth + 1);
      }
    } else
      requireValid(
        ["number", "text", "boolean", "ref"].includes(String(s)) &&
          typeof s === "string",
        "invalid type",
      );
  }
  let refs = 0;
  async function check(s: unknown, v: unknown, path: string): Promise<void> {
    const bad = `invalid field ${path}`;
    requireValid(--budget >= 0, "too many values");
    if (Array.isArray(s)) {
      requireValid(Array.isArray(v), bad);
      for (const item of v) await check(s[0], item, path + "[]");
    } else if (object(s)) {
      requireValid(object(v), bad);
      for (const [k, item] of Object.entries(v)) {
        requireValid(Object.hasOwn(s, k), `unknown field ${path}.${k}`);
        await check(s[k], item, path + "." + k);
      }
    } else if (s === "ref") {
      requireValid(
        object(v) &&
          typeof v.id === "string" &&
          Object.keys(v).every((k) => ["id", "revision"].includes(k)) &&
          (v.revision === undefined ||
            (typeof v.revision === "number" &&
              Number.isSafeInteger(v.revision) &&
              v.revision > 0)),
        bad,
      );
      requireValid(++refs <= 32, "too many references");
      requireValid(await lookup(v.id, v.revision), "unresolved reference");
    } else
      requireValid(
        s === "number"
          ? Number.isFinite(v)
          : typeof v === (s === "text" ? "string" : "boolean"),
        bad,
      );
  }
  const old: Obj | undefined = previous ? JSON.parse(previous) : undefined;
  if (doc.kind === "collection") {
    requireValid(op === "save", "save collections only");
    const mode = doc.mutation ?? "editable";
    requireValid(
      (doc.mutation === undefined || typeof doc.mutation === "string") &&
        (mode === "editable" || mode === "correctable" || mode === "sealed"),
      "invalid mutation policy",
    );
    requireValid(
      doc.allowFiling === undefined || typeof doc.allowFiling === "boolean",
      "invalid filing policy",
    );
    requireValid(
      !doc.allowFiling || mode === "editable",
      "only editable entries may be filed",
    );
    requireValid(
      doc.description === undefined ||
        (typeof doc.description === "string" && doc.description.length <= 500),
      "collection description must be text up to 500 characters",
    );
    requireValid(
      object(doc.fields) &&
        Object.keys(doc).every((k) =>
          [
            "kind",
            "title",
            "description",
            "semantics",
            "fields",
            "mutation",
            "allowFiling",
          ].includes(k),
        ),
    );
    applySemantics(doc, old, false);
    shape(doc.fields);
    // All fields are optional. Adding fields is safe, removing or retyping
    // existing ones would require validating/migrating the entire collection.
    if (old) {
      requireValid(
        (old.mutation ?? "editable") === mode &&
          (old.allowFiling ?? false) === (doc.allowFiling ?? false),
        "collection policy is fixed",
      );
      requireValid(
        old.kind === "collection" && extendsShape(old.fields, doc.fields),
        "incompatible collection change",
      );
    }
  } else {
    requireValid(
      doc.kind === "record" &&
        typeof doc.collection === "string" &&
        Object.keys(doc).every((k) =>
          [
            "kind",
            "title",
            "collection",
            "values",
            "reason",
            "occurredAt",
            "semantics",
          ].includes(k),
        ),
    );
    const c = await lookup(doc.collection);
    requireValid(c?.kind === "collection", "collection not found");
    requireValid(!old || old.kind === "record", "cannot change kind");
    requireValid(
      doc.occurredAt === undefined ||
        (typeof doc.occurredAt === "number" &&
          Number.isSafeInteger(doc.occurredAt) &&
          Math.abs(doc.occurredAt) <= 8640000000000000),
      "occurredAt must be epoch milliseconds",
    );
    if (op === "file") {
      requireValid(
        old &&
          typeof old.collection === "string" &&
          old.collection !== doc.collection,
        "filing needs a different owner",
      );
      const source = await lookup(old.collection);
      requireValid(
        source?.allowFiling === true &&
          (source.mutation ?? "editable") === "editable",
        "filing prohibited",
      );
      requireValid(
        (c.mutation ?? "editable") === "editable",
        "preserve original; create a linked entry instead",
      );
    } else {
      requireValid(
        !old || old.collection === doc.collection,
        "cannot change ownership",
      );
      if (old) {
        requireValid(c.mutation !== "sealed", "entry is sealed");
        requireValid(
          (c.mutation === "correctable") === (op === "correct"),
          "use correct only for correctable entries",
        );
      } else requireValid(op === "save", "create with save");
    }
    requireValid(
      op === "correct"
        ? typeof doc.reason === "string" &&
            doc.reason.trim().length > 0 &&
            doc.reason.length <= 500
        : doc.reason === undefined,
      "reason required only for corrections (max 500)",
    );
    applySemantics(doc, old, (c.mutation ?? "editable") === "editable");
    await check(c.fields, doc.values, "values");
  }
  requireValid(JSON.stringify(doc).length <= 8000, "stored body exceeds 8000 characters");
  return doc;
}

function extendsShape(old: unknown, next: unknown): boolean {
  if (Array.isArray(old))
    return Array.isArray(next) && extendsShape(old[0], next[0]);
  if (object(old))
    return (
      object(next) &&
      Object.entries(old).every(
        ([k, s]) => Object.hasOwn(next, k) && extendsShape(s, next[k]),
      )
    );
  return old === next;
}

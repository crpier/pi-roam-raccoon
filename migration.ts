import { createHash } from "node:crypto";
import type { Head } from "./discovery.ts";
import type { Entry, Removed } from "./lifecycle.ts";
import { slug } from "./inspect.ts";
import { validate } from "./schema.ts";

// A plan names every member, not only those changing shape. Even an insert
// that didn't advance a collection's revision must invalidate the plan.
type Obj = Record<string, unknown>;
type Snapshot = {
  collections: Record<string, number>;
  records: Record<string, number>;
};
type Source = {
  active: () => AsyncIterable<Head>;
  removed: () => AsyncIterable<Removed>;
  load: (head: Head) => Promise<Entry>;
  journal: (head: Head) => Promise<Snapshot | undefined>;
};
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new RangeError(message);
}
function object(v: unknown, keys?: string[]): asserts v is Obj {
  check(
    v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      (!keys || Object.keys(v).every((k) => keys.includes(k))),
    "invalid migration object or unknown key",
  );
}
function changes(v: unknown, fields: string[]) {
  object(v);
  const rows = new Map<string, Obj>();
  for (const [id, spec] of Object.entries(v)) {
    object(spec, ["revision", ...fields]);
    check(
      slug.test(id) &&
        typeof spec.revision === "number" &&
        Number.isSafeInteger(spec.revision) &&
        spec.revision > 0,
      "invalid migration id or revision",
    );
    rows.set(id, spec);
  }
  return rows;
}
function manifest(rows: Map<string, Obj>) {
  return Object.fromEntries(
    [...rows].map(([id, r]) => [id, r.revision as number]),
  );
}
const json = JSON.stringify;
function changed(before: unknown, after: unknown) {
  object(before);
  object(after);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (k) => json(before[k]) !== json(after[k]),
  );
}

// Compute the complete write set before handing anything to the storage layer.
// A reverse migration uses immutable prior bodies, never agent-supplied inverses.
export async function planMigration(db: Source, anchor: Head, raw: string) {
  check(raw.length <= 256000, "migration exceeds 256000 characters");
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    throw new RangeError("invalid migration JSON");
  }
  object(input, ["collections", "records", "undo", "confirm"]);
  const { confirm, ...request } = input;
  check(
    !Object.hasOwn(input, "confirm") || typeof confirm === "string",
    "invalid confirmation",
  );
  const undo = request.undo === true;
  let snapshot: Snapshot;
  let collections: Map<string, Obj>, records: Map<string, Obj>;
  if (undo) {
    check(Object.keys(request).length === 1, "undo accepts no replacements");
    const old = await db.journal(anchor);
    check(old, "no migration at this revision");
    const reverse = async (rows: Record<string, number>, kind: string) => {
      const result = new Map<string, Obj>();
      for (const [id, revision] of Object.entries(rows)) {
        const { doc } = await db.load({ id, revision });
        check(doc.kind === kind, "migration history unavailable");
        result.set(
          id,
          doc.kind === "collection"
            ? { revision: revision + 1, fields: doc.fields }
            : {
                revision: revision + 1,
                collection: doc.collection,
                values: doc.values,
              },
        );
      }
      return result;
    };
    // Check all heads before loading old bodies: purge may have removed them.
    const expected = new Map(
      Object.entries({ ...old.collections, ...old.records }),
    );
    for await (const h of db.active())
      if (expected.get(h.id) === h.revision - 1) expected.delete(h.id);
    check(
      !expected.size,
      "undo conflict: migrated entries changed or unavailable",
    );
    collections = await reverse(old.collections, "collection");
    records = await reverse(old.records, "record");
  } else {
    check(!Object.hasOwn(request, "undo"), "invalid undo");
    collections = changes(request.collections, ["fields"]);
    records = changes(request.records, ["collection", "values"]);
  }
  check(
    collections.get(anchor.id)?.revision === anchor.revision,
    "anchor must be a participating collection at its current revision",
  );
  check(
    collections.size <= 8 && records.size <= 100,
    "limit: 8 collections and 100 records",
  );
  snapshot = { collections: manifest(collections), records: manifest(records) };
  const heads = new Map<string, Head>();
  for await (const h of db.active()) heads.set(h.id, h);
  const docs = new Map<string, Entry["doc"]>();
  const writes: Entry[] = [];
  const schemaChanges = [],
    recordChanges = [];
  for (const [id, spec] of collections) {
    check(
      !["wiki", "inbox", "personal-notes"].includes(id),
      "protected collection",
    );
    const head = heads.get(id);
    check(
      head && head.revision === spec.revision,
      `collection conflict: ${id}`,
    );
    const { doc } = await db.load(head);
    check(
      doc.kind === "collection" && (doc.mutation ?? "editable") === "editable",
      `expected editable collection: ${id}`,
    );
    const next = {
      ...doc,
      ...(Object.hasOwn(spec, "fields") ? { fields: spec.fields } : {}),
    };
    const valid = await validate(
      "save",
      json(next),
      undefined,
      async () => undefined,
    );
    const fields = changed(doc.fields, valid.fields);
    if (fields.length) schemaChanges.push({ id, fields });
    docs.set(id, valid as Entry["doc"]);
    writes.push({
      id,
      revision: head.revision + 1,
      doc: valid as Entry["doc"],
    });
  }
  for await (const h of db.removed()) {
    if (!h.revision) continue;
    const { doc } = await db.load(h);
    check(
      doc.kind !== "record" || !collections.has(doc.collection),
      `restore trashed member first: ${h.id}`,
    );
  }
  const lookup = async (id: string, pin?: number) => {
    const h = heads.get(id);
    if (!h || (pin !== undefined && pin > h.revision)) return;
    if (!pin && docs.has(id)) return docs.get(id);
    return (await db.load({ id, revision: pin ?? h.revision })).doc;
  };
  let count = 0;
  for (const head of heads.values()) {
    const { id, revision } = head;
    const { doc } = await db.load(head);
    if (doc.kind !== "record" || !collections.has(doc.collection)) continue;
    const spec = records.get(id);
    check(spec && spec.revision === revision, `missing or stale member: ${id}`);
    count++;
    const collection = Object.hasOwn(spec, "collection")
      ? spec.collection
      : doc.collection;
    check(
      typeof collection === "string" && collections.has(collection),
      `invalid destination: ${id}`,
    );
    const values = Object.hasOwn(spec, "values") ? spec.values : doc.values;
    const next = { ...doc, collection, values };
    const moving = collection !== doc.collection;
    // Only an exact journal reversal may return a filed record from a
    // destination that did not itself opt in to ordinary outbound filing.
    try {
      await validate(
        moving && !undo ? "file" : "save",
        json(next),
        moving && !undo ? json(doc) : undefined,
        lookup,
      );
    } catch (e) {
      if (e instanceof RangeError) throw new RangeError(`${id}: ${e.message}`);
      throw e;
    }
    const fields = changed(doc.values, values);
    if (moving || fields.length)
      recordChanges.push({ id, from: doc.collection, to: collection, fields });
    writes.push({ id, revision: revision + 1, doc: next });
  }
  check(count === records.size, "extra or unrelated member");
  check(schemaChanges.length || recordChanges.length, "no changes");
  const token = createHash("sha256")
    .update(json([anchor, request]))
    .digest("hex");
  check(
    confirm === undefined || confirm === token,
    "confirmation does not match preview",
  );
  return {
    writes,
    snapshot,
    confirm,
    summary: {
      id: anchor.id,
      revision: anchor.revision,
      undo,
      affected: writes.length,
      schemaChanges,
      recordChanges,
      token,
    },
  };
}

import { references, type Document, type Head } from "./discovery.ts";

// A whole collection is one recoverable unit. Require an exact membership
// snapshot: adding or editing a member doesn't bump its collection revision.
export type Removed = Head & { root: string; at: string };
export type Entry = Head & { doc: Document & { mutation?: string } };
export type Lifecycle = {
  active: () => AsyncIterable<Head>;
  removed: () => AsyncIterable<Removed>;
  history: () => AsyncIterable<Entry>;
  load: (head: Head) => Promise<Entry>;
  historicalSchema?: (entry: Entry) => Promise<Entry["doc"] | undefined>;
  hide: (entry: Entry, root: string) => void;
  revive: (entry: Entry) => void | Promise<void>;
  erase: (entry: Entry) => void;
};
const fail = (error: string) => ({ error });
function manifest(body: string, op: string, id: string, revision: number) {
  if (!body) return op === "purge" ? undefined : {};
  if (body.length > 8000) return;
  try {
    const o = JSON.parse(body);
    if (
      !o ||
      typeof o !== "object" ||
      Array.isArray(o) ||
      Object.keys(o).some(
        (k) => k !== "members" && !(op === "purge" && k === "confirm"),
      )
    )
      return;
    if (op === "purge" && o.confirm !== `purge:${id}@${revision}`) return;
    const members = o.members === undefined ? {} : o.members;
    if (!members || typeof members !== "object" || Array.isArray(members))
      return;
    return members as Record<string, number>;
  } catch {
    return;
  }
}
export async function transition(
  db: Lifecycle,
  op: "delete" | "restore" | "purge",
  id: string,
  revision: number,
  body: string,
) {
  const active = new Map<string, Head>();
  for await (const h of db.active()) active.set(h.id, h);
  const hidden = new Map<string, Removed>();
  for await (const h of db.removed()) if (h.revision) hidden.set(h.id, h);
  const root = op === "delete" ? active.get(id) : hidden.get(id);
  if (!root || root.revision !== revision)
    return fail("revision conflict or wrong lifecycle state");
  if ("root" in root && root.root !== id)
    return fail("use the deleted collection root");
  if (["inbox", "wiki", "personal-notes"].includes(id))
    return fail("protected collection");
  const target = await db.load(root);
  const group = new Map([[id, target]]);
  const schemas = new Map<string, Entry["doc"]>();
  async function schema(key: string) {
    if (!schemas.has(key))
      schemas.set(
        key,
        (await db.load((active.get(key) ?? hidden.get(key))!)).doc,
      );
    return schemas.get(key)!;
  }
  if (target.doc.kind === "record") {
    if ((await schema(target.doc.collection)).mutation === "sealed")
      return fail("entry is sealed");
  } else if (op === "delete") {
    for (const h of active.values()) {
      const e = await db.load(h);
      if (e.doc.kind === "record" && e.doc.collection === id)
        group.set(e.id, e);
    }
    if (group.size > 1 && target.doc.mutation === "sealed")
      return fail("entry is sealed");
  } else {
    for (const h of hidden.values())
      if (h.root === id && h.id !== id) group.set(h.id, await db.load(h));
  }
  if (group.size > 101) return fail("too many members; handle separately");
  if (op !== "restore") {
    const members = manifest(body, op, id, revision);
    if (!members)
      return fail("invalid manifest or missing exact purge confirmation");
    if (
      Object.keys(members).length !== group.size - 1 ||
      [...group.values()].some(
        (e) => e.id !== id && members[e.id] !== e.revision,
      )
    )
      return fail("nonempty collection: provide exact members {id:revision}");
  } else if (body) return fail("restore takes empty body");
  async function dependencies(entry: Entry) {
    const { doc } = entry;
    if (doc.kind !== "record") return [];
    const owner =
      (op === "purge" ? await db.historicalSchema?.(entry) : undefined) ??
      (await schema(doc.collection));
    if (owner.kind !== "collection") throw Error("Missing schema");
    return [doc.collection, ...references(owner.fields, doc.values)];
  }
  if (op === "restore") {
    for (const e of group.values())
      for (const dep of await dependencies(e))
        if (!group.has(dep) && !active.has(dep))
          return fail(`restore dependency first: ${dep}`);
  } else {
    // Deletion protects current links, including pins. Purge additionally protects
    // historical revisions and separately trashed records, even prior owners.
    async function* current() {
      for (const h of active.values()) yield await db.load(h);
    }
    for await (const e of op === "purge" ? db.history() : current()) {
      if (group.has(e.id)) continue;
      if ((await dependencies(e)).some((dep) => group.has(dep)))
        return fail(`referenced by ${e.id}@${e.revision}`);
    }
  }
  // No writes until every guard passes. Any storage error aborts the transaction.
  for (const e of group.values()) {
    if (op === "delete") db.hide(e, id);
    else if (op === "restore") await db.revive(e);
    else db.erase(e);
  }
  return {
    id,
    revision: revision + Number(op === "restore"),
    status:
      op === "restore" ? "restored" : op === "delete" ? "deleted" : "purged",
    affected: group.size,
  };
}

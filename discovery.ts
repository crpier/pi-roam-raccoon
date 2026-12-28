import { isEnum } from "./fields.ts";
// Search only the latest authoritative documents. The bounded scan avoids a
// second store and also works on wikis created before discovery existed.
export type Filter = {
  text?: string;
  collection?: string;
  kind?: string;
  linksTo?: string;
  after?: string;
  limit?: number;
  select?: string[];
};
export type Shape = string | Shape[] | { [key: string]: Shape };
export type Document = { semantics?: Record<string, unknown> } & (
  | {
      kind: "collection";
      title: string;
      description?: string;
      fieldDescriptions?: Record<string, string>;
      fields: { [key: string]: Shape };
    }
  | {
      kind: "record";
      title: string;
      collection: string;
      occurredAt?: number;
      values: unknown;
    }
);
export type Head = { id: string; revision: number };
const slug = /^[a-z][a-z0-9-]{0,62}$/;
export function parseFilter(raw: string): Filter | undefined {
  if (raw.length > 1024) return;
  let f: Filter;
  try {
    f = JSON.parse(raw);
  } catch {
    return;
  }
  if (!f || typeof f !== "object" || Array.isArray(f)) return;
  for (const [key, value] of Object.entries(f)) {
    if (key === "select") {
      if (
        !f.collection ||
        f.kind === "collection" ||
        !Array.isArray(value) ||
        !value.length ||
        value.length > 12 ||
        !value.every(
          (k) => typeof k === "string" && /^[a-z][a-z0-9_]*$/.test(k),
        ) ||
        new Set(value).size !== value.length
      )
        return;
      continue;
    }
    if (key === "limit") {
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 1 ||
        value > 20
      )
        return;
      continue;
    }
    if (typeof value !== "string") return;
    if (key === "text") {
      if (value.length > 160) return;
    } else if (key === "kind") {
      if (!["collection", "record"].includes(value)) return;
    } else if (
      !["collection", "linksTo", "after"].includes(key) ||
      !slug.test(value)
    )
      return;
  }
  return f;
}
function fold(v: string) {
  return v.normalize("NFC").toLowerCase();
}
function strings(v: unknown): string[] {
  if (typeof v === "string") return [fold(v)];
  return v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];
}
// A plain object with an id field is not necessarily a reference.
export function* references(shape: Shape, value: unknown): Generator<string> {
  if (isEnum(shape)) return;
  if (typeof shape === "string") {
    if (shape === "ref") yield (value as { id: string }).id;
  } else if (Array.isArray(shape)) {
    for (const item of value as unknown[]) yield* references(shape[0]!, item);
  } else
    for (const [key, item] of Object.entries(value as object))
      yield* references(shape[key]!, item);
}
export async function discover(
  filter: Filter,
  heads: AsyncIterable<Head>,
  load: (id: string, revision?: number) => Promise<Document>,
) {
  const terms = fold(filter.text ?? "")
    .split(/\s+/)
    .filter(Boolean);
  const schemas = new Map<string, Shape>();
  if (filter.select) {
    const owner = await load(filter.collection!);
    if (owner.kind !== "collection") return { error: "expected a collection" };
    const missing = filter.select.find((k) => !Object.hasOwn(owner.fields, k));
    if (missing) return { error: `unknown field ${missing}` };
  }
  const items = [];
  let size = 0;
  let scanned = 0,
    after = filter.after;
  for await (const { id, revision } of heads) {
    if (scanned === 128 || items.length === (filter.limit ?? 10))
      return { items, next: after };
    scanned++;
    const prior = after;
    after = id;
    const doc = await load(id, revision);
    if (filter.kind && doc.kind !== filter.kind) continue;
    const collection = doc.kind === "record" ? doc.collection : undefined;
    if (filter.collection && collection !== filter.collection) continue;
    if (terms.length) {
      const fields = [
        id,
        fold(doc.title),
        ...(doc.kind === "record" ? strings(doc.values) : []),
      ];
      if (!terms.every((term) => fields.some((v) => v.includes(term))))
        continue;
    }
    if (filter.linksTo) {
      if (doc.kind !== "record") continue;
      let shape = schemas.get(doc.collection);
      if (!shape) {
        const owner = await load(doc.collection);
        if (owner.kind !== "collection") throw Error("Missing schema");
        shape = owner.fields;
        schemas.set(doc.collection, shape);
      }
      if (![...references(shape, doc.values)].includes(filter.linksTo))
        continue;
    }
    const projection =
      filter.select && doc.kind === "record"
        ? {
            occurredAt: doc.occurredAt,
            values: Object.fromEntries(
              Object.entries(doc.values as object).filter(([k]) =>
                filter.select!.includes(k),
              ),
            ),
          }
        : {};
    const item = {
      ...projection,
      id,
      revision,
      kind: doc.kind,
      collection,
      title: doc.title.slice(0, 120),
    };
    // Stop BEFORE the overflowing row: the next page must visit it again.
    size += JSON.stringify(item).length + 1;
    if (items.length && size > 16000) return { items, next: prior };
    items.push(item);
  }
  return { items, next: null };
}

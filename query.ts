import { createHash } from "node:crypto";
import { checkValue } from "@earendil-works/pi-roam/v1";
import type { Document, Head } from "./discovery.ts";
import {
  check,
  compare,
  display,
  fieldsOf,
  key,
  predicate,
  type Column,
  type Row,
  type Value,
} from "./predicate.ts";
import { queryInput, type QueryInput } from "./query-input.ts";

type Source = {
  owner: (
    id: string,
  ) => Promise<{ doc: Document; revision: number } | undefined>;
  heads: () => AsyncIterable<Head>;
  revision: (head: Head) => Promise<{ at: string; body: string }>;
};
type Fields = ReturnType<typeof fieldsOf>;
type Metric = NonNullable<QueryInput["aggregate"]>[number];
type Result = { keys: (Value | undefined)[]; item: unknown };
function unique(names: string[]) {
  check(new Set(names).size === names.length, "duplicate field or alias");
  return names;
}
function read(row: Row, c: Column) {
  return key(c.shape, c.get(row));
}
function summarize(rows: Row[], metric: Metric, c?: Column) {
  if (!c) return rows.length;
  let n = 0,
    total = 0,
    best: Value | undefined;
  for (const row of rows) {
    const v = read(row, c);
    if (v === undefined) continue;
    n++;
    if (metric.op === "sum" || metric.op === "average") total += v as number;
    else if (best === undefined || compare(v, best, metric.op === "max") < 0)
      best = v;
  }
  if (metric.op === "count") return n;
  check(Number.isFinite(total), "numeric overflow");
  if (!n) return;
  if (metric.op === "sum") return total;
  if (metric.op === "average") return total / n;
  return best;
}

function aggregatePlan(input: QueryInput, fields: Fields) {
  check(!input.select, "use aggregate without select");
  const groups = unique(input.groupBy ?? []).map(fields.column);
  const metrics = input.aggregate!.map((m) => {
    check(
      m.field !== undefined || m.op === "count",
      `${m.op} requires a field`,
    );
    const c = m.field ? fields.column(m.field) : undefined;
    if (m.op === "sum" || m.op === "average")
      check(c?.shape === "number", `${m.op} requires a number field`);
    return { ...m, c };
  });
  const names = unique([
    ...groups.map((c) => c.name),
    ...metrics.map((m) => m.as),
  ]);
  const order = (input.orderBy ?? []).map(({ field }) => {
    const i = names.indexOf(field);
    check(i >= 0, `order by a group field or metric alias: ${field}`);
    return i;
  });
  return (rows: Row[]): Result[] => {
    const buckets = new Map<
      string,
      { members: Row[]; keys: (Value | undefined)[] }
    >();
    if (!groups.length) buckets.set("[]", { members: [], keys: [] });
    for (const row of rows) {
      const keys = groups.map((c) => read(row, c)),
        id = JSON.stringify(keys);
      let bucket = buckets.get(id);
      if (!bucket) {
        bucket = { members: [], keys };
        buckets.set(id, bucket);
      }
      bucket.members.push(row);
    }
    return [...buckets.values()].map(({ members, keys }) => {
      const group = Object.fromEntries(
        groups.map((c, i) => [c.name, display(c.shape, keys[i])]),
      );
      const values = Object.fromEntries(
        metrics.map((m) => {
          const v = summarize(members, m, m.c);
          keys.push(v);
          return [
            m.as,
            m.op === "min" || m.op === "max"
              ? display(m.c!.shape, v)
              : (v ?? null),
          ];
        }),
      );
      return {
        keys: [...order.map((i) => keys[i]), ...keys.slice(0, groups.length)],
        item: { group, values },
      };
    });
  };
}
function recordPlan(input: QueryInput, fields: Fields) {
  check(!input.groupBy, "groupBy needs aggregate");
  const order = (input.orderBy ?? []).map(({ field }) => fields.column(field));
  const select = unique(input.select ?? []).map((name) => {
    check(
      !name.startsWith("$") && !name.includes("."),
      "select top-level value fields only",
    );
    return fields.field(name);
  });
  return (rows: Row[]): Result[] =>
    rows.map((row) => {
      const {
        $id: id,
        $title: title,
        $revision: revision,
        $createdAt: createdAt,
        $updatedAt: updatedAt,
        $attentionAt: attentionAt,
        $occurredAt: occurredAt,
      } = row.meta;
      const values = select.length
        ? Object.fromEntries(select.map((c) => [c.name, c.get(row)]))
        : undefined;
      return {
        keys: [...order.map((c) => read(row, c)), id],
        item: {
          id,
          title: (title as string).slice(0, 120),
          revision,
          createdAt,
          updatedAt,
          attentionAt,
          occurredAt,
          values,
        },
      };
    });
}

// A continuation is valid for this query and these collection heads only.
// This also catches inserts, moves, trash and corrections between transactions.
export async function collectionQuery(raw: string, source: Source) {
  check(raw.length <= 12000, "query exceeds 12000 characters");
  let input: QueryInput;
  try {
    input = JSON.parse(raw);
  } catch {
    throw new RangeError("invalid query JSON");
  }
  const error = checkValue(queryInput, input);
  if (error) throw new RangeError(error);
  const { collection, after, limit = 20, orderBy = [] } = input;
  unique(orderBy.map((c) => c.field));
  const owner = await source.owner(collection);
  check(owner?.doc.kind === "collection", "collection not found");
  const fields = fieldsOf(owner.doc.fields);
  const match = predicate(input.where, fields.field);
  const plan = input.aggregate
    ? aggregatePlan(input, fields)
    : recordPlan(input, fields);
  const hash = createHash("sha256");
  // JSON key order isn't part of a filter. Preserve array order (especially
  // sort precedence) and let callers change just the page size.
  hash.update(
    JSON.stringify(
      { ...input, after: undefined, limit: undefined },
      (_, v: unknown) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(
              Object.entries(v).sort(([a], [b]) => compare(a, b)),
            )
          : v,
    ),
  );
  hash.update(`@${owner.revision}`);
  const rows: Row[] = [];
  let scanned = 0;
  for await (const head of source.heads()) {
    check(
      ++scanned <= 4096,
      "query exceeds 4096 active documents; no partial results",
    );
    const current = await source.revision(head);
    const doc: Document = JSON.parse(current.body);
    if (doc.kind !== "record" || doc.collection !== collection) continue;
    hash.update(`:${head.id}@${head.revision}`);
    const created =
      head.revision === 1
        ? current
        : await source.revision({ id: head.id, revision: 1 });
    const row: Row = {
      meta: {
        $id: head.id,
        $revision: head.revision,
        $title: doc.title,
        $createdAt: created.at,
        $updatedAt: current.at,
        $attentionAt: (doc.semantics?.attention as { at: string } | undefined)?.at,
        $occurredAt: doc.occurredAt,
      },
      values: doc.values as Record<string, unknown>,
    };
    if (match(row)) rows.push(row);
  }
  const snapshot = hash.digest("hex");
  let start = 0;
  if (after !== undefined) {
    const [version, n] = after.split(":");
    check(
      version === snapshot &&
        n &&
        /^[1-9]\d{0,3}$/.test(n) &&
        after === `${version}:${n}`,
      "stale or invalid cursor; restart query",
    );
    start = Number(n);
  }
  const results = plan(rows);
  results.sort((a, b) => {
    for (let i = 0; i < a.keys.length; i++) {
      const cmp = compare(
        a.keys[i],
        b.keys[i],
        orderBy[i]?.direction === "desc",
      );
      if (cmp) return cmp;
    }
    return 0;
  });
  check(start === 0 || start < results.length, "invalid cursor");
  const items = [];
  let size = 0;
  for (let i = start; i < results.length && items.length < limit; i++) {
    const item = results[i]!.item;
    size += JSON.stringify(item).length + 1;
    if (size > 16000) {
      check(
        items.length,
        "result too large; request fewer fields or aggregates",
      );
      break;
    }
    items.push(item);
  }
  const end = start + items.length;
  return {
    matched: rows.length,
    total: results.length,
    items,
    next: end < results.length ? `${snapshot}:${end}` : null,
  };
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { validate } from "../schema.ts";
import { collectionQuery } from "../query.ts";

const fields = {
  due: "date",
  checked: "datetime",
  state: { $enum: ["todo", "done"] },
  amount: "number",
  tags: ["text"],
  owner: "ref",
  info: { ok: "boolean" },
};
const schema = {
  kind: "collection",
  title: "Tasks",
  fields,
  fieldDescriptions: { amount: "Price in EUR" },
};
const save = (doc, old) =>
  validate(
    "save",
    JSON.stringify(doc),
    JSON.stringify(old),
    async () => schema,
  );
const item = (values) => ({
  kind: "record",
  collection: "tasks",
  title: "Test",
  values,
});
test("real calendar dates, offset instants, append-only enums and field guidance", async () => {
  const doc = await save(schema);
  const { fieldDescriptions, ...legacy } = doc;
  assert.deepEqual(
    (await save(legacy, doc)).fieldDescriptions,
    fieldDescriptions,
  );
  assert.deepEqual(
    (await save({ ...doc, fieldDescriptions: {} }, doc)).fieldDescriptions,
    {},
  );
  for (const bad of [
    { missing: "bad" },
    { due: " " },
    { due: "x".repeat(301) },
    null,
    [],
  ])
    await assert.rejects(save({ ...doc, fieldDescriptions: bad }), RangeError);
  for (const values of [
    { due: "2027-02-29" },
    { checked: "2028-02-29T22:00" },
    { checked: "2028-02-30T00:00Z" },
    { state: "other" },
  ])
    await assert.rejects(save(item(values)), /invalid field/);
  await save(
    item({ due: "2028-02-29", checked: "2028-02-28T22:00Z", state: "todo" }),
  );
  const change = ($enum) =>
    save({ ...doc, fields: { ...fields, state: { $enum } } }, doc);
  await change(["todo", "done", "later"]);
  for (const bad of [[], ["done", "todo"], ["todo", "done", "done"]])
    await assert.rejects(change(bad), RangeError);
});
function fixture() {
  const docs = {
    a: item({
      due: "2028-02-28",
      checked: "2028-02-29T00:00+02:00",
      state: "todo",
      amount: 0,
      owner: { id: "example" },
      tags: ["x"],
      info: { ok: false },
    }),
    b: item({
      due: "2028-02-29",
      checked: "2028-02-28T22:00Z",
      state: "done",
      amount: 4,
      owner: { id: "example", revision: 1 },
    }),
    c: item({ state: "todo" }),
    d: { ...item({ amount: 100 }), collection: "elsewhere" },
  };
  docs.a.semantics = {
    attention: { at: "2028-02-29T01:00:00+02:00", reason: "not in the result" },
  };
  let version = 1;
  const source = {
    owner: async () => ({ doc: schema, revision: 1 }),
    async *heads() {
      for (const id in docs) yield { id, revision: version };
    },
    revision: async ({ id }) => ({
      at: "2027-01-01T00:00:00Z",
      body: JSON.stringify(docs[id]),
    }),
  };
  return {
    change() {
      version++;
    },
    q: (input) =>
      collectionQuery(
        JSON.stringify({ collection: "tasks", ...input }),
        source,
      ),
  };
}
test("typed filters distinguish missing from false, resolve offsets and skip unrelated records", async () => {
  const { q } = fixture();
  const r = await q({
    where: {
      and: [
        { field: "info.ok", op: "eq", value: false },
        { field: "tags", op: "contains", value: "x" },
        { field: "$attentionAt", op: "lt", value: "2028-02-29T00:00Z" },
      ],
    },
    select: ["amount"],
  });
  assert.equal(r.matched, 1);
  assert.equal(r.items[0].values.amount, 0);
  assert.doesNotMatch(JSON.stringify(r), /not in the result/);
  assert.equal(
    (await q({ where: { not: { field: "amount", op: "eq", value: 0 } } }))
      .matched,
    1,
  );
  for (const where of [
    { field: "state", op: "eq", value: "later" },
    { field: "due", op: "lt", value: "yesterday" },
    { field: "absent", op: "missing" },
  ])
    await assert.rejects(q({ where }), RangeError);
});
test("ordered enum, missing last and revision-sensitive cursors", async () => {
  const { q, change } = fixture();
  const args = {
    orderBy: [
      { field: "state", direction: "asc" },
      { field: "due", direction: "desc" },
    ],
    limit: 1,
  };
  const page = await q(args);
  assert.equal(page.items[0].id, "a");
  assert.deepEqual(
    (await q({ ...args, limit: 10, after: page.next })).items.map((r) => r.id),
    ["c", "b"],
  );
  change();
  await assert.rejects(q({ ...args, after: page.next }), /stale/);
});
test("aggregate groups coalesce equivalent instants and reference targets; preserve missing", async () => {
  const { q } = fixture();
  const aggregate = [
    { op: "count", as: "rows" },
    { op: "count", field: "amount", as: "known" },
    { op: "average", field: "amount", as: "avg" },
    { op: "sum", field: "amount", as: "sum" },
    { op: "min", field: "state", as: "first" },
  ];
  const r = await q({
    aggregate,
    groupBy: ["checked", "owner"],
    orderBy: [{ field: "rows", direction: "desc" }],
  });
  assert.equal(r.total, 2);
  assert.equal(r.matched, 3);
  assert.deepEqual(r.items[0].values, {
    rows: 2,
    known: 2,
    avg: 2,
    sum: 4,
    first: "todo",
  });
  assert.equal(r.items[1].values.avg, null);
  await assert.rejects(
    q({ aggregate: [{ op: "sum", field: "due", as: "bad" }] }),
    /number/,
  );
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { validate } from "../schema.ts";
import { catalog } from "../semantics.ts";

const attention = { at: "2028-02-29T18:35:00+02:00", reason: "Review" };
const semantics = { attention };
const group = {
  kind: "collection",
  title: "Trials",
  fields: { attention: "text" },
  allowFiling: true,
};
const item = {
  kind: "record",
  title: "Trial",
  collection: "trials",
  values: { attention: "ordinary" },
};
function save(doc, old, op = "save", schema = group) {
  return validate(
    op,
    JSON.stringify(doc),
    JSON.stringify(old),
    async () => schema,
  );
}
test("editable records preserve semantic metadata across replacement and filing, explicit null clears", async () => {
  assert.equal(catalog.attributes[0].name, "attention");
  assert.deepEqual(await save(item), item);
  const first = await save({ ...item, semantics });
  const edited = await save(
    { ...item, title: "Renamed", semantics: {} },
    first,
  );
  const filed = await save({ ...item, collection: "actions" }, edited, "file");
  assert.deepEqual(filed.semantics, semantics);
  assert.deepEqual(filed.values, item.values);
  const changed = await save(
    {
      ...filed,
      semantics: { attention: { ...attention, at: "2027-01-01T10:00:00Z" } },
    },
    filed,
  );
  assert.match(changed.semantics.attention.at, /Z$/);
  const cleared = await save(
    { ...changed, semantics: { attention: null } },
    changed,
  );
  assert.equal("semantics" in cleared, false);
  await assert.rejects(
    save({ ...item, title: "x".repeat(7900) }, first),
    /stored body/,
  );
});
test("reject unknown keys, invalid shapes, ambiguous times and wrong scopes", async () => {
  for (const at of [
    "2027-02-29T12:00:00Z",
    "2027-01-01T12:00:00",
    "2027-01-01T24:00:00Z",
    "2027-01-01T12:00:00+02:60",
    42,
  ])
    await assert.rejects(
      save({ ...item, semantics: { attention: { ...attention, at } } }),
      /invalid attention/,
    );
  for (const bad of [
    false,
    null,
    [],
    { constructor: null },
    { other: 1 },
    { attention: [] },
    { attention: { ...attention, extra: true } },
    { attention: { ...attention, reason: " " } },
    { attention: { ...attention, reason: "x".repeat(501) } },
  ])
    await assert.rejects(save({ ...item, semantics: bad }), RangeError);
  assert.deepEqual(await save({ ...group, semantics: {} }), group);
  await assert.rejects(save({ ...group, semantics }), /editable record/);
  for (const mutation of ["correctable", "sealed"])
    await assert.rejects(
      save({ ...item, semantics }, undefined, "save", {
        ...group,
        allowFiling: false,
        mutation,
      }),
      /editable record/,
    );
});

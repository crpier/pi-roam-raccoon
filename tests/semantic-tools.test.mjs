import { Inspector, Personal, Knowledge } from "../contract.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BACKGROUND_CONTEXT as ctx,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import {
  owner,
  person,
  testHarness,
  testServer,
  TEST_MODEL_PROVIDER,
} from "@earendil-works/pi-roam/v1/testing";
import {
  fauxAssistantMessage,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";

test("wiki exposes the catalog and revisioned metadata through owner tools", async (t) => {
  const root = process.cwd();
  const server = await testServer(
    { plugins: [root, TEST_MODEL_PROVIDER] },
    ctx,
  );
  t.after(() => server.close(ctx));
  const h = await testHarness(server, { plugins: [root] }, ctx);
  const principal = await owner(server, ctx);
  // Isolate scripted wiki calls from the separate Dreaming model requests.
  const overrides = await server.host.root(
    async (c) =>
      (
        await (
          await c.get(Workspace, { workspace: h.workspace })
        ).makeThing(
          {
            name: "Wiki Memory",
            kind: Personal.name,
            input: { disabled: ["manage", "dream"] },
          },
          c,
        )
      ).thing,
    ctx,
    { principal },
  );
  await h.held(overrides, (v) => v.granted.has("use"), ctx);
  async function wiki(op, id = "", revision = 0, value) {
    const input = {
      op,
      id,
      revision,
      body: value ? JSON.stringify(value) : "",
    };
    return invoke("wiki", input);
  }
  async function invoke(name, input) {
    const code =
      "return JSON.parse((await tools.raccoon__knowledge__tools__" +
      name +
      "(" +
      JSON.stringify(input) +
      ")).data)";
    h.respond([
      fauxAssistantMessage([fauxToolCall("codemode", { code })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage([fauxText("ok")]),
    ]);
    await h.ask("synthetic wiki", ctx);
    return h.results().at(-1).text;
  }
  assert.match(await wiki("semantics"), /Does not schedule/);
  const doc = { kind: "record", collection: "wiki", title: "Test", values: {} };
  const semantics = {
    attention: { at: "2030-01-01T00:00:00Z", reason: "Synthetic review" },
  };
  assert.match(
    await wiki("save", "trial", 0, { ...doc, semantics }),
    /"revision":\d/,
  );
  assert.match(
    await wiki("save", "trial", 1, { ...doc, title: "Updated" }),
    /"revision":\d/,
  );
  assert.match(
    await wiki("save", "trial", 1, { ...doc, semantics: { attention: null } }),
    /conflict/,
  );
  assert.match(await wiki("read", "trial"), /Synthetic review/);
  const review = {
    collection: "wiki",
    where: [{ field: "$attentionAt", op: "set" }],
  };
  assert.match(await invoke("query", review), /"matched":1/);
  assert.match(JSON.stringify([...h.sections()]), /proactively suggest/);
  assert.match(
    await wiki("save", "actions", 0, {
      kind: "collection",
      title: "Actions",
      fields: { due: "date", status: { $enum: ["pending", "done"] } },
      fieldDescriptions: { due: "Local day" },
    }),
    /"revision":1/,
  );
  assert.match(
    await wiki("save", "task", 0, {
      ...doc,
      collection: "actions",
      values: { due: "2030-01-01", status: "pending" },
    }),
    /"revision":1/,
  );
  assert.match(
    await invoke("query", {
      collection: "actions",
      where: [{ field: "due", op: "lt", value: "2030-01-02" }],
      groupBy: ["status"],
      aggregate: [{ op: "count", as: "n" }],
    }),
    /"n":1/,
  );
  assert.match(
    await wiki("save", "trial", 2, { ...doc, semantics: { attention: null } }),
    /"revision":\d/,
  );
  assert.doesNotMatch(await wiki("read", "trial"), /Synthetic review/);
  assert.match(await invoke("query", review), /"matched":0/);
  const client = await server.client(principal, ctx);
  await client.root(async (c) => {
    const api = await c.get(Inspector, {});
    const detail = async (revision) =>
      JSON.parse(await api.detail({ id: "trial", revision, trash: false }, c));
    assert.deepEqual((await detail(2)).body.semantics, semantics);
    assert.equal((await detail(0)).body.semantics, undefined);
  }, ctx);
  assert.match(await wiki("read", "trial", 2), /Synthetic review/);

  await person(
    server,
    { name: "Visitor", in: [h.workspace], role: "viewer" },
    ctx,
  );
  assert.match(await wiki("semantics"), /owner-only|forbidden/i);
  assert.match(await wiki("read", "trial", 2), /owner-only|forbidden/i);
  assert.match(await invoke("query", review), /owner-only|forbidden/i);
  await h.close(ctx);
  const local = await testHarness(server, { plugins: [root] }, ctx);
  const disabled = await server.host.root(
    async (c) =>
      (
        await (
          await c.get(Workspace, { workspace: local.workspace })
        ).makeThing(
          {
            name: "Knowledge",
            kind: Knowledge.name,
            input: { disabled: ["manage", "wiki"] },
          },
          c,
        )
      ).thing,
    ctx,
    { principal },
  );
  await local.held(disabled, (v) => v.granted.has("use"), ctx);
  local.respond([fauxAssistantMessage([fauxText("ok")])]);
  await local.ask("synthetic opt-out", ctx);
  assert.doesNotMatch(
    JSON.stringify([...local.sections()]),
    /Maintain useful durable/,
  );
  await local.close(ctx);
});

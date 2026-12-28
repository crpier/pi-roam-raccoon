import { setTimeout as delay } from "node:timers/promises";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { Personal, Knowledge } from "../contract.ts";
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

const root = process.cwd();
async function setup(t) {
  const box = {
    server: await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, ctx),
  };
  t.after(() => box.server.close(ctx));
  return box;
}
async function harness(server) {
  const h = await testHarness(
    server,
    { settings: "agent thing", plugins: [root] },
    ctx,
  );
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

  return { h, wiki };
}
function request(offset = 0) {
  const zone = Intl.supportedValuesOf("timeZone").find(
    (z) =>
      new Intl.DateTimeFormat("en-GB", {
        timeZone: z,
        hour: "2-digit",
        hourCycle: "h23",
      }).format(Date.now()) === "12",
  );
  const at = new Date(Date.now() + offset).toISOString();

  return { at, zone, reason: "private synthetic reason" };
}
const doc = {
  kind: "record",
  collection: "wiki",
  title: "Synthetic",
  values: {},
};
const read = (text) => JSON.parse(text.slice(text.indexOf("{")));
async function until(get, ok) {
  for (let n = 0; n < 80; n++) {
    const value = await get();
    if (ok(value)) return value;
    await delay(140);
  }
  assert.fail("clock did not reach expected state");
}
test("native clock batches across restart and never treats delivery as completion", async (t) => {
  const box = await setup(t);
  const { h, wiki } = await harness(box.server);
  const req = request(4000);
  for (const id of ["alpha", "beta"]) {
    assert.match(await wiki("save", id, 0, doc), /"revision":1/);
    assert.match(await wiki("arm", id, 1, req), /armed/);
  }
  await h.close(ctx);
  box.server = await box.server.restart(ctx);
  const recent = () =>
    box.server.host.root(
      async (c) =>
        (await c.get(SessionControl, { session: h.session })).answer(
          { entries: 50 },
          c,
        ),
      ctx,
    );
  const r = await until(
    recent,
    (r) => r.state === "idle" && r.answers.length > 0,
  );
  assert.deepEqual(
    r.answers.map((a) => a.author?.plugin),
    ["raccoon.knowledge"],
  );
  const other = await harness(box.server);
  try {
    const list = read(await other.wiki("reviews"));
    assert.deepEqual(
      list.items.map((r) => [r.id, r.state, r.submissions]),
      [
        ["alpha", "awaiting", 1],
        ["beta", "awaiting", 1],
      ],
    );
    assert.ok(list.items.every((r) => r.next && !r.token));
    assert.equal(read(await other.wiki("close", "alpha", 2)).revision, 3);
    assert.deepEqual(
      read(await other.wiki("reviews")).items.map((r) => r.id),
      ["beta"],
    );
  } finally {
    await other.h.close(ctx);
  }
});
test("no backfill; arm, defer, supersede, delete, restore and stop from another session", async (t) => {
  const box = await setup(t);
  const { h, wiki } = await harness(box.server);
  const other = await harness(box.server);
  try {
    const { at, reason } = request(-1000);
    const passive = { ...doc, semantics: { attention: { at, reason } } };
    assert.match(await wiki("save", "trial", 0, passive), /"revision":1/);
    assert.equal(read(await wiki("reviews")).items.length, 0);
    assert.match(
      await wiki("arm", "trial", 1, { at, reason, zone: "bad/zone" }),
      /error/,
    );
    const req = request(86400000);
    assert.match(await wiki("arm", "trial", 1, req), /armed/);
    assert.match(await wiki("arm", "trial", 1, req), /conflict/);
    assert.match(await wiki("arm", "trial", 2, request(172800000)), /armed/);
    assert.match(await wiki("save", "trial", 3, doc), /"revision":4/);
    assert.equal(read(await wiki("reviews")).items[0].revision, 4);
    assert.match(await other.wiki("close", "trial", 4), /"review":null/);
    assert.equal(read(await wiki("reviews")).items.length, 0);
    assert.match(await wiki("arm", "trial", 5, req), /armed/);
    await wiki("delete", "trial", 6);
    assert.equal(read(await wiki("reviews")).items.length, 0);
    await wiki("restore", "trial", 6);
    const restored = read(await wiki("read", "trial"));
    assert.equal(restored.body.semantics.attention.at, req.at);
    assert.equal(restored.review, null);
    assert.match(await wiki("arm", "trial", 7, req), /armed/);
    await wiki("save", "trial", 8, passive);
    assert.equal(read(await wiki("reviews")).items.length, 0);
  } finally {
    await other.h.close(ctx);
    await h.close(ctx);
  }
});
test("due is bound to the workspace and live token and drops resolved members", async (t) => {
  const box = await setup(t);
  const { h, wiki } = await harness(box.server);
  const other = await harness(box.server);
  try {
    const req = request(1000);
    for (const id of ["one", "two"]) {
      await wiki("save", id, 0, doc);
      await wiki("arm", id, 1, req);
    }
    const items = await until(
      async () => read(await wiki("reviews")).items,
      (r) => r[0]?.state === "awaiting",
    );
    const token = items[0].token;
    assert.ok(token);
    assert.deepEqual(
      read(await wiki("due", token)).items.map((r) => r.id),
      ["one", "two"],
    );
    assert.equal(read(await other.wiki("due", token)).items.length, 0);
    await other.wiki("close", "one", 2);
    assert.deepEqual(
      read(await wiki("due", token)).items.map((r) => r.id),
      ["two"],
    );
    await wiki("arm", "two", 2, request(86400000));
    assert.equal(read(await wiki("due", token)).items.length, 0);
  } finally {
    await other.h.close(ctx);
    await h.close(ctx);
  }
});
for (const denied of ["local opt-out", "shared"])
  test("pause on " + denied, async (t) => {
    const { server } = await setup(t);
    const { h, wiki } = await harness(server);
    const other = await harness(server);
    try {
      await wiki("save", "trial", 0, doc);
      await wiki("arm", "trial", 1, request(1800));
      if (denied === "shared")
        await person(
          server,
          { name: "Viewer", in: [h.workspace], role: "viewer" },
          ctx,
        );
      else {
        const principal = await owner(server, ctx);
        const thing = await server.host.root(
          async (c) =>
            (
              await (
                await c.get(Workspace, { workspace: h.workspace })
              ).makeThing(
                {
                  name: "Off",
                  kind: Knowledge.name,
                  input: { disabled: ["wiki", "manage"] },
                },
                c,
              )
            ).thing,
          ctx,
          { principal },
        );
        await h.held(thing, (v) => v.granted.has("use"), ctx);
      }
      const result = await until(
        async () => read(await other.wiki("reviews")).items[0],
        (r) => r?.state !== "armed" && r?.state !== "sending",
      );
      assert.equal(result.state, "paused");
      assert.equal(result.issue, "access");
      assert.equal(result.submissions, 0);
    } finally {
      await other.h.close(ctx);
      await h.close(ctx);
    }
  });

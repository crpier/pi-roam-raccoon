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

  return { h, wiki, query: (input) => invoke("query", input) };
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

test("scripted owner sessions: missed with reason vs unconfirmed, atomic replan, cross-session completion and evidence", async (t) => {
  const box = await setup(t);
  let { h, wiki, query } = await harness(box.server);
  const origin = h.workspace;
  let other;
  try {
    const guide = read(await wiki("accountability"));
    assert.match(JSON.stringify([...h.sections()]), /Silence is unconfirmed/);
    assert.ok(guide.actions && guide.history);
    for (const [id, schema] of [
      ["actions", guide.actions],
      ["events", guide.history],
    ]) {
      assert.match(await wiki("save", id, 0, schema), /"revision":1/);
    }
    const req = request(2600);
    for (const id of ["alpha", "beta"]) {
      const plan = read(
        await wiki("follow", id, 0, {
          event: "agreed",
          title: id,
          collection: "actions",
          history: "events",
          zone: req.zone,
          due: req.at,
          report: "Please keep me accountable",
        }),
      );
      assert.equal(plan.review?.workflow, "follow", JSON.stringify(plan));
    }
    const jobs = await until(
      async () => read(await wiki("reviews")).items,
      (items) =>
        items.length === 2 && items.every((r) => r.state === "awaiting"),
    );
    const token = jobs[0].token;
    assert.equal(jobs[1].token, token);
    for (const id of ["alpha", "beta"]) {
      const check = read(
        await wiki("follow", id, 1, { event: "check", token }),
      );
      assert.equal(check.status, "open");
      assert.equal(check.checks, 1);
      assert.ok(check.review.next);
      assert.match(
        await wiki("follow", id, 2, { event: "check", token }),
        /stale/,
      );
    }
    assert.deepEqual(read(await wiki("due", token)).items, []);
    await h.close(ctx);
    box.server = await box.server.restart(ctx);
    ({ h, wiki, query } = await harness(box.server));
    other = await harness(box.server);
    const afterRestart = read(await wiki("reviews")).items;
    assert.equal(afterRestart.length, 2);
    assert.ok(
      afterRestart.every(
        (item) =>
          item.state === "armed" &&
          item.workspace === origin &&
          Date.parse(item.next) > Date.now(),
      ),
    );
    assert.equal(
      read(
        await query({
          collection: "events",
          where: { field: "event", op: "eq", value: "missed" },
        }),
      ).matched,
      0,
    );
    const newDue = request(86400000).at;
    const miss = {
      event: "missed",
      report: "I put it off and forgot",
      due: newDue,
    };
    const moved = read(await other.wiki("follow", "alpha", 2, miss));
    assert.equal(moved.original_due, req.at);
    assert.equal(moved.due, newDue);
    assert.equal(moved.review.workspace, origin);
    assert.match(await other.wiki("follow", "alpha", 2, miss), /conflict/);
    const done = read(
      await other.wiki("follow", "beta", 2, {
        event: "done",
        report: "I finished beta",
      }),
    );
    assert.equal(done.status, "done");
    assert.equal(done.review, null);
    assert.deepEqual(
      read(await wiki("reviews")).items.map((x) => x.id),
      ["alpha"],
    );
    const history = read(
      await query({
        collection: "events",
        where: { field: "action", op: "eq", value: "alpha" },
        orderBy: [{ field: "step", direction: "asc" }],
        select: ["event", "report", "prior_due", "next_due"],
      }),
    );
    assert.deepEqual(
      history.items.map((r) => r.values.event),
      ["agreed", "check", "missed"],
    );
    assert.equal(history.items[2].values.report, miss.report);
    assert.equal(history.items[2].values.prior_due, req.at);
    assert.equal(history.items[2].values.next_due, newDue);
    assert.equal(
      read(
        await query({
          collection: "events",
          where: { field: "event", op: "eq", value: "missed" },
        }),
      ).matched,
      1,
    );
    // An incompatible ledger cannot leave a partial update or an orphan review.
    const bad = {
      ...guide.history,
      fields: { ...guide.history.fields, report: "number" },
    };
    await wiki("save", "bad-events", 0, bad);
    assert.match(
      await wiki("follow", "bad-example", 0, {
        event: "agreed",
        collection: "actions",
        history: "bad-events",
        title: "Synthetic",
        due: newDue,
        zone: req.zone,
        report: "Please follow up",
      }),
      /error/,
    );
    assert.match(await wiki("read", "bad-example"), /not found/);
    assert.equal(read(await query({ collection: "bad-events" })).matched, 0);
    assert.equal(read(await wiki("reviews")).items.length, 1);
  } finally {
    await other?.h.close(ctx);
    await h.close(ctx);
  }
});

import { Activity } from "../contract.ts";
test("owner Activity controls, agent proposal, restart and cross-session pause", async (t) => {
  const box = await setup(t);
  const { h, wiki } = await harness(box.server);
  const call = async (principal, op = "view", revision = 0) => {
    const client = await box.server.client(principal, ctx);
    return client.root(
      async (c) =>
        JSON.parse(
          await (await c.get(Activity, {})).control({ op, revision }, c),
        ),
      ctx,
    );
  };
  await assert.rejects(
    call(await person(box.server, { name: "Visitor" }, ctx)),
  );
  const me = await owner(box.server, ctx);
  try {
    assert.equal((await call(me)).active, false);
    assert.equal(
      read(
        await wiki("heartbeat", "", 0, {
          op: "prepare",
          zone: "Europe/Bucharest",
        }),
      ).active,
      false,
    );
    const v = await call(me);
    assert.equal(v.proposal.workspace, h.workspace);
    assert.ok((await call(me, "activate", 0)).error);
    assert.equal((await call(me, "activate", v.revision)).active, true);
  } finally {
    await h.close(ctx);
  }
  box.server = await box.server.restart(ctx);
  const other = await harness(box.server);
  try {
    assert.equal((await call(me)).target.workspace, h.workspace);
    assert.equal(
      read(await other.wiki("heartbeat", "", 0, { op: "pause" })).active,
      false,
    );
    assert.equal((await call(me)).active, false);
  } finally {
    await other.h.close(ctx);
  }
});

import { DatabaseSync } from "node:sqlite";
for (const denied of ["", "shared", "local opt-out"])
  test(
    "native heartbeat after restart: " + (denied || "inherited owner dispatch"),
    async (t) => {
      const box = await setup(t);
      const { h, wiki } = await harness(box.server);
      const server = box.server;
      const me = await owner(box.server, ctx);
      const call = async (op, revision = 0) => {
        const client = await box.server.client(me, ctx);
        return client.root(
          async (c) =>
            JSON.parse(
              await (await c.get(Activity, {})).control({ op, revision }, c),
            ),
          ctx,
        );
      };
      try {
        await wiki("heartbeat", "", 0, { op: "prepare", zone: request().zone });
        assert.equal((await call("activate", 1)).active, true);
        if (denied) {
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
        }
      } finally {
        await h.close(ctx);
      }
      // Advance only this disposable server's heartbeat, not the SDK process clock.
      const db = new DatabaseSync(box.server.dataDir + "/server/store.sqlite", {
        open: true,
        readOnly: false,
      });
      try {
        assert.equal(
          db
            .prepare(
              "UPDATE \"raccoon.knowledge.store:raccoon.knowledge.heartbeat\" SET data=json_set(data,'$.due',?)",
            )
            .run(Date.now() - 1000).changes,
          1,
        );
      } finally {
        db.close();
      }
      box.server = await box.server.restart(ctx);
      const client = await box.server.client(me, ctx);
      const feed = await until(
        () =>
          client.root(
            async (c) =>
              JSON.parse(
                await (
                  await c.get(Activity, {})
                ).control({ op: "view", revision: 0 }, c),
              ),
            ctx,
          ),
        (v) => v.entries[0]?.state === (denied ? "blocked" : "submitted"),
      );
      assert.equal(feed.entries.length, 1);
      assert.equal(feed.entries[0].workspace, h.workspace);
      if (denied) {
        assert.equal(feed.active, false);
        assert.equal(feed.due, undefined);
        return;
      }
      assert.ok(feed.due > Date.now());
      assert.equal((await call("pause", feed.revision)).active, false);
    },
  );

import { openPage, PHONE } from "@earendil-works/pi-roam/v1/testing";
test(
  "owner can start and pause the proposed heartbeat from Activity",
  { skip: !process.env.CHROMIUM_BIN },
  async () => {
    const page = await openPage(
      { plugins: [root, TEST_MODEL_PROVIDER], as: owner, viewport: PHONE },
      ctx,
    );
    try {
      const { h, wiki } = await harness(page.server);
      try {
        await wiki("heartbeat", "", 0, {
          op: "prepare",
          zone: "Europe/Bucharest",
        });
      } finally {
        await h.close(ctx);
      }
      const b = page.browser;
      await page.open("/?app=raccoon.knowledge.app");
      await b.settled("[data-activity]");
      await b.click("[data-activity]");
      for (const op of ["activate", "pause", "resume"]) {
        const selector = '[data-beat="' + op + '"]';
        await b.settled(selector);
        if (op !== "resume") await b.click(selector);
      }
    } finally {
      await page.close(ctx);
    }
  },
);

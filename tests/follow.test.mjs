import { test } from "node:test";
import assert from "node:assert/strict";
import { guide, planFollow } from "../follow.ts";
import { claim, finish } from "../attention.ts";
import { reviewPrompt } from "../attention-clock.ts";
const now = Date.parse("2029-01-01T10:00:00Z");
const iso = (t) => new Date(t).toISOString();
const agreement = {
  event: "agreed",
  title: "Try a recipe",
  collection: "plans",
  history: "reports",
  report: "Check back if I don't respond",
  zone: "Europe/Bucharest",
  due: iso(now + 60000),
};
function fixture() {
  let state = { id: "trial", revision: 0, workspace: "origin", now };
  const gate = { times: [] };
  const lookup = async (id) =>
    ({ plans: guide.actions, reports: guide.history })[id];
  const log = [];
  return {
    get state() {
      return state;
    },
    log,
    async step(body, workspace = "origin") {
      const plan = await planFollow(
        { ...state, workspace, body: JSON.stringify(body) },
        lookup,
      );
      log.push(plan.entry.values);
      state = {
        ...state,
        revision: state.revision + 1,
        previous: JSON.stringify(plan.action),
        review: plan.review,
      };
      return plan;
    },
    advance(t) {
      state.now = t;
    },
    restart() {
      state = JSON.parse(JSON.stringify(state));
    },
    fire(token) {
      const r = state.review;
      state.now = r.wake;
      assert.equal(claim([r], gate, state.now, token).token, token);
      finish(r, token, "submitted", state.now);
    },
  };
}
test("ignored checks survive restarts, space out, and stop without inferring an outcome", async () => {
  const f = fixture();
  await f.step(agreement);
  for (const [i, minutes] of [30, 120, null].entries()) {
    const token = "batch-" + i;
    f.restart();
    f.fire(token);
    const p = await f.step({ event: "check", token });
    assert.equal(p.action.values.status, "open");
    assert.equal(p.action.values.checks, i + 1);
    if (minutes) assert.equal(p.review.wake, f.state.now + minutes * 60000);
    else assert.equal(p.review, undefined);
  }
  assert.deepEqual(
    f.log.map((x) => x.event),
    ["agreed", "check", "check", "check"],
  );
  assert.equal(f.log[1].report, undefined);
  const done = await f.step({ event: "done", report: "I made it." }, "another");
  assert.equal(done.action.values.status, "done");
  assert.equal(done.action.values.completed_at, undefined);
  assert.equal(done.review, undefined);
  assert.doesNotMatch(reviewPrompt("batch"), /Try a recipe/);
});
test("replans keep the first due date; patterns change the next question without counting misses", async () => {
  const f = fixture();
  await f.step(agreement);
  for (const hours of [1, 2, 3]) {
    const p = await f.step({
      event: "rescheduled",
      report: "Moved the plan",
      due: iso(now + hours * 3600000),
    });
    assert.equal(p.result.original_due, agreement.due);
    assert.equal(p.result.replans, hours);
  }
  f.fire("a");
  const r = await f.step({ event: "check", token: "a" });
  assert.match(r.result.advice, /blocked/);
  assert.equal(f.log.filter((e) => e.event === "missed").length, 0);
  assert.equal(f.log[2].prior_due, f.log[1].next_due);
});
test("owner reports, revision-scoped checks, consent and completion time are distinct", async () => {
  const f = fixture();
  await f.step(agreement);
  await assert.rejects(
    f.step({ event: "missed", report: "not yet" }),
    /elapsed/,
  );
  await assert.rejects(
    f.step({ event: "done", report: "Done", completed_at: iso(now + 500) }),
    /future/,
  );
  f.fire("current");
  await assert.rejects(f.step({ event: "check", token: "other" }), /stale/);
  await assert.rejects(
    f.step({ event: "check", token: "current" }, "another"),
    /unauthorized/,
  );
  await assert.rejects(f.step({ event: "missed" }), /owner report/);
  await assert.rejects(
    f.step({ event: "check", token: "current", report: "fabricated" }),
    /unexpected/,
  );
  const missed = await f.step(
    { event: "missed", report: "I forgot" },
    "another",
  );
  assert.equal(missed.result.due, undefined);
  assert.equal(missed.review.workspace, "origin");
  await assert.rejects(
    f.step({ event: "missed", report: "I forgot" }),
    /elapsed/,
  );
  assert.equal(
    (await f.step({ event: "stop", report: "Stop asking" })).review,
    undefined,
  );
  assert.equal(
    (await f.step({ event: "progress", report: "Halfway" })).review,
    undefined,
  );
  const moved = await f.step({
    event: "rescheduled",
    report: "Changed my plan",
    due: iso(now + 86400000),
  });
  assert.equal(moved.review, undefined);
  const resumed = await f.step(
    {
      event: "rescheduled",
      report: "Yes, check in here",
      due: iso(now + 172800000),
      resume: true,
    },
    "another",
  );
  assert.equal(resumed.review.workspace, "another");
  const withdrawn = await f.step({
    event: "withdraw",
    report: "Dropping this",
  });
  assert.equal(withdrawn.result.status, "withdrawn");
  await assert.rejects(f.step({ event: "done", report: "Done" }), /open/);
});

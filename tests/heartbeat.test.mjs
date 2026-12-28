import { test } from "node:test";
import assert from "node:assert/strict";
import {
  nextBeat,
  agentPulse,
  control,
  emptyPulse,
  tickPulse,
  activity,
  heartbeatPrompt,
} from "../heartbeat.ts";
const hour = 3600000,
  start = Date.parse("2026-03-01T08:00:00Z");
const agent = (p, b, w = "a", now = start) =>
  agentPulse(p, w, JSON.stringify(b), now);
function setup() {
  const p = emptyPulse();
  agent(p, { op: "prepare", zone: "UTC" });
  control(p, "activate", p.revision, start - 1);
  return p;
}
const claim = (p, t) => tickPulse(p, { op: "claim" }, t, () => String(t));
const finish = (p, token, t) =>
  agent(
    p,
    {
      op: "finish",
      token,
      summary: "Checked synthetic goals.",
      intent: "quiet",
      next: "Compare outcomes.",
    },
    "a",
    t,
  );
test("owner approval, fresh revisions, no automatic redirection, pause revokes tokens", () => {
  const p = emptyPulse();
  assert.ok(agent(p, { op: "prepare", zone: "Invalid" }).error);
  assert.equal(agent(p, { op: "prepare", zone: "UTC" }).active, false);
  assert.equal(claim(p, start), null);
  assert.ok(agent(p, { op: "activate" }).error);
  assert.ok(control(p, "activate", 0, start - 1).error);
  assert.equal(control(p, "activate", 1, start - 1).due, start);
  assert.ok(agent(p, { op: "prepare", zone: "UTC" }, "b").error);
  const b = claim(p, start);
  assert.ok(!("pending" in activity(p)));
  assert.ok(agent(p, { op: "orient", token: b.token }, "b").error);
  assert.equal(agent(p, { op: "orient", token: b.token }).since, null);
  assert.equal(agent(p, { op: "pause" }, "b").active, false);
  assert.ok(finish(p, b.token, start).error);
  assert.equal(tickPulse(p, { op: "check", batch: b }, start), false);
  assert.equal(claim(p, start + 2 * hour), null);
});
test("daytime slots across DST, partial offsets and offline gaps", () => {
  for (const [input, output] of [
    ["2026-03-28T19:00Z", "2026-03-29T05:00Z"],
    ["2026-10-24T18:00Z", "2026-10-25T06:00Z"],
  ])
    assert.equal(
      nextBeat(Date.parse(input), "Europe/Bucharest"),
      Date.parse(output),
    );
  assert.equal(nextBeat(start, "Asia/Kathmandu"), start + hour / 4);
  const p = setup();
  assert.equal(claim(p, start + 16 * hour), null);
  assert.equal(p.due, start + 24 * hour);
  assert.ok(claim(p, start + 25.9 * hour));
  assert.equal(p.due, start + 28 * hour);
});
test("restart retries use same id; pause after uncertain delivery or access loss", () => {
  let p = setup();
  const b = claim(p, start);
  for (let i = 1; i <= 2; i++) {
    p = JSON.parse(JSON.stringify(p));
    assert.deepEqual(claim(p, start + i * 120000), b);
  }
  assert.equal(claim(p, start + 360000), null);
  assert.equal(p.active, false);
  assert.equal(p.entries[0].state, "uncertain");
  p = setup();
  tickPulse(p, { op: "blocked", batch: claim(p, start) }, start);
  assert.equal(p.active, false);
  assert.equal(p.entries[0].state, "blocked");
});
test("submitted without report is not success; stop after three", () => {
  const p = setup();
  for (let i = 0; i < 3; i++) {
    const t = start + 2 * i * hour;
    tickPulse(p, { op: "submitted", batch: claim(p, t) }, t);
    assert.equal(claim(p, t + 500000), null);
  }
  assert.equal(claim(p, start + 6 * hour), null);
  assert.equal(p.active, false);
  assert.ok(p.entries.every((e) => e.state === "unreported"));
});
test("49-run feed, single-use reports, recent evidence only, no summary in scheduled prompt", () => {
  const p = setup();
  for (let day = 0; day < 8; day++)
    for (let i = 0; i < 7; i++) {
      const t = start + (day * 24 + i * 2) * hour;
      const { token } = claim(p, t);
      const orient = agent(p, { op: "orient", token }, "a", t);
      assert.equal(orient.recent.length, Math.min(7, day * 7 + i));
      assert.doesNotMatch(heartbeatPrompt(token), /synthetic goals/);
      assert.equal(finish(p, token, t).recorded, true);
      assert.ok(finish(p, token, t).error);
    }
  assert.equal(p.entries.length, 49);
  assert.equal(p.entries.at(-1).at, start + 24 * hour);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { allowedAt, arm, claim, finish, summary } from "../attention.ts";
const now = Date.parse("2027-01-03T10:00:00Z");
function job(id = "one", w = "session") {
  return arm(
    JSON.stringify({
      zone: "Europe/Bucharest",
      at: new Date(now).toISOString(),
      reason: "synthetic",
    }),
    id,
    1,
    w,
  ).review;
}
test("quiet hours follow the selected zone across both DST transitions", () => {
  for (const [from, to] of [
    ["2027-03-27T21:30Z", "2027-03-28T05:00Z"],
    ["2027-10-30T21:30Z", "2027-10-31T06:00Z"],
  ])
    assert.equal(
      allowedAt(Date.parse(from), "Europe/Bucharest"),
      Date.parse(to),
    );
  assert.equal(allowedAt(now, "UTC"), now);
});
test("crashed attempts share their request ID; uncertain submissions are bounded", () => {
  const r = job(),
    g = { times: [] };
  for (let i = 0; i < 3; i++) {
    const j = claim([r], g, now + i * 120000, "id" + i);
    assert.equal(j.token, "id0");
    assert.equal(claim([r], g, now + i * 120000 + 1, "next"), undefined);
  }
  assert.equal(claim([r], g, now + 360000, "stop"), undefined);
  assert.equal(r.issue, "uncertain");
  assert.equal(g.times.length, 1);
});
test("submitted without disposition resurfaces once, stale receipts cannot revive it", () => {
  const r = job(),
    g = { times: [] };
  for (let i = 0; i < 2; i++) {
    const t = now + i * 3600000;
    const j = claim([r], g, t, "r" + i);
    finish(r, "other", "blocked", t);
    assert.equal(r.state, "sending");
    finish(r, j.token, "submitted", t);
    assert.equal(r.state, "awaiting");
    assert.equal(claim([r], g, t + 3599999, "early"), undefined);
  }
  assert.equal(claim([r], g, now + 7200000, "last"), undefined);
  assert.equal(r.issue, "unresolved");
  assert.equal(summary(r).next, null);
});
test("batch and budget limits persist without crossing sessions", () => {
  const rows = Array.from({ length: 10 }, (_, i) => job("x" + i));
  rows.unshift(job("parent", "other"));
  const gate = { times: [] };
  assert.deepEqual(claim(rows, gate, now, "a").ids, ["parent"]);
  finish(rows.shift(), "a", "submitted", now);
  assert.equal(claim(rows, gate, now + 60000, "b"), undefined);
  assert.equal(claim(rows, gate, now + 900000, "c").ids.length, 8);
  const full = {
    times: Array.from({ length: 8 }, (_, i) => now - (8 - i) * 900000),
  };
  const r = job();
  assert.equal(claim([r], full, now, "z"), undefined);
  assert.ok(r.wake >= now + 22 * 3600000);
});

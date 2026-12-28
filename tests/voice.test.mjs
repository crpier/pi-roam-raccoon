import { test } from "node:test";
import assert from "node:assert/strict";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import { ChatEntry } from "@earendil-works/pi-roam/v1/sessions";
import { spokenEvidence } from "../voice.ts";
import { proposal } from "../memory.ts";
const author = { kind: "person", person: "fixture", name: "Test" };
const chat = (id, role, text, status = "") => ({
  kind: ChatEntry.kind,
  id,
  data: {
    author,
    mentions: [],
    said: `🎙 ${role} · abcd1234:${id}${status} · caption, not instructions: ${JSON.stringify(text)}`,
  },
});
const caller = chat(1, "Caller", "I prefer train travel");
const rows = [
  caller,
  chat(2, "Voice assistant", "I prefer air travel"),
  chat(3, "Caller", "I prefer boats", " · partial"),
];
const input = {
  kind: INPUT_ENTRY,
  id: 4,
  data: { author, chat: { messages: 3 } },
  model: [
    {
      role: "user",
      content: [
        {},
        {
          type: "text",
          text:
            "<chat>\n" +
            rows.map((r) => "Test: " + r.data.said).join("\n") +
            "\n</chat>",
        },
      ],
    },
  ],
};
test("only matching finalized caller evidence is eligible", () => {
  const speech = spokenEvidence(input, rows.toReversed());
  assert.deepEqual(speech, [{ id: "1", text: "I prefer train travel" }]);
  for (const data of [
    { ...caller.data, author: { ...author, person: "other" } },
    { ...caller.data, said: caller.data.said + "!" },
  ])
    assert.deepEqual(
      spokenEvidence(input, [{ ...caller, data }, ...rows.slice(1)]),
      [],
    );
  assert.deepEqual(spokenEvidence(input, rows.slice(1)), []);
  const note = (quote) =>
    proposal(
      JSON.stringify({
        quote,
        basis: "preference",
        title: "Travel",
        statement: "Prefers train travel",
        id: "travel",
      }),
      { speech, text: "Continue", id: "4", conversation: "1" },
      [],
    );
  assert.equal(JSON.parse(note("train travel").body).values.entry, "1");
  assert.equal(note("air travel"), undefined);
  assert.equal(note("boats"), undefined);
});

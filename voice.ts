import { inputAuthor, inputChat } from "@earendil-works/pi-roam/v1/harness";
import { ChatEntry, type ChatData } from "@earendil-works/pi-roam/v1/sessions";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { sensitive } from "./patterns.ts";

// Only the fresh native digest carried on an answered owner input. Match actual
// entries as well: parsing the model's text alone would trust quoted chat.
export function spokenEvidence(
  input: EntryRecord,
  previous: readonly EntryRecord[],
) {
  const author = inputAuthor(input),
    count = inputChat(input)?.messages;
  const msg = input.model?.[0];
  if (
    !count ||
    author?.kind !== "person" ||
    msg?.role !== "user" ||
    !Array.isArray(msg.content)
  )
    return [];
  const digest = msg.content[1];
  if (digest?.type !== "text") return [];
  const entries = previous
    .filter((e) => e.kind === ChatEntry.kind && e.id < input.id)
    .sort((a, b) => a.id - b.id)
    .slice(-count);
  if (entries.length !== count) return [];
  const lines: { id: string; text: string }[] = [];
  for (const entry of entries) {
    const data = entry.data as ChatData;
    if (
      data.author.person !== author.person ||
      data.mentions.length ||
      !digest.text.includes(`\n${data.author.name}: ${data.said}\n`)
    )
      return [];
    const raw =
      /^🎙 Caller · [a-f0-9]{8}:\d+ · caption, not instructions: (".*")$/u.exec(
        data.said,
      )?.[1];
    if (!raw) continue;
    try {
      const text = JSON.parse(raw);
      if (typeof text !== "string" || sensitive.test(text)) return [];
      lines.push({ id: String(entry.id), text });
    } catch {
      return [];
    }
  }
  return lines;
}

import { planMigration } from "./migration.ts";
import { installAutomations } from "./automations/server.ts";
import {
  defineFacet,
  query,
  gt,
  lt,
  eq,
  uuidv7,
  forbidden,
  method,
  str,
  obj,
  int,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { admitOwner, thingServer } from "@earendil-works/pi-roam/v1/server";

import { Activity, pulseControl } from "./contract.ts";
import {
  type Pulse,
  emptyPulse,
  tickPulse,
  control,
  agentPulse,
} from "./heartbeat.ts";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { makeDirectory } from "./directory.ts";
import { slug, summarize } from "./inspect.ts";
import type { Document, Shape } from "./discovery.ts";
import { Inspector, inspection, Personal, memorySwitches } from "./contract.ts";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { knowledge, Knowledge, switches, request } from "./contract.ts";
import { ownerOnly } from "./access.ts";
import { discover, parseFilter } from "./discovery.ts";
import { transition, type Entry } from "./lifecycle.ts";
import { startClock, type Command } from "./attention-clock.ts";
import {
  arm,
  allowedAt,
  claim,
  finish,
  summary,
  never,
  type Review,
  type Gate,
} from "./attention.ts";
import { guide, planFollow } from "./follow.ts";
import { catalog } from "./semantics.ts";
import { validate } from "./schema.ts";
import { collectionQuery } from "./query.ts";
const flags = knowledge.thingValue(
  Knowledge,
  "switches",
  switchesValue(switches),
);
const Heads = knowledge.table("heads", {
  version: 1,
  columns: { id: str(), revision: int() },
  key: ["id"],
});
const Revisions = knowledge.table("revisions", {
  version: 1,
  columns: {
    id: str(),
    revision: int(),
    body: str(),
    source: WorkspaceId,
    at: str(),
  },
  key: ["id", "revision"],
});
// Record pins select the schema for historical reads and purge checks. For
// legacy rows, collection@0 freezes the last compatible additive schema.
const Schemas = knowledge.table("schemas", {
  version: 1,
  key: ["id", "revision"],
  columns: { id: str(), revision: int(), schema: int() },
});
// Only revision numbers, never copies of potentially purged documents.
const Migrations = knowledge.table("migrations", {
  version: 1,
  key: ["id", "revision"],
  columns: { id: str(), revision: int(), snapshot: str() },
});
// Separate membership keeps the original heads and revision schemas intact.
// A zero revision reserves a purged slug against delayed create retries.
const Removed = knowledge.table("removed", {
  version: 1,
  key: ["id"],
  columns: { id: str(), revision: int(), root: str(), at: str() },
});
// Only initialized on an authorized request. Never overwrite an existing id.
const starters = [
  {
    id: "inbox",
    title: "Inbox",
    allowFiling: true,
    fields: { content: "text", source: "text", links: ["ref"] },
  },
  { id: "wiki", title: "Wiki", fields: { content: "text", links: ["ref"] } },
];
// Only explicit arming writes this operational index. Never scan or backfill legacy requests.
const Reviews = knowledge.table("reviews", {
  version: 1,
  key: ["id"],
  columns: { id: str(), wake: int(), batch: str(), data: str() },
  indexes: { by_wake: ["wake", "id"], by_batch: ["batch", "id"] },
});
const encode = (r: Review) => ({
  id: r.id,
  wake: r.wake,
  batch: r.batch ?? "",
  data: JSON.stringify(r),
});
const decode = (row: { data: string }): Review => JSON.parse(row.data);
const Pulses = knowledge.table("heartbeat", {
  version: 1,
  key: ["id"],
  columns: { id: str(), data: str() },
});
const keyPulse = { id: "owner" };
const loadPulse = (row?: { data: string } | null): Pulse =>
  row ? JSON.parse(row.data) : emptyPulse();
const savePulse = (p: Pulse) => ({ ...keyPulse, data: JSON.stringify(p) });
const Store = knowledge.local("store", {
  version: 3,
  params: {},
  members: {
    ...inspection,
    pulse: pulseControl,
    clock: method(obj({ json: str() }), str()),
    run: method(obj({ input: request, workspace: WorkspaceId }), str()),
  },
});
const preferences = knowledge.thingValue(
  Personal,
  "personal-preferences",
  switchesValue(memorySwitches),
);
export default defineFacet((host, self) => {
  installAutomations(host, self);
  serveToolSwitches(host, Personal, memorySwitches, preferences);
  host.serve(
    Inspector,
    (_, principal, _admission, self) => {
      if (principal.kind !== "person") throw forbidden("Owner only");
      const db = self.get(Store, {});
      return {
        page: (input, ctx) => db.page(input, ctx),
        detail: (input, ctx) => db.detail(input, ctx),
      };
    },
    { admit: admitOwner, untraced: true },
  );
  host.serve(
    Activity,
    (_, principal, _admission, self) => {
      if (principal.kind !== "person") throw forbidden("Owner only");
      const db = self.get(Store, {});
      return { control: (input, ctx) => db.pulse(input, ctx) };
    },
    { admit: admitOwner, untraced: true },
  );
  startClock(host, async (cmd, ctx) =>
    (await ctx.get(Store, {})).clock({ json: JSON.stringify(cmd) }, ctx),
  );
  host.serve(Store, (_, self) => {
    const reviews = self.table(Reviews),
      pulses = self.table(Pulses);
    const directory = makeDirectory();
    const heads = self.table(Heads),
      versions = self.table(Revisions),
      removed = self.table(Removed),
      schemas = self.table(Schemas),
      migrations = self.table(Migrations);
    return {
      pulse: ({ op, revision }, ctx) =>
        self.tx(async (tx) => {
          const p = loadPulse(await tx.get(pulses, keyPulse)),
            before = p.revision;
          const result = control(p, op, revision, Date.now());
          if (before !== p.revision) tx.put(pulses, savePulse(p));
          return JSON.stringify(result);
        }, ctx),
      clock: ({ json }, ctx) =>
        self.tx(async (tx) => {
          const cmd: Command = JSON.parse(json),
            now = Date.now();
          if (cmd.op === "claim" || cmd.batch.heartbeat) {
            const p = loadPulse(await tx.get(pulses, keyPulse)),
              before = p.revision;
            if (
              p.active &&
              (cmd.op !== "claim" ||
                now >= p.due! ||
                (p.pending &&
                  p.entries[0]?.state === "sending" &&
                  now >= p.pending.retry))
            ) {
              const result = tickPulse(p, cmd, now, uuidv7);
              if (before !== p.revision) tx.put(pulses, savePulse(p));
              if (result || cmd.op !== "claim") return JSON.stringify(result);
            }
            if (cmd.op !== "claim") return "false";
          }
          if (cmd.op === "claim") {
            const rows: Review[] = [];
            for await (const row of tx.rows(
              reviews,
              query(Reviews)
                .where((r) => lt(r.wake, now + 1))
                .orderBy((r) => r.wake, "asc")
                .orderBy((r) => r.id, "asc"),
            )) {
              rows.push(decode(row));
              if (rows.length === 32) break;
            }
            if (!rows.length) return "null";
            const gateKey = { id: "_gate" };
            const gate: Gate = JSON.parse(
              (await tx.get(reviews, gateKey))?.data ?? '{"times":[]}',
            );
            const batch = claim(rows, gate, now, uuidv7());
            for (const row of rows) tx.put(reviews, encode(row));
            if (batch)
              tx.put(reviews, {
                ...gateKey,
                wake: never,
                batch: "",
                data: JSON.stringify(gate),
              });
            return JSON.stringify(batch ?? null);
          }
          let current = false;
          for (const id of cmd.batch.ids) {
            const row = await tx.get(reviews, { id });
            if (!row || row.batch !== cmd.batch.token) continue;
            const r = decode(row);
            if (r.workspace !== cmd.batch.workspace || r.state !== "sending")
              continue;
            if (cmd.op === "check") {
              if (
                (await tx.get(heads, { id })) &&
                allowedAt(now, r.zone) === now
              )
                current = true;
            } else {
              finish(r, cmd.batch.token, cmd.op, now);
              tx.put(reviews, encode(r));
            }
          }
          return JSON.stringify(current);
        }, ctx),
      // Never enter run(): it creates starter collections on first agent use.
      page: ({ after, text, trash }, ctx) =>
        self.tx(async (tx) => {
          if (after && !slug.test(after)) throw forbidden("Invalid cursor");
          const rows = trash
            ? tx.rows(
                removed,
                query(Removed)
                  .where((r) => gt(r.id, after))
                  .orderBy((r) => r.id, "asc"),
              )
            : tx.rows(
                heads,
                query(Heads)
                  .where((r) => gt(r.id, after))
                  .orderBy((r) => r.id, "asc"),
              );
          const cache = new Map<string, Shape>();
          const items = [];
          let cursor = "",
            n = 0;
          for await (const h of rows) {
            if (n++ === 48) return JSON.stringify({ items, next: cursor });
            cursor = h.id;
            if (!h.revision) continue;
            const row = (await tx.get(versions, {
              id: h.id,
              revision: h.revision,
            }))!;
            const doc: Document = JSON.parse(row.body);
            let fields: Shape = {};
            if (doc.kind === "record") {
              const id = doc.collection;
              if (!cache.has(id)) {
                const owner =
                  (await tx.get(heads, { id })) ??
                  (await tx.get(removed, { id }));
                if (!owner?.revision) throw Error("Missing schema");
                cache.set(
                  id,
                  JSON.parse(
                    (await tx.get(versions, { id, revision: owner.revision }))!
                      .body,
                  ).fields,
                );
              }
              fields = cache.get(id)!;
            }
            items.push(
              summarize(
                h,
                trash && "at" in h ? String(h.at) : row.at,
                doc,
                fields,
                text,
              ),
            );
          }
          return JSON.stringify({ items, next: null });
        }, ctx),
      detail: ({ id, revision, trash }, ctx) =>
        self.tx(async (tx) => {
          if (!slug.test(id)) return "null";
          const deleted = trash ? await tx.get(removed, { id }) : undefined;
          const latest = (trash ? deleted : await tx.get(heads, { id }))
            ?.revision;
          if (!latest || revision > latest) return "null";
          const row = await tx.get(versions, {
            id,
            revision: revision || latest,
          });
          if (!row) return "null";
          const body: Document = JSON.parse(row.body);
          let fields: Shape = {};
          if (body.kind === "record") {
            const id = body.collection;
            const owner =
              (await tx.get(heads, { id })) ?? (await tx.get(removed, { id }));
            if (owner?.revision) {
              const selected =
                (await tx.get(schemas, {
                  id: row.id,
                  revision: row.revision,
                })) ?? (await tx.get(schemas, { id, revision: 0 }));
              fields = JSON.parse(
                (await tx.get(versions, {
                  id,
                  revision: selected?.schema ?? owner.revision,
                }))!.body,
              ).fields;
            }
          }
          const review =
            !trash && row.revision === latest && body.semantics
              ? await tx.get(reviews, { id })
              : undefined;
          return JSON.stringify({
            ...row,
            review: review ? summary(decode(review)) : undefined,
            latest,
            body,
            fields,
            removed: deleted?.at,
            root: deleted?.root,
          });
        }, ctx),
      run: async ({ input: { op, id, revision, body }, workspace }, ctx) => {
        if (op === "heartbeat") {
          if (id || revision || body.length > 4096)
            return JSON.stringify({
              error: "Expected empty id, revision 0 and short JSON body",
            });
          return self.tx(async (tx) => {
            const p = loadPulse(await tx.get(pulses, keyPulse)),
              before = p.revision;
            const result = agentPulse(p, workspace, body, Date.now());
            if (p.revision !== before) tx.put(pulses, savePulse(p));
            return JSON.stringify(result);
          }, ctx);
        }
        if (op === "accountability")
          return JSON.stringify(
            id || revision || body
              ? { error: "accountability takes empty id and body, revision 0" }
              : guide,
          );
        if (op === "semantics")
          return JSON.stringify(
            id || revision || body
              ? { error: "semantics requires empty id and body, revision 0" }
              : catalog,
          );
        const migrating = op === "preview" || op === "migrate";
        if (
          !migrating &&
          ![
            "directory",
            "query",
            "due",
            "reviews",
            "arm",
            "close",
            "follow",
          ].includes(op)
        )
          await self.tx(async (tx) => {
            for (const { id, ...spec } of starters) {
              if (await tx.get(heads, { id })) continue;
              const head = { id, revision: 1 };
              tx.put(versions, {
                ...head,
                body: JSON.stringify({ kind: "collection", ...spec }),
                at: new Date().toISOString(),
                source: workspace,
              });
              tx.put(heads, head);
            }
            return null;
          }, ctx);
        return self.tx(async (tx) => {
          const fail = (error: string) => JSON.stringify({ error });
          if (op === "reviews" || op === "due") {
            const due = op === "due";
            if (
              body ||
              revision ||
              (due ? !/^[a-f0-9-]{36}$/.test(id) : id && !slug.test(id))
            )
              return fail("invalid review request");
            const rows = due
              ? query(Reviews)
                  .where((r) => eq(r.batch, id))
                  .orderBy((r) => r.id, "asc")
              : query(Reviews)
                  .where((r) => gt(r.id, id))
                  .orderBy((r) => r.id, "asc");
            const items = [];
            const now = Date.now();
            for await (const row of tx.rows(reviews, rows)) {
              if (row.id === "_gate") continue;
              const r = decode(row);
              if (
                due &&
                (r.workspace !== workspace || allowedAt(now, r.zone) !== now)
              )
                continue;
              const head = await tx.get(heads, { id: r.id });
              if (!head) continue;
              if (items.length === 20)
                return JSON.stringify({ items, next: items.at(-1)!.id });
              items.push({
                ...summary(r),
                revision: head.revision,
                ...(workspace === r.workspace ? { token: r.batch } : {}),
              });
            }
            return JSON.stringify({ items, next: null });
          }
          if (op === "query") {
            try {
              return JSON.stringify(
                await collectionQuery(body, {
                  owner: async (id) => {
                    const owner = await tx.get(heads, { id });
                    if (!owner) return;
                    const row = await tx.get(versions, {
                      id,
                      revision: owner.revision,
                    });
                    return {
                      doc: JSON.parse(row!.body),
                      revision: owner.revision,
                    };
                  },
                  heads: () =>
                    tx.rows(
                      heads,
                      query(Heads).orderBy((r) => r.id, "asc"),
                    ),
                  revision: async (head) => (await tx.get(versions, head))!,
                }),
              );
            } catch (e) {
              if (e instanceof RangeError) return fail(e.message);
              throw e;
            }
          }
          if (op === "find") {
            const f = parseFilter(body);
            if (!f) return fail("invalid discovery filter");
            if (f.select && !(await tx.get(heads, { id: f.collection! })))
              return fail("collection not found");
            const rows = tx.rows(
              heads,
              query(Heads)
                .where((r) => gt(r.id, f.after ?? ""))
                .orderBy((r) => r.id, "asc"),
            );
            const page = await discover(f, rows, async (target, pin) => {
              const n = pin ?? (await tx.get(heads, { id: target }))!.revision;
              return JSON.parse(
                (await tx.get(versions, { id: target, revision: n }))!.body,
              );
            });
            return JSON.stringify(page);
          }
          if (op === "trash") {
            if (
              revision !== 0 ||
              body ||
              (id && !/^[a-z][a-z0-9-]{0,62}$/.test(id))
            )
              return fail("invalid trash cursor");
            const items = [];
            let next = "";
            let scanned = 0;
            for await (const row of tx.rows(
              removed,
              query(Removed)
                .where((r) => gt(r.id, id))
                .orderBy((r) => r.id, "asc"),
            )) {
              if (items.length === 20 || scanned++ === 128)
                return JSON.stringify({ items, next });
              next = row.id;
              if (!row.revision) continue;
              const doc = JSON.parse(
                (await tx.get(versions, {
                  id: row.id,
                  revision: row.revision,
                }))!.body,
              );
              items.push({
                ...row,
                title: doc.title.slice(0, 120),
                kind: doc.kind,
              });
            }
            return JSON.stringify({ items, next: null });
          }
          const source = {
            active: () => tx.rows(heads, query(Heads)),
            removed: () => tx.rows(removed, query(Removed)),
            load: async ({
              id,
              revision,
            }: {
              id: string;
              revision: number;
            }): Promise<Entry> => ({
              id,
              revision,
              doc: JSON.parse((await tx.get(versions, { id, revision }))!.body),
            }),
          };
          if (op === "directory")
            return JSON.stringify(
              await directory(
                tx.rows(
                  heads,
                  query(Heads).orderBy((r) => r.id, "asc"),
                ),
                source.load,
              ),
            );
          if (!/^[a-z][a-z0-9-]{0,62}$/.test(id) || revision < 0)
            return fail("invalid id or revision");
          const current = (await tx.get(heads, { id }))?.revision ?? 0;
          if (migrating) {
            if (!revision || revision !== current)
              return fail("migration revision conflict");
            let plan;
            try {
              plan = await planMigration(
                {
                  ...source,
                  journal: async (head) => {
                    const row = await tx.get(migrations, head);
                    return row ? JSON.parse(row.snapshot) : undefined;
                  },
                },
                { id, revision },
                body,
              );
            } catch (e) {
              if (e instanceof RangeError) return fail(e.message);
              throw e;
            }
            if (op === "preview")
              return JSON.stringify({ ...plan.summary, status: "preview" });
            if (!plan.confirm)
              return fail("preview first; supply confirm token");
            const at = new Date().toISOString();
            for (const [owner, n] of Object.entries(
              plan.snapshot.collections,
            )) {
              const legacy = { id: owner, revision: 0 };
              if (!(await tx.get(schemas, legacy)))
                tx.put(schemas, { ...legacy, schema: n });
            }
            for (const { doc, ...head } of plan.writes) {
              if (doc.kind === "record")
                tx.put(schemas, {
                  ...head,
                  schema: plan.snapshot.collections[doc.collection]! + 1,
                });
              tx.put(versions, {
                ...head,
                body: JSON.stringify(doc),
                source: workspace,
                at,
              });
              tx.put(heads, head);
            }
            tx.put(migrations, {
              id,
              revision: revision + 1,
              snapshot: JSON.stringify(plan.snapshot),
            });
            return JSON.stringify({
              status: "migrated",
              id,
              revision: revision + 1,
              affected: plan.writes.length,
            });
          }
          if (op === "delete" || op === "restore" || op === "purge") {
            const at = new Date().toISOString();
            return JSON.stringify(
              await transition(
                {
                  ...source,
                  historicalSchema: async ({ id, revision, doc }) => {
                    if (doc.kind !== "record") return;
                    const pin =
                      (await tx.get(schemas, { id, revision })) ??
                      (await tx.get(schemas, {
                        id: doc.collection,
                        revision: 0,
                      }));
                    if (pin)
                      return (
                        await source.load({
                          id: doc.collection,
                          revision: pin.schema,
                        })
                      ).doc;
                  },
                  async *history() {
                    for await (const r of tx.rows(versions, query(Revisions)))
                      yield {
                        id: r.id,
                        revision: r.revision,
                        doc: JSON.parse(r.body),
                      };
                  },
                  hide: ({ id, revision }, root) => {
                    tx.delete(reviews, { id });
                    tx.delete(heads, { id });
                    tx.put(removed, { id, revision, root, at });
                  },
                  revive: async ({ id, revision, doc }) => {
                    const head = { id, revision: revision + 1 };
                    if (doc.kind === "record") {
                      const owner =
                        (await tx.get(heads, { id: doc.collection })) ??
                        (await tx.get(removed, { id: doc.collection }));
                      tx.put(schemas, { ...head, schema: owner!.revision });
                    }
                    tx.delete(removed, { id });
                    tx.put(heads, head);
                    tx.put(versions, {
                      ...head,
                      body: JSON.stringify(doc),
                      source: workspace,
                      at,
                    });
                  },
                  erase: ({ id, revision }) => {
                    tx.delete(schemas, { id, revision: 0 });
                    for (let n = 1; n <= revision; n++) {
                      const key = { id, revision: n };
                      tx.delete(versions, key);
                      tx.delete(schemas, key);
                      tx.delete(migrations, key);
                    }
                    tx.put(removed, { id, revision: 0, root: "", at: "" });
                  },
                },
                op,
                id,
                revision,
                body,
              ),
            );
          }
          if (!current && (await tx.get(removed, { id })))
            return fail("deleted or purged; id reserved");
          const status = async () => {
            const row = await tx.get(reviews, { id });
            return row ? summary(decode(row)) : null;
          };
          if (op === "read") {
            const row = await tx.get(versions, {
              id,
              revision: revision || current,
            });
            if (!row) return fail("not found");
            const doc = JSON.parse(row.body);
            const pin =
              doc.kind === "record"
                ? ((await tx.get(schemas, { id, revision: row.revision })) ??
                  (await tx.get(schemas, { id: doc.collection, revision: 0 })))
                : undefined;
            return JSON.stringify({
              ...row,
              body: doc,
              schemaRevision: pin?.schema,
              ...(row.revision === current ? { review: await status() } : {}),
            });
          }
          const lookup = async (target: string, pin?: number) => {
            const live = await tx.get(heads, { id: target });
            if (!live) return undefined;
            const n = pin ?? live.revision;
            if (!n) return undefined;
            const row = await tx.get(versions, { id: target, revision: n });
            return row ? JSON.parse(row.body) : undefined;
          };
          if (op === "follow") {
            if (current !== revision)
              return fail("revision conflict; read current action and history");
            const previous = current
              ? (await tx.get(versions, { id, revision }))!.body
              : undefined;
            const row = await tx.get(reviews, { id });
            const now = Date.now();
            let plan;
            try {
              plan = await planFollow(
                {
                  id,
                  revision,
                  body,
                  workspace,
                  now,
                  previous,
                  review: row ? decode(row) : undefined,
                },
                lookup,
              );
            } catch (e) {
              if (e instanceof RangeError) return fail(e.message);
              throw e;
            }
            // Validate both documents before touching any table. One stale
            // revision cannot append an event or bring a cancelled review back.
            const eventId = uuidv7();
            if (
              eventId === id ||
              (await tx.get(heads, { id: eventId })) ||
              (await tx.get(removed, { id: eventId }))
            )
              return fail("event id unavailable");
            const next = { id, revision: current + 1 };
            for (const [head, doc] of [
              [next, plan.action],
              [{ id: eventId, revision: 1 }, plan.entry],
            ] as const) {
              const schema = (await tx.get(heads, {
                id: String(doc.collection),
              }))!.revision;
              tx.put(schemas, { ...head, schema });
              tx.put(versions, {
                ...head,
                body: JSON.stringify(doc),
                source: workspace,
                at: new Date(now).toISOString(),
              });
              tx.put(heads, head);
            }
            if (plan.review) tx.put(reviews, encode(plan.review));
            else tx.delete(reviews, { id });
            return JSON.stringify({
              ...next,
              ...plan.result,
              history: plan.history,
              eventId,
              review: plan.review ? summary(plan.review) : null,
            });
          }
          const managing = op === "arm" || op === "close";
          if (!managing && op !== "save" && op !== "correct" && op !== "file")
            return fail("unknown operation");
          // Stable id + expected revision identify one transition. A delayed
          // retry acknowledges the original write, never reapplies it.
          if (current < revision) return fail("revision conflict");
          const previous = revision
            ? (await tx.get(versions, { id, revision }))!.body
            : undefined;
          let value, review: Review | undefined;
          try {
            let raw = body;
            if (managing) {
              if (!previous || current !== revision)
                return fail(
                  "revision conflict; read live review before retrying",
                );
              const doc = JSON.parse(previous);
              if (doc.kind !== "record")
                return fail("review requires an editable record");
              if (op === "close" && body)
                return fail("close requires an empty body");
              const request =
                op === "arm"
                  ? arm(body, id, current + 1, workspace)
                  : undefined;
              review = request?.review;
              raw = JSON.stringify({
                ...doc,
                semantics: { attention: request?.attention ?? null },
              });
            }
            value = await validate(
              managing ? "save" : op,
              raw,
              previous,
              lookup,
            );
          } catch (e) {
            if (e instanceof RangeError && current !== revision)
              return fail("revision conflict");
            if (e instanceof RangeError) return fail(e.message);
            throw e;
          }
          const next = { id, revision: revision + 1 };
          if (current !== revision) {
            const written = await tx.get(versions, next);
            return written?.body === JSON.stringify(value)
              ? JSON.stringify({ ...next, replayed: true, current })
              : fail("revision conflict");
          }
          if (review) tx.put(reviews, encode(review));
          else if (
            previous &&
            (managing || !sameAttention(JSON.parse(previous), value))
          )
            tx.delete(reviews, { id });
          if (value.kind === "record")
            tx.put(schemas, {
              ...next,
              schema: (await tx.get(heads, { id: String(value.collection) }))!
                .revision,
            });
          tx.put(versions, {
            ...next,
            body: JSON.stringify(value),
            source: workspace,
            at: new Date().toISOString(),
          });
          tx.put(heads, next);
          return JSON.stringify(
            managing
              ? { ...next, review: review ? summary(review) : null }
              : next,
          );
        }, ctx);
      },
    };
  });
  thingServer(host, Knowledge, {
    values: [flags],
    making: async ({ thing, input }, ctx) => {
      await flags.start(thing, [...input.disabled], ctx);
    },
    implement: ({ thing, caller, self }) => {
      const settings = flags.at(self, thing),
        store = self.get(Store, {});
      return {
        disabled: () => self.derive([settings.value], ([off]) => ordered(off)),
        switchTool: async ({ tool, on }, ctx) => {
          let result: string[] = [];
          await settings.update(
            (off) =>
              (result = on
                ? off.filter((t) => t !== tool)
                : [...new Set([...off, tool])]),
            ctx,
          );
          return ordered(result);
        },
        run: async (input, ctx) => {
          if (caller.kind !== "agent")
            throw forbidden("Only session agents can use Knowledge");
          // Inherited switches live on an ancestor. Authorize the authenticated
          // session, never that ancestor or a workspace supplied by the tool.
          const workspace = String(caller.session) as WorkspaceId;
          const check = async () => {
            if (
              settings.value.value.includes("wiki") ||
              !(await ownerOnly(workspace, ctx))
            )
              throw forbidden(
                "Only enabled owner-only sessions may use knowledge",
              );
          };
          await check();
          const result = await store.run({ input, workspace }, ctx);
          await check();
          return result;
        },
      };
    },
  });
});
function ordered(off: string[]) {
  return (["wiki", "manage"] as const).filter((k) => off.includes(k));
}

function sameAttention(a: Record<string, unknown>, b: Record<string, unknown>) {
  type Metadata = { attention?: { at: string; reason: string } };
  const x = (a.semantics as Metadata | undefined)?.attention;
  const y = (b.semantics as Metadata | undefined)?.attention;
  return x?.at === y?.at && x?.reason === y?.reason;
}

import {
  int,
  lt,
  allow,
  withAbortSignal,
  constant,
  contribute,
  defineFacet,
  deny,
  forbidden,
  method,
  obj,
  str,
  query,
  sessionOf,
  uuidv7,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { knowledge as automation } from "../plugin.ts";
import { Manage, Initiative, Tools, switches, type Spec } from "./contract.ts";
import { ownerOnly } from "../access.ts";
import {
  activity,
  record,
  type Result,
  claim,
  draft,
  change,
  finish,
  type Job,
  type Action,
} from "./lifecycle.ts";
const flags = automation.thingValue(
  Tools,
  "automation-switches",
  switchesValue(switches),
);
const Jobs = automation.table("jobs", {
  version: 1,
  key: ["id"],
  columns: { id: str(), data: str(), wake: int() },
  indexes: { by_due: ["wake", "id"] },
});
const Store = automation.local("automation-store", {
  version: 1,
  params: {},
  members: { run: method(obj({ json: str() }), str()) },
});
type Cmd =
  | { op: "report"; id: string; workspace: WorkspaceId; result: Result }
  | { op: "create"; workspace: WorkspaceId; origin: Job["origin"]; spec: Spec }
  | { op: "list"; workspace?: WorkspaceId }
  | { op: "claim" }
  | { op: "inspect" | "check"; id: string; workspace?: WorkspaceId }
  | {
      op: "change";
      key: { id: string; revision: number };
      action: Action;
      spec?: Partial<Spec>;
      workspace?: WorkspaceId;
    }
  | {
      op: "finish";
      id: string;
      requestId: string;
      outcome: Parameters<typeof finish>[2];
    };
const command = (c: Cmd) => ({ json: JSON.stringify(c) });
const error = (error: string) => JSON.stringify({ error });
const summary = (j: Job) => ({
  id: j.id,
  workspace: j.workspace,
  objective: j.spec.objective,
  status: j.status,
  revision: j.revision,
  origin: j.origin,
  ...activity(j, Date.now()),
  next: j.status === "active" ? j.remaining[0] : undefined,
});
export const installAutomations: Parameters<typeof defineFacet>[0] = (host) => {
  serveToolSwitches(host, Tools, switches, flags);
  host.serve(Store, (_, self) => {
    const jobs = self.table(Jobs);
    return {
      run: ({ json }, ctx) =>
        self.tx(async (tx) => {
          const c: Cmd = JSON.parse(json),
            now = Date.now();
          const put = (j: Job) => {
            tx.put(jobs, {
              id: j.id,
              data: JSON.stringify(j),
              wake:
                j.status === "active"
                  ? (j.pending?.lease ?? j.remaining[0]!)
                  : Number.MAX_SAFE_INTEGER,
            });
            return JSON.stringify(summary(j));
          };
          if (c.op === "create" || c.op === "list" || c.op === "claim") {
            const list = [];
            const scan =
              c.op === "claim"
                ? query(Jobs)
                    .where((r) => lt(r.wake, now + 1))
                    .orderBy((r) => r.wake, "asc")
                    .orderBy((r) => r.id, "asc")
                : query(Jobs).orderBy((r) => r.id, "asc");
            for await (const row of tx.rows(jobs, scan)) {
              const j: Job = JSON.parse(row.data);
              if (c.op === "list" && c.workspace && j.workspace !== c.workspace)
                continue;
              if (
                c.op === "create" &&
                c.origin === "agent" &&
                j.workspace === c.workspace &&
                j.spec.objective.trim().toLowerCase() ===
                  c.spec.objective.trim().toLowerCase()
              )
                return error("initiative already exists or was dismissed");
              if (c.op === "claim" && claim(j, now)) {
                put(j);
                return JSON.stringify({
                  id: j.id,
                  workspace: j.workspace,
                  spec: j.spec,
                  pending: j.pending,
                  origin: j.origin,
                });
              }
              list.push(summary(j));
            }
            if (c.op === "claim") return "null";
            if (c.op === "list") return JSON.stringify(list);
            if (list.length >= 100) return error("pilot schedule limit");
            try {
              return put(draft(uuidv7(), c.workspace, c.origin, c.spec, now));
            } catch {
              return error(
                "invalid schedule: check UTC first, zone, runs and required fields",
              );
            }
          }
          const id = c.op === "change" ? c.key.id : c.id;
          const row = await tx.get(jobs, { id });
          if (!row) return error("not found");
          const j: Job = JSON.parse(row.data);
          if ("workspace" in c && c.workspace && j.workspace !== c.workspace)
            return error("not found");
          if (c.op === "report") {
            if (record(j, c.result, now)) put(j);
            return "ok";
          }
          if (c.op === "inspect")
            return JSON.stringify({
              ...j,
              ...activity(j, now),
              ...(c.workspace
                ? {
                    events: j.events
                      .slice(-12)
                      .map(({ spec, ...event }) => event),
                  }
                : {}),
            });
          if (c.op === "check")
            return JSON.stringify(
              j.status === "active" ? (j.pending?.requestId ?? null) : null,
            );
          if (c.op === "finish") {
            finish(j, c.requestId, c.outcome, now);
            return put(j);
          }
          if (c.op === "change") {
            try {
              const spec = c.spec ? { ...j.spec, ...c.spec } : undefined;
              if (
                c.workspace &&
                spec &&
                spec.objective.trim().toLowerCase() !==
                  j.spec.objective.trim().toLowerCase()
              ) {
                for await (const row of tx.rows(
                  jobs,
                  query(Jobs).orderBy((r) => r.id, "asc"),
                )) {
                  const other: Job = JSON.parse(row.data);
                  if (
                    other.workspace === j.workspace &&
                    other.id !== j.id &&
                    other.spec.objective.trim().toLowerCase() ===
                      spec.objective.trim().toLowerCase()
                  )
                    return error("initiative already exists or was dismissed");
                }
              }
              const failure = change(
                j,
                c.key.revision,
                c.action,
                now,
                spec,
                c.workspace ? "agent" : "owner",
              );
              return failure ? error(failure) : put(j);
            } catch {
              return error("invalid schedule");
            }
          }
          return error("unknown command");
        }, ctx),
    };
  });
  host.serve(
    Manage,
    (_, __, ___, self) => {
      const store = self.get(Store, {});
      return {
        create: ({ workspace, spec }, ctx) =>
          store.run(
            command({ op: "create", workspace, spec, origin: "owner" }),
            ctx,
          ),
        list: (_, ctx) => store.run(command({ op: "list" }), ctx),
        inspect: ({ id }, ctx) =>
          store.run(command({ op: "inspect", id }), ctx),
        edit: ({ key, spec }, ctx) =>
          store.run(command({ op: "change", action: "edit", key, spec }), ctx),
        change: ({ key, action }, ctx) =>
          store.run(command({ op: "change", key, action }), ctx),
      };
    },
    { admit: admitOwner },
  );
  host.serve(
    Initiative,
    (_, __, { session }, self) => {
      const store = self.get(Store, {});
      const workspace = String(session) as WorkspaceId;
      return {
        report: (result, ctx) =>
          store.run(
            command({
              op: "report",
              workspace,
              id: result.requestId.split(":")[0]!,
              result,
            }),
            ctx,
          ),
        manageSchedule: async (
          { op = "create", id, revision, ...fields },
          ctx,
        ) => {
          if (!(await ownerOnly(workspace, ctx)))
            throw forbidden("owner-only sessions");
          const supplied = Object.keys(fields).length;
          if (op !== "edit" && op !== "create" && supplied)
            return error("unexpected schedule fields");
          let cmd: Cmd;
          if (op === "list") cmd = { op, workspace };
          else if (op === "create") {
            const {
              objective,
              reason,
              evidence,
              prompt,
              first,
              zone,
              repeat,
              runs,
            } = fields;
            if (
              id ||
              revision ||
              !objective ||
              !reason ||
              !evidence ||
              !prompt ||
              !first ||
              !zone ||
              !repeat ||
              runs === undefined
            )
              return error(
                "create needs all schedule fields; use op:edit for corrections",
              );
            cmd = {
              op,
              workspace,
              origin: "agent",
              spec: {
                objective,
                reason,
                evidence,
                prompt,
                first,
                zone,
                repeat,
                runs,
              },
            };
          } else {
            if (!id) return error("id required: use op:list");
            if (op === "inspect") cmd = { op, workspace, id };
            else {
              if (!revision) return error("revision required: inspect first");
              if (op === "edit" && !supplied)
                return error("edit requires changed fields");
              cmd = {
                op: "change",
                workspace,
                key: { id, revision },
                action: op,
                ...(op === "edit" ? { spec: fields } : {}),
              };
            }
          }
          const result = await store.run(command(cmd), ctx);
          if (!(await ownerOnly(workspace, ctx)))
            throw forbidden("owner-only sessions");
          return result;
        },
        schedule: async (spec, ctx) => {
          if (!(await ownerOnly(workspace, ctx)))
            throw forbidden("owner-only sessions");
          return store.run(
            command({ op: "create", spec, origin: "agent", workspace }),
            ctx,
          );
        },
      };
    },
    {
      admit: (_, p) =>
        constant(
          p.kind === "worker"
            ? allow({ session: p.session })
            : deny("worker only"),
        ),
    },
  );
  contribute(host, automation.id("clock"), (self) => {
    const runtime = self.registry(ServerRuntime);
    self.open(
      async (context) => {
        let busy = false;
        async function tick() {
          if (busy || context.abortSignal?.aborted) return;
          busy = true;
          try {
            const timeout = AbortSignal.timeout(30000);
            const abort = context.abortSignal
              ? AbortSignal.any([timeout, context.abortSignal])
              : timeout;
            await runtime.value.host.root(
              async (ctx) => {
                const store = await ctx.get(Store, {});
                const job = JSON.parse(
                  await store.run(command({ op: "claim" }), ctx),
                ) as Job | null;
                if (!job?.pending) return;
                const { id, workspace, spec, origin } = job,
                  { requestId, due } = job.pending;
                let outcome: Parameters<typeof finish>[2] = "blocked";
                if (await ownerOnly(workspace, ctx)) {
                  try {
                    const control = await ctx.get(SessionControl, {
                      session: sessionOf(workspace),
                    });
                    if (
                      JSON.parse(
                        await store.run(command({ op: "check", id }), ctx),
                      ) !== requestId
                    )
                      return;
                    if (!(await ownerOnly(workspace, ctx))) {
                      await store.run(
                        command({
                          op: "finish",
                          id,
                          requestId,
                          outcome: "blocked",
                        }),
                        ctx,
                      );
                      return;
                    }
                    await control.send(
                      {
                        conversation: ROOT_MAIN,
                        requestId,
                        whenBusy: "followUp",
                        author: {
                          kind: "plugin",
                          plugin: automation.name,
                          name: "Raccoon Automations",
                        },
                        text: `Raccoon run ${requestId}\nScheduled: ${spec.objective}\nWhy: ${spec.reason}\nEvidence: ${spec.evidence}\nInitiated by ${origin}, automatic follow-up. Due ${new Date(due).toISOString()}\n${spec.prompt}`,
                      },
                      ctx,
                    );
                    outcome = "submitted";
                  } catch {
                    outcome = "uncertain";
                  }
                }
                await store.run(
                  command({ op: "finish", id, requestId, outcome }),
                  ctx,
                );
              },
              withAbortSignal(abort, context),
            );
          } catch {
            if (!context.abortSignal?.aborted)
              console.warn("Raccoon automation clock unavailable");
          } finally {
            busy = false;
          }
        }
        const timer = setInterval(() => void tick(), 1000);
        return timer;
      },
      (timer) => clearInterval(timer),
    );
  });
};

import {
  method,
  opt,
  obj,
  str,
  int,
  oneOf,
  Server,
  WorkspaceId,
  SessionId,
  type Static,
} from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { knowledge as automation } from "../plugin.ts";
const fields = {
  objective: str({ min: 1, max: 120 }),
  reason: str({ min: 1, max: 500 }),
  evidence: str({ min: 1, max: 500 }),
  prompt: str({ min: 1, max: 2000 }),
  first: str({ min: 16, max: 40 }),
  zone: str({ min: 1, max: 64 }),
  repeat: oneOf("once", "daily", "weekly"),
  runs: int({ min: 0, max: 30 }),
};
export const spec = obj(fields);
export const scheduleInput = obj({
  op: opt(
    oneOf(
      "create",
      "list",
      "inspect",
      "edit",
      "pause",
      "resume",
      "cancel",
      "ack",
    ),
  ),
  id: opt(str({ min: 1, max: 64 })),
  revision: opt(int({ min: 1 })),
  objective: opt(fields.objective),
  reason: opt(fields.reason),
  evidence: opt(fields.evidence),
  prompt: opt(fields.prompt),
  first: opt(fields.first),
  zone: opt(fields.zone),
  repeat: opt(fields.repeat),
  runs: opt(fields.runs),
});
export type Spec = Static<typeof spec>;
export const key = obj({ id: str(), revision: int() });
export const commands = {
  create: method(obj({ workspace: WorkspaceId, spec }), str()),
  edit: method(obj({ key, spec }), str()),
  change: method(
    obj({ key, action: oneOf("ack", "pause", "resume", "cancel") }),
    str(),
  ),
  inspect: method(obj({ id: str() }), str()),
  list: method(obj({}), str()),
};
export const Manage = automation.remote("manage", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  state: {},
  methods: commands,
});
export const Initiative = automation.remote("initiative", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({ session: SessionId }),
  state: {},
  methods: {
    report: method(
      obj({
        requestId: str({ max: 200 }),
        task: str({ max: 200 }),
        reason: str({ max: 40 }),
        action: oneOf("answered", "failed", "terminated"),
      }),
      str(),
    ),
    schedule: method(spec, str()),
    manageSchedule: method(scheduleInput, str()),
  },
});
export const switches = ["schedule"] as const;
const base = toolSwitches(switches, "Raccoon Automations");
export const Tools = automation.thing("automations", {
  ...base,
  seed: {
    ...base.seed,
    input: { disabled: ["manage"] as ("manage" | "schedule")[] },
  },
});

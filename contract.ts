import {
  Server,
  bool,
  method,
  obj,
  str,
  int,
} from "@earendil-works/pi-roam/v1";
import { knowledge } from "./plugin.ts";
export { knowledge };
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
export const switches = ["wiki"] as const;
const base = toolSwitches(switches, "Raccoon Knowledge");
export const request = obj({
  op: str(),
  id: str(),
  revision: int(),
  body: str(),
});
export const Knowledge = knowledge.thing("tools", {
  ...base,
  methods: { ...base.methods, run: method(request, str()) },
  ticks: {
    ...base.ticks,
    use: { ...base.ticks.use, gives: ["read", "run"] as const },
  },
  seed: {
    ...base.seed,
    input: { disabled: ["manage"] as ("wiki" | "manage")[] },
  },
});

// Independent inherited settings let a session opt out of learning or recall without losing wiki access.
export const memorySwitches = ["recall", "dream"] as const;
const personal = toolSwitches(memorySwitches, "Wiki Memory");
export const Personal = knowledge.thing("personal", {
  ...personal,
  seed: {
    ...personal.seed,
    input: {
      disabled: ["manage"] as ("manage" | "recall" | "dream")[],
    },
  },
});

export const BrowserApp = knowledge.app("app");
// Human inspection has no agent operations, tool arguments or mutating methods.
export const inspection = {
  page: method(
    obj({ after: str({ max: 63 }), text: str({ max: 160 }), trash: bool() }),
    str(),
  ),
  detail: method(
    obj({
      id: str({ min: 1, max: 63 }),
      revision: int({ min: 0 }),
      trash: bool(),
    }),
    str(),
  ),
};
export const Inspector = knowledge.remote("inspector", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  state: {},
  methods: inspection,
});

// Separate from read-only record inspection. Only the owner UI may activate.
export const pulseControl = method(obj({ op: str(), revision: int() }), str());
export const Activity = knowledge.remote("activity", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  state: {},
  methods: { control: pulseControl },
});

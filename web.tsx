import {
  Tools as Jobs,
  switches as jobSwitches,
} from "./automations/contract.ts";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Browser } from "./browser.tsx";
import { BrowserApp } from "./contract.ts";
import {
  appView,
  CheckRow,
  DescriptionIcon,
} from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import {
  Personal,
  memorySwitches,
  knowledge,
  Knowledge,
  switches,
} from "./contract.ts";
const words = knowledge.messages({
  en: {
    app: "Knowledge",
    jobs: "Raccoon Automations",
    schedule: "Manage scheduled follow-ups",
    jobsNote:
      "Enable agent scheduling here. Pause or cancel existing jobs separately in their original session; hiding tools is not cancellation.",
    jobsOff: "No scheduling tools here or below.",
    title: "Raccoon Knowledge",
    personal: "Wiki Memory",
    recall: "Bring personal notes into new turns",
    dream: "Dream from new exchanges into the shared wiki",
    info: "On by default in owner-only sessions. Override here to opt out. Requires Knowledge. Dreaming uses additional model calls with new human text, brief assistant question context and existing notes. Reports and tentative patterns become ordinary wiki records visible to all authorized Knowledge sessions even with recall off. No old chats imported.",
    none: "No Wiki Memory here or below.",
    note: "Enabled by default in owner-only sessions. Override here to opt out. All enabled sessions share one wiki. Explicitly armed record reviews can start automatic model turns. Results enter the conversation and may reach its model.",
    hidden: "No Raccoon Knowledge here or below.",
    wiki: "Read and edit the shared personal wiki",
  },
});
export default defineFacet((_host, self) => {
  appView(self, {
    id: BrowserApp,
    title: words.message("app"),
    icon: DescriptionIcon,
    component: Browser,
  });
  self.contribute(Translations, words.translations);
  switchesPage(self, Jobs, {
    makeRow: CheckRow,
    icon: DescriptionIcon,
    switches: jobSwitches,
    title: words.message("jobs"),
    note: words.message("jobsNote"),
    hiddenLine: words.message("jobsOff"),
    labels: { schedule: { label: words.message("schedule") } },
  });
  switchesPage(self, Personal, {
    makeRow: CheckRow,
    icon: DescriptionIcon,
    switches: memorySwitches,
    title: words.message("personal"),
    note: words.message("info"),
    hiddenLine: words.message("none"),
    labels: {
      recall: { label: words.message("recall") },
      dream: { label: words.message("dream") },
    },
  });
  switchesPage(self, Knowledge, {
    makeRow: CheckRow,
    icon: DescriptionIcon,
    switches,
    title: words.message("title"),
    note: words.message("note"),
    hiddenLine: words.message("hidden"),
    labels: { wiki: { label: words.message("wiki") } },
  });
});

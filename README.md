# Raccoon

**Raccoon is the brain of a personal assistant in Pi Roam.**

It's curious, clever and resourceful.

It builds and refines a personal wiki from the information you give it access to, remembers what matters, and acts proactively.

**It’s hungry for your trash.** Feed it messy notes, half-baked ideas, and context from [other Pi Roam plugins](https://github.com/crpier/pi-roam-plugins).

## Install

**Early access for new installations.** Targets Pi Roam 1.10.0. Already running standalone Raccoon plugins? [Read the migration notes first](#existing-installations).

Raccoon uses Pi’s own sessions, database, permissions, and configured model. You don’t need another account or a separate service.

On your Pi server, run these commands as the Pi owner:

```sh
git clone https://github.com/crpier/pi-roam-raccoon.git
cd pi-roam-raccoon
pi-roam plugin install "$PWD"
```

If you run more than one Pi, select the intended instance first. Keep the checkout in place. Review settings before starting sessions containing sensitive information.

## Try it in your usual Pi chat

| Capability | Try asking | Settings |
| --- | --- | --- |
| Knowledge | “Save my espresso recipe with dose, yield and grind setting.” | Agent tools → Raccoon Knowledge |
| Memory | “What preferences have I shared about coffee?” | Wiki Memory → recall |
| Dreaming | Describe an enduring preference in a new conversation. Learning is best effort. | Wiki Memory → Dreaming |
| Automations | “Every Monday at 09:00 Europe/London, ask me here what I want to try next.” | Agent tools → Raccoon Automations |

Open **Knowledge** in the app switcher to inspect collections, notes, sources, revisions and trash without another model call. No custom chat interface. More detail: [Knowledge and learning](KNOWLEDGE.md) · [Automation semantics](automations/README.md).

Ask [structured questions](KNOWLEDGE.md#querying-a-collection) like “Which subscriptions renew next month, earliest first?” or “How much did I spend by category?” Knowledge filters, sorts and aggregates records before returning results to the model.

You can also ask to [restructure editable collections](KNOWLEDGE.md#collection-migrations): “Preview changing my bucket list’s Jellyfin flag into a list of platforms.” Back up first. Older versions do not understand historical schemas after a migration.

For agreed follow-through, ask Raccoon to [arm a record review](KNOWLEDGE.md#proactive-record-reviews-0100). Review turns can use the configured model even when you are away. A timestamp by itself is not a schedule.

For [accountability](KNOWLEDGE.md#agreed-follow-through-0110), agree on a deadline and check-ins. Raccoon can track each action and its history in ordinary collections, revisit unanswered questions without assuming failure, and stop when you report completion from another owner-only session.

[Heartbeat](KNOWLEDGE.md#autonomous-heartbeat-0120) gives Raccoon time to investigate, maintain knowledge and evaluate how it helps, even without a reminder. Ask it to prepare the heartbeat in an owner-only session and confirm the destination, recurring usage and retention in **Knowledge → Activity**. That is also where you inspect reports and pause or resume.

## What enabling it means

1. Knowledge, recall and Dreaming default on in owner-only sessions, regardless of the Private flag. Heartbeat requires explicit activation. Use local overrides to opt out. Recall and Dreaming require Knowledge but can be switched independently. Disabling recall does not erase notes or block ordinary wiki reads.
2. Dreaming can send new human text, limited question context and existing notes to the selected model, with additional cost. With [Pi Voice](https://github.com/crpier/pi-roam-plugins/tree/main/voice) saving transcripts, this can include recent complete caller captions after the next eligible answer. No call archive or historic chat import. Notes and tentative patterns can be wrong. Check their evidence before relying on them.
3. Scheduling is independent of Knowledge. Jobs activate immediately and may run repeatedly, using the session's model and available tools. There is no separate approval queue or spending limit. Ask to inspect, pause or cancel jobs in their original conversation before switching off management. Never assume a submitted run completed a real-world action.
4. Intended for a trusted, single-owner Pi. Session checks are not isolation from shell access. Sharing old conversations may expose earlier results. Keep credentials out of the wiki. Back up your Pi before changing installations.

## Existing installations

The stable plugin ID remains `raccoon.knowledge` so the wiki, inspector and personal note settings keep their identities. The combined build uses a separate automation store and `raccoon__knowledge__automations__schedule`. It **does not** adopt the former `raccoon.automation` jobs, history or opt-outs. Do not run both schedulers for the same responsibilities. Keep existing installations on their current versions until migration and rollback are reviewed.

## License

[MIT](LICENSE).

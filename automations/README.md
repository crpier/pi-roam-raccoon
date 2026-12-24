# Raccoon Automations

Automatic one-off and recurring follow-ups in an existing Pi session.

Use the original owner-only conversation in Coding. Agent tool settings control schedule management. Disabling a tool does not cancel outstanding jobs.

## Review and control

The `schedule` tool manages jobs in its own owner-only session, regardless of creator. Use `op: "list"`, then `op: "inspect"` with `id` for instructions, pending dates and twelve recent events. Use `op: "edit"` with `id`, current `revision` and only the changed fields. Content corrections retain remaining slots. Timing changes replace remaining slots and require a future start. Agent edits preserve pause state. `pause`, `resume`, `cancel` and `ack` use the same revision check. Creation remains the default. Disabling schedule disables all of these operations. The owner can create, inspect, edit, pause, resume or cancel by asking in that conversation. No approval queue or spending controls. Existing permissions to sources and external actions do not expand. The owner API `Manage` uses `{id,revision}` from the latest summary as the mutation key. Owner API edits replace the remaining calendar and reactivate the job. A repeat agent initiative for the same trimmed, case-insensitive objective in the same session is refused even after dismissal. This is not semantic deduplication.

A spec contains objective, reason, evidence (a short source description, not verified evidence), prompt, `first` (UTC ISO seconds ending in Z), `zone` (IANA), `repeat` (once/daily/weekly), `runs` (0 for ongoing, 1–30 for finite, one for once). Subsequent slots preserve wall time, skipping nonexistent local times and taking the first ambiguous one. Inspect the materialized dates. On creation, recovery or resume, missed slots coalesce to the latest, including an overdue one-off. Pilot limit 100 jobs including closed ones; 20 edits per job.

The native server clock claims one due slot per tick in Pi tables. A lease survives restart; retries reuse the same request ID against the original root conversation, not whichever tab is now main. Pi receives a plugin-authored follow-up (not a person) showing objective, rationale, evidence, origin, due time, request ID and prompt. The history includes created and edited specs, owner decisions, skipped slot count, dispatch IDs and outcomes. `submitted` means Pi accepted the message, not that research succeeded. `exhausted` means no scheduled slots left. Access failure pauses; ambiguous send failure cancels further slots for review. Cancellation does not retract a message already in flight. Permission checks are not atomic with submission. Do not share sessions containing private history.

## Receipts

Pi's worker `onRunEnd` inspects committed entries within that run only, looking for this plugin's authored input and its leading occurrence ID. A person quoting the same text is not a match. The server verifies the sending worker's workspace and the claim, and persists the first terminal receipt per occurrence with the native task ID and reason code, never answer content or provider error details. Multiple inputs can share a run. A subsequent manual continuation does not erase the first failure. A reply is not proof of correct research or successful side effects.

The native observer isn't durable across process death. A claimed or submitted occurrence without a receipt after 15 minutes shows as unconfirmed, not failed. Late receipts update it. Alert records persist across later runs until acknowledged; acknowledgement does not retry, cancel or resume anything. Check schedule status in its session; there is no dashboard or push notification. The job and its history share one row; revisit retention for long-running schedules.

## Before real use

The interactive model and tools apply. The 30-second dispatch deadline bounds the scheduler tick, not agent work. Test archived and busy sessions, simultaneous permission changes, recovery and model failures before deployment. No external actions or live research enabled during development.

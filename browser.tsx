import { useEffect, useState, type ReactNode } from "react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
  useMe,
  useHeld,
  useAction,
  useLinks,
  NotAvailable,
  type Held,
} from "@earendil-works/pi-roam/v1/web";
import { Inspector } from "./contract.ts";
import type { Summary, Page, Detail } from "./inspect.ts";
import type { Shape } from "./discovery.ts";
import styles from "./browser.module.css";
const tabs = ["Collections", "Records", "Memory", "Trash"] as const;
type Tab = (typeof tabs)[number];
type Pin = { id: string; revision?: number };
type Open = (p: Pin) => void;
const date = (v: string | number) =>
  new Date(v).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
const count = (n: number, singular: string, plural = singular + "s") =>
  `${n} ${n === 1 ? singular : plural}`;
const label = (s: string) => s.replaceAll("_", " ");
const basis = (s: string) =>
  s === "inference"
    ? "Tentative inference"
    : s === "observations"
      ? "Observations"
      : s.slice(0, 1).toUpperCase() + s.slice(1);
const coding = { kind: "app", app: CodingApp } as const;
function Source({ id, children }: { id: string; children: ReactNode }) {
  const links = useLinks();
  return /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ? (
    <a
      href={links.href(
        { kind: "workspace", workspace: id as WorkspaceId },
        coding,
      )}
      title={id}
    >
      {children} ↗
    </a>
  ) : (
    <>{id}</>
  );
}
function Value({
  value,
  shape,
  open,
}: {
  value: unknown;
  shape?: Shape;
  open: Open;
}) {
  if (shape === "ref" && value && typeof value === "object") {
    const pin = value as Pin;
    return (
      <button className={styles.link} onClick={() => open(pin)}>
        {pin.id}
        {pin.revision ? ` · v${pin.revision}` : ""} ↗
      </button>
    );
  }
  if (Array.isArray(value))
    return value.length ? (
      <ol>
        {value.map((v, i) => (
          <li key={i}>
            <Value
              value={v}
              shape={Array.isArray(shape) ? shape[0] : undefined}
              open={open}
            />
          </li>
        ))}
      </ol>
    ) : (
      <>Empty list</>
    );
  if (value && typeof value === "object")
    return (
      <dl>
        {Object.entries(value).map(([k, v]) => (
          <div key={k}>
            <dt>{label(k)}</dt>
            <dd>
              <Value
                value={v}
                shape={
                  shape && typeof shape === "object" && !Array.isArray(shape)
                    ? shape[k]
                    : undefined
                }
                open={open}
              />
            </dd>
          </div>
        ))}
      </dl>
    );
  return (
    <span className={styles.value}>
      {typeof value === "boolean"
        ? value
          ? "Yes"
          : "No"
        : value === ""
          ? "“”"
          : String(value)}
    </span>
  );
}
function Memory({
  values,
  open,
}: {
  values: Record<string, unknown>;
  open: Open;
}) {
  const { basis: kind, suppressed, statement, samples, ...rest } = values;
  return (
    <>
      <p className={styles.tag}>
        {basis(String(kind ?? "Note"))}
        {suppressed ? " · Suppressed" : ""}
      </p>
      {typeof statement === "string" && statement && (
        <blockquote>{statement}</blockquote>
      )}
      {Array.isArray(samples) && samples.length > 0 && (
        <>
          <h3>Evidence · {samples.length}</h3>
          {samples.map((s, i) => (
            <section className={styles.sample} key={i}>
              <strong>
                {s.contrary ? "Counterexample · " : ""}
                {String(s.event)}
              </strong>
              <p>{String(s.report)}</p>
              <small>
                <Source id={String(s.workspace)}>Source thread</Source> ·
                Conversation {String(s.conversation)} · Entry {String(s.entry)}
              </small>
              {typeof s.question === "string" && <p>{String(s.question)}</p>}
            </section>
          ))}
        </>
      )}
      {Object.keys(rest).length > 0 && (
        <details>
          <summary>Note details</summary>
          <Value value={rest} open={open} />
        </details>
      )}
    </>
  );
}
function Related({
  title,
  items,
  open,
}: {
  title: string;
  items: Summary[];
  open: Open;
}) {
  const [limit, more] = useState(30);
  return (
    <>
      <h3>
        {title} · {items.length}
      </h3>
      {items.slice(0, limit).map((row) => (
        <button
          key={row.id}
          className={styles.related}
          onClick={() => open(row)}
        >
          {row.title} <small>{row.id}</small>
        </button>
      ))}
      {items.length > limit && (
        <button onClick={() => more(limit + 30)}>Show more</button>
      )}
    </>
  );
}
// Tokenize only JSON.stringify output. Keep punctuation and whitespace verbatim
// and render every token as text, including markup inside untrusted strings.
function StoredJson({ body }: { body: Detail["body"] }) {
  const json = JSON.stringify(body, null, 2);
  const nodes: ReactNode[] = [];
  let end = 0;
  for (const match of json.matchAll(
    /"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null/g,
  )) {
    const token = match[0];
    nodes.push(json.slice(end, match.index));
    end = match.index + token.length;
    const kind = token.startsWith('"')
      ? json[end] === ":"
        ? "key"
        : "string"
      : /^-?\d/.test(token)
        ? "number"
        : "literal";
    nodes.push(
      <span key={match.index} data-json={kind}>
        {token}
      </span>,
    );
  }
  return (
    <pre>
      <code>
        {nodes}
        {json.slice(end)}
      </code>
    </pre>
  );
}
function Entry({
  doc,
  rows,
  open,
  revision,
}: {
  doc: Detail;
  rows: Summary[];
  open: Open;
  revision: (n: number) => void;
}) {
  const { body, id, latest, revision: n } = doc;
  const members = rows.filter((r) => r.collection === id),
    incoming = rows.filter((r) => r.links.includes(id));
  return (
    <article data-entry={id}>
      <div className={styles.bar}>
        <small>
          {body.kind === "collection" ? (
            "Collection"
          ) : (
            <button
              className={styles.link}
              onClick={() => open({ id: body.collection })}
            >
              {rows.find((r) => r.id === body.collection)?.title ??
                body.collection}
            </button>
          )}
        </small>
        <div>
          <button
            aria-label="Older revision"
            disabled={n <= 1}
            onClick={() => revision(n - 1)}
          >
            ←
          </button>{" "}
          <small>
            Revision {n} of {latest}
          </small>{" "}
          <button
            aria-label="Newer revision"
            disabled={n >= latest}
            onClick={() => revision(n + 1)}
          >
            →
          </button>
        </div>
      </div>
      <h2>{body.title}</h2>
      <small>
        {id} · {date(doc.at)} · <Source id={doc.source}>Source session</Source>
      </small>
      {doc.removed && (
        <p className={styles.tag}>
          In trash since {date(doc.removed)} · {doc.root}
        </p>
      )}
      {n !== latest && (
        <p className={styles.tag}>
          Historical version ·{" "}
          <button className={styles.link} onClick={() => revision(latest)}>
            View latest
          </button>
        </p>
      )}
      {body.semantics && (
        <section>
          <h3>Semantic attributes</h3>
          {doc.review ? (
            <p>
              Review: {doc.review.state} · {doc.review.submissions} submitted
              {doc.review.next ? " · next check " + doc.review.next : ""}
              {doc.review.issue ? " · " + doc.review.issue : ""}
            </p>
          ) : (
            <p>
              {n === latest && !doc.removed
                ? "Not armed"
                : "Historical metadata"}
            </p>
          )}
          <Value value={body.semantics} open={open} />
        </section>
      )}
      {body.kind === "collection" ? (
        <>
          <p>
            {basis(body.mutation ?? "editable")}
            {body.allowFiling ? " · Filing enabled" : ""}
          </p>
          <details open={!members.length}>
            <summary>Field schema · {Object.keys(body.fields).length}</summary>
            <Value value={body.fields} open={open} />
            {body.fieldDescriptions &&
              Object.keys(body.fieldDescriptions).length > 0 && (
                <>
                  <h4>Field descriptions</h4>
                  <Value value={body.fieldDescriptions} open={open} />
                </>
              )}
          </details>
          <Related
            title={doc.removed ? "Trashed members" : "Current members"}
            items={members}
            open={open}
          />
        </>
      ) : (
        <>
          {body.occurredAt !== undefined && (
            <p>Occurred {date(body.occurredAt)}</p>
          )}
          {body.reason && <p>Correction: {body.reason}</p>}
          {body.collection === "personal-notes" ? (
            <Memory
              values={body.values as Record<string, unknown>}
              open={open}
            />
          ) : (
            <Value value={body.values} shape={doc.fields} open={open} />
          )}
        </>
      )}
      {incoming.length > 0 && (
        <Related
          title={doc.removed ? "Links in trash" : "Current backlinks"}
          items={incoming}
          open={open}
        />
      )}
      <details>
        <summary>Stored JSON</summary>
        <StoredJson body={body} />
      </details>
    </article>
  );
}
export function Browser() {
  const me = useMe();
  if (!me) return null;
  if (me.kind !== "person" || !me.owner) return <NotAvailable />;
  return <Owner key={me.person} />;
}
function Owner() {
  const [activity, toggle] = useState(false);
  const state = useHeld(Inspector, {}, [] as const);
  if (state.kind === "loading") return null;
  if (state.kind !== "ready") return <NotAvailable />;
  return activity ? (
    <ActivityView back={() => toggle(false)} />
  ) : (
    <Library held={state.held} activity={() => toggle(true)} />
  );
}
function Library({
  held,
  activity,
}: {
  activity: () => void;
  held: Held<typeof Inspector, readonly []>;
}) {
  const api = held.plain;
  const { overlap } = useAction(held);
  const [tab, setTab] = useState<Tab>("Collections"),
    [input, setInput] = useState(""),
    [query, setQuery] = useState(""),
    [rows, setRows] = useState<Summary[]>([]),
    [loading, load] = useState(true),
    [failed, fail] = useState(false),
    [stack, push] = useState<Pin[]>([]),
    [doc, show] = useState<Detail | null>(),
    [version, refresh] = useState(0),
    [limit, more] = useState(60);
  const trash = tab === "Trash",
    pin = stack.at(-1);
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(input.trim());
      more(60);
    }, 240);
    return () => clearTimeout(timer);
  }, [input]);
  useEffect(() => {
    let live = true;
    load(true);
    fail(false);
    setRows([]);
    async function collect() {
      const items: Summary[] = [];
      let after = "";
      do {
        const result = await overlap((ctx) =>
          api.page({ text: query, after, trash }, ctx),
        );
        if (!live) return;
        if (result.kind !== "done") throw Error();
        const page: Page = JSON.parse(result.value);
        items.push(...page.items);
        if (!page.next) break;
        if (page.next <= after) throw Error();
        after = page.next;
      } while (live);
      if (live) {
        setRows(items);
        load(false);
      }
    }
    void collect().catch(() => {
      if (live) {
        load(false);
        fail(true);
      }
    });
    return () => {
      live = false;
    };
  }, [api, overlap, trash, query, version]);
  useEffect(() => {
    let live = true;
    show(undefined);
    if (pin)
      void overlap((ctx) =>
        api.detail({ id: pin.id, revision: pin.revision ?? 0, trash }, ctx),
      ).then((r) => {
        if (live) show(r.kind === "done" ? JSON.parse(r.value) : null);
      });
    return () => {
      live = false;
    };
  }, [api, overlap, pin, trash, version]);
  const counts = new Map<string, number>();
  for (const row of rows)
    if (row.collection)
      counts.set(row.collection, (counts.get(row.collection) ?? 0) + 1);
  const list = rows
    .filter(
      (r) =>
        r.match &&
        (trash ||
          (query && tab !== "Memory") ||
          (tab === "Collections"
            ? !r.collection
            : tab === "Memory"
              ? r.collection === "personal-notes"
              : !!r.collection)),
    )
    .sort((a, b) =>
      tab === "Collections" && !query
        ? a.title.localeCompare(b.title)
        : b.at.localeCompare(a.at),
    );
  const open: Open = (p) =>
    push((s) => [...s.slice(-39), { id: p.id, revision: p.revision }]);
  function select(next: Tab) {
    if ((next === "Trash") !== trash) {
      setRows([]);
      load(true);
    }
    setTab(next);
    setInput("");
    setQuery("");
    push([]);
    more(60);
  }
  return (
    <div className={styles.shell} data-knowledge="" data-selected={!!pin}>
      <div className={styles.top}>
        <h1>Knowledge</h1>
        <small>Read only</small>
        <button data-activity="" onClick={activity}>
          Activity
        </button>
        <button onClick={() => refresh(version + 1)}>Refresh</button>
      </div>
      <div className={styles.split}>
        <aside>
          <nav>
            {tabs.map((k) => (
              <button
                key={k}
                aria-pressed={tab === k}
                onClick={() => select(k)}
              >
                {k}
              </button>
            ))}
          </nav>
          <input
            type="search"
            value={input}
            aria-label="Search knowledge"
            maxLength={160}
            placeholder={
              trash
                ? "Search trash"
                : tab === "Memory"
                  ? "Search memories"
                  : "Search all knowledge"
            }
            onChange={(e) => {
              setInput(e.target.value);
              push([]);
            }}
          />
          <div className={styles.scroll} key={tab + query}>
            <p role="status">
              {failed
                ? "Could not load. Try Refresh."
                : loading
                  ? "Loading…"
                  : query
                    ? count(list.length, "match", "matches")
                    : !list.length
                      ? "Nothing here yet"
                      : count(
                          list.length,
                          trash
                            ? "removed entry"
                            : tab === "Memory"
                              ? "note"
                              : tab === "Collections"
                                ? "collection"
                                : "record",
                          trash ? "removed entries" : undefined,
                        )}
            </p>
            {list.slice(0, limit).map((r) => (
              <button
                data-row={r.id}
                key={r.id}
                className={styles.row}
                aria-pressed={pin?.id === r.id}
                onClick={() => push([{ id: r.id }])}
              >
                <strong>{r.title}</strong>
                <small>
                  {!r.collection
                    ? count(counts.get(r.id) ?? 0, "record")
                    : r.basis
                      ? basis(r.basis)
                      : r.collection}
                  {r.suppressed ? " · Suppressed" : ""} · v{r.revision}
                </small>
              </button>
            ))}
            {limit < list.length && (
              <button onClick={() => more(limit + 60)}>Show more</button>
            )}
          </div>
        </aside>
        <main key={pin?.id + ":" + pin?.revision}>
          {pin ? (
            <>
              <button
                className={styles.back}
                onClick={() => push((s) => s.slice(0, -1))}
              >
                ← Back
              </button>
              {doc === undefined ? (
                "Loading…"
              ) : doc === null ? (
                "Not available in this view. Refresh or check Trash."
              ) : (
                <Entry
                  doc={doc}
                  rows={rows}
                  open={open}
                  revision={(n) =>
                    push((s) => [
                      ...s.slice(0, -1),
                      { id: pin.id, revision: n },
                    ])
                  }
                />
              )}
            </>
          ) : (
            <div className={styles.empty}>
              <h2>
                {trash
                  ? "Trash"
                  : tab === "Memory"
                    ? "Wiki memory"
                    : "Personal wiki"}
              </h2>
              <p>
                {trash
                  ? "Inspect removed entries without restoring them."
                  : tab === "Memory"
                    ? "Choose a note to inspect its evidence and revision history."
                    : "Select a collection or search for a record."}
              </p>
              {!trash && !loading && !failed && (
                <>
                  <div className={styles.stats}>
                    {tabs.slice(0, 3).map((t, i) => (
                      <button key={t} onClick={() => select(t)}>
                        <strong>
                          {i === 2
                            ? (counts.get("personal-notes") ?? 0)
                            : rows.filter(
                                (r) => Boolean(r.collection) === (i === 1),
                              ).length}
                        </strong>
                        {t}
                      </button>
                    ))}
                  </div>
                  {!query &&
                    tab === "Collections" &&
                    rows.some((r) => r.collection) && (
                      <div className={styles.latest}>
                        <h3>Recently updated</h3>
                        {rows
                          .filter((r) => r.collection)
                          .sort((a, b) => b.at.localeCompare(a.at))
                          .slice(0, 5)
                          .map((r) => (
                            <button
                              className={styles.related}
                              key={r.id}
                              onClick={() => open({ id: r.id })}
                            >
                              <span>{r.title}</span>
                              <small>{date(r.at)}</small>
                            </button>
                          ))}
                      </div>
                    )}
                </>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

import { Activity } from "./contract.ts";
import type { Pulse } from "./heartbeat.ts";

function ActivityView({ back }: { back: () => void }) {
  const state = useHeld(Activity, {}, [] as const);
  if (state.kind === "ready") return <Feed held={state.held} back={back} />;
  return (
    <div>
      <button onClick={back}>← Knowledge</button>
      {state.kind === "loading" ? "Loading…" : "Owner only"}
    </div>
  );
}

function Feed({
  held,
  back,
}: {
  held: Held<typeof Activity, readonly []>;
  back: () => void;
}) {
  const api = held.plain;
  const { overlap } = useAction(held);
  const [p, set] = useState<Omit<Pulse, "pending">>();
  const [error, warn] = useState("");
  const [busy, lock] = useState(false);
  const [version, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    void overlap((ctx) => api.control({ op: "view", revision: 0 }, ctx)).then(
      (r) => {
        if (!live) return;
        if (r.kind === "done") {
          set(JSON.parse(r.value));
          warn("");
        } else warn("Could not load activity. Refresh to retry.");
      },
    );
    return () => {
      live = false;
    };
  }, [version, api, overlap]);
  async function act(op: string) {
    if (!p || busy) return;
    lock(true);
    try {
      const r = await overlap((ctx) =>
        api.control({ op, revision: p.revision }, ctx),
      );
      if (r.kind !== "done") throw Error();
      const data = JSON.parse(r.value);
      if (data.error) warn(data.error);
      else {
        set(data);
        warn("");
      }
    } catch {
      warn("Could not confirm the change. Refresh before retrying.");
    } finally {
      lock(false);
    }
  }
  return (
    <div className={styles.shell} data-knowledge="">
      <div className={styles.top}>
        <h1>Activity</h1>
        <button onClick={back}>← Knowledge</button>
      </div>
      <div className={styles.feed}>
        <section>
          <div className={styles.bar}>
            <h2>Heartbeat</h2>
            <button disabled={busy} onClick={() => refresh(version + 1)}>
              Refresh
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
          {p ? (
            <>
              <p>
                <strong>{p.active ? "On" : p.target ? "Paused" : "Off"}</strong>
                {p.due
                  ? " · Next review " + date(p.due) + " (device time)"
                  : ""}
              </p>
              {p.problem && <p>{p.problem}</p>}
              {p.target && (
                <p>
                  Destination:{" "}
                  <Source id={p.target.workspace}>{p.target.workspace}</Source>{" "}
                  · {p.target.zone}
                </p>
              )}
              {p.proposal && (
                <p>
                  Proposed session:{" "}
                  <Source id={p.proposal.workspace}>
                    {p.proposal.workspace}
                  </Source>{" "}
                  · {p.proposal.zone}
                </p>
              )}
              {!p.target && !p.proposal && (
                <p>
                  In an owner-only session, ask Raccoon to prepare its heartbeat
                  with your time zone. Return here to review and start it.
                </p>
              )}
              <p>
                Every two hours, 08:00–20:00 in the selected zone. Up to seven
                scheduled model turns daily, even when quiet. Usage may incur
                charges.
              </p>
              <p>
                Raccoon can investigate, maintain knowledge, assess its own help
                and contact you in that session. Use a dedicated session with
                only the tools and sources you want it to use.
              </p>
              <small>
                Latest 49 runs retained here, including short agent reports.
                Session history is separate. Pausing cannot recall queued turns
                or stop other reminders.
              </small>
              <div className={styles.bar}>
                {p.active ? (
                  <button
                    disabled={busy}
                    data-beat="pause"
                    onClick={() => act("pause")}
                  >
                    Pause heartbeat
                  </button>
                ) : p.proposal ? (
                  <>
                    <button
                      disabled={busy}
                      data-beat="activate"
                      onClick={() => act("activate")}
                    >
                      Start in proposed session
                    </button>
                    <button
                      disabled={busy}
                      data-beat="dismiss"
                      onClick={() => act("dismiss")}
                    >
                      Dismiss
                    </button>
                  </>
                ) : (
                  p.target && (
                    <button
                      disabled={busy}
                      data-beat="resume"
                      onClick={() => act("resume")}
                    >
                      Resume heartbeat
                    </button>
                  )
                )}
              </div>
              <h3>Recent runs</h3>
              {!p.entries.length && <p>No runs yet.</p>}
              {p.entries.map((e) => (
                <article key={e.at}>
                  <small>
                    {date(e.at)} ·{" "}
                    {e.state === "reported"
                      ? e.intent === "contact"
                        ? "Contact intended"
                        : "Quiet report"
                      : {
                          sending: "Sending",
                          submitted: "Submitted · no report yet",
                          unreported: "No report",
                          cancelled: "Tracking stopped",
                          blocked: "Access blocked",
                          uncertain: "Delivery uncertain",
                        }[e.state]}
                  </small>
                  {e.summary && <p>{e.summary}</p>}
                  {e.next && <p>Next: {e.next}</p>}
                </article>
              ))}
            </>
          ) : (
            !error && "Loading…"
          )}
        </section>
      </div>
    </div>
  );
}

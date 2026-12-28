import {
  references,
  type Document,
  type Shape,
  type Head,
} from "./discovery.ts";
export type Summary = Head & {
  title: string;
  collection?: string;
  at: string;
  basis?: string;
  suppressed?: boolean;
  links: string[];
  match: boolean;
};
export type Page = { items: Summary[]; next: string | null };
export type Detail = Head & {
  latest: number;
  review?: {state:string; next:string|null; issue?:string; zone:string; submissions:number};
  at: string;
  source: string;
  removed?: string;
  root?: string;
  fields: Shape;
  body: Document & {
    mutation?: string;
    allowFiling?: boolean;
    reason?: string;
  };
};
export const slug = /^[a-z][a-z0-9-]{0,62}$/;
const fold = (s: string) => s.normalize("NFC").toLowerCase();
function* terms(value: unknown): Generator<string> {
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      yield k;
      yield* terms(v);
    }
  } else yield String(value);
}
export function summarize(
  head: Head,
  at: string,
  doc: Document,
  fields: Shape,
  text: string,
): Summary {
  const words = fold(text).trim().split(/\s+/).filter(Boolean);
  const source = words.length ? fold([head.id, ...terms(doc)].join("\n")) : "";
  const base = {
    id: head.id,
    revision: head.revision,
    title: doc.title.slice(0, 160),
    at,
    match: words.every((w) => source.includes(w)),
  };
  if (doc.kind === "collection") return { ...base, links: [] };
  const memory =
    doc.collection === "personal-notes"
      ? (doc.values as Record<string, unknown>)
      : {};
  return {
    ...base,
    collection: doc.collection,
    links: [...new Set(references(fields, doc.values))],
    basis:
      typeof memory.basis === "string" ? memory.basis.slice(0, 64) : undefined,
    suppressed: memory.suppressed === true,
  };
}

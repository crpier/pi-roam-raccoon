import type { Shape } from "./discovery.ts";
import { accepts, isEnum, isScalar, type Scalar } from "./fields.ts";

export function check(value: unknown, message: string): asserts value {
  if (!value) throw new RangeError(message);
}
export type Row = {
  meta: Record<string, string | number | undefined>;
  values: Record<string, unknown>;
};
const system: Record<string, Scalar> = {
  $id: "text",
  $title: "text",
  $createdAt: "datetime",
  $updatedAt: "datetime",
  $attentionAt: "datetime",
  $revision: "number",
  $occurredAt: "number",
};
export type Field = { name: string; shape: Shape; get: (row: Row) => unknown };
export type Column = Field & { shape: Scalar };
export function fieldsOf(schema: Shape) {
  function field(name: string): Field {
    if (Object.hasOwn(system, name))
      return { name, shape: system[name]!, get: (r) => r.meta[name] };
    const path = name.split(".");
    let shape = schema;
    for (const key of path) {
      check(
        typeof shape === "object" &&
          !Array.isArray(shape) &&
          !isEnum(shape) &&
          Object.hasOwn(shape, key),
        `unknown field ${name.slice(0, 256)}`,
      );
      shape = shape[key]!;
    }
    return {
      name,
      shape,
      get(row) {
        let v: unknown = row.values;
        for (const k of path) {
          if (!v || !Object.hasOwn(v, k)) return;
          v = (v as Record<string, unknown>)[k];
        }
        return v;
      },
    };
  }
  function column(name: string): Column {
    const f = field(name);
    check(isScalar(f.shape), `expected scalar field ${name}`);
    return { ...f, shape: f.shape };
  }
  return { field, column };
}

export type Value = string | number | boolean;
// Canonical keys are also used for grouping, so offset-equivalent instants
// and live/pinned links to the same target don't split into different groups.
export function key(type: Scalar, v: unknown): Value | undefined {
  if (v === undefined) return;
  if (type === "datetime") return Date.parse(v as string);
  if (type === "ref" && typeof v === "object") return (v as { id: string }).id;
  if (isEnum(type)) return type.$enum.indexOf(v as string);
  return v as Value;
}
export function display(type: Scalar, v: Value | undefined) {
  if (v === undefined) return null;
  if (type === "datetime") return new Date(v as number).toISOString();
  if (isEnum(type)) return type.$enum[v as number];
  return v;
}
export function compare(
  a: Value | undefined,
  b: Value | undefined,
  desc = false,
) {
  if (a === b) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  return (a < b ? -1 : 1) * (desc ? -1 : 1);
}

type Test = (row: Row) => boolean | undefined;
const fold = (s: string) => s.normalize("NFC").toLowerCase();
// Unknown stays unknown under NOT. Use explicit missing/set to include or
// exclude absent fields; zero, false and empty lists are all present values.
export function predicate(
  tree: unknown,
  resolve: (name: string) => Field,
): Test {
  let budget = 64;
  function compile(node: unknown, depth: number): Test {
    check(depth <= 8 && --budget >= 0, "filter too complex");
    const n = (Array.isArray(node) ? { and: node } : node) as Record<
      string,
      unknown
    >;
    check(n && typeof n === "object", "expected a filter object");
    const keys = Object.keys(n);
    if (keys.length === 1) {
      if (keys[0] === "not") {
        const test = compile(n.not, depth + 1);
        return (row) => {
          const result = test(row);
          return result === undefined ? undefined : !result;
        };
      }
      if (keys[0] === "and" || keys[0] === "or") {
        const any = keys[0] === "or",
          list = n[keys[0]];
        check(Array.isArray(list) && list.length > 0, "empty logical filter");
        const tests = list.map((child) => compile(child, depth + 1));
        return (row) => {
          let result: boolean | undefined = !any;
          for (const test of tests) {
            const v = test(row);
            if (v === any) return any;
            if (v === undefined) result = undefined;
          }
          return result;
        };
      }
    }
    const { field, op, value } = n;
    check(
      typeof field === "string" &&
        typeof op === "string" &&
        keys.every((k) => ["field", "op", "value"].includes(k)),
      "expected {field, op, value?}",
    );
    const { shape, get } = resolve(field);
    if (op === "set" || op === "missing") {
      check(!Object.hasOwn(n, "value"), `${op} takes no value`);
      return (row) => (get(row) === undefined) === (op === "missing");
    }
    const invalid = `invalid ${op.slice(0, 40)} operand for ${field}`;
    function literal(type: Scalar, v: unknown) {
      check(accepts(type, v), invalid);
      return key(type, v)!;
    }
    if (op === "contains" && Array.isArray(shape)) {
      const type = shape[0];
      check(isScalar(type), invalid);
      const expected = literal(type, value);
      return (row) =>
        (get(row) as unknown[] | undefined)?.some(
          (item) => key(type, item) === expected,
        );
    }
    check(isScalar(shape), `expected scalar field ${field}`);
    let match: (v: Value) => boolean;
    if (op === "contains" || op === "startsWith") {
      check(shape === "text" && typeof value === "string", invalid);
      const text = fold(value);
      match = (v) =>
        op === "contains"
          ? fold(v as string).includes(text)
          : fold(v as string).startsWith(text);
    } else if (op === "in" || op === "notIn") {
      check(
        Array.isArray(value) && value.length > 0 && value.length <= 100,
        invalid,
      );
      const set = new Set(value.map((v) => literal(shape, v)));
      match = (v) => set.has(v) === (op === "in");
    } else if (op === "between") {
      check(Array.isArray(value) && value.length === 2, invalid);
      const lo = literal(shape, value[0]),
        hi = literal(shape, value[1]);
      check(lo <= hi, "reversed range");
      match = (v) => lo <= v && v <= hi;
    } else {
      const x = literal(shape, value);
      switch (op) {
        case "eq":
          match = (v) => v === x;
          break;
        case "ne":
          match = (v) => v !== x;
          break;
        case "lt":
          match = (v) => v < x;
          break;
        case "lte":
          match = (v) => v <= x;
          break;
        case "gt":
          match = (v) => v > x;
          break;
        case "gte":
          match = (v) => v >= x;
          break;
        default:
          throw new RangeError("unknown filter operator");
      }
    }
    return (row) => {
      const v = key(shape, get(row));
      return v === undefined ? undefined : match(v);
    };
  }
  return tree === undefined ? () => true : compile(tree, 0);
}

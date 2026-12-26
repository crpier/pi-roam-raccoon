// A $ key cannot alias an existing nested field (lowercase snake_case).
export type Enum = { $enum: string[] };
export type Scalar =
  "text" | "boolean" | "number" | "date" | "datetime" | "ref" | Enum;
export function isEnum(value: unknown): value is Enum {
  return (
    !!value &&
    typeof value === "object" &&
    Object.hasOwn(value, "$enum") &&
    Array.isArray((value as Enum).$enum)
  );
}
export function isScalar(value: unknown): value is Scalar {
  return (
    isEnum(value) ||
    (typeof value === "string" &&
      ["number", "text", "boolean", "ref", "date", "datetime"].includes(value))
  );
}

// A date is a civil day, never a midnight instant in the host's time zone.
function day(s: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    !s.startsWith("0000") &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
function timestamp(s: string) {
  if (!(
    day(s.slice(0, 10)) &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      s,
    )
  ))
    return false;
  // Group and aggregate results use UTC; those dates must round-trip too.
  const year = new Date(s).getUTCFullYear();
  return year >= 1 && year <= 9999;
}
// References are resolved on write. Queries compare their target IDs, pinned or live.
export function accepts(type: Scalar, value: unknown): boolean {
  if (type === "number") return Number.isFinite(value);
  if (type === "boolean") return typeof value === "boolean";
  if (typeof value !== "string") return false;
  if (isEnum(type)) return type.$enum.includes(value);
  if (type === "date") return day(value);
  if (type === "datetime") return timestamp(value);
  if (type === "ref") return /^[a-z][a-z0-9-]{0,62}$/.test(value);
  return type === "text";
}

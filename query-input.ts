import {
  arr,
  int,
  obj,
  oneOf,
  opt,
  str,
  unknown,
  type Static,
} from "@earendil-works/pi-roam/v1";

const field = str({ min: 1, max: 8000 });
export const queryInput = obj({
  collection: str({ pattern: "^[a-z][a-z0-9-]{0,62}$" }),
  // Logical trees are validated against the actual collection on the server.
  where: opt(unknown()),
  select: opt(arr(field, { min: 1, max: 12 })),
  orderBy: opt(
    arr(obj({ field, direction: oneOf("asc", "desc") }), { min: 1, max: 6 }),
  ),
  aggregate: opt(
    arr(
      obj({
        op: oneOf("count", "sum", "average", "min", "max"),
        field: opt(field),
        as: str({ pattern: "^[a-z][a-z0-9_]{0,62}$" }),
      }),
      { min: 1, max: 12 },
    ),
  ),
  groupBy: opt(arr(field, { min: 1, max: 4 })),
  limit: opt(int({ min: 1, max: 20 })),
  after: opt(str({ max: 100 })),
});
export type QueryInput = Static<typeof queryInput>;

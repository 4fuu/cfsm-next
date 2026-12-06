import assert from "node:assert/strict"
import { test } from "vitest"
import type { Node } from "./api.ts"
import { isSortKey, sortNodes } from "./filter.ts"

test("filter sort orders and ping ranks", () => {
  const make = (id: string, sort: number): Node => ({ id, sort, name: `n${id}` } as Node)

  assert.equal(isSortKey("ping"), true)
  assert.equal(isSortKey("unknown"), false)

  const nodes = [make("s1", 1), make("s2", 2), make("s3", 3), make("s4", 4), make("s5", 5)]
  const ranks = new Map<string, number | null>([
    ["s1", 240],
    ["s2", Infinity],
    ["s3", 12],
    ["s4", 85],
  ])
  assert.deepEqual(
    sortNodes(nodes, "ping", ranks).map((n) => n.id),
    ["s3", "s4", "s1", "s2", "s5"],
  )
})

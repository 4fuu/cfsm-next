import { h } from "preact"
import render from "preact-render-to-string"
import { describe, expect, it } from "vitest"

import { Globe } from "@/components/Globe"
import { Pond } from "@/components/Pond"
import { Realm } from "@/components/Realm"
import { SceneStage } from "@/components/SceneStage"

const markers = [{ code: "US", lat: 39, lon: -97, count: 2, online: 2 }]

describe("scene server rendering", () => {
  it("renders nothing before the browser mount", () => {
    expect(render(h(Globe, { markers, selected: null, onPick: () => {} }))).toBe("")
    expect(render(h(Pond, { feed: true, fish: "auto" }))).toBe("")
    expect(render(h(Realm, { hidden: false }))).toBe("")
    expect(render(h(SceneStage, { hostRef: { current: null }, scene: "pond", feed: true, fish: "auto" }))).toBe("")
  })
})

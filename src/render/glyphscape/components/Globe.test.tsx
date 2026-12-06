// @vitest-environment jsdom
import { h, render } from "preact"
import { act } from "preact/test-utils"
import { afterEach, describe, expect, it, vi } from "vitest"

import { Globe } from "@/components/Globe"

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("globe canvas", () => {
  it("projects markers and draws their counts after the first paint", async () => {
    const arcs: [number, number, number][] = []
    const texts: string[] = []
    const gradient = { addColorStop: vi.fn() }
    const context = {
      clearRect: vi.fn(),
      createRadialGradient: vi.fn(() => gradient),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn((x: number, y: number, radius: number) => arcs.push([x, y, radius])),
      moveTo: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      measureText: vi.fn(() => ({ width: 6 })),
      fillText: vi.fn((text: string) => texts.push(text)),
      strokeText: vi.fn(),
      setTransform: vi.fn(),
    }

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => context as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(200)
    vi.stubGlobal("devicePixelRatio", 1)
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1))
    vi.stubGlobal("cancelAnimationFrame", vi.fn())
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      disconnect() {}
    })
    vi.stubGlobal("IntersectionObserver", class {
      observe() {}
      disconnect() {}
    })

    const container = document.createElement("div")
    document.body.append(container)
    const markers = [
      { code: "AA", lat: 0, lon: 0, count: 3, online: 3 },
      { code: "BB", lat: 30, lon: 0, count: 1, online: 1 },
      { code: "CC", lat: 0, lon: 30, count: 1, online: 1 },
    ]

    await act(async () => {
      render(h(Globe, { markers, selected: "AA", onPick: () => {} }), container)
    })

    expect(container.querySelector("canvas")).not.toBeNull()
    const north = arcs.find(([x, y, radius]) => Math.abs(x - 100) < 1e-9 && Math.abs(y - 57) < 1e-9 && Math.abs(radius - 3.2) < 1e-9)
    const east = arcs.find(([x, y, radius]) => Math.abs(x - 143) < 1e-9 && Math.abs(y - 100) < 1e-9 && Math.abs(radius - 3.2) < 1e-9)
    expect(north).toBeDefined()
    expect(east).toBeDefined()
    expect(texts).toContain("3")

    await act(async () => render(null, container))
    container.remove()
  })
})

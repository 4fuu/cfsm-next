// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"

const { mount } = vi.hoisted(() => ({ mount: vi.fn() }))
vi.mock("@/vendor/ascii-pond/pond.js", () => ({ mount }))

import { setPondPaused, startPond } from "./pond.ts"

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
  mount.mockReset()
})

describe("pond scene", () => {
  it("mounts with the theme options and destroys its engine and observers", async () => {
    const disconnect = vi.fn()
    class Observer {
      observe() {}
      disconnect = disconnect
    }
    vi.stubGlobal("ResizeObserver", Observer)
    vi.stubGlobal("MutationObserver", Observer)
    vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1))
    vi.stubGlobal("cancelAnimationFrame", vi.fn())

    const canvas = document.createElement("canvas")
    document.body.append(canvas)
    const setDimBoxes = vi.fn()
    const measure = vi.fn()
    const destroy = vi.fn()
    const setPaused = vi.fn()
    mount.mockReturnValue({
      pond: { ripples: [] },
      renderer: { setDimBoxes },
      canvas,
      feed: vi.fn(),
      measure,
      setPaused,
      setTheme: vi.fn(),
      destroy,
    })

    const stop = startPond(canvas, { feed: true, fish: "many", paused: true })
    await vi.waitFor(() => expect(mount).toHaveBeenCalledOnce())

    const options = mount.mock.calls[0][1]
    expect(options).toMatchObject({
      theme: "light",
      species: [{ type: "koi", count: 5, young: 2 }],
      feed: true,
      fps: 30,
      autoMeasure: false,
      paused: true,
    })
    expect(options.maxDpr()).toBe(1)
    expect(measure).toHaveBeenCalledOnce()
    setPondPaused(false)
    expect(setPaused).toHaveBeenCalledWith(false)

    stop()
    expect(destroy).toHaveBeenCalledOnce()
    expect(disconnect).toHaveBeenCalledTimes(2)
  })
})

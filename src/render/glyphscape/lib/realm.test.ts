// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"

const { mount } = vi.hoisted(() => ({ mount: vi.fn() }))
vi.mock("@/vendor/ascii-ghost/scene.js", () => ({ mount }))

import { setRealmPaused, setRealmTheme, startRealm } from "./realm.ts"

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
  mount.mockReset()
})

describe("ghost realm scene", () => {
  it("mounts with the theme options, updates its palette, and cleans up", async () => {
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
    const measure = vi.fn()
    const setTheme = vi.fn().mockResolvedValue(undefined)
    const destroy = vi.fn()
    const setPaused = vi.fn()
    mount.mockReturnValue({ measure, setPaused, setTheme, destroy })

    const stop = startRealm(canvas, true)
    await vi.waitFor(() => expect(mount).toHaveBeenCalledOnce())

    const options = mount.mock.calls[0][1]
    expect(options).toMatchObject({ theme: "light", leftTree: false, fps: 30, paused: true })
    expect(options.maxDpr()).toBe(1)
    setRealmPaused(false)
    expect(setPaused).toHaveBeenCalledWith(false)

    setRealmTheme(true, 560)
    expect(setTheme).toHaveBeenCalledWith(false, { duration: 560 })

    stop()
    expect(destroy).toHaveBeenCalledOnce()
    expect(disconnect).toHaveBeenCalledTimes(2)
  })
})

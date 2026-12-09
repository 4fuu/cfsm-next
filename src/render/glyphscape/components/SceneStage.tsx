import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"

import { Pond } from "@/components/Pond"
import { Realm } from "@/components/Realm"
import type { SceneChoice } from "@/components/ThemeMenu"
import { FADE, SCENE_ENTER_EASE, SCENE_ENTER_FROM, SCENE_ENTER_MS } from "@/lib/palette"
import type { Fish } from "@/lib/pond"

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)")
const EASE = "cubic-bezier(0.37, 0, 0.63, 1)"

/**
 * Renders the active header scene (`Pond` or `Realm`) directly inside the hero
 * `.isolate` wrapper so `:has(> .realm)` keeps matching, while cross-fading a
 * snapshot of the outgoing canvas across scene switches (`pond` <-> `wraith` <-> `off`).
 */
export function SceneStage({ hostRef, scene, feed, fish, paused = false }: {
  hostRef: RefObject<HTMLDivElement | null>
  scene: SceneChoice
  feed: boolean
  fish: Fish
  paused?: boolean
}) {
  const [rendered, setRendered] = useState<SceneChoice>(scene)
  const [mounted, setMounted] = useState(false)
  const stillHostRef = useRef<HTMLDivElement>(null)
  const fadeEnter = useRef(true)

  useEffect(() => setMounted(true), [])

  useLayoutEffect(() => {
    if (scene === rendered) return
    const host = hostRef.current
    const stillHost = stillHostRef.current
    if (host && stillHost) {
      stillHost.replaceChildren()
      const live = host.querySelector<HTMLCanvasElement>("canvas.pond, canvas.realm")
      if (!reducedMotion().matches && live && live.width > 0 && live.height > 0 && live.offsetParent) {
        const still = document.createElement("canvas")
        still.width = live.width
        still.height = live.height
        still.getContext("2d")?.drawImage(live, 0, 0)
        still.className = live.classList.contains("realm") ? "scene-still-realm" : "scene-still-pond"
        stillHost.append(still)
        const anim = still.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE, easing: EASE, fill: "forwards" })
        let cleaned = false
        const cleanup = () => {
          if (cleaned) return
          cleaned = true
          still.remove()
        }
        anim.finished.then(cleanup, cleanup)
        setTimeout(cleanup, FADE + 100)
      }
    }
    fadeEnter.current = rendered === "off" && scene !== "off"
    // oxlint-disable-next-line react/set-state-in-effect
    setRendered(scene)
  }, [hostRef, rendered, scene])

  useEffect(() => {
    if (!mounted || !fadeEnter.current || rendered === "off" || reducedMotion().matches) return
    fadeEnter.current = false
    const frame = requestAnimationFrame(() => {
      const host = hostRef.current
      const canvas = host?.querySelector<HTMLCanvasElement>("canvas.pond, canvas.realm")
      if (!host || !canvas) return
      // Clip the head while the scene glides in from beyond its right edge, so
      // the off-screen canvas spills over neither the margin nor the list.
      host.classList.add("scene-entering")
      const anim = canvas.animate(
        [
          { opacity: SCENE_ENTER_FROM, transform: "translateX(100%)", offset: 0 },
          { opacity: 1, offset: 0.45 },
          { opacity: 1, transform: "translateX(0)", offset: 1 },
        ],
        { duration: SCENE_ENTER_MS, easing: SCENE_ENTER_EASE, fill: "backwards" },
      )
      let cleaned = false
      const cleanup = () => {
        if (cleaned) return
        cleaned = true
        host.classList.remove("scene-entering")
      }
      anim.finished.then(cleanup, cleanup)
      setTimeout(cleanup, SCENE_ENTER_MS + 100)
    })
    return () => cancelAnimationFrame(frame)
  }, [hostRef, mounted, rendered])

  if (!mounted) return null

  return (
    <>
      {rendered === "wraith" ? <Realm paused={paused} /> : rendered === "pond" ? <Pond feed={feed} fish={fish} paused={paused} /> : null}
      <div ref={stillHostRef} className="pointer-events-none absolute inset-0 -z-1" aria-hidden />
    </>
  )
}

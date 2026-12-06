import { useEffect, useRef, useState } from "react"

import { setPondPaused, startPond, type Fish } from "@/lib/pond"

/**
 * The koi pond behind the page. Mounted once, above the routes, so the fish
 * carry on as the visitor moves between the list and a node. Purely decoration:
 * hidden from assistive technology, and it takes no pointer events itself -- the
 * pond listens on the window and decides what counts as a click on the water.
 */
export function Pond({ feed, fish, paused = false }: { feed: boolean; fish: Fish; paused?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const pausedRef = useRef(paused)
  pausedRef.current = paused
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  useEffect(() => {
    if (!mounted) return
    return startPond(canvas.current!, { feed, fish, paused: pausedRef.current })
  }, [feed, fish, mounted])
  useEffect(() => setPondPaused(paused), [paused])
  if (!mounted) return null
  return <canvas ref={canvas} className="pond" aria-hidden />
}

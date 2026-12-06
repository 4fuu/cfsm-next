import { useEffect, useRef, useState } from "react"

import { setRealmPaused, startRealm } from "@/lib/realm"

/**
 * The ghost realm at the head of the page, the other of the two scenes beside
 * the koi pond. Mounted once, above the routes, so the wraiths carry on as the
 * visitor moves between the list and a node.
 * Purely decoration: hidden from assistive technology, and it takes no pointer
 * events itself.
 */
export function Realm({ hidden = false, paused = false }: { hidden?: boolean; paused?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const pausedRef = useRef(paused)
  pausedRef.current = paused
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  useEffect(() => {
    if (!mounted) return
    return startRealm(canvas.current!, pausedRef.current)
  }, [mounted])
  useEffect(() => setRealmPaused(paused), [paused])
  if (!mounted) return null
  return <canvas ref={canvas} className="realm" aria-hidden hidden={hidden} />
}

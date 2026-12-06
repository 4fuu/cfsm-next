import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react"

import { SlidersIcon } from "@/components/icons"
import type { Config } from "@/lib/config"
import { t, type Lang } from "@/lib/i18n"
import { cn } from "@/lib/utils"

const BUTTON_CLS =
  "inline-flex size-11 items-center sm:size-8 justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-expanded:bg-secondary aria-expanded:text-foreground"

const CLOSE_MS = 150
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
const SettingsPanel = lazy(() => import("@/components/SettingsPanel").then((module) => ({ default: module.SettingsPanel })))

export function SettingsMenu({ config, authorized, onUpdate, onSaveServer, onResetLocal, lang, langForeign = false, onLang }: {
  config: Config
  authorized: boolean
  onUpdate: (patch: Partial<Config>) => void
  onSaveServer: () => Promise<{ ok: boolean; message: string }>
  onResetLocal: () => void
  lang: Lang | null
  langForeign?: boolean
  onLang: (lang: Lang | null) => void
}) {
  const [phase, setPhase] = useState<"closed" | "open" | "closing">("closed")
  const boxRef = useRef<HTMLDivElement>(null)
  const open = phase === "open"
  const close = useCallback(() => {
    setPhase((current) => current === "open" ? (reducedMotion() ? "closed" : "closing") : current)
  }, [])

  useEffect(() => {
    if (phase !== "closing") return
    const timer = window.setTimeout(() => setPhase("closed"), CLOSE_MS)
    return () => window.clearTimeout(timer)
  }, [phase])

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) close()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close()
    }
    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [open, close])

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        aria-label={t("主题设置")}
        data-tip={open ? undefined : t("主题设置")}
        aria-expanded={open}
        onClick={() => open ? close() : setPhase("open")}
        className={BUTTON_CLS}
      >
        <SlidersIcon className={cn("size-4 transition-transform duration-300", open && "rotate-180")} />
      </button>
      {phase !== "closed" && (
        <Suspense fallback={<div aria-hidden className="settings-panel absolute top-full right-0 z-50 mt-2 h-48 w-72 rounded-xl border bg-popover shadow-lg" />}>
          <SettingsPanel
            config={config}
            authorized={authorized}
            onUpdate={onUpdate}
            onSaveServer={onSaveServer}
            onResetLocal={onResetLocal}
            lang={lang}
            langForeign={langForeign}
            onLang={onLang}
            closing={phase === "closing"}
          />
        </Suspense>
      )}
    </div>
  )
}

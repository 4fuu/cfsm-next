import { useEffect, useRef, useState } from "react"
import { Card } from "@/components/ui/card"
import { DoorIcon, RippleIcon } from "@/components/icons"
import { getAdminEntryUrl } from "@/lib/cfsmConfig"
import { t, tk } from "@/lib/i18n"

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string
          theme?: "light" | "dark" | "auto"
          callback: (token: string) => void
          "error-callback"?: () => void
        }
      ) => string
      remove?: (widgetId: string) => void
    }
  }
}

const TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js"

function loadTurnstileScript(): Promise<void> {
  if (typeof window !== "undefined" && window.turnstile) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SCRIPT_SRC}"]`)
    if (existing) {
      existing.addEventListener("load", () => resolve())
      existing.addEventListener("error", reject)
      return
    }
    const script = document.createElement("script")
    script.src = TURNSTILE_SCRIPT_SRC
    script.async = true
    script.onload = () => resolve()
    script.onerror = reject
    document.head.appendChild(script)
  })
}

export function TurnstileGate({
  siteKey,
  dark,
  onVerified,
}: {
  siteKey: string
  dark: boolean
  onVerified: (token: string) => Promise<void>
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  // Read when the widget is drawn, not a reason to draw it again: a colour-mode
  // switch (or the OS turning dark) would throw away a challenge half solved.
  const darkRef = useRef(dark)
  darkRef.current = dark

  useEffect(() => {
    let widgetId: string | undefined
    let active = true
    if (!siteKey) {
      setErrorMsg(tk("未配置 Turnstile Site Key"))
      return
    }
    loadTurnstileScript()
      .then(() => {
        if (!active || !containerRef.current || !window.turnstile) return
        widgetId = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          theme: darkRef.current ? "dark" : "light",
          callback: (token) => {
            void onVerified(token)
          },
          "error-callback": () => {
            if (active) setErrorMsg(tk("人机验证加载失败，请刷新重试。"))
          },
        })
      })
      .catch(() => {
        if (active) setErrorMsg(tk("无法加载 Cloudflare Turnstile 验证脚本。"))
      })

    return () => {
      active = false
      if (widgetId && window.turnstile?.remove) {
        try {
          window.turnstile.remove(widgetId)
        } catch {
          // ignore
        }
      }
    }
  }, [siteKey, onVerified])

  return (
    <div className="flex min-h-[60vh] items-center justify-center p-4">
      <Card className="w-full max-w-md flex-col items-center gap-4 bg-card p-6 text-center">
        <div className="flex size-11 items-center justify-center rounded-full bg-secondary text-foreground">
          <RippleIcon className="size-5 text-marker" />
        </div>
        <h2 className="text-base font-medium">{t("安全校验")}</h2>
        <p className="text-sm text-muted-foreground">{t("请完成人机验证以继续访问监控状态页。")}</p>
        <div ref={containerRef} className="flex justify-center py-2" />
        {errorMsg && <p className="text-xs text-destructive">{t(errorMsg)}</p>}
      </Card>
    </div>
  )
}

export function PrivateAuthGate({ apiBase, detail = false }: { apiBase?: string; detail?: boolean }) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center p-4">
      <Card className="w-full max-w-md flex-col items-center gap-4 bg-card p-6 text-center">
        <div className="flex size-11 items-center justify-center rounded-full bg-secondary text-foreground">
          <DoorIcon className="size-5" />
        </div>
        <h2 className="text-base font-medium">{detail ? t("私有详情页") : t("私有监控站")}</h2>
        <p className="text-sm text-muted-foreground">{detail ? t("该详情页需要登录后查看，请前往管理后台登录。") : t("当前站点已关闭公开访问，请前往管理后台登录后查看。")}</p>
        <a
          href={getAdminEntryUrl(apiBase)}
          className="inline-flex h-9 items-center justify-center rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
        >
          {t("前往登录")}
        </a>
      </Card>
    </div>
  )
}

export function WsTimeoutModal({
  open,
  onContinue,
  onStayStatic,
}: {
  open: boolean
  onContinue: () => void
  onStayStatic: () => void
}) {
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]">
      <Card className="w-full max-w-md flex-col gap-4 bg-popover p-6 shadow-xl">
        <div className="flex items-center gap-2.5">
          <RippleIcon className="size-4 text-warn" />
          <h3 className="text-base font-medium">{t("实时连接已暂停")}</h3>
        </div>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {t("实时数据推流已达到站点设定的单次会话时长上限，已自动断开以节省连接资源。是否继续实时刷新？")}
        </p>
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onStayStatic}
            className="inline-flex h-8 items-center rounded-md border px-3 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            {t("保持静态快照")}
          </button>
          <button
            type="button"
            onClick={onContinue}
            className="inline-flex h-8 items-center rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            {t("恢复实时推送")}
          </button>
        </div>
      </Card>
    </div>
  )
}

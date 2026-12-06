import { useState, type CSSProperties, type ReactNode } from "react"

import type { Config } from "@/lib/config"
import { LANG_LABELS, LANGS, t, tk, type Lang } from "@/lib/i18n"
import { cn } from "@/lib/utils"

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <label className="group/row flex cursor-pointer items-center justify-between gap-2">
      <span className="text-muted-foreground transition-colors group-hover/row:text-foreground">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className="group/switch relative inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full bg-foreground/15 transition-colors duration-200 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-checked:bg-primary"
      >
        <span aria-hidden className="absolute left-0.5 size-3 rounded-full bg-card shadow-sm transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] group-aria-checked/switch:translate-x-3" />
      </button>
    </label>
  )
}

function Segmented<T extends string>({ label, value, items, onChange, stack = false }: {
  label: string
  value: T
  items: readonly (readonly [T, string])[]
  onChange: (value: T) => void
  stack?: boolean
}) {
  const index = items.findIndex(([item]) => item === value)
  return (
    <div className={stack ? "space-y-1.5" : "flex items-center justify-between gap-2"}>
      <span className={cn("text-muted-foreground", stack ? "block" : "min-w-0 truncate")}>{label}</span>
      <div role="radiogroup" aria-label={label} className={cn("relative grid shrink-0 auto-cols-fr grid-flow-col rounded-md bg-secondary p-0.5", stack ? "w-full" : "min-w-42")}>
        <span aria-hidden className={cn("settings-thumb absolute top-0.5 bottom-0.5 left-0.5 rounded bg-card shadow-xs", index < 0 && "opacity-0")} style={{ width: `calc((100% - 0.25rem) / ${items.length})`, transform: `translateX(${Math.max(0, index) * 100}%)` }} />
        {items.map(([item, text]) => (
          <button key={item} type="button" role="radio" aria-checked={value === item} onClick={() => onChange(item)} className={cn("relative z-10 cursor-pointer rounded px-1.5 py-0.5 text-[11px] whitespace-nowrap transition-colors duration-200 outline-none focus-visible:ring-2 focus-visible:ring-ring/50", value === item ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>
            {text}
          </button>
        ))}
      </div>
    </div>
  )
}

function Item({ i, children }: { i: number; children: ReactNode }) {
  return <div className="settings-item" style={{ "--i": i } as CSSProperties}>{children}</div>
}

function Heading({ i, children }: { i: number; children: ReactNode }) {
  return <Item i={i}><h3 className="mt-1 border-t pt-3 text-[10px] font-medium tracking-wider text-muted-foreground/70">{children}</h3></Item>
}

type SwitchKey = { [K in keyof Config]: Config[K] extends boolean ? K : never }[keyof Config]

export function SettingsPanel({ config, authorized, onUpdate, onSaveServer, onResetLocal, lang, langForeign = false, onLang, closing }: {
  config: Config
  authorized: boolean
  onUpdate: (patch: Partial<Config>) => void
  onSaveServer: () => Promise<{ ok: boolean; message: string }>
  onResetLocal: () => void
  lang: Lang | null
  langForeign?: boolean
  onLang: (lang: Lang | null) => void
  closing: boolean
}) {
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const sceneSetting: "pond" | "wraith" | "off" = !config.pond ? "off" : config.scene
  const handleSave = async () => {
    setSaving(true)
    setNotice(null)
    try {
      setNotice((await onSaveServer()).message)
    } finally {
      setSaving(false)
    }
  }
  let row = 0
  const switches = (list: readonly (readonly [SwitchKey, string])[]) => list.map(([key, label]) => (
    <Item key={key} i={row++}>
      <Switch checked={config[key]} label={t(label)} onChange={(next) => onUpdate({ [key]: next })} />
    </Item>
  ))

  return (
    <div role="dialog" aria-label={t("主题偏好")} data-closing={closing ? "" : undefined} className="settings-panel absolute top-full right-0 z-50 mt-2 max-h-[calc(100svh-5rem)] w-72 overflow-y-auto rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg">
      <Item i={row++}>
        <div className="mb-3 flex items-center justify-between border-b pb-2">
          <span className="text-xs font-medium">{t("字景 · 显示偏好")}</span>
          <button type="button" onClick={() => { onResetLocal(); setNotice(tk("已恢复服务端默认设置")) }} className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">{t("重置本地")}</button>
        </div>
      </Item>
      <div className="space-y-2.5 text-xs">
        <Item i={row++}>
          <Segmented stack label={t("界面语言")} value={(langForeign ? "" : (lang ?? "site")) as Lang | "site"} items={[["site", t("跟随站点")], ...LANGS.map((code) => [code, LANG_LABELS[code]] as const)]} onChange={(value) => onLang(value === "site" ? null : value)} />
        </Item>
        <Heading i={row++}>{t("页面")}</Heading>
        {switches([
          ["show_summary", tk("显示页首总览")],
          ["show_globe", tk("显示点阵地球仪")],
          ["show_groups", tk("显示节点分组")],
          ["show_toolbar", tk("显示搜索与排序")],
          ["show_price", tk("显示节点价格与剩余")],
          ["show_cost", tk("显示总览月均支出")],
        ])}
        <Item i={row++}><Segmented label={t("总览最高")} value={config.hero_peak} items={[["cpu", "CPU"], ["mem", t("内存")], ["net", t("带宽")]]} onChange={(value) => onUpdate({ hero_peak: value })} /></Item>
        <Item i={row++}><Segmented label={t("主要货币")} value={config.primary_currency} items={[["CNY", "CNY"], ["USD", "USD"]]} onChange={(value) => onUpdate({ primary_currency: value })} /></Item>
        <Heading i={row++}>{t("三网延迟")}</Heading>
        {switches([["show_ping", tk("显示三网延迟")]])}
        <Item i={row++}><Segmented label={t("延迟样式")} value={config.ping_style} items={[["blocks", t("色块")], ["chart", t("曲线")], ["compact", t("数值")]]} onChange={(value) => onUpdate({ ping_style: value })} /></Item>
        <Item i={row++}><Segmented label={t("延迟排列")} value={config.ping_layout} items={[["rows", t("单列")], ["grid", t("双列")]]} onChange={(value) => onUpdate({ ping_layout: value })} /></Item>
        <Item i={row++}><Segmented stack label={t("无三网卡片")} value={config.empty_ping_mode} items={[["auto", t("自动")], ["compact", t("紧凑")], ["info", t("补位")], ["placeholder", t("占位")]]} onChange={(value) => onUpdate({ empty_ping_mode: value })} /></Item>
        <Heading i={row++}>{t("场景")}</Heading>
        <Item i={row++}><Segmented label={t("默认场景")} value={sceneSetting} items={[["pond", t("锦鲤")], ["wraith", t("幽灵")], ["off", t("关闭")]]} onChange={(value) => onUpdate(value === "off" ? { pond: false } : { pond: true, scene: value })} /></Item>
        <Item i={row++}><Segmented label={t("锦鲤数量")} value={config.pond_fish} items={[["auto", t("自动")], ["few", t("少")], ["many", t("多")]]} onChange={(value) => onUpdate({ pond_fish: value })} /></Item>
        {switches([["pond_feed", tk("池塘点击撒鱼食")]])}
      </div>
      {authorized && (
        <Item i={row++}>
          <div className="mt-3 border-t pt-3">
            <button type="button" disabled={saving} onClick={() => void handleSave()} className="inline-flex h-8 w-full cursor-pointer items-center justify-center gap-2 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground transition-[opacity,transform] hover:opacity-90 active:scale-[0.98] disabled:opacity-50">
              {saving && <span aria-hidden className="size-3 animate-spin rounded-full border-2 border-current border-r-transparent" />}
              {saving ? t("保存中…") : t("保存为全站默认设置")}
            </button>
          </div>
        </Item>
      )}
      {notice && <p key={notice} className="settings-notice mt-2 text-center text-[11px] text-muted-foreground">{t(notice)}</p>}
    </div>
  )
}

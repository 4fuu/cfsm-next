import { useCallback, useEffect, useState } from "react"

/**
 * UI language. The Simplified Chinese text is the key: `t("内存")` returns it as
 * is for `zh` and looks it up in the `en` / `zh-TW` tables otherwise, falling
 * back to the key. `{name}` placeholders are filled from `params`.
 *
 * Which language: the visitor's `language_preference` (the localStorage key the
 * CF-Server-Monitor admin panel writes when someone switches language there, so
 * on the Worker's own origin the two stay in step), else the site's
 * `default_language` from `/api/config`, else (`auto`) the browser's languages,
 * matched the way the admin panel matches them. The admin panel also offers
 * ja / id / fr / es; this theme has no tables for those yet and shows English.
 */
export type Lang = "zh" | "zh-TW" | "en"
export const LANGS: readonly Lang[] = ["zh", "zh-TW", "en"]
export const LANG_PREF_KEY = "language_preference"
/** Each language named in itself, as language pickers do; not translated. */
export const LANG_LABELS: Record<Lang, string> = { zh: "简体", "zh-TW": "繁體", en: "EN" }

const TABLES: Partial<Record<Lang, Record<string, string>>> = {}

export function registerLocale(lang: Lang, table: Record<string, string>): void {
  if (lang !== "zh") TABLES[lang] = table
}

export async function loadLocale(lang: Lang): Promise<void> {
  if (lang === "zh" || TABLES[lang]) return
  const module = lang === "en" ? await import("@/locales/en") : await import("@/locales/zh-TW")
  registerLocale(lang, module.default)
}

/** Codes the admin panel knows (`src/shared/languages.js` upstream), lower-cased, to the language shown here. */
const KNOWN: Record<string, Lang> = { zh: "zh", "zh-tw": "zh-TW", en: "en", ja: "en", id: "en", fr: "en", es: "en" }

// Longest alias wins, so zh-TW is not taken for zh.
const BROWSER_ALIASES: [string, Lang][] = [
  ["zh-hant", "zh-TW"], ["zh-tw", "zh-TW"], ["zh-hk", "zh-TW"], ["zh-mo", "zh-TW"],
  ["zh", "zh"], ["cmn", "zh"], ["yue", "zh"], ["wuu", "zh"],
]

let current: Lang = "zh"

export function getLang(): Lang {
  return current
}

/** Sets the language `t` reads. The tree is remounted on change (App keys it on the language). */
export function setLang(lang: Lang) {
  current = lang
  if (typeof document !== "undefined") document.documentElement.lang = lang === "zh" ? "zh-CN" : lang
}

/** A known language code (`zh`, `zh-TW`, `en`, `ja`…) to the language shown, or null. */
export function knownLang(value: unknown): Lang | null {
  return KNOWN[String(value ?? "").trim().toLowerCase()] ?? null
}

export function browserLang(languages?: readonly string[]): Lang {
  const list =
    languages ??
    (typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language])
  for (const raw of list) {
    const value = String(raw || "").trim().toLowerCase().replace(/_/g, "-")
    if (!value) continue
    let best: [string, Lang] | null = null
    for (const alias of BROWSER_ALIASES) {
      if ((value === alias[0] || value.startsWith(`${alias[0]}-`)) && (!best || alias[0].length > best[0].length)) best = alias
    }
    if (best) return best[1]
    const known = knownLang(value.split("-")[0])
    if (known) return known
  }
  return "en"
}

/** The language to show for a visitor preference and a site default, both as the admin panel stores them. */
export function resolveLang(pref: unknown, siteDefault: unknown, languages?: readonly string[]): Lang {
  return knownLang(pref) ?? knownLang(siteDefault) ?? browserLang(languages)
}

/**
 * A translation may hold a singular and a plural form, `"{n} day||{n} days"`,
 * picked by a numeric `n` (singular for exactly 1).
 */
export function t(key: string, params?: Record<string, string | number | null | undefined>): string {
  let text = current === "zh" ? key : (TABLES[current]?.[key] ?? key)
  if (text.includes("||")) {
    const [one, many] = text.split("||")
    text = params?.n === 1 || params?.n === "1" ? one : many
  }
  return params ? text.replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m)) : text
}

/** Marks a module-level label as a key, for one translated later with `t(label)` at render time. */
export const tk = (key: string) => key

function readPref(): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(LANG_PREF_KEY)
  } catch {
    return null
  }
}

/**
 * The language for this visitor, kept in step with the admin panel: it follows
 * `language_preference` across tabs (the `storage` event), and `choose` writes
 * that same key, so a switch here carries over to the admin panel. `null`
 * clears it, back to the site's default.
 *
 * `pref` is the choice to highlight: only a language this theme has a table for.
 * An admin-panel language it shows as English (ja, fr…) highlights nothing, so
 * the picker does not claim EN was chosen and only a deliberate pick replaces
 * it; re-picking the highlighted choice writes nothing.
 */
export function useLanguage(siteDefault: unknown, initialLang?: Lang) {
  const [pref, setPref] = useState<string | null>(null)
  const [serverLang, setServerLang] = useState<Lang | undefined>(initialLang)
  useEffect(() => {
    setPref(readPref())
    setServerLang(undefined)
    const onStorage = (e: StorageEvent) => {
      if (e.key === LANG_PREF_KEY || e.key === null) setPref(readPref())
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [])
  const lang = serverLang ?? resolveLang(pref, siteDefault)
  // Before the children render, so their `t` calls read the new language.
  if (current !== lang) setLang(lang)
  const shown = knownLang(pref)
  const exact = shown && String(pref).trim().toLowerCase() === shown.toLowerCase() ? shown : null
  /** The preference is an admin-panel language shown here as English. */
  const foreign = shown !== null && !exact
  const choose = useCallback((next: Lang | null) => {
    // Re-picking the highlighted choice changes nothing. With a foreign preference
    // nothing is highlighted, so any pick, 跟随站点 included, is a real change.
    if (!foreign && next === exact) return
    const apply = () => {
      try {
        if (next) localStorage.setItem(LANG_PREF_KEY, next)
        else localStorage.removeItem(LANG_PREF_KEY)
      } catch {
        // storage blocked: the choice still applies to this page
      }
      setPref(next)
    }
    if (next) void loadLocale(next).then(apply)
    else apply()
  }, [exact, foreign])
  return { lang, pref: exact, foreign, choose }
}

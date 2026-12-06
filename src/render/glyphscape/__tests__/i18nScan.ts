// Shared by the i18n test: finds every key passed to `t("…")` / `tk("…")` in the
// app source, and any Chinese text left outside those calls and comments.
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

const ROOT = join(__dirname, "..")
const CJK = /[㐀-鿿，：、「」（）？]/
// A key is a plain double- or single-quoted string literal as the first argument.
const KEY_CALL = /\bt[k]?\(\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/g

/** Source lines allowed to hold Chinese outside `t`: data matching, not UI text. */
const ALLOWED: Array<[file: string, pattern: RegExp]> = [
  ["lib/routeType.ts", /STANDARD_RE = /],
  ["lib/i18n.ts", /LANG_LABELS/],
  // The admin panel's seeded carrier names, matched to swap in the localized ones.
  ["lib/routeType.ts", /seeded: \[/],
  // Splitting what an operator typed on ASCII or full-width commas.
  ["components/CardPing.tsx", /\.split\(\/\[,，/],
  ["lib/cfsmAdapter.ts", /\.split\(\/\[,，/],
  // The hub's OS icon keywords, matched against the reported OS name.
  ["lib/osIcon.ts", /^\s*\["os-alibaba\.svg"/],
]

export function sourceFiles(dir = ROOT): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name === "vendor" || name === "__tests__" || name === "locales") continue
      out.push(...sourceFiles(path))
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts")) {
      out.push(path)
    }
  }
  return out
}

const unquote = (lit: string) =>
  lit.startsWith("'") ? JSON.parse(`"${lit.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"')}"`) : JSON.parse(lit)

function stripComments(src: string): string {
  // Block comments, then line comments not inside a string on that line (good enough for this codebase).
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1")
    .replace(/\{\s*\/\*.*?\*\/\s*\}/g, "")
}

export function scan() {
  const keys = new Set<string>()
  const leftovers: string[] = []
  for (const file of sourceFiles()) {
    const rel = relative(ROOT, file).replace(/\\/g, "/")
    const src = stripComments(readFileSync(file, "utf8"))
    for (const m of src.matchAll(KEY_CALL)) keys.add(unquote(m[1]))
    const lines = src.replace(KEY_CALL, "t(").split(/\r?\n/)
    lines.forEach((line, i) => {
      if (!CJK.test(line)) return
      if (ALLOWED.some(([f, re]) => rel === f && re.test(line))) return
      leftovers.push(`${rel}:${i + 1}: ${line.trim()}`)
    })
  }
  return { keys: [...keys].sort(), leftovers }
}

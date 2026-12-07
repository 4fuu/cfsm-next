import { readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = process.cwd()
const theme = join(root, "src/render/glyphscape")

describe("Bundled font subsets", () => {
  it("collects printable ASCII, locale text, and scene-engine glyphs", async () => {
    const script = new URL("../../../../scripts/subset-font.mjs", import.meta.url)
    const { collectThemeCharacters } = await import(script.href)
    const characters = await collectThemeCharacters(theme)

    for (let code = 32; code <= 126; code++) expect(characters.has(String.fromCharCode(code))).toBe(true)
    for (const glyph of " .:-=+*#%@~,'\"\\/|-t%SX8@o.") expect(characters.has(glyph)).toBe(true)
    for (const file of ["locales/en.ts", "components/Globe.tsx", "vendor/ascii-ghost/scene.js", "vendor/ascii-pond/koi.js"]) {
      for (const character of await readFile(join(theme, file), "utf8")) expect(characters.has(character)).toBe(true)
    }
  })

  it("keeps the subsets and their OFL licences within the font budget", async () => {
    const css = await readFile(join(theme, "base.css"), "utf8")
    expect(css).toContain('url("/fonts/geist-mono-subset.woff2")')
    expect(css).toContain('url("/fonts/geist-sans-subset.woff2")')
    expect(css).toContain("font-display: block")
    let total = 0
    for (const face of ["geist-mono", "geist-sans"]) {
      const path = join(root, `public/fonts/${face}-subset.woff2`)
      const font = await readFile(path)
      expect(font.subarray(0, 4).toString("ascii")).toBe("wOF2")
      total += (await stat(path)).size
      expect(await readFile(join(root, `public/fonts/${face.toUpperCase()}-LICENSE.txt`), "utf8")).toContain("SIL OPEN FONT LICENSE Version 1.1")
    }
    expect(total).toBeLessThan(40 * 1024)
  })

  it("sets prose in the bundled sans and figures in the bundled mono", async () => {
    const css = await readFile(join(theme, "base.css"), "utf8")
    expect(css).toContain("--font-sans: var(--sans)")
    expect(css).toMatch(/body \{[^}]*font-family: var\(--sans\)/)
    expect(css).toMatch(/\.tnum \{[^}]*font-family: var\(--mono\)/)
    expect(css).toContain('--sans: "Geist Sans Variable"')
    expect(css).toContain('html[lang|="zh"] body { font-family: var(--cjk); }')
  })
})

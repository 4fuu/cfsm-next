import { readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = process.cwd()
const theme = join(root, "src/render/glyphscape")

describe("Geist Mono subset", () => {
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

  it("keeps the subset and its OFL licence within the font budget", async () => {
    const css = await readFile(join(theme, "base.css"), "utf8")
    expect(css).toContain('url("/fonts/geist-mono-subset.woff2")')
    expect(css).toContain("font-display: block")
    const font = await readFile(join(root, "public/fonts/geist-mono-subset.woff2"))
    expect(font.subarray(0, 4).toString("ascii")).toBe("wOF2")
    expect((await stat(join(root, "public/fonts/geist-mono-subset.woff2"))).size).toBeLessThan(40 * 1024)
    expect(await readFile(join(root, "public/fonts/GEIST-MONO-LICENSE.txt"), "utf8")).toContain("SIL OPEN FONT LICENSE Version 1.1")
  })
})

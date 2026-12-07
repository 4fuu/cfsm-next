import { spawnSync } from "node:child_process"
import { copyFile, mkdir, readFile, readdir, stat } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

async function filesUnder(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") files.push(...await filesUnder(path))
    } else if (/\.(?:tsx?|js)$/.test(entry.name) && !/(?:\.test|\.d)\.tsx?$/.test(entry.name)) {
      files.push(path)
    }
  }
  return files
}

export async function collectThemeCharacters(themeRoot) {
  const characters = new Set(Array.from({ length: 95 }, (_, index) => String.fromCharCode(index + 32)))
  for (const file of await filesUnder(themeRoot)) {
    for (const character of await readFile(file, "utf8")) characters.add(character)
  }
  return characters
}

const FACES = [
  {
    source: "node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2",
    output: "public/fonts/geist-mono-subset.woff2",
    license: "public/fonts/GEIST-MONO-LICENSE.txt",
    sourceLicense: "node_modules/@fontsource-variable/geist-mono/LICENSE",
  },
  {
    source: "node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2",
    output: "public/fonts/geist-sans-subset.woff2",
    license: "public/fonts/GEIST-SANS-LICENSE.txt",
    sourceLicense: "node_modules/@fontsource-variable/geist/LICENSE",
  },
]

async function main() {
  const root = fileURLToPath(new URL("../", import.meta.url))
  const characters = new Set([
    ...await collectThemeCharacters(join(root, "src/render/glyphscape")),
    ...await collectThemeCharacters(join(root, "src/render/admin")),
  ])
  const text = [...characters].filter((character) => character.codePointAt(0) >= 32).sort().join("")

  let total = 0
  for (const face of FACES) {
    const source = join(root, face.source)
    const output = join(root, face.output)
    await mkdir(dirname(output), { recursive: true })
    const result = spawnSync("pyftsubset", [
      source,
      `--text=${text}`,
      `--output-file=${output}`,
      "--flavor=woff2",
      "--layout-features=*",
      "--glyph-names",
      "--symbol-cmap",
      "--legacy-cmap",
      "--notdef-glyph",
      "--notdef-outline",
      "--recommended-glyphs",
      "--name-IDs=*",
      "--name-languages=*",
    ], { encoding: "utf8" })

    if (result.error) {
      throw new Error(`pyftsubset is required (install fonttools and brotli): ${result.error.message}`)
    }
    if (result.status !== 0) {
      throw new Error(result.stderr || `pyftsubset exited with ${result.status}`)
    }
    await copyFile(join(root, face.sourceLicense), join(root, face.license))

    const before = (await stat(source)).size
    const after = (await stat(output)).size
    total += after
    console.log(`${face.output}: ${before} -> ${after} bytes`)
  }
  console.log(`characters: ${characters.size}`)
  console.log(`total: ${total} bytes (budget ${40 * 1024})`)
  if (total > 40 * 1024) throw new Error(`font budget exceeded: ${total} bytes`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()

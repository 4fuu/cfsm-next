import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { compile, optimize } from '@tailwindcss/node'
import { Scanner } from '@tailwindcss/oxide'

export async function compileStylesheet(input) {
  const compiler = await compile(await readFile(input, 'utf8'), {
    base: dirname(input),
    onDependency: () => {},
  })
  const scanner = new Scanner({ sources: compiler.sources })
  const candidates = new Set(scanner.scan())
  return optimize(compiler.build([...candidates]), { minify: true }).code
}

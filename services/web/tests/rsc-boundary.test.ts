import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_ROOT = path.resolve(process.cwd(), 'src')

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, acc)
    else acc.push(full)
  }
  return acc
}

describe('Next.js RSC server/client import boundary', () => {
  it('never imports lowercase helper functions from "use client" modules into Server Component pages', () => {
    const allFiles = walk(SRC_ROOT).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    const clientModules = new Set<string>()
    for (const f of allFiles) {
      const head = readFileSync(f, 'utf8').slice(0, 200)
      if (/^['"]use client['"]/m.test(head)) {
        clientModules.add(path.relative(SRC_ROOT, f))
      }
    }

    const pages = allFiles.filter((f) => path.basename(f) === 'page.tsx')
    const violations: string[] = []
    for (const page of pages) {
      const body = readFileSync(page, 'utf8')
      if (/^['"]use client['"]/m.test(body.slice(0, 200))) continue
      const pageRel = path.relative(SRC_ROOT, page)
      const importRe = /import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g
      let m: RegExpExecArray | null
      while ((m = importRe.exec(body)) !== null) {
        const mod = m[2]
        let rel: string | null = null
        if (mod.startsWith('@/')) rel = mod.slice(2)
        else if (mod.startsWith('.')) rel = path.normalize(path.join(path.dirname(pageRel), mod))
        if (!rel) continue
        const matchedClient = ['.tsx', '.ts'].map((ext) => `${rel}${ext}`).find((cand) => clientModules.has(cand))
        if (!matchedClient) continue
        const symbols = m[1]
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s && !s.startsWith('type '))
          .map((s) => s.split(/\s+as\s+/)[0].trim())
        const lowercase = symbols.filter((s) => /^[a-z]/.test(s))
        if (lowercase.length > 0) {
          violations.push(`${pageRel} imports ${lowercase.join(', ')} from client module ${matchedClient}`)
        }
      }
    }

    expect(violations).toEqual([])
  })
})

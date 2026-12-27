import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}
const files = walk('src').filter((f) => /\.(ts|tsx)$/.test(f))

describe('the data seam', () => {
  it('pages import data only from src/lib/hub.ts; only hub.ts imports the readers', () => {
    const importers = files.filter((f) => /from ['"]@\/lib\/(catalog|agents|notebook|systems|work|facts|runs)['"]|from ['"]\.\/(catalog|agents|notebook|systems|work|facts|runs)['"]/.test(readFileSync(f, 'utf8')))
    expect(importers).toEqual([path.join('src', 'lib', 'hub.ts')])
  })

  it('only src/lib/catalog.ts and src/lib/agents.ts import node:fs or read the catalog folders', () => {
    // config.ts reads the sign-in files the platform mounts (spec 0007); it never touches the catalog. facts-pg.ts reads
    // the libpq password file named in PGPASSFILE (spec 0015). loop-control.ts reads the bearer token file named in
    // LOOP_ENGINE_API_TOKEN_FILE (spec 0025).
    // Studio resolves canonical worktree paths only. Keep catalog access forbidden.
    const studio = path.join('src', 'lib', 'studio-code-edit.ts')
    expect(readFileSync(studio, 'utf8')).not.toMatch(/catalog\/|\.yaml/)
    const readers = [studio, path.join('src', 'lib', 'loop-control.ts'), path.join('src', 'lib', 'catalog.ts'), path.join('src', 'lib', 'agents.ts'), path.join('src', 'lib', 'notebook.ts'), path.join('src', 'lib', 'systems.ts'), path.join('src', 'lib', 'work.ts'), path.join('src', 'lib', 'loop-run.ts'), path.join('src', 'lib', 'facts.ts'), path.join('src', 'lib', 'facts-pg.ts'), path.join('src', 'lib', 'auth', 'config.ts')]
    const offenders = files.filter((f) => !readers.includes(f))
      .filter((f) => /from ['"](node:)?fs['"]|from ['"](node:)?fs\/promises['"]|catalog\/|\.yaml/.test(readFileSync(f, 'utf8')))
    expect(offenders).toEqual([])
  })
  it('no component imports fs, a database driver or uses a server action', () => {
    const offenders = files.filter((f) => f.includes(path.join('src', 'components')))
      .filter((f) => /['"]use server['"]|from ['"](node:)?fs|from ['"](pg|postgres|mysql2?|sqlite3|better-sqlite3|mongodb)['"]|node:sqlite/.test(readFileSync(f, 'utf8')))
    expect(offenders).toEqual([])
  })
  it('only src/lib/facts.ts opens a database (node:sqlite, spec 0014)', () => {
    const openers = files.filter((f) => /['"](node:)?sqlite['"]|sqlite3|DatabaseSync/.test(readFileSync(f, 'utf8')))
    expect(openers).toEqual([path.join('src', 'lib', 'facts.ts')])
  })
  it('only src/lib/facts-pg.ts imports pg, and only facts.ts and runs-pg.ts import it', () => {
    // Spec 0015 row 10: static, dynamic and require forms all count. Spec 0022: the runs view's reader shares
    // facts-pg.ts's read-only connection, and only runs.ts imports that reader.
    const pgRe = /(from|import|require)\s*\(?\s*['"]pg(\/[^'"]*)?['"]/
    expect(files.filter((f) => pgRe.test(readFileSync(f, 'utf8')))).toEqual([path.join('src', 'lib', 'facts-pg.ts')])
    const readerRe = /['"](\.\/|@\/lib\/)facts-pg['"]/
    expect(files.filter((f) => readerRe.test(readFileSync(f, 'utf8'))).sort()).toEqual([path.join('src', 'lib', 'facts.ts'), path.join('src', 'lib', 'runs-pg.ts')])
    const runsRe = /['"](\.\/|@\/lib\/)runs-pg['"]/
    expect(files.filter((f) => runsRe.test(readFileSync(f, 'utf8')))).toEqual([path.join('src', 'lib', 'runs.ts')])
    // Nothing in src/app/ or src/components/ imports a database driver.
    // Spec 0068: matched as an import after stripping comments, so a brand slug ('postgres') is not taken for one
    // while comments between import and module specifier cannot bypass the check.
    const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ' ')
    const driverRe = /(from|import|require)\s*\(?\s*['"](pg|postgres|pg-native|mysql2?|sqlite3|better-sqlite3|mongodb|node:sqlite)(\/[^'"]*)?['"]/
    const ui = files.filter((f) => f.startsWith(path.join('src', 'app') + path.sep) || f.startsWith(path.join('src', 'components') + path.sep))
    expect(ui.length).toBeGreaterThan(0)
    expect(ui.filter((f) => driverRe.test(stripComments(readFileSync(f, 'utf8'))))).toEqual([])
  })
})

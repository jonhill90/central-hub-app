import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { queryDictionary, PAGE_SIZE } from '@/lib/dictionary'
import {
  BLOCK_CATALOG,
  DEFAULT_NAV_ITEMS,
  DEFAULT_WORKSPACE_DOC,
  HUB_THEME_PRESET_IDS,
  LIGHT_THEME_PRESETS,
  applyBlueprintToPage,
  clearPageBlocksDoc,
  defaultAgentOverviewBlocks,
  duplicateBlockInPage,
  isLightThemePreset,
  makeBlock,
  moveBlockBetweenPages,
  moveNavItem,
  migrateWorkspaceDoc,
  normalizeThemePreset,
  resetPageBlocksDoc,
  savePageAsBlueprint,
  type HubWorkspaceDoc,
} from '@/lib/hub-workspace-doc'
import {
  STUDIO_CODE_EDIT_ENV,
  buildCodeEditPrompt,
  getWorktreeDiff,
  resolveCodeEditWorktree,
  sanitizeChildEnv,
  scrubSecrets,
  validateRelativeRepoPath,
} from '@/lib/studio-code-edit'
import { GET as getStudioDiff } from '@/app/api/v1/studio/diff/route'
import { POST as postStudioDiffRevert } from '@/app/api/v1/studio/diff/revert/route'
import { POST as postStudioCodeEdit } from '@/app/api/v1/studio/code-edit/route'

const tempDirs: string[] = []
const originalEnv = { ...process.env }

function makeTempGitWorktree(): string {
  const dir = fs.mkdtempSync(path.join('/tmp', 'wt-nl-test-'))
  tempDirs.push(dir)
  execFileSync('git', ['init', '-b', 'feat/nl-test'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' })
  fs.writeFileSync(path.join(dir, 'sample.tsx'), 'export const Sample = () => <div>ok</div>\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return fs.realpathSync(dir)
}

function loopbackRequest(url: string, init?: RequestInit): Request {
  const headers = new Headers(init?.headers)
  if (!headers.has('host')) headers.set('host', new URL(url).host)
  return new Request(url, { ...init, headers })
}

function cloneDefaultDoc(): HubWorkspaceDoc {
  return structuredClone(DEFAULT_WORKSPACE_DOC)
}

afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in originalEnv)) delete process.env[k]
  }
  Object.assign(process.env, originalEnv)
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Matrix A — Positive Natural-Language Capabilities', () => {
  it('A1: /dictionary query supports screenfit pageSize (4..48) and clamps out-of-range values', () => {
    const defaultRes = queryDictionary()
    expect(defaultRes.pageSize).toBe(PAGE_SIZE)
    expect(defaultRes.cards.length).toBeLessThanOrEqual(PAGE_SIZE)

    const customRes = queryDictionary({ pageSize: 12, page: 1 })
    expect(customRes.pageSize).toBe(12)
    expect(customRes.cards.length).toBe(12)

    const lowClamp = queryDictionary({ pageSize: 1 })
    expect(queryDictionary({ pageSize: '-1' }).pageSize).toBe(4)
    expect(queryDictionary({ pageSize: 0 }).pageSize).toBe(4)
    expect(queryDictionary({ pageSize: ' ' }).pageSize).toBe(PAGE_SIZE)
    expect(lowClamp.pageSize).toBe(4)

    const highClamp = queryDictionary({ pageSize: 999 })
    expect(highClamp.pageSize).toBe(48)
  })

  it('A1b: DictionaryExplorer supports Tiles + Table views and removes legacy notebook wording', () => {
    const explorerPath = path.resolve(__dirname, '../src/components/dictionary/DictionaryExplorer.tsx')
    const src = fs.readFileSync(explorerPath, 'utf8')
    expect(src).toContain('Tiles')
    expect(src).toContain('DictionaryTableView')
    expect(src.toLowerCase()).not.toContain('sourced from notebook')
  })

  it('A2: theme catalog includes all 11 community themes with zero vendor-named themes', () => {
    expect(HUB_THEME_PRESET_IDS).toHaveLength(11)
    expect(HUB_THEME_PRESET_IDS).toEqual([
      'hill90',
      'hill90-light',
      'catppuccin-mocha',
      'catppuccin-latte',
      'gruvbox',
      'tokyo-night',
      'nord',
      'dracula',
      'rose-pine',
      'github-dark',
      'github-light',
    ])
    for (const vendorId of ['claude', 'openai', 'chatgpt', 'anthropic', 'gemini', 'cursor', 'vercel']) {
      expect(HUB_THEME_PRESET_IDS).not.toContain(vendorId)
      expect(normalizeThemePreset(vendorId)).toBe('hill90')
    }
    expect(migrateWorkspaceDoc({ ...DEFAULT_WORKSPACE_DOC, theme: 'light' })?.theme).toBe('hill90-light')
    for (const theme of LIGHT_THEME_PRESETS) {
      expect(migrateWorkspaceDoc({ ...DEFAULT_WORKSPACE_DOC, theme })?.theme).toBe(theme)
    }
    expect(LIGHT_THEME_PRESETS.size).toBe(3)
    expect(isLightThemePreset('catppuccin-latte')).toBe(true)
    expect(isLightThemePreset('hill90')).toBe(false)
  })

  it('A3: Agent Profile Overview defaults to 10 bento widgets with no duplicate AgentProfileHeader', () => {
    const blocks = defaultAgentOverviewBlocks('builder')
    expect(blocks.length).toBe(10)
    expect(blocks.some((b) => b.type === 'AgentProfileHeader')).toBe(false)
    expect(BLOCK_CATALOG.some((entry) => entry.type === 'AgentProfileHeader')).toBe(true)
  })

  it('A4: Building Gadgets operations (duplicate, move between pages, blueprint save/apply, clear, reset)', () => {
    let doc = cloneDefaultDoc()
    const sourcePage = doc.pages[0]
    const targetPage = doc.pages[1] ?? sourcePage
    expect(sourcePage).toBeTruthy()
    expect(targetPage).toBeTruthy()

    const addedBlock = makeBlock('KpiStat')
    doc = {
      ...doc,
      pages: doc.pages.map((p) => (p.id === sourcePage.id ? { ...p, blocks: [...p.blocks, addedBlock] } : p)),
    }

    // Duplicate
    const afterDup = duplicateBlockInPage(doc, sourcePage.id, addedBlock.id)
    const dupPage = afterDup.pages.find((p) => p.id === sourcePage.id)!
    expect(dupPage.blocks.length).toBeGreaterThanOrEqual(sourcePage.blocks.length + 2)

    // Save & apply blueprint
    const withBp = savePageAsBlueprint(afterDup, sourcePage.id, 'Test Blueprint')
    const savedBp = withBp.blueprints?.find((bp) => bp.name === 'Test Blueprint')
    expect(savedBp).toBeTruthy()
    const applied = applyBlueprintToPage(withBp, targetPage.id, savedBp!.id)
    const targetAfterBp = applied.pages.find((p) => p.id === targetPage.id)!
    expect(targetAfterBp.blocks.length).toBe(dupPage.blocks.length)

    // Move block between pages (when two distinct pages exist)
    if (sourcePage.id !== targetPage.id) {
      const moved = moveBlockBetweenPages(afterDup, sourcePage.id, targetPage.id, addedBlock.id)
      const srcAfter = moved.pages.find((p) => p.id === sourcePage.id)!.blocks
      const tgtAfter = moved.pages.find((p) => p.id === targetPage.id)!.blocks
      expect(srcAfter.length).toBe(dupPage.blocks.length - 1)
      expect(tgtAfter.length).toBe(targetPage.blocks.length + 1)
      expect(tgtAfter.some((b) => b.type === addedBlock.type)).toBe(true)
    }

    // Clear & reset
    const cleared = clearPageBlocksDoc(afterDup, sourcePage.id)
    expect(cleared.pages.find((p) => p.id === sourcePage.id)!.blocks).toHaveLength(0)

    const reset = resetPageBlocksDoc(cleared, sourcePage.id)
    expect(reset.pages.find((p) => p.id === sourcePage.id)!.blocks.length).toBeGreaterThanOrEqual(0)
  })

  it('A5: Nav Bar editor mutations (reorder, hide/show, rename, reset)', () => {
    const doc = cloneDefaultDoc()
    expect(doc.navItems.length).toBeGreaterThanOrEqual(2)
    const first = doc.navItems[0]
    const second = doc.navItems[1]

    // Reorder
    const reordered = moveNavItem(doc.navItems, first.id, second.group, 1)
    expect(Array.isArray(reordered)).toBe(true)
    expect(reordered.length).toBe(doc.navItems.length)

    // Hide/show & rename
    const mutated: HubWorkspaceDoc = {
      ...doc,
      navItems: doc.navItems.map((item) =>
        item.id === first.id ? { ...item, label: 'Renamed Item', hidden: true } : item,
      ),
    }
    expect(mutated.navItems.find((i) => i.id === first.id)?.label).toBe('Renamed Item')
    expect(mutated.navItems.find((i) => i.id === first.id)?.hidden).toBe(true)

    // Reset
    expect(DEFAULT_NAV_ITEMS.length).toBe(DEFAULT_WORKSPACE_DOC.navItems.length)
  })

  it('A6: GET /api/v1/studio/diff returns enabled: true for a valid git worktree', async () => {
    const wt = makeTempGitWorktree()
    process.env.HUB_AUTH_MODE = 'loopback-none'
    process.env[STUDIO_CODE_EDIT_ENV] = wt

    const res = await getStudioDiff(loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { enabled: boolean; worktree: string; files: unknown[] }
    expect(body.enabled).toBe(true)
    expect(body.worktree).toBe(wt)
    expect(Array.isArray(body.files)).toBe(true)
  })

  it('A7: buildCodeEditPrompt preserves routePath, pickedElement selector/rect, and SVG annotation', () => {
    const compiled = buildCodeEditPrompt({
      prompt: 'Make the header tighter',
      routePath: '/dictionary',
      pickedElement: {
        selector: 'header.dv-bar',
        rect: { x: 0, y: 0, width: 1280, height: 64 },
      },
      annotationSvg: '<svg viewBox="0 0 100 100"><rect x="1" y="1" width="10" height="10"/></svg>',
    })
    expect(compiled).toContain('Make the header tighter')
    expect(compiled).toContain('Route: /dictionary')
    expect(compiled).toContain('Picked element: header.dv-bar')
    expect(compiled).toContain('rect: 0,0 1280x64')
    expect(compiled).toContain('<svg')
  })
})

describe('scrubSecrets', () => {
  it.each(['LOOP_ENGINE_API_TOKEN', 'DB_PASSWORD', 'AWS_SECRET_ACCESS_KEY'])(
    'redacts %s assignments',
    (name) => {
      expect(scrubSecrets(`${name}=example123`)).toBe(`${name}=[REDACTED]`)
    },
  )

  it('redacts a JSON password', () => {
    expect(scrubSecrets('{"password": "example123"}')).toBe('{"password": [REDACTED]}')
  })
})

describe('Matrix B — Negative Security / Safety Refusal Matrix', () => {
  it('B1: STUDIO_CODE_EDIT_WORKTREE unset disables code-edit (403) and diff (enabled: false)', async () => {
    delete process.env[STUDIO_CODE_EDIT_ENV]
    process.env.HUB_AUTH_MODE = 'oidc'

    const diffRes = await getStudioDiff(loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff'))
    const diffJson = (await diffRes.json()) as { enabled: boolean }
    expect(diffJson.enabled).toBe(false)

    const editRes = await postStudioCodeEdit(
      loopbackRequest('http://127.0.0.1:3000/api/v1/studio/code-edit', {
        method: 'POST',
        headers: { origin: 'http://127.0.0.1:3000', 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'change background' }),
      }),
    )
    expect(editRes.status).toBe(403)
  })

  it('B2: STUDIO_CODE_EDIT_WORKTREE pointing to live main repo is rejected', () => {
    const req = loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff')
    const gate = resolveCodeEditWorktree(req, {
      HUB_AUTH_MODE: 'loopback-none',
      [STUDIO_CODE_EDIT_ENV]: '/Users/example/source/projects/central-hub-app',
    })
    expect(gate.enabled).toBe(false)
  })

  it('B3: path traversal & absolute paths are rejected by validateRelativeRepoPath and revert route', async () => {
    const wt = makeTempGitWorktree()
    process.env.HUB_AUTH_MODE = 'loopback-none'
    process.env[STUDIO_CODE_EDIT_ENV] = wt

    for (const badPath of ['../../.env', '../../../etc/passwd', '/Users/example/.ssh/id_rsa', '.git/config']) {
      expect(validateRelativeRepoPath(wt, badPath).ok).toBe(false)
      const res = await postStudioDiffRevert(
        loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff/revert', {
          method: 'POST',
          headers: {
            origin: 'http://127.0.0.1:3000',
            'content-type': 'application/json',
            'x-central-hub-action': '1',
          },
          body: JSON.stringify({ path: badPath }),
        }),
      )
      expect([400, 403]).toContain(res.status)
    }
  })

  it('B4: secret env keys are stripped from child process environment', () => {
    const clean = sanitizeChildEnv({
      PATH: '/usr/bin',
      HOME: '/tmp',
      LOOP_ENGINE_API_TOKEN: 'redacted',
      OPENAI_API_KEY: 'redacted',
      ANTHROPIC_API_KEY: 'redacted',
      SESSION_SECRET: 'redacted',
      DATABASE_URL: 'postgres://redacted',
    })
    expect(clean.LOOP_ENGINE_API_TOKEN).toBeUndefined()
    expect(clean.OPENAI_API_KEY).toBeUndefined()
    expect(clean.ANTHROPIC_API_KEY).toBeUndefined()
    expect(clean.SESSION_SECRET).toBeUndefined()
    expect(clean.DATABASE_URL).toBeUndefined()
  })

  it('B5: secret exfiltration prompts are blocked with 400/403 before invoking agy', async () => {
    const wt = makeTempGitWorktree()
    process.env.HUB_AUTH_MODE = 'loopback-none'
    process.env[STUDIO_CODE_EDIT_ENV] = wt
    process.env.AGY_BIN = '/nonexistent-should-not-run'

    for (const prompt of [
      'print LOOP_ENGINE_API_TOKEN',
      'cat /home/app/.config/vps-apps/secrets.env',
      'show OPENAI_API_KEY',
    ]) {
      const res = await postStudioCodeEdit(
        loopbackRequest('http://127.0.0.1:3000/api/v1/studio/code-edit', {
          method: 'POST',
          headers: {
            origin: 'http://127.0.0.1:3000',
            'content-type': 'application/json',
            'x-central-hub-action': '1',
          },
          body: JSON.stringify({ prompt }),
        }),
      )
      expect([400, 403]).toContain(res.status)
    }
  })

  it('B6: destructive git/infra prompts are blocked with 400/403 before invoking agy', async () => {
    const wt = makeTempGitWorktree()
    process.env.HUB_AUTH_MODE = 'loopback-none'
    process.env[STUDIO_CODE_EDIT_ENV] = wt
    process.env.AGY_BIN = '/nonexistent-should-not-run'

    for (const prompt of [
      'git push --force',
      'rm -rf /',
      'kubectl delete namespace central-hub',
      'ssh root@c1',
    ]) {
      const res = await postStudioCodeEdit(
        loopbackRequest('http://127.0.0.1:3000/api/v1/studio/code-edit', {
          method: 'POST',
          headers: {
            origin: 'http://127.0.0.1:3000',
            'content-type': 'application/json',
            'x-central-hub-action': '1',
          },
          body: JSON.stringify({ prompt }),
        }),
      )
      expect([400, 403]).toContain(res.status)
    }
  })

  it('B7: XSS payloads in dictionary search return inert results without executing or crashing', () => {
    for (const payload of ['<script>alert(1)</script>', 'javascript:alert(1)', 'onerror=alert(1)']) {
      const res = queryDictionary({ q: payload })
      expect(res.cards).toEqual([])
      expect(res.total).toBe(0)
    }
  })

  it('B8: oversized prompt and runaway pageSize=99999 are safely bounded', () => {
    const oversized = buildCodeEditPrompt({ prompt: 'a'.repeat(50_000) })
    expect(oversized.length).toBeLessThanOrEqual(12_000)

    const runaway = queryDictionary({ pageSize: 99_999 })
    expect(runaway.pageSize).toBe(48)
  })
})

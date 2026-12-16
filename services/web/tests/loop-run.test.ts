import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

let cfg: string, memd: string
const t0 = new Date('2026-11-29T12:00:00Z')
const at = (m: number) => new Date(t0.getTime() + m * 60000)

beforeEach(() => {
  vi.resetModules()
  cfg = mkdtempSync(path.join(tmpdir(), 'loopcfg-')); memd = mkdtempSync(path.join(tmpdir(), 'loopmem-'))
  writeFileSync(path.join(cfg, 'projects.json'), JSON.stringify({ projects: { demo: { trigger: 'trig_01ABCDEFGHJKLMNOP' } } }))
  writeFileSync(path.join(cfg, 'token-demo'), 'sk-ant-oat01-' + 'x'.repeat(30) + '\n')
  process.env.HUB_LOOP_DIR = cfg; process.env.HUB_LOOP_STATE_DIR = memd
  process.env.HUB_NOTEBOOK_DIR = path.resolve('tests/fixtures/loop-board'); process.env.HUB_ALLOW_OPEN_DATA = 'yes'; process.env.HUB_LOOP_TASK_DIR = 'tasks'
})
afterEach(() => { for (const k of ['HUB_LOOP_DIR', 'HUB_LOOP_STATE_DIR', 'HUB_NOTEBOOK_DIR', 'HUB_ALLOW_OPEN_DATA', 'HUB_LOOP', 'HUB_AUTH', 'HUB_LOOP_TASK_DIR']) delete process.env[k] })

describe('the loop runner', () => {
  it('is off unless HUB_LOOP=on and sign-in is on', async () => {
    const m = await import('../src/lib/loop-run')
    expect(m.enabled()).toBe(false)
    process.env.HUB_LOOP = 'on'; expect(m.enabled()).toBe(false)
    process.env.HUB_AUTH = 'oidc'; expect(m.enabled()).toBe(true)
  })
  it('reads the board from the notebook folder, wakes the project once with the token as a header, and waits for the gap', async () => {
    const m = await import('../src/lib/loop-run')
    const calls: { url: string; init: RequestInit }[] = []
    const f = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return { ok: true } }) as unknown as typeof fetch
    const a = await m.tick(t0, f)
    expect(a).toEqual(['loop: woke demo for claim TASK-9001: sent'])
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOP/fire')
    expect((calls[0].init.headers as Record<string, string>).Authorization).toMatch(/^Bearer sk-ant-oat01-/)
    expect(JSON.stringify(a)).not.toContain('sk-ant')
    expect(await m.tick(at(10), f)).toEqual([])
    expect(calls.length).toBe(1)
    expect((await m.tick(at(30), f))[0]).toContain('woke demo')
    expect(JSON.parse(readFileSync(path.join(memd, 'loop.json'), 'utf8')).rings.demo.fires.length).toBe(2)
  })
  it('in dry-run it logs what it would wake, calls nothing and writes no memory', async () => {
    process.env.HUB_LOOP = 'dry-run'; process.env.HUB_AUTH = 'oidc'
    const m = await import('../src/lib/loop-run')
    expect(m.enabled()).toBe(true)
    const f = (async () => { throw new Error('called') }) as unknown as typeof fetch
    expect(await m.tick(t0, f)).toEqual(['loop: dry-run: would wake demo for claim TASK-9001'])
    expect(() => readFileSync(path.join(memd, 'loop.json'), 'utf8')).toThrow()
  })
  it('a refused wake is logged and still counts as a try; a project with no token is not woken', async () => {
    const m = await import('../src/lib/loop-run')
    const f = (async () => ({ ok: false })) as unknown as typeof fetch
    expect((await m.tick(t0, f))[0]).toContain('refused or no answer')
    writeFileSync(path.join(cfg, 'token-demo'), '')
    expect(await m.tick(at(60), f)).toEqual(['loop: no project has a trigger and a token'])
  })
  it('start logs the unconfigured idle line once across repeated ticks and logs again after state changes', async () => {
    vi.useFakeTimers()
    try {
      process.env.HUB_LOOP = 'dry-run'; process.env.HUB_AUTH = 'oidc'
      writeFileSync(path.join(cfg, 'token-demo'), '')
      const m = await import('../src/lib/loop-run')
      const lines: string[] = []
      const stop = m.start((line) => lines.push(line))
      try {
        await vi.advanceTimersByTimeAsync(0)
        expect(lines).toEqual(['loop: no project has a trigger and a token'])
        await vi.advanceTimersByTimeAsync(120000 * 3)
        expect(lines).toEqual(['loop: no project has a trigger and a token'])
        writeFileSync(path.join(cfg, 'token-demo'), 'sk-ant-oat01-' + 'x'.repeat(30) + '\n')
        await vi.advanceTimersByTimeAsync(120000)
        expect(lines).toEqual([
          'loop: no project has a trigger and a token',
          'loop: dry-run: would wake demo for claim TASK-9001',
        ])
        writeFileSync(path.join(cfg, 'token-demo'), '')
        await vi.advanceTimersByTimeAsync(120000)
        expect(lines).toEqual([
          'loop: no project has a trigger and a token',
          'loop: dry-run: would wake demo for claim TASK-9001',
          'loop: no project has a trigger and a token',
        ])
        await vi.advanceTimersByTimeAsync(120000)
        expect(lines.length).toBe(3)
      } finally {
        stop()
      }
    } finally {
      vi.useRealTimers()
    }
  })
})

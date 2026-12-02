import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { getWork, parseWork } from '@/lib/work'

const NOW = Date.parse('2026-11-29T21:00:00Z')
const file = (extra: object = {}) => JSON.stringify({
  generatedAt: '2026-11-29T20:50:00Z', snapshotReadAt: '2026-11-29T20:40:27Z',
  findings: [{ kind: 'stalled', node: 'cmsg_x', what: 'done for 800 min while it holds 8 open item(s)', fix: 'coordinator: reassign', token: 'sk-secret' }],
  items: [
    { id: 'C001', kind: 'ask item', title: 'Memory files', state: 'open', layer: '', workstream: 'D', owners: [{ id: 'cmsg_x', title: 'Clean up memory', state: 'done', resolved: false, secret: 'sk-secret' }], nextStep: 'sort', gates: ['jon:a'], token: 'sk-secret' },
    { id: 'L1.1', kind: 'plan step', title: 'Harness', state: 'open', layer: 'L1', workstream: '', owners: [], nextStep: '', gates: [] },
    'not an item',
  ],
  gates: [{ id: 'jon:a', card: 'Tap a' }],
  tasks: [{ id: 'TASK-0900', title: 'Do a thing', project: 'harness-lab', state: 'doing', owner: 'lab worker', updated: '2026-11-29', landed: '', token: 'sk-secret' }, 'nope'], ...extra })

describe('work graph view (spec 0012)', () => {
  afterEach(() => { delete process.env.HUB_NOTEBOOK_DIR; delete process.env.HUB_WORK_FILE; delete process.env.HUB_ALLOW_OPEN_DATA; delete process.env.HUB_AUTH })
  it('keeps only known fields with checked types, and drops records that are not items', () => {
    const r = parseWork(file(), NOW)
    if (!r.connected) throw new Error('expected connected')
    expect(r.graph.items.map((i) => i.id)).toEqual(['C001', 'L1.1'])
    expect(r.graph.items[0].owners).toEqual([{ id: 'cmsg_x', title: 'Clean up memory', state: 'done', resolved: false }])
    expect(r.graph.findings[0]).toEqual({ kind: 'stalled', node: 'cmsg_x', what: 'done for 800 min while it holds 8 open item(s)', fix: 'coordinator: reassign' })
    expect(r.graph.tasks).toEqual([{ id: 'TASK-0900', title: 'Do a thing', project: 'harness-lab', state: 'doing', owner: 'lab worker', updated: '2026-11-29', landed: '' }])
    expect(JSON.stringify(r)).not.toContain('sk-secret')
  })
  it('says how old the snapshot is and when it is old', () => {
    const fresh = parseWork(file(), NOW); const old = parseWork(file(), NOW + 3600_000)
    expect(fresh.connected && fresh.graph.ageSeconds).toBe(1173)
    expect(fresh.connected && fresh.graph.stale).toBe(false)
    expect(old.connected && old.graph.stale).toBe(true)
  })
  it('a file that is not JSON or has no items or time says so instead of showing anything', () => {
    expect(parseWork('nope', NOW)).toEqual({ connected: false, reason: expect.stringContaining('not valid JSON') })
    expect(parseWork('{"items":[]}', NOW)).toEqual({ connected: false, reason: expect.stringContaining('no items or snapshot time') })
  })
  it('reads the file from the notebook folder, and is closed while sign-in is off', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nb-')); const d = path.join(dir, 'data'); mkdirSync(d, { recursive: true })
    writeFileSync(path.join(d, 'work-graph.json'), file())
    process.env.HUB_NOTEBOOK_DIR = dir; process.env.HUB_WORK_FILE = 'data/work-graph.json'
    expect(getWork(NOW)).toEqual({ connected: false, reason: expect.stringContaining('sign-in is off') })
    process.env.HUB_AUTH = 'oidc'
    expect(getWork(NOW).connected).toBe(true)
    process.env.HUB_NOTEBOOK_DIR = path.join(dir, 'missing')
    expect(getWork(NOW)).toEqual({ connected: false, reason: expect.stringContaining('no work graph file') })
    delete process.env.HUB_NOTEBOOK_DIR
    expect(getWork(NOW)).toEqual({ connected: false, reason: expect.stringContaining('no notebook is connected') })
    process.env.HUB_NOTEBOOK_DIR = dir; process.env.HUB_WORK_FILE = '../outside.json'
    expect(getWork(NOW)).toEqual({ connected: false, reason: expect.stringContaining('inside the notebook folder') })
    delete process.env.HUB_WORK_FILE
    expect(getWork(NOW)).toEqual({ connected: false, reason: expect.stringContaining('HUB_WORK_FILE') })
  })
})

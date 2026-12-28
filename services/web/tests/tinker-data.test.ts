import { expect, it, vi } from 'vitest'
import { loadTinkerLiveData } from '@/lib/tinker-data'

const read = vi.hoisted(() => vi.fn())
vi.mock('@/app/workbench-view', () => ({ harnessWorkersView: read, workbenchView: async () => null }))
vi.mock('@/app/runs/control', () => ({ viewGraphs: async () => null }))
vi.mock('@/lib/hub', () => ({ hub: () => ({
  getAgents: async () => [], runs: { list: async () => null },
  facts: { stats: async () => null }, notebook: { state: async () => null },
}) }))

const worker = { worker_id: 'worker-1', display_name: 'Worker One', state: 'online', harnesses: ['antigravity'] }
it('counts distinct connected workers without inventing running loops', async () => {
  read.mockResolvedValueOnce({ workers: [worker, worker, { ...worker, worker_id: 'worker-2', state: 'busy' }] })
  const data = await loadTinkerLiveData()
  expect(data).toMatchObject({ configuredAgents: 2, onlineWorkers: 2, runningAgents: 0 })
  expect(data.agents[0]).toEqual({ harnessWorker: true, id: 'worker-1', name: 'Worker One', role: 'Harness worker · Antigravity', status: 'online' })
})

it('adds nothing on stale, offline, empty or failed reads', async () => {
  for (const state of ['stale', 'offline']) read.mockResolvedValueOnce({ workers: [{ ...worker, state }] })
  read.mockResolvedValueOnce({ workers: [] }).mockRejectedValueOnce(new Error('unavailable'))
  for (let i = 0; i < 4; i++) {
    expect(await loadTinkerLiveData()).toMatchObject({ configuredAgents: 0, onlineWorkers: 0, agents: [] })
  }
})

import { expect, it } from 'vitest'
import { jobOut, workerOut, queueOut, workersOut } from '@/lib/harness-workers'
import { checkBaseUrl, WORKER_HARNESSES } from '@/lib/workbench-control'

const time = '2026-01-01T00:00:00Z'
const harnesses = ['claude-acpx', 'codex-acpx', 'gemini-acpx', 'antigravity', 'hermes', 'openclaw', 'claude-code', 'codex']
const worker = {
  worker_id: 'agent-box-1', display_name: 'Worker One', host_label: 'worker-host-1',
  harnesses, status: 'online', state: 'online', active_job_id: null,
  last_heartbeat_at: time, heartbeat_age_seconds: 4, created_at: time, updated_at: time,
}
const queue = { queued: 8, claimed: 0, running: 0, by_harness: Object.fromEntries(harnesses.map(h => [h, 1])) }
const response = { workers: [worker], online: 1, count: 1, stale_after_seconds: 90, queue }

it('preserves mixed worker registrations and every queue bucket and allows all 8 provider URLs', () => {
  expect(WORKER_HARNESSES).toEqual(harnesses)
  expect(workerOut(worker)).toEqual(worker)
  expect(queueOut(queue)).toEqual(queue)
  expect(workersOut(response)).toEqual(response)
  for (const h of harnesses) expect(checkBaseUrl('acpx_harness', 'acpx://' + h)).toBe('acpx://' + h)
  expect(() => checkBaseUrl('acpx_harness', 'acpx://bogus')).toThrow()
})

it('rejects unknown dispatch names anywhere in the response', () => {
  const invalid = { ...worker, harnesses: ['antigravity', 'unknown'] }
  const badQueue = { ...queue, by_harness: { unknown: 1 } }
  expect(workerOut(invalid)).toBeNull()
  expect(queueOut(badQueue)).toBeNull()
  expect(workersOut({ ...response, workers: [invalid] })).toBeNull()
  expect(workersOut({ ...response, queue: badQueue })).toBeNull()
})

it('checks job dispatch independently of provider URLs', () => {
  const job = {
    job_id: 'hj-12345678', job_kind: 'chat', agent_id: 'builder', thread_id: null, run_id: null, step_id: null,
    status: 'running', prompt_chars: 10, result_text: null, error_text: null, tokens_in: 0, tokens_out: 0,
    context: { skills_injected: 0, facts_injected: 0, ontology_version: '2.0', skills: [], model_hint: null },
    duration_ms: 0, claimed_by: worker.worker_id, progress_note: null, lease_expires_at: time,
    heartbeat_at: time, created_at: time, updated_at: time, completed_at: null,
  }
  for (const harness of harnesses) expect(jobOut({ ...job, harness })).toEqual({ ...job, harness })
  expect(jobOut({ ...job, harness: 'unknown' })).toBeNull()
})

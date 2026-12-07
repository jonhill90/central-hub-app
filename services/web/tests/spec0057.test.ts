import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { runMessage, type RunEvent, type RunSummary } from '@/lib/runs'
import { EVENTS_SQL } from '@/lib/runs-pg'
import { fromRunDetail, messageText } from '@/lib/hub-activity-stream'

// Spec 0057 (RT-COMMUNICATION): an agent_message event on a run's timeline is a typed message between two runs; the
// run detail reads its body (the runs, agents, channel, type and summary; never the payload), /runs/[runId] names the
// exchange and the activity stream draws it as coordination between the two agents.

const BODY = { direction: 'out', message_id: 'msg-' + 'a'.repeat(24), from_run_id: 'dag-api', to_run_id: 'dag-ui', from_agent: 'builder',
  to_agent: 'reviewer', channel: 'schema', message_type: 'request', summary: 'the tag column is provenance_tag' }
const RUN: RunSummary = { run_id: 'dag-api', graph_id: 'pr-review-loop/v1', status: 'DELIVERED', final_node: 'deliver_pr', total_tokens_in: 0,
  total_tokens_out: 0, created_at: '2026-12-06T10:00:00.000000Z', updated_at: '2026-12-06T10:01:00.000000Z', finished_at: null, receipt_sha256: null }

describe('agent messages on a run\'s timeline (spec 0057)', () => {
  it('reads an agent_message event\'s body into the run\'s events and nothing else\'s', () => {
    expect(EVENTS_SQL).toContain("CASE WHEN kind = 'agent_message' THEN body END AS body")
    expect(runMessage('agent_message', { ...BODY, payload: { secret: 'never read' } })).toEqual(BODY)
    expect(runMessage('agent_message', { ...BODY, summary: 'x'.repeat(500) })?.summary).toHaveLength(200)
    expect(runMessage('steer', BODY)).toBeUndefined()
    expect(runMessage('agent_message', { ...BODY, direction: 'sideways' })).toBeUndefined()
    expect(runMessage('agent_message', null)).toBeUndefined()
    const spec = parse(readFileSync('openapi/hub-api.yaml', 'utf8'))
    const event = spec.components.schemas.RunEvent
    expect(event.properties.kind.enum).toContain('agent_message')
    expect(Object.keys(event.properties.message.properties).sort()).toEqual(Object.keys(BODY).sort())
    expect(event.required).not.toContain('message')
  })
  it('draws an exchange between two runs on the activity stream and the run page', () => {
    const events: RunEvent[] = [
      { kind: 'agent_message', node_id: null, step_index: null, created_at: '2026-12-06T10:00:30.000000Z', message: BODY as RunEvent['message'] },
      { kind: 'agent_message', node_id: null, step_index: null, created_at: '2026-12-06T10:00:40.000000Z',
        message: { ...BODY, direction: 'ack', from_run_id: 'dag-ui', to_run_id: 'dag-api', from_agent: null, to_agent: null, message_type: null, summary: null } },
    ]
    const drawn = fromRunDetail({ run: RUN, steps: [], events })
    expect(drawn.map((e) => e.kind)).toEqual(['agent_coordination', 'agent_coordination'])
    expect(drawn[0]).toMatchObject({ agent: 'builder', peer: 'reviewer', target: 'dag-ui', runId: 'dag-api', source: 'loop.run_events' })
    expect(drawn[0].label).toBe('pr-review-loop/v1 sent a request on schema: the tag column is provenance_tag to run dag-ui')
    expect(drawn[1].label).toBe('pr-review-loop/v1 acknowledged a message from run dag-ui on schema')
    expect(new Set(drawn.map((e) => e.id)).size).toBe(2)
    expect(messageText(BODY as NonNullable<RunEvent['message']>)).toBe('sent request to run dag-ui on schema (builder → reviewer)')
  })
})

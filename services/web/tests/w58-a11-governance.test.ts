import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { GET as getAntiResume, POST as postAntiResume } from '@/app/api/v1/agents/[agentId]/anti-resume/route'
import { GET as getPeerReviews, POST as postPeerReviews } from '@/app/api/v1/agents/[agentId]/peer-reviews/route'
import { GET as getChannels, PUT as putChannels } from '@/app/api/v1/agents/[agentId]/channels/route'
import { GET as getEmergencyStop, POST as postEmergencyStop } from '@/app/api/v1/agents/[agentId]/emergency-stop/route'
import { POST as postPreflight } from '@/app/api/v1/agents/[agentId]/preflight/route'

const WEB_ROOT = resolve(__dirname, '..')
const ctx = (agentId = 'coder-a') => ({ params: Promise.resolve({ agentId }) })

describe('W58-S1a A11 governance proxy routes (unconfigured)', () => {
  const prevUrl = process.env.LOOP_ENGINE_URL

  beforeEach(() => {
    delete process.env.LOOP_ENGINE_URL
  })

  afterEach(() => {
    if (prevUrl === undefined) delete process.env.LOOP_ENGINE_URL
    else process.env.LOOP_ENGINE_URL = prevUrl
  })

  it('returns honest empty arrays on GET when loop-engine is unconfigured', async () => {
    const req = new NextRequest('http://localhost/api/v1/agents/coder-a/anti-resume')
    const ar = await (await getAntiResume(req, ctx())).json()
    expect(ar).toMatchObject({ agent_id: 'coder-a', items: [], count: 0, configured: false })

    const pr = await (await getPeerReviews(req, ctx())).json()
    expect(pr).toMatchObject({ agent_id: 'coder-a', reviews: [], count: 0, configured: false })

    const ch = await (await getChannels(req, ctx())).json()
    expect(ch).toMatchObject({ agent_id: 'coder-a', channels: [], count: 0, configured: false })

    const st = await (await getEmergencyStop(req, ctx())).json()
    expect(st).toMatchObject({ agent_id: 'coder-a', state: 'running', configured: false })
  })

  it('returns 503 on mutations when loop-engine is unconfigured', async () => {
    const postReq = new NextRequest('http://localhost/api/v1/agents/coder-a/emergency-stop', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ state: 'pause' }),
    })
    expect((await postEmergencyStop(postReq, ctx())).status).toBe(503)
    expect((await postAntiResume(postReq, ctx())).status).toBe(503)
    expect((await postPeerReviews(postReq, ctx())).status).toBe(503)
    expect((await putChannels(postReq, ctx())).status).toBe(503)
    expect((await postPreflight(postReq, ctx())).status).toBe(503)
  })
})

describe('W58-S1a UI wiring and zero-hex rule', () => {
  it('removes simulation placeholders from AgentAccessTab and wires live endpoints', () => {
    const src = readFileSync(resolve(WEB_ROOT, 'src/components/agent-profiles/AgentAccessTab.tsx'), 'utf-8')
    expect(src).not.toContain('This changes the profile view only. No runtime is signalled.')
    expect(src).not.toContain('Simulated and non-mutating. It repeats the recorded results and probes nothing.')
    expect(src).toContain('/emergency-stop')
    expect(src).toContain('/preflight')
    expect(src).toContain('/channels')
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })

  it('wires anti-resume and peer-reviews endpoints in AgentExperienceTab', () => {
    const src = readFileSync(resolve(WEB_ROOT, 'src/components/agent-profiles/AgentExperienceTab.tsx'), 'utf-8')
    expect(src).toContain('/anti-resume')
    expect(src).toContain('/peer-reviews')
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})

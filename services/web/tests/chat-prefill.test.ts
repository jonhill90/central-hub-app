// @vitest-environment jsdom
// Spec 0134: /chat?q= fills the composer and sends nothing.
import { act, createElement, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Chat from '@/app/chat/page'
import { TinkerChat } from '@/components/TinkerChat'

vi.mock('@/app/workbench-view', () => ({ workbenchView: async () => null }))
vi.mock('@/app/runs/control', () => ({ controlAllowed: async () => false }))

const AGENT = { id: 'a1', name: 'Agent One', role: 'agent', model: 'claude-subscription', status: 'idle' as const }

/** The initialPrompt the page hands to TinkerChat for this query string. */
async function promptFor(q: string | string[] | undefined): Promise<string | undefined> {
  const page = (await Chat({ searchParams: Promise.resolve({ q }) })) as ReactElement<{ children: ReactElement<{ initialPrompt?: string }>[] }>
  return page.props.children.find((c) => c.type === TinkerChat)!.props.initialPrompt
}

describe('/chat?q=', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('takes the first q, cut to 500 characters', async () => {
    expect(await promptFor(['first', 'second'])).toBe('first')
    expect(await promptFor('x'.repeat(900))).toHaveLength(500)
    expect(await promptFor(undefined)).toBeUndefined()
  })
  it('fills the composer as plain text and sends nothing', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const requests: string[] = []
    vi.stubGlobal('fetch', async (_: unknown, init?: RequestInit) => {
      requests.push(init?.method ?? 'GET')
      return new Response('{}', { status: 503 })
    })
    Element.prototype.scrollTo = () => {}
    const prompt = 'Summarize <img src=x> notes'
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => root.render(createElement(TinkerChat, { agents: [AGENT], liveControl: true, initialPrompt: prompt })))
    expect(host.querySelector<HTMLTextAreaElement>('.tkr-composer textarea')!.value).toBe(prompt)
    expect(host.querySelector('img[src="x"]')).toBeNull()
    expect(requests.filter((m) => m !== 'GET')).toEqual([])
    await act(async () => root.unmount())
    host.remove()
  })
})

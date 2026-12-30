import { describe, expect, it } from 'vitest'
import {
  extractReactComponentHint,
  formatPickedElementHumanLabel,
  isValidReactComponentName,
} from '@/components/studio/FloatingStudioDock'
import { extractAgentReplyText, parseAgentStreamReply } from '@/components/agent-profiles/agyClient'

describe('Studio Dock human-readable labels', () => {
  it('rejects minified or numeric React component names', () => {
    for (const bad of ['', null, undefined, '0', '1', 'a', 'e', 't', 'A', 'Ab', '0Component']) {
      expect(isValidReactComponentName(bad)).toBe(false)
    }
    expect(isValidReactComponentName('StatCard')).toBe(true)
    expect(isValidReactComponentName('Platform_Health')).toBe(true)
  })

  it('extractReactComponentHint skips minified fiber names and finds unminified parents', () => {
    const makeFn = (name: string) => Object.defineProperty(() => null, 'name', { value: name })
    const fakeEl = {
      __reactFiber$abc: {
        type: makeFn('0'),
        return: {
          type: makeFn('a'),
          return: {
            type: makeFn('PlatformHealthCard'),
            return: null,
          },
        },
      },
    } as unknown as HTMLElement

    expect(extractReactComponentHint(fakeEl)).toBe('PlatformHealthCard')
  })

  it('extractReactComponentHint returns null when only minified fiber names exist', () => {
    const makeFn = (name: string) => Object.defineProperty(() => null, 'name', { value: name })
    const fakeEl = {
      __reactFiber$xyz: {
        type: makeFn('0'),
        return: {
          type: makeFn('e'),
          return: null,
        },
      },
    } as unknown as HTMLElement

    expect(extractReactComponentHint(fakeEl)).toBeNull()
  })

  it('formatPickedElementHumanLabel never displays "0" and falls back to human text', () => {
    const label = formatPickedElementHumanLabel({
      tag: 'div',
      selector: 'div.sfh-head.hub-pick-highlight',
      componentName: '0',
      text: 'Platform Health',
      label: 'Platform Health',
    })
    expect(label).toBe('Platform Health')
    expect(label).not.toBe('0')

    const withComponent = formatPickedElementHumanLabel({
      tag: 'div',
      selector: 'div.sfh-head',
      componentName: 'HealthCard',
      text: 'Platform Health',
    })
    expect(withComponent).toBe('HealthCard "Platform Health"')
  })

  it('formatPickedElementHumanLabel never leaks text for [REDACTED] vault elements', () => {
    const label = formatPickedElementHumanLabel({
      tag: 'div',
      selector: 'div[data-testid="vault-revealed-value"]',
      componentName: 'VaultSecret',
      label: '[REDACTED]',
      text: '[REDACTED]',
    })
    expect(label).toBe('[REDACTED]')
  })
})

describe('agy NDJSON reply extraction', () => {
  it('strips init/tool_use/tool_result/thinking events and returns assistant message text', () => {
    const raw = [
      '{"event":"init","conversation_id":"101d2ff4-0000-0000-0000-000000000000","init":{"cwd":"/tmp/acpx-worker-jic1oi8j","tools":["read_file"]}}',
      '{"event":"thinking","text":"Let me check the page"}',
      '{"event":"tool_use","name":"read_file","input":{"path":"a.ts"}}',
      '{"event":"tool_result","output":"ok"}',
      '{"event":"message","message":{"role":"assistant","content":"The dashboard has 3 widgets online."}}',
    ].join('\n')

    const extracted = extractAgentReplyText(raw)
    expect(extracted).toBe('The dashboard has 3 widgets online.')
    expect(extracted).not.toContain('"event":"init"')
  })

  it('extracts result event text when no message event is present', () => {
    const raw = [
      '{"event":"init","conversation_id":"abc"}',
      '{"event":"result","result":"All services healthy."}',
    ].join('\n')

    expect(extractAgentReplyText(raw)).toBe('All services healthy.')
  })

  it('returns empty string when only init metadata is present', () => {
    const raw = '{"event":"init","conversation_id":"101d2ff4","init":{"cwd":"/tmp/work","tools":[]}}'
    expect(extractAgentReplyText(raw)).toBe('')
  })

  it('passes plain text replies through unchanged', () => {
    expect(extractAgentReplyText('Hello from agy!')).toBe('Hello from agy!')
  })

  it('preserves plain text replies containing JSON objects', () => {
    const raw = 'Use this config:\n```json\n{"type":"object","properties":{}}\n```\nThen restart.'
    expect(extractAgentReplyText(raw)).toBe(raw)
  })

  it('surfaces standalone NDJSON error events as errors', () => {
    const raw = [
      '{"event":"init","conversation_id":"abc"}',
      '{"event":"error","message":"quota exceeded"}',
    ].join('\n')
    expect(parseAgentStreamReply(raw).error).toBe('quota exceeded')
  })

  it('surfaces NDJSON error events even after partial assistant text', () => {
    const raw = [
      '{"event":"init","conversation_id":"abc"}',
      '{"event":"message","message":{"role":"assistant","content":"Working on it..."}}',
      '{"event":"error","error":{"message":"rate limit hit"}}',
    ].join('\n')
    const parsed = parseAgentStreamReply(raw)
    expect(parsed.error).toBe('rate limit hit')
    expect(parsed.text).toBe('Working on it...')
  })
})

import { describe, expect, it } from 'vitest'
import { spec } from './schema'

const CONTROL = ['/api/v1/runs/{runId}/approve', '/api/v1/runs/{runId}/fork', '/api/v1/runs/{runId}/resume', '/api/v1/runs/{runId}/steer']
// Spec 0035: the workbench's paths and the methods of each.
const WORKBENCH: Record<string, string[]> = {
  '/api/v1/workbench/agents': ['get', 'post'],
  '/api/v1/workbench/agents/{agentId}': ['get', 'put', 'delete'],
  '/api/v1/workbench/providers': ['get', 'post'],
  '/api/v1/workbench/providers/{providerId}': ['put', 'delete'],
  '/api/v1/workbench/providers/{providerId}/test': ['post'],
  '/api/v1/workbench/models': ['get', 'post'],
  '/api/v1/workbench/models/{modelId}': ['patch', 'delete'],
  '/api/v1/workbench/usage': ['get'],
  // Spec 0038.
  '/api/v1/workbench/chat': ['post'],
  // Spec 0039: the task board.
  '/api/v1/workbench/tasks': ['get', 'post'],
  '/api/v1/workbench/tasks/{taskId}': ['get', 'patch'],
  '/api/v1/workbench/tasks/{taskId}/claim': ['post'],
  '/api/v1/workbench/tasks/{taskId}/release': ['post'],
  '/api/v1/workbench/tasks/{taskId}/handoff': ['post'],
  '/api/v1/workbench/tasks/{taskId}/comment': ['post'],
  // Spec 0041: the knowledge graph.
  '/api/v1/workbench/ontology': ['get'],
  '/api/v1/workbench/facts': ['get', 'post'],
  // Spec 0042: connectors, installed plugins, the marketplace and an agent's box spec.
  '/api/v1/workbench/connectors': ['get', 'post'],
  '/api/v1/workbench/connectors/{connectorId}': ['patch', 'delete'],
  '/api/v1/workbench/connectors/{connectorId}/test': ['post'],
  '/api/v1/workbench/plugins': ['get', 'post'],
  '/api/v1/workbench/plugins/{pluginId}': ['patch', 'delete'],
  '/api/v1/workbench/marketplace': ['get'],
  '/api/v1/workbench/agents/{agentId}/box-spec': ['get'],
  // Spec 0043: /chat's threads.
  '/api/v1/workbench/chat/threads': ['get', 'post'],
  '/api/v1/workbench/chat/threads/{threadId}': ['get', 'patch'],
  // Spec 0044: the acpx workers and one harness job.
  '/api/v1/workbench/harness/workers': ['get'],
  '/api/v1/workbench/harness/jobs/{jobId}': ['get'],
  // Spec 0045: the write-only secret vault.
  '/api/v1/workbench/secrets/status': ['get'],
  '/api/v1/workbench/secrets': ['post'],
  '/api/v1/workbench/secrets/{namespace}/{slug}': ['delete'],
  // Spec 0046: an agent's live box, and a connector's actions.
  '/api/v1/workbench/boxes/status': ['get'],
  '/api/v1/workbench/boxes': ['get', 'post'],
  '/api/v1/workbench/boxes/{boxId}': ['get'],
  '/api/v1/workbench/boxes/{boxId}/exec': ['post'],
  '/api/v1/workbench/boxes/{boxId}/stop': ['post'],
  '/api/v1/workbench/connectors/{connectorId}/execute': ['post'],
  // Spec 0047: the scheduled loop triggers.
  '/api/v1/workbench/schedules': ['get', 'post'],
  '/api/v1/workbench/schedules/{scheduleId}': ['patch', 'delete'],
  '/api/v1/workbench/schedules/{scheduleId}/trigger': ['post'],
  // Spec 0049: the skill source registry.
  '/api/v1/workbench/skill-sources': ['get', 'post'],
  '/api/v1/workbench/skill-sources/{sourceId}': ['patch', 'delete'],
  // Spec 0050: the agent-box templates.
  '/api/v1/workbench/box-templates': ['get', 'post'],
  '/api/v1/workbench/box-templates/preview': ['post'],
  '/api/v1/workbench/box-templates/{templateId}': ['patch', 'delete'],
  // Spec 0058: a box's interactive terminal and watch view, behind HUB_ENABLE_BOX_TTY.
  '/api/v1/workbench/boxes/{boxId}/tty': ['post'],
  '/api/v1/workbench/boxes/{boxId}/tty/{sessionId}': ['get', 'post', 'delete'],
  '/api/v1/workbench/boxes/{boxId}/watch': ['get'],
  // Spec 0059: the connector approval queue, marketplace import and Paperclip's status.
  '/api/v1/workbench/approvals': ['get'],
  '/api/v1/workbench/approvals/{approvalId}/approve': ['post'],
  '/api/v1/workbench/approvals/{approvalId}/reject': ['post'],
  '/api/v1/workbench/marketplace/import': ['post'],
  '/api/v1/workbench/paperclip/status': ['get'],
  '/api/v1/workbench/paperclip/overview': ['get'],
  // Spec 0080: /studio's dashboards kept on the server.
  '/api/v1/studio/dashboards': ['get'],
  '/api/v1/studio/dashboards/{dashboardId}': ['get', 'put', 'delete'],
}

describe('openapi/hub-api.yaml', () => {
  it('is OpenAPI 3.1 and defines the read-only operations, the four loop control POSTs of spec 0025, the graph list of spec 0026, one graph of spec 0029, the workbench of spec 0035, its chat of spec 0038, the task board of spec 0039, the knowledge graph of spec 0041, the capabilities of spec 0042, the chat threads of spec 0043, the harness workers and jobs of spec 0044, the secret vault of spec 0045, the boxes and connector actions of spec 0046, the schedules of spec 0047, the skill sources of spec 0049, the box templates of spec 0050, the dictionary of spec 0055, the box terminal and watch view of spec 0058 and the approval queue, marketplace import and Paperclip status of spec 0059 and the notebook graph of spec 0066 and its taxonomy browse of spec 0134', () => {
    expect(spec.openapi).toMatch(/^3\.1\./)
    expect(Object.keys(spec.paths).sort()).toEqual(['/api/v1/agents', '/api/v1/capabilities', '/api/v1/catalog', '/api/v1/dictionary', '/api/v1/facts', '/api/v1/facts/stats', '/api/v1/notebook', '/api/v1/notebook/browse', '/api/v1/notebook/folder', '/api/v1/notebook/graph', '/api/v1/notebook/note', '/api/v1/notebook/search', '/api/v1/runs', '/api/v1/runs/graphs', '/api/v1/runs/graphs/{name}', ...CONTROL, '/api/v1/runs/{runId}', '/api/v1/systems/proxmox', '/api/v1/work', ...Object.keys(WORKBENCH)].sort())
    for (const [p, ops] of Object.entries(spec.paths)) {
      expect(Object.keys(ops), p).toEqual(WORKBENCH[p] ?? (p === '/api/v1/runs' ? ['get', 'post'] : CONTROL.includes(p) ? ['post'] : ['get']))
    }
  })
})

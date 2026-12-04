// The Hub API's operations, this app's checked copy of the OpenAPI file's paths for /harness (spec 0030). tests/harness.test.ts
// fails on any difference and prints the list to paste here. Not read at run time, so the page reads no file.
import type { ApiOperation } from './harness-catalog'

export const API_SURFACE: ApiOperation[] = [
  { method: "GET", path: "/api/v1/catalog", summary: "Areas and rooms", tier: "signed-in" },
  { method: "GET", path: "/api/v1/agents", summary: "Agent sheets as the ten-section view", tier: "signed-in" },
  { method: "GET", path: "/api/v1/notebook", summary: "Whether a notebook is connected, and how many notes it holds", tier: "signed-in" },
  { method: "GET", path: "/api/v1/notebook/folder", summary: "One folder of the notebook (the root when path is empty)", tier: "signed-in" },
  { method: "GET", path: "/api/v1/notebook/note", summary: "One note, its properties and its body as safe HTML", tier: "signed-in" },
  { method: "GET", path: "/api/v1/notebook/search", summary: "Notes whose title, tags, description or path match every word of q", tier: "signed-in" },
  { method: "GET", path: "/api/v1/systems/proxmox", summary: "The latest Proxmox snapshot the platform delivered, or why there is none", tier: "signed-in" },
  { method: "GET", path: "/api/v1/work", summary: "The work graph the agents' notebook built (open tasks, owners, stalls), or why there is none", tier: "signed-in" },
  { method: "GET", path: "/api/v1/facts", summary: "Facts from the agents' bi-temporal fact graph, each with its evidence, or why there is no graph (spec 0014)", tier: "signed-in" },
  { method: "GET", path: "/api/v1/facts/stats", summary: "Counts of the fact graph's entities, evidence and facts, or why there is no graph", tier: "signed-in" },
  { method: "GET", path: "/api/v1/runs", summary: "loop-engine's runs from schema loop, newest change first, or why there are none to read (spec 0022)", tier: "signed-in" },
  { method: "POST", path: "/api/v1/runs", summary: "Start a run of a graph in loop-engine's --graphs-dir, a dry run unless dry_run is false. Opt-in, admins only (spec 0025)", tier: "admin" },
  { method: "GET", path: "/api/v1/runs/graphs", summary: "The graph files in loop-engine's --graphs-dir that a run can start from (loop-engine GET /graphs). Read-only, any signed-in caller (spec 0026)", tier: "signed-in" },
  { method: "GET", path: "/api/v1/runs/graphs/{name}", summary: "One graph's entry, nodes, panels and edges, to draw it on /runs (loop-engine GET /graphs/<name>). Read-only, any signed-in caller (spec 0029)", tier: "signed-in" },
  { method: "GET", path: "/api/v1/runs/{runId}", summary: "One run with its newest steps and events, oldest first, or why there are none to read (spec 0022)", tier: "signed-in" },
  { method: "POST", path: "/api/v1/runs/{runId}/steer", summary: "A steer note for the run's next worker (loop-engine POST /runs/<id>/steer). Opt-in, admins only (spec 0025)", tier: "admin" },
  { method: "POST", path: "/api/v1/runs/{runId}/approve", summary: "YES or NO to a PAUSED_ASK run's question (loop-engine POST /runs/<id>/answer). Opt-in, admins only (spec 0025)", tier: "admin" },
  { method: "POST", path: "/api/v1/runs/{runId}/resume", summary: "Run an answered PAUSED_ASK or a FAILED run again, a dry run unless dry_run is false. Opt-in, admins only (spec 0025)", tier: "admin" },
]

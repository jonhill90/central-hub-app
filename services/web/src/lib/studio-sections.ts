/**
 * Semantic registry of editable Central Hub pages and logical sections for the
 * Stitch/Figma visual artboard canvas (`/studio`).
 *
 * ZERO CSS selectors, ZERO DOM scraping, ZERO runtime inspector overlays.
 * Agents receive only human-readable page/section intent + repo file hints.
 */

export type StudioViewport = 'desktop' | 'phone'

export interface StudioSection {
  id: string
  label: string
  description: string
  fileHints: readonly string[]
}

export interface StudioPageEntry {
  id: string
  label: string
  route: string
  description: string
  sections: readonly StudioSection[]
}

export interface StudioOptionDirection {
  id: 'a' | 'b' | 'c'
  shortLabel: string
  label: string
  direction: string
}

export const STUDIO_OPTION_DIRECTIONS: readonly StudioOptionDirection[] = [
  {
    id: 'a',
    shortLabel: 'Option A',
    label: 'Option A · Calmer',
    direction: 'Calmer visual hierarchy: reduce visual noise, widen breathing room, simplify secondary borders, and emphasize one clear primary action.',
  },
  {
    id: 'b',
    shortLabel: 'Option B',
    label: 'Option B · Compact',
    direction: 'Compact high-density layout: tighten vertical spacing, surface key metrics inline, and maximize scannable information above the fold.',
  },
  {
    id: 'c',
    shortLabel: 'Option C',
    label: 'Option C · Focused',
    direction: 'Focused task flow: spotlight the active primary task/content area, tuck supporting metadata into quiet secondary surfaces, and sharpen typography contrast.',
  },
] as const

export const STUDIO_VIEWPORTS: Record<StudioViewport, { label: string; width: number; height: number }> = {
  desktop: { label: 'Desktop', width: 1440, height: 900 },
  phone: { label: 'Phone', width: 390, height: 844 },
}

export const STUDIO_PAGES: readonly StudioPageEntry[] = [
  {
    id: 'home',
    label: 'Home',
    route: '/',
    description: 'Primary signal cockpit and live status overview',
    sections: [
      { id: 'whole', label: 'Whole page', description: 'Layout, spacing, and hierarchy across the entire page', fileHints: ['services/web/src/components/studio/HubPageView.tsx', 'services/web/src/components/control/SignalFirstHome.tsx'] },
      { id: 'header', label: 'Top Header', description: 'Page title, primary actions, and top navigation bar', fileHints: ['services/web/src/components/Shell.tsx'] },
      { id: 'status', label: 'Status Strip', description: 'Live system status pills and quick jump controls', fileHints: ['services/web/src/components/control/NowStrip.tsx'] },
      { id: 'main', label: 'Main Content', description: 'Primary signal cards, queues, and workspace body', fileHints: ['services/web/src/components/control/SignalFirstHome.tsx', 'services/web/src/components/control/DecisionCards.tsx'] },
      { id: 'systems', label: 'Live Systems', description: 'Widget grid and live telemetry cards', fileHints: ['services/web/src/components/studio/HubInlineWidgetGrid.tsx'] },
    ],
  },
  {
    id: 'chat',
    label: 'Chat',
    route: '/chat',
    description: 'Agent direct messaging and thread workspace',
    sections: [
      { id: 'whole', label: 'Whole page', description: 'Full chat layout, thread list, and composer', fileHints: ['services/web/src/app/chat/page.tsx'] },
      { id: 'header', label: 'Top Header', description: 'Active thread title, status, and thread controls', fileHints: ['services/web/src/components/Shell.tsx'] },
      { id: 'status', label: 'Status Strip', description: 'Agent availability and connection indicators', fileHints: ['services/web/src/app/chat/page.tsx'] },
      { id: 'main', label: 'Main Content', description: 'Message stream, bubbles, and prompt composer', fileHints: ['services/web/src/app/chat/page.tsx'] },
      { id: 'systems', label: 'Live Systems', description: 'Thread sidebar and attached tool context', fileHints: ['services/web/src/app/chat/page.tsx'] },
    ],
  },
  {
    id: 'work',
    label: 'Work',
    route: '/work',
    description: 'Active tasks, handoffs, and work queues',
    sections: [
      { id: 'whole', label: 'Whole page', description: 'Full work manager layout and columns', fileHints: ['services/web/src/components/studio/HubWorkManager.tsx'] },
      { id: 'header', label: 'Top Header', description: 'Filters, view tabs, and new work action', fileHints: ['services/web/src/components/studio/HubWorkManager.tsx'] },
      { id: 'status', label: 'Status Strip', description: 'Queue counts and active wave summary', fileHints: ['services/web/src/components/studio/HubWorkManager.tsx'] },
      { id: 'main', label: 'Main Content', description: 'Task cards, list rows, and detail drawer', fileHints: ['services/web/src/components/studio/HubWorkManager.tsx'] },
      { id: 'systems', label: 'Live Systems', description: 'Assignee status and dependency links', fileHints: ['services/web/src/components/studio/HubWorkManager.tsx'] },
    ],
  },
  {
    id: 'connect',
    label: 'Connect',
    route: '/connect/systems',
    description: 'Connected systems, packs, and integrations',
    sections: [
      { id: 'whole', label: 'Whole page', description: 'Full connected systems catalog and status grid', fileHints: ['services/web/src/app/connect/systems/page.tsx'] },
      { id: 'header', label: 'Top Header', description: 'Catalog heading and search/filter controls', fileHints: ['services/web/src/app/connect/systems/page.tsx'] },
      { id: 'status', label: 'Status Strip', description: 'Healthy vs degraded connection counts', fileHints: ['services/web/src/app/connect/systems/page.tsx'] },
      { id: 'main', label: 'Main Content', description: 'System cards, permissions, and setup states', fileHints: ['services/web/src/app/connect/systems/page.tsx'] },
      { id: 'systems', label: 'Live Systems', description: 'Runtime health checks and MCP endpoints', fileHints: ['services/web/src/app/connect/systems/page.tsx'] },
    ],
  },
  {
    id: 'profile',
    label: 'Profile',
    route: '/profile',
    description: 'Operator profile, preferences, and theme settings',
    sections: [
      { id: 'whole', label: 'Whole page', description: 'Full profile and preferences layout', fileHints: ['services/web/src/app/profile/page.tsx'] },
      { id: 'header', label: 'Top Header', description: 'Account identity and session status', fileHints: ['services/web/src/app/profile/page.tsx'] },
      { id: 'status', label: 'Status Strip', description: 'Active auth mode and role summary', fileHints: ['services/web/src/app/profile/page.tsx'] },
      { id: 'main', label: 'Main Content', description: 'Preference controls and display settings', fileHints: ['services/web/src/app/profile/page.tsx'] },
      { id: 'systems', label: 'Live Systems', description: 'Connected tokens and device sessions', fileHints: ['services/web/src/app/profile/page.tsx'] },
    ],
  },
] as const

export function findStudioPage(raw?: string | null): StudioPageEntry {
  const k = (raw ?? '').trim().toLowerCase()
  if (!k) return STUDIO_PAGES[0]
  return (
    STUDIO_PAGES.find((p) => p.id === k || p.route.toLowerCase() === k || p.label.toLowerCase() === k) ??
    STUDIO_PAGES[0]
  )
}

export function findStudioSection(page: StudioPageEntry, sectionId?: string | null): StudioSection {
  if (!sectionId) return page.sections[0]
  return page.sections.find((s) => s.id === sectionId) ?? page.sections[0]
}

export function buildVariantPrompt(args: {
  page: StudioPageEntry
  section: StudioSection
  direction: StudioOptionDirection
  userPrompt: string
}): string {
  const hints = args.section.fileHints.join(', ')
  return [
    `Page: ${args.page.label} (${args.page.route})`,
    `Section: ${args.section.label} — ${args.section.description}`,
    `Likely files: ${hints}`,
    `Design direction (${args.direction.label}): ${args.direction.direction}`,
    `Operator request: ${args.userPrompt.trim()}`,
    `Constraints: Reuse existing CSS tokens (--bg, --surface, --border, --text, --muted, --accent), 1px crisp borders, 8-12px radii, zero glassmorphism, zero glow, zero new dependencies.`,
  ].join('\n')
}

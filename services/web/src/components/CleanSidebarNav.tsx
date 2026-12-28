'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ChevronRight, Compass, Folder, Home, Radar, type LucideIcon } from 'lucide-react'
import { findMostSpecificNavItem } from '@/lib/hub-workspace-doc'
import { HUB_ICONS } from './studio/hub-icons'
import { useHubWorkspace } from './studio/HubWorkspaceProvider'

export const SIDEBAR_ICONS: Record<string, LucideIcon> = {
  ...HUB_ICONS,
  radar: Radar,
}

export function CleanSidebarNav({
  collapsed,
  openGroups,
  setOpenGroups,
}: {
  collapsed: boolean
  openGroups: Record<string, boolean>
  setOpenGroups: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
}) {
  const path = usePathname()
  const { doc } = useHubWorkspace()

  const activeNavId = findMostSpecificNavItem(doc.navItems, path)?.id
  const coreItems = doc.navItems.filter((x) => x.group === 'core' && !x.hidden)

  return (
    <div className="flex flex-1 flex-col gap-1 overflow-y-auto px-2.5 py-3">
      <div className="flex flex-col gap-0.5">
        {coreItems.map((item) => {
          if (item.kind === 'divider') {
            return (
              <div key={item.id} className="my-2 px-2">
                <div className="h-px bg-[var(--border)]" />
              </div>
            )
          }
          const Icon = SIDEBAR_ICONS[item.icon] || Home
          const active = item.id === activeNavId
          return (
            <Link
              key={item.id}
              href={item.href}
              title={collapsed ? item.label : undefined}
              aria-current={active ? 'page' : undefined}
              className={`group flex items-center gap-3 rounded-lg px-2.5 py-2 text-[13.5px] font-medium no-underline transition-colors ${
                active
                  ? 'bg-[var(--raised)] text-[var(--text)]'
                  : 'text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]'
              }`}
            >
              <Icon
                size={18}
                strokeWidth={active ? 2 : 1.75}
                className={active ? 'shrink-0 text-[var(--accent)]' : 'shrink-0 text-[var(--muted)] group-hover:text-[var(--text)]'}
                aria-hidden="true"
              />
              {!collapsed && <span className="truncate">{item.label}</span>}
            </Link>
          )
        })}
      </div>

      <div className="my-2.5 px-2">
        <div className="h-px bg-[var(--border)]" />
      </div>

      <div className="flex flex-col gap-1">
        {doc.navGroups.map((group) => {
          const items = doc.navItems.filter((x) => x.group === group.id && !x.hidden)
          if (items.length === 0) return null
          const GroupIcon = SIDEBAR_ICONS[group.icon] || Folder
          const hasActive = items.some((x) => x.kind !== 'divider' && x.id === activeNavId)
          const isOpen = openGroups[group.id] ?? (Boolean(group.defaultOpen) || hasActive)

          return (
            <div key={group.id} className="flex flex-col">
              <button
                type="button"
                title={collapsed ? group.label : undefined}
                aria-label={collapsed ? group.label : undefined}
                aria-expanded={collapsed ? undefined : isOpen}
                popoverTarget={collapsed ? `nav-flyout-${group.id}` : undefined}
                onClick={(e) => {
                  if (!collapsed) {
                    setOpenGroups((prev) => ({ ...prev, [group.id]: !isOpen }))
                    return
                  }
                  // The popover lives in the top layer, so place it beside the icon that opens it.
                  const flyout = document.getElementById(`nav-flyout-${group.id}`)
                  if (!flyout) return
                  const rect = e.currentTarget.getBoundingClientRect()
                  flyout.style.left = `${rect.right + 8}px`
                  flyout.style.top = `${Math.max(8, Math.min(rect.top, window.innerHeight - 40 - items.length * 34))}px`
                }}
                className={`group flex w-full cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent px-2.5 py-2 text-left text-[13px] font-medium transition-colors ${
                  hasActive ? 'text-[var(--text)]' : 'text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]'
                }`}
              >
                <GroupIcon size={17} strokeWidth={1.75} className="shrink-0 opacity-85" aria-hidden="true" />
                {!collapsed && (
                  <>
                    <span className="flex-1 truncate">{group.label}</span>
                    <ChevronRight
                      size={14}
                      className={`shrink-0 opacity-55 transition-transform duration-150 ${isOpen ? 'rotate-90' : ''}`}
                      aria-hidden="true"
                    />
                  </>
                )}
              </button>

              {collapsed && (
                // No display class on the popover itself: it would override the closed state.
                <div
                  id={`nav-flyout-${group.id}`}
                  popover="auto"
                  data-testid={`nav-flyout-${group.id}`}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--text)]"
                  style={{ position: 'fixed', inset: 'auto', margin: 0, minWidth: 210, maxHeight: '90vh', overflowY: 'auto' }}
                >
                  <div className="px-2 py-1 text-[11px] font-medium text-[var(--muted)]">{group.label}</div>
                  <div className="flex flex-col gap-0.5">
                    {items.map((item) => {
                      if (item.kind === 'divider') return <div key={item.id} className="my-1.5 h-px bg-[var(--border)]" />
                      const Icon = SIDEBAR_ICONS[item.icon] || Compass
                      const active = item.id === activeNavId
                      return (
                        <Link
                          key={item.id}
                          href={item.href}
                          aria-current={active ? 'page' : undefined}
                          onClick={(e) => e.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover()}
                          className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] no-underline ${
                            active ? 'bg-[var(--raised)] font-medium text-[var(--text)]' : 'text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]'
                          }`}
                        >
                          <Icon size={15} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
                          <span className="truncate">{item.label}</span>
                        </Link>
                      )
                    })}
                  </div>
                </div>
              )}

              {!collapsed && isOpen && (
                <div className="ml-4 mt-0.5 flex flex-col gap-0.5 border-l border-[var(--border)] pl-2.5">
                  {items.map((item) => {
                    if (item.kind === 'divider') {
                      return <div key={item.id} className="my-1.5 h-px bg-[var(--border)]" />
                    }
                    const Icon = SIDEBAR_ICONS[item.icon] || Compass
                    const active = item.id === activeNavId
                    return (
                      <Link
                        key={item.id}
                        href={item.href}
                        aria-current={active ? 'page' : undefined}
                        className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] no-underline transition-colors ${
                          active
                            ? 'bg-[var(--raised)] font-medium text-[var(--text)]'
                            : 'text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]'
                        }`}
                      >
                        <Icon
                          size={15}
                          strokeWidth={1.75}
                          className={active ? 'shrink-0 text-[var(--accent)]' : 'shrink-0 opacity-80'}
                          aria-hidden="true"
                        />
                        <span className="truncate">{item.label}</span>
                      </Link>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

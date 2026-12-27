import type { ReactNode } from 'react'
import type { Metadata, Viewport } from 'next'
import '@/styles/app.css'
import '@/styles/motion.css'
import '@/styles/loops.css'
import '@/styles/studio.css'
import '@/styles/workspace-v2.css'
import '@/styles/sprites.css'
import '@/styles/tinker-v2.css'
import { hub } from '@/lib/hub'
import { buildNav } from '@/lib/nav'
import { loadTinkerLiveData } from '@/lib/tinker-data'
import { readPendingAsks, readViewer } from '@/lib/viewer'
import { HubWorkspaceProvider } from '@/components/studio/HubWorkspaceProvider'
import { Shell } from '@/components/Shell'
import { DevReactGrab } from '@/components/DevReactGrab'
import { controlAllowed } from './runs/control'

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
  themeColor: 'rgb(17, 23, 26)',
}

export const metadata: Metadata = {
  title: 'Central Hub',
  description: 'Central Hub command plane and agent workbench',
  appleWebApp: {
    capable: true,
    title: 'Central Hub',
    statusBarStyle: 'black-translucent',
  },
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [catalog, viewer, asks, canSendTasks, liveData] = await Promise.all([
    hub().getCatalog(),
    readViewer(),
    readPendingAsks(),
    controlAllowed().catch(() => false),
    loadTinkerLiveData(),
  ])
  return (
    <html lang="en" data-theme="dark" data-theme-preset="linear-mono" data-density="comfortable">
      <body>
        {process.env.NODE_ENV === 'development' && <DevReactGrab />}
        <HubWorkspaceProvider>
          <Shell nav={buildNav(catalog)} viewer={viewer} asks={asks} canSendTasks={canSendTasks} liveData={liveData}>
            {children}
          </Shell>
        </HubWorkspaceProvider>
      </body>
    </html>
  )
}

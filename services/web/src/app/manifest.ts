import type { MetadataRoute } from 'next'

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Central Hub',
    short_name: 'Central Hub',
    description: 'Central Hub command plane and agent workbench',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: 'rgb(17, 23, 26)',
    theme_color: 'rgb(17, 23, 26)',
    icons: [
      {
        src: '/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any',
      },
      {
        src: '/icon.svg',
        sizes: '192x192 512x512',
        type: 'image/svg+xml',
        purpose: 'maskable',
      },
    ],
    shortcuts: [
      {
        name: 'Chat',
        short_name: 'Chat',
        description: 'Open shared agent chat threads',
        url: '/chat',
      },
      {
        name: 'Tasks',
        short_name: 'Tasks',
        description: 'View and manage active tasks',
        url: '/work',
      },
      {
        name: 'Systems',
        short_name: 'Systems',
        description: 'Inspect live infrastructure health',
        url: '/systems',
      },
    ],
  }
}

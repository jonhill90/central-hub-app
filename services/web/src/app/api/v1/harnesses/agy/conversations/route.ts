import { proxyAgyGet, proxyAgyPostConversation } from '@/lib/agy-proxy'
import { AGY_CONVERSATIONS_OFFLINE } from '@/components/agent-profiles/agyClient'

export const dynamic = 'force-dynamic'

export async function GET() {
  return proxyAgyGet('/api/v1/harnesses/agy/conversations', { ...AGY_CONVERSATIONS_OFFLINE })
}

export async function POST(req: Request) {
  return proxyAgyPostConversation(req)
}

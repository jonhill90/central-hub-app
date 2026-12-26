import { proxyAgyGet } from '@/lib/agy-proxy'
import { AGY_STATUS_OFFLINE } from '@/components/agent-profiles/agyClient'

export const dynamic = 'force-dynamic'

export async function GET() {
  return proxyAgyGet('/api/v1/harnesses/agy/status', { ...AGY_STATUS_OFFLINE })
}

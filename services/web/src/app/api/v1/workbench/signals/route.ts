import { respondSignals } from '@/lib/signals-control'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  return respondSignals(req, 'signals.list')
}

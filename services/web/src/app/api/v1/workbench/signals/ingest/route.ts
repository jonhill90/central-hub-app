import { respondSignals } from '@/lib/signals-control'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  return respondSignals(req, 'signals.ingest')
}

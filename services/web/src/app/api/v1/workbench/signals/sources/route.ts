import { respondSignals } from '@/lib/signals-control'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  return respondSignals(req, 'sources.list')
}

export async function POST(req: Request) {
  return respondSignals(req, 'sources.create')
}

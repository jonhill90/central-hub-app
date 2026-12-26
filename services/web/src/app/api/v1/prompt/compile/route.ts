import { proxyPromptCompile } from '@/lib/agy-proxy'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  return proxyPromptCompile(req)
}

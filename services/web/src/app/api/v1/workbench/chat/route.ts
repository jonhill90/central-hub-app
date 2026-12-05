import { respondChat } from '@/lib/workbench-chat'

export const dynamic = 'force-dynamic'
// A turn waits on a model: loop-engine gives the provider 90 seconds, and the app waits up to 120 for loop-engine.
export const maxDuration = 130

// Spec 0038: one live chat turn with a workbench agent, behind loop-engine's policy gate and written to its usage
// ledger (loop-engine POST /workbench/chat). Admins only, from this site. Off (503, no call) while LOOP_ENGINE_API_URL
// is unset.
export async function POST(req: Request) {
  return respondChat(req)
}

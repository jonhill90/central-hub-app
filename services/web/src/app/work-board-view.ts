// What /work reads on the server before its first paint (spec 0039). With LOOP_ENGINE_API_URL unset no cookie is read
// and loop-engine is not called; the board is then read straight from schema loop, read-only, when the facts database
// holds it (the runs view's reader). The live reads and their checks are work-board.ts's.
import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { hub } from '@/lib/hub'
import { configured } from '@/lib/loop-control'
import { loadTaskDetail, loadWorkBoard } from '@/lib/work-board'
import type { WorkBoardView, WorkTaskDetail } from '@/lib/work-board-catalog'

async function fallback(): Promise<WorkBoardView['fallback']> {
  try {
    const r = await hub().runs.tasks()
    return r.available ? { board: r.board, note: null } : { board: null, note: r.detail }
  } catch {
    return { board: null, note: 'the task board cannot be read from the facts database' }
  }
}

export async function workBoardView(): Promise<WorkBoardView> {
  if (!configured()) return loadWorkBoard(() => undefined, {}, fallback)
  const jar = await cookies()
  return loadWorkBoard(() => jar.get(SESSION_COOKIE)?.value)
}

/** The task a /work?task=<id> address opens, with its history; null with loop control off or the read refused. */
export async function workTaskDetail(id: string | undefined): Promise<WorkTaskDetail | null> {
  if (!id || !configured()) return null
  const jar = await cookies()
  return loadTaskDetail(id, jar.get(SESSION_COOKIE)?.value)
}

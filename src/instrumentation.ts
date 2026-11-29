// Starts the pickup loop when the server starts (spec 0012). Nothing happens unless HUB_LOOP=on.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') (await import('./lib/loop-run')).start()
}

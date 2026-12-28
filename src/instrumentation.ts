export async function register() {
  // O watcher usa fs e Prisma: só no runtime Node (nunca no Edge/proxy).
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startHubsoftWatcher } = await import('@/lib/hubsoftWatcher');
    await startHubsoftWatcher();
    const { startTimeBlockWorker } = await import('@/lib/hubsoft/timeBlockWorker');
    await startTimeBlockWorker();
  }
}

/**
 * Foreground-only polling. A hidden Android Activity keeps its WebView alive,
 * so UI polls must stop explicitly instead of relying on browser throttling.
 */
export const createVisibleIntervals = (
  timers: {
    setInterval: (run: () => void, periodMs: number) => number
    clearInterval: (id: number) => void
  },
  tasks: readonly { run: () => void; periodMs: number }[],
) => {
  let ids: number[] = []
  let disposed = false
  const stop = (): void => {
    ids.forEach((id) => timers.clearInterval(id))
    ids = []
  }
  return {
    /** Repeats each task until stopped; callers refresh on visibility themselves. */
    start: (): void => {
      if (disposed || ids.length) return
      ids = tasks.map((task) => timers.setInterval(task.run, task.periodMs))
    },
    stop,
    dispose: (): void => {
      disposed = true
      stop()
    },
  }
}

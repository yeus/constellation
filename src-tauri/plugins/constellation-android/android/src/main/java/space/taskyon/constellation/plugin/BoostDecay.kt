package space.taskyon.constellation.plugin

/**
 * Watch-interval ladder after the last authenticated active-viewing lease ended.
 *
 * The 15 s map rate and the existing 10 min / 20 min budget are unchanged. Afterwards
 * the interval fades 30 s (2 min), 1 min (next 3 min), 2 min (next 6 min), 5 min (next
 * 10 min) and finally the configured background cadence, so a viewer who just closed
 * the map is not cut off abruptly. Battery Saver, Doze, a paused share or a source that
 * disabled the boost skip the ladder.
 *
 * Pure and monotonic: callers pass elapsedRealtime values, never wall clocks.
 */
internal object BoostDecay {
  const val BOOST_INTERVAL_MS = 15_000L

  private val steps = listOf(
    2 * 60_000L to 30_000L,
    5 * 60_000L to 60_000L,
    11 * 60_000L to 120_000L,
    21 * 60_000L to 300_000L
  )

  /**
   * [sinceBoostEndMs] is null when no active-viewing lease has ended yet (or the
   * ladder is disabled): hidden sampling then stays at the configured cadence. A
   * running boost is never described as a negative offset here; it is the balanced
   * sampling preset, not a decay step.
   */
  fun intervalMs(sinceBoostEndMs: Long?, cadenceMs: Long, ladderEnabled: Boolean): Long {
    if (!ladderEnabled || sinceBoostEndMs == null) return cadenceMs
    val step = steps.firstOrNull { sinceBoostEndMs < it.first } ?: return cadenceMs
    return minOf(step.second, cadenceMs)
  }

  /** Next elapsed offset at which the interval changes, or null when it is already stable. */
  fun nextChangeAtMs(sinceBoostEndMs: Long, cadenceMs: Long): Long? {
    val current = intervalMs(sinceBoostEndMs, cadenceMs, true)
    if (current >= cadenceMs) return null
    return steps.map { it.first }.firstOrNull { boundary ->
      boundary > sinceBoostEndMs && intervalMs(boundary, cadenceMs, true) != current
    }
  }
}

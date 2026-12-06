package space.taskyon.constellation.plugin

/**
 * Watch interval for the foreground and hidden location sampler. A visible app and an
 * active-viewing boost use the normal presets. Hidden sampling without a boost fades
 * through the [BoostDecay] ladder, and Battery Saver, Doze, a paused share or a source
 * that disabled the boost skip straight to the configured cadence.
 *
 * Pure so the service wiring is covered without an Android runtime.
 */
internal fun watchIntervalMs(
  sampling: String,
  appVisible: Boolean,
  sinceBoostEndMs: Long?,
  cadenceMs: Long,
  ladderEnabled: Boolean,
  balancedMs: Long,
  saverMs: Long,
): Long {
  if (appVisible || sampling != "saver") {
    return if (sampling == "saver") saverMs else balancedMs
  }
  return BoostDecay.intervalMs(sinceBoostEndMs, cadenceMs, ladderEnabled)
}

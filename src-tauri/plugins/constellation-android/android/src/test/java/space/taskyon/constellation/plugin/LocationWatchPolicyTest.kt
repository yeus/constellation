package space.taskyon.constellation.plugin

import org.junit.Assert.assertEquals
import org.junit.Test

class LocationWatchPolicyTest {
  private val cadence = 10 * 60_000L
  private val balanced = 15_000L
  private val saver = 30_000L

  private fun interval(sampling: String, visible: Boolean, sinceBoostEnd: Long?, ladder: Boolean) =
    watchIntervalMs(sampling, visible, sinceBoostEnd, cadence, ladder, balanced, saver)

  @Test fun visibleSamplingKeepsTheNormalPresets() {
    assertEquals(saver, interval("saver", true, null, true))
    assertEquals(balanced, interval("balanced", true, null, true))
    // A visible map never falls into the hidden cadence, even after a long boost.
    assertEquals(saver, interval("saver", true, 30 * 60_000L, true))
  }

  @Test fun hiddenBoostUsesTheBalancedPresetAndThenTheLadder() {
    assertEquals(balanced, interval("balanced", false, null, true))
    assertEquals(30_000L, interval("saver", false, 0L, true))
    assertEquals(60_000L, interval("saver", false, 2 * 60_000L, true))
    assertEquals(120_000L, interval("saver", false, 5 * 60_000L, true))
    assertEquals(300_000L, interval("saver", false, 11 * 60_000L, true))
    assertEquals(cadence, interval("saver", false, 21 * 60_000L, true))
  }

  @Test fun aHiddenSourceWithoutABoostWindowUsesTheCadence() {
    // The auditor's case: hidden saver, no active-viewing lease ever started.
    assertEquals(cadence, interval("saver", false, null, true))
    assertEquals(cadence, interval("saver", false, null, false))
  }

  @Test fun restrictedOrDisabledBoostsUseTheCadenceImmediately() {
    assertEquals(cadence, interval("saver", false, 0L, false))
    assertEquals(cadence, interval("saver", false, 11 * 60_000L, false))
  }

  @Test fun aShortCadenceCapsEveryHiddenStep() {
    val oneMinute = 60_000L
    fun short(since: Long) =
      watchIntervalMs("saver", false, since, oneMinute, true, balanced, saver)
    assertEquals(30_000L, short(0L))
    assertEquals(oneMinute, short(2 * 60_000L))
    assertEquals(oneMinute, short(21 * 60_000L))
  }
}

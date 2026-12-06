package space.taskyon.constellation.plugin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BoostDecayTest {
  private val cadence = 10 * 60_000L

  @Test fun noDecayWindowUsesTheConfiguredCadence() {
    // Never boosted (or the ladder disabled): hidden sampling stays at the cadence.
    assertEquals(cadence, BoostDecay.intervalMs(null, cadence, true))
    assertEquals(cadence, BoostDecay.intervalMs(null, cadence, false))
  }

  @Test fun theLadderFadesInFiveSteps() {
    assertEquals(30_000L, BoostDecay.intervalMs(0L, cadence, true))
    assertEquals(30_000L, BoostDecay.intervalMs(2 * 60_000L - 1, cadence, true))
    assertEquals(60_000L, BoostDecay.intervalMs(2 * 60_000L, cadence, true))
    assertEquals(60_000L, BoostDecay.intervalMs(5 * 60_000L - 1, cadence, true))
    assertEquals(120_000L, BoostDecay.intervalMs(5 * 60_000L, cadence, true))
    assertEquals(120_000L, BoostDecay.intervalMs(11 * 60_000L - 1, cadence, true))
    assertEquals(300_000L, BoostDecay.intervalMs(11 * 60_000L, cadence, true))
    assertEquals(300_000L, BoostDecay.intervalMs(21 * 60_000L - 1, cadence, true))
    assertEquals(cadence, BoostDecay.intervalMs(21 * 60_000L, cadence, true))
  }

  @Test fun aShortCadenceCapsEveryStep() {
    val oneMinute = 60_000L
    assertEquals(30_000L, BoostDecay.intervalMs(0L, oneMinute, true))
    assertEquals(oneMinute, BoostDecay.intervalMs(2 * 60_000L, oneMinute, true))
    assertEquals(oneMinute, BoostDecay.intervalMs(11 * 60_000L, oneMinute, true))
    assertEquals(oneMinute, BoostDecay.intervalMs(21 * 60_000L, oneMinute, true))
  }

  @Test fun restrictedOrDisabledBoostsSkipStraightToTheCadence() {
    for (since in listOf(0L, 60_000L, 11 * 60_000L)) {
      assertEquals(cadence, BoostDecay.intervalMs(since, cadence, false))
    }
  }

  @Test fun theNextChangeSchedulesOnlyRealIntervalChanges() {
    assertEquals(2 * 60_000L, BoostDecay.nextChangeAtMs(0L, cadence))
    assertEquals(5 * 60_000L, BoostDecay.nextChangeAtMs(2 * 60_000L, cadence))
    assertEquals(11 * 60_000L, BoostDecay.nextChangeAtMs(5 * 60_000L, cadence))
    assertEquals(21 * 60_000L, BoostDecay.nextChangeAtMs(11 * 60_000L, cadence))
    assertNull(BoostDecay.nextChangeAtMs(21 * 60_000L, cadence))
    assertEquals(2 * 60_000L, BoostDecay.nextChangeAtMs(0L, 60_000L))
    assertNull(BoostDecay.nextChangeAtMs(2 * 60_000L, 60_000L))

  }
}

package space.taskyon.constellation.plugin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EnergyUidTelemetryTest {
  private val first = UidEnergySnapshot(
    at = 1_000L,
    radioActiveMs = 60_000L,
    mobileRxBytes = 1_000L,
    mobileTxBytes = 500L,
    wifiRxBytes = 2_000L,
    wifiTxBytes = 700L,
    cpuUserMs = 100L,
    cpuSystemMs = 50L,
    gpsMs = 5_000L,
    partialWakelockMs = 10_000L,
  )

  @Test fun deltasSubtractHourlyCounters() {
    val second = first.copy(
      at = 2_000L,
      radioActiveMs = 120_000L,
      mobileRxBytes = 3_000L,
      wifiRxBytes = 5_000L,
      cpuUserMs = 300L,
      gpsMs = 9_000L,
      partialWakelockMs = 15_000L,
    )
    val deltas = uidEnergyDeltas(first, second)
    assertEquals(60_000L, deltas.radioActiveMs)
    assertEquals(2_000L, deltas.mobileRxBytes)
    assertEquals(0L, deltas.mobileTxBytes)
    assertEquals(3_000L, deltas.wifiRxBytes)
    assertEquals(200L, deltas.cpuUserMs)
    assertEquals(0L, deltas.cpuSystemMs)
    assertEquals(4_000L, deltas.gpsMs)
    assertEquals(5_000L, deltas.partialWakelockMs)
  }

  @Test fun unavailableAndResetCountersStayUnknownInsteadOfBecomingZero() {
    val reset = first.copy(at = 2_000L, radioActiveMs = 10L, mobileRxBytes = null)
    val deltas = uidEnergyDeltas(first, reset)
    assertNull(deltas.radioActiveMs)
    assertNull(deltas.mobileRxBytes)
    assertEquals(0L, deltas.mobileTxBytes)
  }

  @Test fun formattingRecordsUnavailableRatherThanZero() {
    val empty = UidEnergySnapshot(at = 1L)
    assertEquals(
      "radio=unavailable;mrx=unavailable;mtx=unavailable;wrx=unavailable;wtx=unavailable",
      formatUidEnergyNetwork(empty),
    )
    assertEquals("user=unavailable;sys=unavailable;gps=unavailable;wlock=unavailable", formatUidEnergyCompute(empty))
    val deltas = uidEnergyDeltas(first, first.copy(at = 2_000L, radioActiveMs = 90_000L))
    assertTrue(formatUidEnergyNetwork(deltas).startsWith("radio=30000;"))
    assertTrue(formatUidEnergyCompute(deltas).startsWith("user=0;sys=0;gps=0;wlock=0"))
    assertTrue(formatUidEnergyNetwork(deltas).length <= 180)
    assertTrue(formatUidEnergyCompute(deltas).length <= 180)
  }

  @Test fun trafficCountersTurnSnapshotTotalsIntoSafeHourlyDeltas() {
    val first = TrafficTotals(
      opened = 2, closed = 1, heartbeat = 10, observation = 4, receipt = 3,
      reasons = mapOf("left" to 1L),
    )
    val second = TrafficTotals(
      opened = 5, closed = 4, heartbeat = 30, observation = 9, receipt = 7, closedMessages = 2,
      medianLifetimeMs = 42_400L,
      reasons = mapOf("left" to 3L, "heartbeat-timeout" to 1L, "remote" to 1L),
      jsSubscribeRequests = 4L,
    )
    val delta = trafficDeltas(first, second)
    assertEquals(3L, delta.opened)
    assertEquals(3L, delta.closed)
    assertEquals(20L, delta.heartbeat)
    assertEquals(5L, delta.observation)
    assertEquals(4L, delta.receipt)
    assertEquals(4L, delta.jsSubscribeRequests)
    assertEquals(2L, delta.reasons["left"])
    assertEquals(1L, delta.reasons["heartbeat-timeout"])
    assertEquals("opened=3;closed=3;medianS=42;reasons=left:2,heartbeat-timeout:1,remote:1", formatTrafficConnections(delta))
    assertEquals("heartbeat=20;obs=5;receipt=4;closed=2", formatTrafficMessages(delta))
    assertEquals("subscribe=4", formatTrafficLocationRequests(delta))
    val reset = trafficDeltas(second, TrafficTotals(opened = 1, medianLifetimeMs = null))
    assertEquals(0L, reset.opened)
    assertEquals("opened=0;closed=0;medianS=unavailable;reasons=none", formatTrafficConnections(reset))
  }

  @Test fun rollupCountsLocationRequestsAndRadioActivityPerHour() {
    val rollup = EnergyRollup()
    rollup.countLocationRequest("subscribe", "network")
    rollup.countLocationRequest("subscribe", "network")
    rollup.countLocationRequest("watchdog", "gps")
    rollup.countLocationRequest("doze", "network")
    rollup.countLocationRequest("cadence", "network")
    rollup.countLocationRequest("boost", "gps")
    rollup.countLocationRequest("decay", "network")
    rollup.countRadioActive()
    rollup.countRadioActive()
    val lines = rollup.drainLocationRequests()
    assertEquals(2, lines.size)
    assertEquals("refresh=subscribe-network:2,watchdog-gps:1,doze-network:1", lines[0])
    assertEquals("watch=cadence-network:1,boost-gps:1,decay-network:1", lines[1])
    assertEquals("count=2", rollup.drainRadioActive())
    assertEquals(emptyList<String>(), rollup.drainLocationRequests())
    assertEquals("count=0", rollup.drainRadioActive())
  }
}

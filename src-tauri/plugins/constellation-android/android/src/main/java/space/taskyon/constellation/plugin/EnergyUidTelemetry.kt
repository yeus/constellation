package space.taskyon.constellation.plugin

import android.content.Context
import android.os.health.HealthStats
import android.os.health.SystemHealthManager
import android.os.health.UidHealthStats

/** One energy rollup line per hour keeps the journal small and comparable. */
internal const val ENERGY_JOURNAL_INTERVAL_MS = 3_600_000L

/**
 * Best-effort per-UID energy readings. Every field is nullable: GrapheneOS, OEM builds
 * and restricted profiles may not expose a counter, and a missing counter must be
 * recorded as `unavailable`, never as zero.
 */
internal data class UidEnergySnapshot(
  val at: Long,
  val radioActiveMs: Long? = null,
  val mobileRxBytes: Long? = null,
  val mobileTxBytes: Long? = null,
  val wifiRxBytes: Long? = null,
  val wifiTxBytes: Long? = null,
  val cpuUserMs: Long? = null,
  val cpuSystemMs: Long? = null,
  val gpsMs: Long? = null,
  val partialWakelockMs: Long? = null,
)

internal fun uidEnergyDeltas(previous: UidEnergySnapshot, current: UidEnergySnapshot): UidEnergySnapshot =
  UidEnergySnapshot(
    at = current.at,
    // A decreasing counter means a UID reset or reboot; that interval is unknown.
    radioActiveMs = delta(previous.radioActiveMs, current.radioActiveMs),
    mobileRxBytes = delta(previous.mobileRxBytes, current.mobileRxBytes),
    mobileTxBytes = delta(previous.mobileTxBytes, current.mobileTxBytes),
    wifiRxBytes = delta(previous.wifiRxBytes, current.wifiRxBytes),
    wifiTxBytes = delta(previous.wifiTxBytes, current.wifiTxBytes),
    cpuUserMs = delta(previous.cpuUserMs, current.cpuUserMs),
    cpuSystemMs = delta(previous.cpuSystemMs, current.cpuSystemMs),
    gpsMs = delta(previous.gpsMs, current.gpsMs),
    partialWakelockMs = delta(previous.partialWakelockMs, current.partialWakelockMs),
  )

private fun delta(previous: Long?, current: Long?): Long? =
  if (previous == null || current == null || current < previous) null else current - previous

/** Network counters stay compact so the journal's 180-character limit is never hit. */
internal fun formatUidEnergyNetwork(snapshot: UidEnergySnapshot): String = listOf(
  "radio=${snapshot.radioActiveMs ?: "unavailable"}",
  "mrx=${snapshot.mobileRxBytes ?: "unavailable"}",
  "mtx=${snapshot.mobileTxBytes ?: "unavailable"}",
  "wrx=${snapshot.wifiRxBytes ?: "unavailable"}",
  "wtx=${snapshot.wifiTxBytes ?: "unavailable"}",
).joinToString(";")

internal fun formatUidEnergyCompute(snapshot: UidEnergySnapshot): String = listOf(
  "user=${snapshot.cpuUserMs ?: "unavailable"}",
  "sys=${snapshot.cpuSystemMs ?: "unavailable"}",
  "gps=${snapshot.gpsMs ?: "unavailable"}",
  "wlock=${snapshot.partialWakelockMs ?: "unavailable"}",
).joinToString(";")

/**
 * Hourly buckets for the journal. Kept free of Android types so the rollup is unit
 * tested; the service feeds it one counter increment at a time.
 */
internal class EnergyRollup {
  private val locationRequests = linkedMapOf<String, Long>()
  private var radioActiveCount = 0L

  fun countLocationRequest(reason: String, provider: String) {
    val key = "$reason-${if (provider == "gps") "gps" else "network"}"
    locationRequests[key] = (locationRequests[key] ?: 0L) + 1L
  }

  fun countRadioActive() {
    radioActiveCount++
  }

  /** Returns at most two journal lines; both stay below 180 characters. */
  fun drainLocationRequests(): List<String> {
    if (locationRequests.isEmpty()) return emptyList()
    val entries = locationRequests.entries.toList()
    locationRequests.clear()
    val refresh = entries.filter { it.key.startsWith("subscribe-") || it.key.startsWith("watchdog-") || it.key.startsWith("doze-") }
    val watch = entries.filter { it.key.startsWith("cadence-") || it.key.startsWith("boost-") || it.key.startsWith("decay-") }
    return listOfNotNull(
      refresh.takeIf { it.isNotEmpty() }?.let { "refresh=" + it.joinToString(",") { entry -> "${entry.key}:${entry.value}" } },
      watch.takeIf { it.isNotEmpty() }?.let { "watch=" + it.joinToString(",") { entry -> "${entry.key}:${entry.value}" } },
    )
  }

  fun drainRadioActive(): String {
    val count = radioActiveCount
    radioActiveCount = 0L
    return "count=$count"
  }
}

internal fun readUidEnergySnapshot(context: Context, at: Long): UidEnergySnapshot {
  val stats = runCatching {
    context.getSystemService(SystemHealthManager::class.java)?.takeMyUidSnapshot()
  }.getOrNull() ?: return UidEnergySnapshot(at)
  return UidEnergySnapshot(
    at = at,
    radioActiveMs = timerOrNull(stats, UidHealthStats.TIMER_MOBILE_RADIO_ACTIVE),
    mobileRxBytes = measurementOrNull(stats, UidHealthStats.MEASUREMENT_MOBILE_RX_BYTES),
    mobileTxBytes = measurementOrNull(stats, UidHealthStats.MEASUREMENT_MOBILE_TX_BYTES),
    wifiRxBytes = measurementOrNull(stats, UidHealthStats.MEASUREMENT_WIFI_RX_BYTES),
    wifiTxBytes = measurementOrNull(stats, UidHealthStats.MEASUREMENT_WIFI_TX_BYTES),
    cpuUserMs = measurementOrNull(stats, UidHealthStats.MEASUREMENT_USER_CPU_TIME_MS),
    cpuSystemMs = measurementOrNull(stats, UidHealthStats.MEASUREMENT_SYSTEM_CPU_TIME_MS),
    gpsMs = timerOrNull(stats, UidHealthStats.TIMER_GPS_SENSOR),
    partialWakelockMs = partialWakelockMs(stats),
  )
}

private fun measurementOrNull(stats: HealthStats, key: Int): Long? =
  if (stats.hasMeasurement(key)) runCatching { stats.getMeasurement(key) }.getOrNull() else null

private fun timerOrNull(stats: HealthStats, key: Int): Long? =
  if (stats.hasTimer(key)) runCatching { stats.getTimerTime(key) }.getOrNull() else null

private fun partialWakelockMs(stats: HealthStats): Long? =
  if (!stats.hasTimers(UidHealthStats.TIMERS_WAKELOCKS_PARTIAL)) null
  else runCatching {
    stats.getTimers(UidHealthStats.TIMERS_WAKELOCKS_PARTIAL).values.fold(0L) { total, timer ->
      total + timer.time
    }
  }.getOrNull()

/**
 * P2P session counters reported by the background runtime. They describe only
 * authenticated streams of this app; no peer, link or address is included.
 */
internal data class TrafficTotals(
  val opened: Long = 0L,
  val closed: Long = 0L,
  val heartbeat: Long = 0L,
  val observation: Long = 0L,
  val receipt: Long = 0L,
  val closedMessages: Long = 0L,
  val medianLifetimeMs: Long? = null,
  val reasons: Map<String, Long> = emptyMap(),
  /** Subscribe refreshes requested by the JavaScript runtime. */
  val jsSubscribeRequests: Long = 0L,
)

internal fun trafficDeltas(previous: TrafficTotals, current: TrafficTotals): TrafficTotals = TrafficTotals(
  opened = (current.opened - previous.opened).coerceAtLeast(0L),
  closed = (current.closed - previous.closed).coerceAtLeast(0L),
  heartbeat = (current.heartbeat - previous.heartbeat).coerceAtLeast(0L),
  observation = (current.observation - previous.observation).coerceAtLeast(0L),
  receipt = (current.receipt - previous.receipt).coerceAtLeast(0L),
  closedMessages = (current.closedMessages - previous.closedMessages).coerceAtLeast(0L),
  medianLifetimeMs = current.medianLifetimeMs,
  reasons = current.reasons.mapNotNull { (reason, count) ->
    val before = previous.reasons[reason] ?: 0L
    val delta = (count - before).coerceAtLeast(0L)
    if (delta > 0L) reason to delta else null
  }.sortedByDescending { it.second }.take(3).toMap(),
  jsSubscribeRequests = (current.jsSubscribeRequests - previous.jsSubscribeRequests).coerceAtLeast(0L),
)

internal fun formatTrafficConnections(delta: TrafficTotals): String {
  val median = delta.medianLifetimeMs?.let { "${(it / 1_000L).coerceAtLeast(0L)}" } ?: "unavailable"
  val reasons = delta.reasons.entries.joinToString(",") { "${it.key}:${it.value}" }.ifEmpty { "none" }
  return "opened=${delta.opened};closed=${delta.closed};medianS=$median;reasons=$reasons"
}

internal fun formatTrafficMessages(delta: TrafficTotals): String =
  "heartbeat=${delta.heartbeat};obs=${delta.observation};receipt=${delta.receipt};closed=${delta.closedMessages}"

internal fun formatTrafficLocationRequests(delta: TrafficTotals): String =
  "subscribe=${delta.jsSubscribeRequests}"

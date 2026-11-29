package space.taskyon.constellation.plugin

import android.location.LocationManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidLocationAccessTest {
  private val providers = listOf(LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER)

  @Test fun authorizedExactOneShotUsesGpsWhileNetworkWatchRemainsPreferred() {
    assertEquals(
      LocationManager.GPS_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = false, fineGranted = true, exactShare = true),
    )
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = false, fineGranted = true, exactShare = false),
    )
  }

  @Test fun explicitNetworkOnlyAndCoarsePermissionsNeverChooseGpsForExact() {
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = true, fineGranted = true, exactShare = true),
    )
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = false, fineGranted = false, exactShare = true),
    )
    assertEquals(
      null,
      preferredOneShotLocationProvider(listOf(LocationManager.GPS_PROVIDER), networkOnly = true, fineGranted = true, exactShare = true),
    )
  }

  @Test fun missingGpsFallsBackToNetworkForAnExactOneShot() {
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(listOf(LocationManager.NETWORK_PROVIDER), networkOnly = false, fineGranted = true, exactShare = true),
    )
  }

  @Test fun backgroundWatchdogTriesNetworkBeforeRateLimitedGpsFallback() {
    val thirtyMinutes = 30 * 60_000L
    assertFalse(shouldPreferGpsForStalledWatch(false, false, 1, 0L, -1L))
    assertTrue(shouldPreferGpsForStalledWatch(false, false, 2, 100_000L, -1L))
    assertFalse(shouldPreferGpsForStalledWatch(false, false, 10, thirtyMinutes - 1, 0L))
    assertTrue(shouldPreferGpsForStalledWatch(false, false, 10, thirtyMinutes, 0L))
    assertFalse(shouldPreferGpsForStalledWatch(false, true, 10, thirtyMinutes, -1L))
    assertTrue(shouldPreferGpsForStalledWatch(true, true, 1, 0L, -1L))
  }

  @Test fun dozeExitRefreshRequiresAuthorizedWatchAndHasAMonotonicCooldown() {
    assertFalse(shouldRequestDozeRecoveryFix(false, true, true, 100_000L, -1L))
    assertFalse(shouldRequestDozeRecoveryFix(true, false, true, 100_000L, -1L))
    assertFalse(shouldRequestDozeRecoveryFix(true, true, false, 100_000L, -1L))
    assertTrue(shouldRequestDozeRecoveryFix(true, true, true, 100_000L, -1L))
    assertFalse(shouldRequestDozeRecoveryFix(true, true, true, 159_999L, 100_000L))
    assertTrue(shouldRequestDozeRecoveryFix(true, true, true, 160_000L, 100_000L))
    assertFalse(shouldRequestDozeRecoveryFix(true, true, true, 10_000L, 100_000L))
  }

  @Test fun allWatchdogFallbacksRespectExplicitNetworkOnlyPermission() {
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = true, fineGranted = true, exactShare = true),
    )
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = true, fineGranted = true, exactShare = false),
    )
  }
}

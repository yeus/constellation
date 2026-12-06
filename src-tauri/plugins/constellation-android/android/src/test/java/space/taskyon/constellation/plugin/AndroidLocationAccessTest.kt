package space.taskyon.constellation.plugin

import android.location.LocationManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidLocationAccessTest {
  private val providers = listOf(LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER)

  @Test fun authorizedExactOneShotUsesGpsOnlyWhileTheMapIsVisible() {
    assertEquals(
      LocationManager.GPS_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = false, fineGranted = true, exactShare = true, visible = true)
    )
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = false, fineGranted = true, exactShare = true, visible = false)
    )
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = false, fineGranted = true, exactShare = false, visible = true)
    )
  }

  @Test fun explicitNetworkOnlyAndCoarsePermissionsNeverChooseGpsForExact() {
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = true, fineGranted = true, exactShare = true, visible = true)
    )
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = false, fineGranted = false, exactShare = true, visible = true)
    )
    assertEquals(
      null,
      preferredOneShotLocationProvider(listOf(LocationManager.GPS_PROVIDER), networkOnly = true, fineGranted = true, exactShare = true, visible = true)
    )
  }

  @Test fun missingGpsFallsBackToNetworkForAnExactOneShot() {
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(listOf(LocationManager.NETWORK_PROVIDER), networkOnly = false, fineGranted = true, exactShare = true, visible = true)
    )
  }

  @Test fun hiddenTrackingNeverChoosesGpsForAStalledWatchOrRefresh() {
    // Hidden tracking publishes network-only positions even for exact shares and fine grants.
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = false, fineGranted = true, exactShare = true, visible = false)
    )
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = false, fineGranted = true, exactShare = false, visible = false)
    )
    assertEquals(
      null,
      preferredOneShotLocationProvider(listOf(LocationManager.GPS_PROVIDER), networkOnly = false, fineGranted = true, exactShare = true, visible = false)
    )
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
      preferredOneShotLocationProvider(providers, networkOnly = true, fineGranted = true, exactShare = true, visible = true)
    )
    assertEquals(
      LocationManager.NETWORK_PROVIDER,
      preferredOneShotLocationProvider(providers, networkOnly = true, fineGranted = true, exactShare = false, visible = true)
    )
  }
}

package space.taskyon.constellation.plugin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ShareNotificationClockTest {
  @Test fun refreshesExactlyWhenTheRoundedUpMinuteTextChanges() {
    // 2 min shown until 60 000 ms remain, then 1 min.
    assertEquals(60_000L, millisUntilExpiryTextChanges(expiresAt = 120_000L, now = 0L))
    assertEquals(1L, millisUntilExpiryTextChanges(expiresAt = 60_001L, now = 0L))
    assertEquals(59_999L, millisUntilExpiryTextChanges(expiresAt = 119_999L, now = 0L))
  }

  @Test fun expiredLinksNeedNoRefresh() {
    assertNull(millisUntilExpiryTextChanges(expiresAt = 1_000L, now = 1_000L))
    assertNull(millisUntilExpiryTextChanges(expiresAt = 1_000L, now = 5_000L))
  }
}

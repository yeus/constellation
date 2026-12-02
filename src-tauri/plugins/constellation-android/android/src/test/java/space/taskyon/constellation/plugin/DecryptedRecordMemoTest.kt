package space.taskyon.constellation.plugin

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DecryptedRecordMemoTest {
  @Test fun returnsPlaintextOnlyForTheIdenticalStoredRecord() {
    val memo = DecryptedRecordMemo()
    memo.remember("behavior-preference", "record-a", "{\"publication\":\"background\"}")
    assertEquals("{\"publication\":\"background\"}", memo.lookup("behavior-preference", "record-a"))
    // Another store instance wrote a new ciphertext record: the memo must not answer.
    assertNull(memo.lookup("behavior-preference", "record-b"))
    assertNull(memo.lookup("private-state", "record-a"))
  }

  @Test fun forgottenRecordsAreNotReturned() {
    val memo = DecryptedRecordMemo()
    memo.remember("status", "record-a", "{}")
    memo.forget("status")
    assertNull(memo.lookup("status", "record-a"))
  }
}

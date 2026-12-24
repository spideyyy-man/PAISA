package expo.modules.paisaandroid

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CaptureAlertTest {
  @Test
  fun readsMovedMoneyOnly() {
    assertEquals(CaptureAlert.Seen("1,250.00", false), CaptureAlert.read(null, "Rs.1,250.00 debited from A/c XX1111; merchant credited. Avl Bal Rs 90"))
    assertEquals(CaptureAlert.Seen("40", true), CaptureAlert.read("Ravi paid you ₹40", "Google Pay"))
    assertEquals(CaptureAlert.Seen("500", true), CaptureAlert.read(null, "INR 500 credited to your account"))
    assertNull(CaptureAlert.read(null, "Rs 500 will be debited tomorrow"))
    assertNull(CaptureAlert.read(null, "Ravi requested ₹500"))
    assertNull(CaptureAlert.read(null, "Get ₹100 cashback on your next order"))
  }
}

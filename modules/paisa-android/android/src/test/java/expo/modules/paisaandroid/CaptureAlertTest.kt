package expo.modules.paisaandroid

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CaptureAlertTest {
  @Test
  fun readsMovedMoneyOnly() {
    assertEquals(CaptureAlert.Seen("1,250", false), CaptureAlert.read(null, "Rs.1,250.00 debited from A/c XX1111; merchant credited. Avl Bal Rs 90"))
    assertEquals(CaptureAlert.Seen("40", true), CaptureAlert.read("Ravi paid you ₹40", "Google Pay"))
    assertEquals(CaptureAlert.Seen("500", true), CaptureAlert.read(null, "INR 500 credited to your account"))
    assertEquals(CaptureAlert.Seen("500", false), CaptureAlert.read(null, "A/C X1234 debited by 500.0 on date 24Dec26 trf to RAHUL Refno 436512345678"))
    assertEquals(CaptureAlert.Seen("500", false), CaptureAlert.read(null, "Avl Bal Rs 10,000. Rs 500 debited from A/c XX1111"))
    assertEquals(CaptureAlert.Seen("500", false), CaptureAlert.read(null, "Rs 500 debited from A/c XX1111. If not you, your card will be blocked. Payment failed? Call us"))
    assertEquals(CaptureAlert.Seen("99.50", false), CaptureAlert.read(null, "Rs 99.5 debited from A/c XX1111"))
    assertNull(CaptureAlert.read(null, "Get Rs 100 cashback when you have paid your bill"))
    assertNull(CaptureAlert.read(null, "Rs 500 will be debited tomorrow"))
    assertNull(CaptureAlert.read(null, "Ravi requested ₹500"))
    assertNull(CaptureAlert.read(null, "Get ₹100 cashback on your next order"))
  }
}

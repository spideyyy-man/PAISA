package expo.modules.paisaandroid

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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

  @Test
  fun readsEachBanksWording() {
    assertEquals(CaptureAlert.Seen("260", false), CaptureAlert.read(null, "Your Acct XXX123 Dr. INR 260.00 on 01-Dec")) // Canara
    assertEquals(CaptureAlert.Seen("1,00,000", true), CaptureAlert.read(null, "A/c XX123 Cr INR 1,00,000.00 on 02-Dec"))
    assertEquals(CaptureAlert.Seen("80", false), CaptureAlert.read(null, "Rs.80.00 Dr. from A/C XXXXXX1234 and Cr. to abc@ybl. Ref:123")) // Bank of Baroda
    assertEquals(CaptureAlert.Seen("100", false), CaptureAlert.read(null, "A/c *1234 Debited for Rs:100.00 on 02-Dec")) // Union
    assertEquals(CaptureAlert.Seen("21", false), CaptureAlert.read(null, "SHOP has received Rs 21.00 from your A/c XX1")) // Federal
    assertEquals(CaptureAlert.Seen("300", false), CaptureAlert.read(null, "Payment Successful! Rs. 300.00 from A/c XX1234")) // HDFC
    assertEquals(CaptureAlert.Seen("750", false), CaptureAlert.read(null, "Alert: Rs 750 charged on your Card XX1234 at UBER"))
    assertEquals(CaptureAlert.Seen("500", false), CaptureAlert.read(null, "Txn of INR 500 done at BIG BAZAAR using HDFC Card XX1234"))
    assertEquals(CaptureAlert.Seen("500", true), CaptureAlert.read(null, "Rs 500 reversed to your A/c XX1234"))
    assertNull(CaptureAlert.read(null, "Rs 500 to be charged on your Card XX1234"))
    assertEquals(CaptureAlert.Seen("499", false), CaptureAlert.read(null, "Payment of Rs 499 to NETFLIX was successful."))
  }

  @Test
  fun neverSaysTheOppositeOfWhatHappened() {
    assertEquals(CaptureAlert.Seen("500", true), CaptureAlert.read("Rahul", "Rahul has sent ₹500 to your bank account"))
    assertEquals(CaptureAlert.Seen("500", false), CaptureAlert.read(null, "You sent ₹500 to your HDFC credit card"))
    assertEquals(CaptureAlert.Seen("500", false), CaptureAlert.read(null, "Paid ₹500 to your Axis credit card"))
    assertEquals(CaptureAlert.Seen("13,460", true), CaptureAlert.read(null, "INR 13,460.00 deposited in A/c XX123 for Interest paid till 30-Jun"))
    assertEquals(CaptureAlert.Seen("5000", false), CaptureAlert.read(null, "Rs.5000 debited from A/c XX1111 for loan EMI"))
    assertNull(CaptureAlert.read("Payment to Rahul failed", "₹500 was not debited"))
    assertNull(CaptureAlert.read(null, "Mandate for Rs. 100000.00 received today for processing"))
    assertNull(CaptureAlert.read(null, "Loan up to Rs 10 lakh credited in minutes"))
    assertNull(CaptureAlert.read(null, "Get a personal loan of Rs 5,00,000 credited to your account in 10 seconds"))
    assertNull(CaptureAlert.read(null, "Rs 2,00,000 can be credited to your A/c"))
    assertEquals(CaptureAlert.Seen("5000", false), CaptureAlert.read(null, "Rs.5000 debited from A/c XX1111 for Instant Loan EMI"))
    assertEquals(CaptureAlert.Seen("2,00,000", true), CaptureAlert.read(null, "Loan amount of Rs 2,00,000 credited to your A/c XX1111"))
    assertEquals(CaptureAlert.Seen("300", false), CaptureAlert.read(null, "Rs 300 paid to Be Natural"))
  }

  @Test
  fun groupsAmountsTheIndianWay() {
    assertEquals("12,34,567", CaptureAlert.grouped("1234567"))
    assertEquals("1,00,000", CaptureAlert.grouped("100000"))
    assertEquals("500", CaptureAlert.grouped("500"))
    assertEquals("99.50", CaptureAlert.grouped("99.50"))
    assertEquals("12,34,567.50", CaptureAlert.grouped("12,34,567.50"))
  }

  @Test
  fun aCrossedPaymentIsNotBroughtBackByItsSecondNotice() {
    val crossed = "1000000;com.phonepe.app;abc"
    assertTrue(CaptureAlert.isSecondNotice(crossed, "sms:AX-HDFCBK", 1_060_000L))
    assertFalse(CaptureAlert.isSecondNotice(crossed, "com.phonepe.app", 1_060_000L)) // same app: a new payment
    assertFalse(CaptureAlert.isSecondNotice(crossed, "sms:AX-HDFCBK", 1_120_000L)) // too late to be the same one
    assertFalse(CaptureAlert.isSecondNotice(null, "sms:AX-HDFCBK", 1_060_000L))
  }
}

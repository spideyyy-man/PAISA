package expo.modules.paisaandroid

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import javax.crypto.spec.SecretKeySpec

class NotificationSpoolTest {
  @get:Rule
  val tmp = TemporaryFolder()

  private fun testKey(seed: Int = 7) =
    SecretKeySpec(ByteArray(32) { ((it + seed) and 0xFF).toByte() }, "AES")

  @Test
  fun shouldCaptureEnforcesPackageAllowListOtpBlockingAndFinancialSignals() {
    assertTrue(
      NotificationSpool.shouldCapture(
        "com.google.android.apps.nbu.paisa.user",
        "Paid ₹450.00 to Zomato",
        "UPI Ref: 612345678901"
      )
    )
    assertTrue(
      NotificationSpool.shouldCapture(
        "com.sbi.lotusintouch",
        "SBI Alert",
        "Rs. 1,200.00 debited from A/c XX1234"
      )
    )

    // Unknown package blocked even with financial text
    assertFalse(
      NotificationSpool.shouldCapture(
        "com.random.messenger",
        "Paid ₹500",
        "Debited from account"
      )
    )

    // OTP / MPIN / CVV / verification code blocked even on allowed bank/UPI packages with ₹ amount
    assertFalse(
      NotificationSpool.shouldCapture(
        "com.snapwork.hdfc",
        "HDFC Bank OTP",
        "Your OTP for Rs. 2,500.00 transaction is 839201. Do not share with anyone."
      )
    )
    assertFalse(
      NotificationSpool.shouldCapture(
        "com.phonepe.app",
        "Security",
        "Never share your UPI PIN or MPIN for ₹1000 collect requests."
      )
    )

    // Private WhatsApp chats without payment/currency signals blocked
    assertFalse(
      NotificationSpool.shouldCapture(
        "com.whatsapp",
        "Rohan",
        "Hey are we still meeting at 7pm near the station?"
      )
    )
  }

  @Test
  fun encryptsSpoolAtRestWithZeroPlaintextAndPurgesLegacyJsonl() {
    val dir = tmp.newFolder("spool-sec01")
    val legacy = File(dir, NotificationSpoolStore.LEGACY_PLAINTEXT_FILE)
    legacy.writeText("{\"eventId\":\"legacy\",\"body\":\"Paid ₹999\"}\n", Charsets.UTF_8)
    assertTrue(legacy.exists())

    val key = testKey()
    val store = NotificationSpoolStore(dir) { key }
    store.setOwnerUserId("user-asha")
    assertFalse("Legacy plaintext spool must be deleted", legacy.exists())

    val appended = store.append(
      packageName = "com.google.android.apps.nbu.paisa.user",
      title = "Paid ₹750.50 to Blue Tokai",
      body = "Paid via SBI A/c XX1234. UTR: 612398765432",
      postedAt = 1795152000000L
    )
    assertTrue(appended)

    // Duplicate append is ignored idempotently
    assertFalse(
      store.append(
        packageName = "com.google.android.apps.nbu.paisa.user",
        title = "Paid ₹750.50 to Blue Tokai",
        body = "Paid via SBI A/c XX1234. UTR: 612398765432",
        postedAt = 1795152000000L
      )
    )

    val encFile = store.spoolFileFor("user-asha")
    assertTrue(encFile.exists())
    val rawOnDisk = encFile.readText(Charsets.UTF_8)
    assertTrue(rawOnDisk.startsWith("v1:"))
    assertFalse(rawOnDisk.contains("Blue Tokai"))
    assertFalse(rawOnDisk.contains("750.50"))
    assertFalse(rawOnDisk.contains("612398765432"))

    val items = store.readAll("user-asha")
    assertEquals(1, items.size)
    assertEquals("Paid ₹750.50 to Blue Tokai", items[0]["title"])
    assertEquals("Paid via SBI A/c XX1234. UTR: 612398765432", items[0]["body"])
    assertEquals("kotlin-nl-2", items[0]["parserVersion"])

    val eventId = items[0]["eventId"] as String
    store.acknowledge("user-asha", listOf(eventId))
    assertFalse(encFile.exists())
    assertTrue(store.readAll("user-asha").isEmpty())
  }

  @Test
  fun skipsTamperedOrWrongKeyCiphertextWithoutCrashing() {
    val dir = tmp.newFolder("spool-tamper")
    val key = testKey(11)
    val store = NotificationSpoolStore(dir) { key }
    store.setOwnerUserId("user-asha")

    assertTrue(
      store.append(
        packageName = "com.phonepe.app",
        title = "Money Sent",
        body = "Paid Rs. 250 to Cafe. UTR: 600011112222",
        postedAt = 1795152001000L
      )
    )
    assertTrue(
      store.append(
        packageName = "com.phonepe.app",
        title = "Money Received",
        body = "Received Rs. 900 from Priya. UTR: 600033334444",
        postedAt = 1795152002000L
      )
    )

    val encFile = store.spoolFileFor("user-asha")
    val lines = encFile.readLines(Charsets.UTF_8).toMutableList()
    assertEquals(2, lines.size)

    // Corrupt first ciphertext line + inject a garbage line; second valid line must still unseal cleanly
    val first = lines[0]
    val flippedChar = if (first.last() == 'a') 'b' else 'a'
    lines[0] = first.dropLast(1) + flippedChar
    lines.add("not-valid-ciphertext")
    encFile.writeText(lines.joinToString("\n") + "\n", Charsets.UTF_8)

    val recovered = store.readAll("user-asha")
    assertEquals(1, recovered.size)
    assertEquals("Received Rs. 900 from Priya. UTR: 600033334444", recovered[0]["body"])

    // Wrong AES key fails closed with empty list
    val wrongKeyStore = NotificationSpoolStore(dir) { testKey(99) }
    assertTrue(wrongKeyStore.readAll("user-asha").isEmpty())

    // Acknowledging rewrites the queue, but the unreadable lines are quarantined, never destroyed
    assertEquals(3, store.health("user-asha")["pending"]) // counted without decrypting, so all three lines
    store.acknowledge("user-asha", listOf(recovered[0]["eventId"] as String))
    assertFalse(encFile.exists())
    assertEquals(0, store.health("user-asha")["pending"])
    val quarantine = File(dir, encFile.name + ".quarantine")
    assertEquals(2, quarantine.readLines(Charsets.UTF_8).count { it.isNotBlank() })
    assertEquals(2, store.health("user-asha")["quarantined"])
  }

  @Test
  fun quarantinedLinesRejoinTheQueueOnceTheyDecryptAgain() {
    val dir = tmp.newFolder("spool-recover")
    val good = NotificationSpoolStore(dir) { testKey(51) }
    good.setOwnerUserId("user-a")
    assertTrue(good.append("com.phonepe.app", "Paid", "Paid Rs. 70 to Chai", 1795152000000L))
    assertTrue(good.append("com.phonepe.app", "Paid", "Paid Rs. 80 to Chai", 1795152001000L))

    // A read while the key is wrong/unavailable quarantines every line instead of losing it
    val broken = NotificationSpoolStore(dir) { testKey(52) }
    broken.acknowledge("user-a", listOf("nothing-matches"))
    assertEquals(2, good.health("user-a")["quarantined"])

    // With the right key again, the events come back and the quarantine empties
    val items = good.readAll("user-a")
    assertEquals(listOf("Paid Rs. 70 to Chai", "Paid Rs. 80 to Chai"), items.map { it["body"] })
    assertEquals(0, good.health("user-a")["quarantined"])
  }

  @Test
  fun fullQueueRefusesNewEventsVisiblyInsteadOfEvictingOldOnes() {
    val dir = tmp.newFolder("spool-full")
    val store = NotificationSpoolStore(dir, maxLines = 5) { testKey(31) }
    store.setOwnerUserId("user-a")
    for (i in 0 until 5) {
      assertTrue(store.append("com.phonepe.app", "Paid", "Paid Rs. ${i + 1} to Shop", 1795152000000L + i))
    }
    assertFalse(store.append("com.phonepe.app", "Paid", "Paid Rs. 99999 to Late Shop", 1795159999999L))
    val items = store.readAll("user-a")
    assertEquals(5, items.size)
    assertEquals("Paid Rs. 1 to Shop", items[0]["body"]) // oldest kept
    assertEquals(1, store.health("user-a")["overflowDropped"])
  }

  @Test
  fun migratesTheSingleV1SpoolIntoTheOwnersQueue() {
    val dir = tmp.newFolder("spool-migrate")
    val key = testKey(41)
    val store = NotificationSpoolStore(dir) { key }
    store.setOwnerUserId("user-a")
    assertTrue(store.append("com.phonepe.app", "Paid", "Paid Rs. 10 to Tea", 1795152000000L))
    // Simulate the v1 layout: one shared file name
    store.spoolFileFor("user-a").renameTo(File(dir, NotificationSpoolStore.ENCRYPTED_SPOOL_FILE))
    assertEquals(1, store.readAll("user-a").size)
    assertFalse(File(dir, NotificationSpoolStore.ENCRYPTED_SPOOL_FILE).exists())
  }

  @Test
  fun enforcesOwnerIsolationAndKeepsEachProfilesQueueOnOwnerChange() {
    val dir = tmp.newFolder("spool-sec02")
    val key = testKey(21)
    val store = NotificationSpoolStore(dir) { key }

    // Unowned device drops incoming notifications immediately
    assertNull(store.getOwnerUserId())
    assertFalse(
      store.append(
        packageName = "com.google.android.apps.nbu.paisa.user",
        title = "Paid ₹100",
        body = "Paid ₹100 to Store",
        postedAt = 1795152010000L
      )
    )

    // Bind owner to User A and spool a notification
    store.setOwnerUserId("user-a")
    assertEquals("user-a", store.getOwnerUserId())
    assertTrue(
      store.append(
        packageName = "com.google.android.apps.nbu.paisa.user",
        title = "Paid ₹420",
        body = "Paid ₹420 to Bakery. UTR: 655566667777",
        postedAt = 1795152015000L
      )
    )

    val ownerItems = store.readAll("user-a")
    assertEquals(1, ownerItems.size)
    val eventId = ownerItems[0]["eventId"] as String

    // User B cannot read or acknowledge User A's queue
    assertTrue(store.readAll("user-b").isEmpty())
    store.acknowledge("user-b", listOf(eventId))
    assertEquals(1, store.readAll("user-a").size)

    // Changing owner to User B routes new events to B; A's queued events stay A's and are not lost
    store.setOwnerUserId("user-b")
    assertEquals("user-b", store.getOwnerUserId())
    assertTrue(store.readAll("user-b").isEmpty())
    assertTrue(
      store.append(
        packageName = "com.google.android.apps.nbu.paisa.user",
        title = "Paid ₹60",
        body = "Paid ₹60 to Tea Stall",
        postedAt = 1795152020000L
      )
    )
    assertEquals(1, store.readAll("user-b").size)
    assertEquals(listOf("Paid ₹420 to Bakery. UTR: 655566667777"), store.readAll("user-a").map { it["body"] })

    // Deleting a profile purges only that profile's queue
    store.purgeOwner("user-a")
    assertTrue(store.readAll("user-a").isEmpty())
    assertEquals(1, store.readAll("user-b").size)
  }

  private fun NotificationSpoolStore.paid(rupees: Int, at: Long = 1795152000000L + rupees, pkg: String = "com.phonepe.app") =
    append(pkg, "Paid", "Paid Rs. $rupees to Shop", at)

  @Test
  fun aRepostedAlertIsNotCaughtAgainAfterItLeftTheQueue() {
    val dir = tmp.newFolder("spool-seen")
    val store = NotificationSpoolStore(dir) { testKey() }
    store.setOwnerUserId("user-a")
    assertTrue(store.paid(10))
    val id = store.readAll("user-a")[0]["eventId"] as String
    store.acknowledge("user-a", listOf(id))
    assertFalse(store.paid(10))
    assertTrue(store.readAll("user-a").isEmpty())
    // Once something is remembered, an app update no longer hides older alerts.
    assertTrue(store.captureSince(Long.MAX_VALUE) < Long.MAX_VALUE)

    store.purgeOwner("user-a")
    assertEquals(listOf(NotificationSpoolStore.OWNER_FILE), dir.list()!!.toList())
    assertTrue(store.paid(10))
  }

  @Test
  fun aCrossedPaymentsSecondNoticeIsNotCaughtWhenItIsRepostedLater() {
    val store = NotificationSpoolStore(tmp.newFolder("spool-crossed")) { testKey() }
    val id = NotificationSpool.computeEventId("com.phonepe.app", 1795152000010L, "Paid", "Paid Rs. 10 to Shop")
    store.remember(id) // capture is off: nothing to remember it for
    store.setOwnerUserId("user-a")
    store.remember(id)
    assertFalse(store.paid(10))
    assertTrue(store.paid(20))
    assertEquals(1, store.readAll("user-a").size)
  }

  @Test
  fun aQueueLeftByTheOldVersionIsStillReadAndNotCaughtTwice() {
    val dir = tmp.newFolder("spool-upgrade")
    val store = NotificationSpoolStore(dir) { testKey() }
    store.setOwnerUserId("user-a")
    assertTrue(store.paid(10))
    File(dir, store.spoolFileFor("user-a").name + ".seen").delete() // the old version kept no such file
    assertEquals(Long.MAX_VALUE, store.captureSince(Long.MAX_VALUE))
    assertFalse(store.paid(10))
    assertTrue(store.paid(20))
    assertEquals(2, store.readAll("user-a").size)
  }

  @Test
  fun appendingAndCountingNeverDecryptTheQueueAndSurvivesAHalfWrittenLine() {
    val dir = tmp.newFolder("spool-append")
    var keyUses = 0
    val store = NotificationSpoolStore(dir) { keyUses++; testKey() }
    store.setOwnerUserId("user-a")
    for (i in 1..100) assertTrue(store.paid(i))
    assertEquals(100, store.health("user-a")["pending"])
    assertEquals(100, keyUses)

    val file = store.spoolFileFor("user-a")
    file.appendText("v1:00ff") // power lost while writing
    assertTrue(store.paid(101))
    assertEquals(101, store.readAll("user-a").size)
  }

  @Test
  fun aSourceSwitchedOffIsNotStored() {
    val dir = tmp.newFolder("spool-sources")
    val store = NotificationSpoolStore(dir) { testKey() }
    store.setOwnerUserId("user-a")
    val sms = NotificationSpool.SMS_PREFIX + "AX-HDFCBK"
    assertTrue(store.paid(1)) // never set: both on, as before the update
    store.setCaptureSources(sms = true, notification = false)
    assertFalse(store.paid(2))
    assertTrue(store.paid(3, pkg = sms))
    store.setCaptureSources(sms = false, notification = false)
    assertFalse(store.paid(4, pkg = sms))
    store.setCaptureSources(sms = false, notification = true)
    assertTrue(store.paid(5))
    assertEquals(3, store.readAll("user-a").size)
  }

  @Test
  fun aStaleKeyIsFetchedOnceMoreAndARealFailureIsCounted() {
    val dir = tmp.newFolder("spool-key")
    var stale = true
    val store = NotificationSpoolStore(dir, forgetKey = { stale = false }) { check(!stale) { "stale" }; testKey() }
    store.setOwnerUserId("user-a")
    assertTrue(store.paid(1))
    assertEquals(0, store.health("user-a")["failed"])

    val broken = NotificationSpoolStore(dir) { throw IllegalStateException("no key") }
    assertFalse(broken.paid(2))
    assertEquals(1, store.health("user-a")["failed"])
    assertTrue(store.paid(2)) // not remembered as caught
  }

  @Test
  fun clearingTheLossCountersKeepsTheQueueAndTheQuarantine() {
    val dir = tmp.newFolder("spool-clear")
    val store = NotificationSpoolStore(dir, maxLines = 1) { testKey() }
    store.setOwnerUserId("user-a")
    assertTrue(store.paid(1))
    NotificationSpoolStore(dir) { testKey(99) }.acknowledge("user-a", listOf("nothing-matches")) // sets the line aside
    assertTrue(store.paid(2))
    assertFalse(store.paid(3)) // full
    assertFalse(NotificationSpoolStore(dir) { throw IllegalStateException("no key") }.paid(4))
    assertEquals(mapOf("pending" to 1, "quarantined" to 1, "overflowDropped" to 1, "failed" to 1), store.health("user-a"))

    store.clearLossCounters("user-a")
    assertEquals(mapOf("pending" to 1, "quarantined" to 1, "overflowDropped" to 0, "failed" to 0), store.health("user-a"))
  }

  @Test
  fun picksTheTextOfAnAlert() {
    assertEquals("big", NotificationSpool.pickBody("big", "text", emptyList(), "title"))
    assertEquals("text", NotificationSpool.pickBody("", "text", listOf("line"), "title"))
    assertEquals("last", NotificationSpool.pickBody(null, null, listOf("first", "last"), "title"))
    assertEquals("₹500 received from Asha", NotificationSpool.pickBody(null, "", emptyList(), "₹500 received from Asha"))
    assertNull(NotificationSpool.pickBody(null, null, emptyList(), null))
  }

  @Test
  fun currentBankAndPaymentAppsAreHeard() {
    for (pkg in listOf("com.hdfcbank.android.now", "com.snapwork.hdfc", "com.dreamplug.androidapp", "com.canarabank.mobility")) {
      assertTrue(pkg, NotificationSpool.shouldCapture(pkg, null, "Rs.500 debited from A/c XX1122"))
    }
  }

  @Test
  fun neverShareFootersDoNotHideBankAlertsButOtpsStayBlocked() {
    val sms = NotificationSpool.SMS_PREFIX + "AX-HDFCBK"
    assertTrue(NotificationSpool.shouldCapture(sms, null, "Rs.500.00 debited from A/c XX1122. Do not share OTP with anyone."))
    assertTrue(NotificationSpool.shouldCapture(sms, null, "INR 90 credited to A/c XX1122. Never share your PIN, CVV or OTP with anyone."))
    assertTrue(NotificationSpool.shouldCapture(sms, null, "Rs.500 debited from A/c XX1122. Bank never asks for OTP, PIN or CVV."))
    assertTrue(NotificationSpool.shouldCapture(sms, null, "Rs.500 debited from A/c XX1122. Never enter UPI PIN to receive money."))
    assertTrue(NotificationSpool.shouldCapture(sms, null, "Rs.500 debited from A/c XX1122. Do not share your card details with anyone."))
    for (done in listOf(
      "Alert: Rs 750 charged on your Card XX1234 at UBER. Never share your OTP or CVV.",
      "Txn of INR 500 done at BIG BAZAAR using HDFC Card XX1234. Do not share OTP with anyone.",
      "Payment of Rs 499 to NETFLIX was successful. Never share your UPI PIN.",
      "Rs 500 reversed to your A/c XX1234. Do not share OTP.",
      "Rs 500 sent to Ravi, never share your OTP.",
    )) assertTrue(done, NotificationSpool.shouldCapture(sms, null, done))
    for (code in listOf(
      "OTP has been sent to your registered mobile number for payment of Rs 500 to Amazon.",
      "OTP sent for your txn of Rs 500 at AMAZON on Card XX1234. 482913 is the code.",
      "OTP needed for txn of Rs 500 made at AMAZON on Card XX1234. 482913 is the code.",
      "Rs 500 paid at AMAZON needs an OTP. 482913 is your verification code.",
      "OTP verification successful for payment of Rs 500 to Amazon.",
      "OTP for your payment of Rs 500 at AMAZON on Card XX1234 has been sent to your mobile number.",
      "OTP for payment of Rs.500 to Amazon sent to your registered mobile number.",
      "Your OTP for txn of Rs 500.00 at AMAZON has been sent to your registered mobile.",
    )) assertFalse(code, NotificationSpool.shouldCapture(sms, null, code))
    assertFalse(NotificationSpool.shouldCapture(sms, null, "OTP 839201 for Rs.500 to be debited. Do not share OTP with anyone."))
    assertFalse(NotificationSpool.shouldCapture(sms, null, "Rs.500 will be debited. Do not share OTP 839201 with anyone."))
    assertFalse(NotificationSpool.shouldCapture(sms, null, "Use 839201 to approve. Rs.500 will be debited. Do not share OTP with anyone."))
    assertFalse(NotificationSpool.shouldCapture(sms, null, "Use 839201 for Rs.500. Do not share OTP with anyone."))
    assertFalse(NotificationSpool.shouldCapture(sms, null, "Use 839201 to get Rs.500 debited. Do not share it with anyone."))
  }

  @Test
  fun whatsappNeedsAnAmountNextToTheCurrency() {
    assertFalse(NotificationSpool.shouldCapture("com.whatsapp", "Ravi", "I sent the photos, did you get them?"))
    assertFalse(NotificationSpool.shouldCapture("com.whatsapp", "Ravi", "hours of fun, paid in full"))
    assertFalse(NotificationSpool.shouldCapture("com.whatsapp", "Ravi", "bro I paid Rs 500 for dinner, send me your share"))
    for (chat in listOf("Rs 500 received thanks bro", "₹500 sent, please check", "₹500 to be returned tomorrow", "₹500 sent to  you", "₹500 sent to your gpay")) {
      assertFalse(chat, NotificationSpool.shouldCapture("com.whatsapp", "Rahul", chat))
    }
    assertTrue(NotificationSpool.shouldCapture("com.whatsapp", "Ravi", "You received ₹250 from Ravi"))
    assertTrue(NotificationSpool.shouldCapture("com.whatsapp", "WhatsApp Pay", "Rs. 1,000 sent to Meena"))
  }

  @Test
  fun bankSmsSendersAreCapturedAndEverythingElseIsDropped() {
    assertTrue(NotificationSpool.isBankSmsSender("AX-HDFCBK"))
    assertTrue(NotificationSpool.isBankSmsSender("vm-sbiinb-s"))
    assertTrue(NotificationSpool.isBankSmsSender("ICICIB"))
    assertTrue(NotificationSpool.isBankSmsSender("AX-UCOBNK"))
    assertTrue(NotificationSpool.isBankSmsSender("VM-ONECRD-S"))
    assertFalse(NotificationSpool.isBankSmsSender("+919876543210")) // personal number
    assertFalse(NotificationSpool.isBankSmsSender("AX-HDFCBK-P")) // promotion
    assertFalse(NotificationSpool.isBankSmsSender("AX-SWIGGY"))

    val sms = NotificationSpool.SMS_PREFIX + "AX-HDFCBK-S"
    assertTrue(NotificationSpool.shouldCapture(sms, null, "Rs.500.00 debited from A/c XX1122. UPI Ref 611122223333"))
    assertFalse(NotificationSpool.shouldCapture(sms, null, "123456 is your OTP. Do not share it."))
    assertFalse(NotificationSpool.shouldCapture(NotificationSpool.SMS_PREFIX + "+919876543210", null, "Rs.500 sent, check UPI"))
  }
}

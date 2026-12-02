package expo.modules.paisaandroid

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

object NotificationSpool {
  private const val SPOOL_FILE = "paisa_notification_spool.jsonl"
  private const val MAX_SPOOL_LINES = 500
  private val lock = Any()

  val ALLOWED_PACKAGES = setOf(
    "com.google.android.apps.nbu.paisa.user", // Google Pay
    "com.phonepe.app",                        // PhonePe
    "net.one97.paytm",                        // Paytm
    "com.fampay.in",                          // FamApp / FamPay
    "in.org.npci.upiapp",                     // BHIM
    "com.whatsapp",                           // WhatsApp Pay
    "in.amazon.mShop.android.shopping",       // Amazon Pay
    "com.sbi.lotusintouch",                   // SBI YONO
    "com.sbi.SBIFreedomPlus",                 // YONO Lite SBI
    "com.snapwork.hdfc",                      // HDFC Bank
    "com.csam.icici.bank.imobile",            // ICICI iMobile
    "com.axis.mobile",                        // Axis Mobile
    "com.msf.kbank.mobile",                   // Kotak Mobile
    "com.idfcfirstbank.optimus"               // IDFC FIRST
  )

  private val OTP_OR_PRIVATE_REGEX = Regex(
    "\\b(otp|one[\\s-]?time[\\s-]?password|verification\\s*code|cvv|mpin|upi\\s*pin|do\\s*not\\s*share)\\b",
    RegexOption.IGNORE_CASE
  )

  private val CURRENCY_OR_TX_REGEX = Regex(
    "(₹|rs\\.?|inr|\\bpaid\\b|\\bcredited\\b|\\bdebited\\b|\\breceived\\b|\\bsent\\b|\\bupi\\b|\\bwithdrawn\\b|\\brefund\\b)",
    RegexOption.IGNORE_CASE
  )

  fun shouldCapture(packageName: String, title: String?, body: String): Boolean {
    if (!ALLOWED_PACKAGES.contains(packageName)) return false
    val combined = "${title ?: ""} $body".trim()
    if (combined.isEmpty()) return false
    if (OTP_OR_PRIVATE_REGEX.containsMatchIn(combined)) return false
    // Never capture private WhatsApp chats or generic bank promo notifications without financial signals
    if (!CURRENCY_OR_TX_REGEX.containsMatchIn(combined)) return false
    return true
  }

  fun computeEventId(packageName: String, postedAt: Long, title: String?, body: String): String {
    val raw = "$packageName|$postedAt|${title ?: ""}|$body"
    val digest = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { "%02x".format(it) }.take(32)
  }

  fun append(context: Context, packageName: String, title: String?, body: String, postedAt: Long) {
    val eventId = computeEventId(packageName, postedAt, title, body)
    val obj = JSONObject().apply {
      put("eventId", eventId)
      put("packageName", packageName)
      put("title", title ?: JSONObject.NULL)
      put("body", body)
      put("postedAt", postedAt)
      put("parserVersion", "kotlin-nl-1")
    }
    synchronized(lock) {
      val file = File(context.filesDir, SPOOL_FILE)
      val existing = if (file.exists()) file.readLines().toMutableList() else mutableListOf()
      if (existing.any { it.contains("\"eventId\":\"$eventId\"") }) return
      existing.add(obj.toString())
      val trimmed = if (existing.size > MAX_SPOOL_LINES) existing.takeLast(MAX_SPOOL_LINES) else existing
      file.writeText(trimmed.joinToString("\n") + "\n", Charsets.UTF_8)
    }
  }

  fun readAll(context: Context): List<Map<String, Any?>> {
    synchronized(lock) {
      val file = File(context.filesDir, SPOOL_FILE)
      if (!file.exists()) return emptyList()
      return file.readLines().mapNotNull { line ->
        val trimmed = line.trim()
        if (trimmed.isEmpty()) return@mapNotNull null
        try {
          val o = JSONObject(trimmed)
          mapOf(
            "eventId" to o.getString("eventId"),
            "packageName" to o.getString("packageName"),
            "title" to if (o.isNull("title")) null else o.getString("title"),
            "body" to o.getString("body"),
            "postedAt" to o.getLong("postedAt").toDouble(),
            "parserVersion" to o.optString("parserVersion", "kotlin-nl-1")
          )
        } catch (_: Exception) {
          null
        }
      }
    }
  }

  fun acknowledge(context: Context, eventIds: List<String>) {
    if (eventIds.isEmpty()) return
    val idSet = eventIds.toSet()
    synchronized(lock) {
      val file = File(context.filesDir, SPOOL_FILE)
      if (!file.exists()) return
      val kept = file.readLines().filter { line ->
        val trimmed = line.trim()
        if (trimmed.isEmpty()) return@filter false
        try {
          !idSet.contains(JSONObject(trimmed).getString("eventId"))
        } catch (_: Exception) {
          false
        }
      }
      if (kept.isEmpty()) {
        file.delete()
      } else {
        file.writeText(kept.joinToString("\n") + "\n", Charsets.UTF_8)
      }
    }
  }
}

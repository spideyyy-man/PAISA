package expo.modules.paisaandroid

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.Executors
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class SpoolRecord(
  val eventId: String,
  val packageName: String,
  val title: String?,
  val body: String,
  val postedAt: Long,
  val parserVersion: String = "kotlin-nl-2"
) {
  fun toMap(): Map<String, Any?> = mapOf(
    "eventId" to eventId,
    "packageName" to packageName,
    "title" to title,
    "body" to body,
    "postedAt" to postedAt.toDouble(),
    "parserVersion" to parserVersion
  )
}

/**
 * Pure-JVM encrypted notification spool store.
 * Production binds `dir = context.filesDir` and `keyProvider` to an AndroidKeyStore 256-bit AES-GCM key.
 * JUnit tests inject a temporary directory and a JVM `SecretKeySpec` without needing Robolectric.
 */
class NotificationSpoolStore(
  private val dir: File,
  private val lock: Any = Any(),
  private val maxLines: Int = MAX_SPOOL_LINES,
  private val forgetKey: () -> Unit = {},
  private val keyProvider: () -> SecretKey
) {
  companion object {
    const val LEGACY_PLAINTEXT_FILE = "paisa_notification_spool.jsonl"
    const val ENCRYPTED_SPOOL_FILE = "paisa_notification_spool.enc"
    const val OWNER_FILE = "paisa_notification_owner.txt"
    const val SOURCES_FILE = "paisa_capture_sources.txt"
    const val MAX_SPOOL_LINES = 2000
    private const val FRAME_VERSION: Int = 1
    private const val GCM_IV_BYTES = 12
    private const val GCM_TAG_BITS = 128

    /** Per-profile spool file; the name is a hash so the profile id is not written in clear. */
    fun spoolFileName(ownerUserId: String): String {
      val digest = MessageDigest.getInstance("SHA-256").digest(ownerUserId.toByteArray(Charsets.UTF_8))
      return "paisa_notification_spool_${toHex(digest).take(16)}.enc"
    }

    private fun aadForOwner(ownerUserId: String): ByteArray =
      "paisa-spool-v1:$ownerUserId".toByteArray(Charsets.UTF_8)

    private fun toHex(bytes: ByteArray): String {
      val sb = StringBuilder(bytes.size * 2)
      for (b in bytes) {
        val v = b.toInt() and 0xFF
        sb.append( Character.forDigit(v ushr 4, 16) )
        sb.append( Character.forDigit(v and 0x0F, 16) )
      }
      return sb.toString()
    }

    private fun fromHex(hex: String): ByteArray? {
      if (hex.isEmpty() || hex.length % 2 != 0) return null
      val out = ByteArray(hex.length / 2)
      var i = 0
      while (i < hex.length) {
        val hi = Character.digit(hex[i], 16)
        val lo = Character.digit(hex[i + 1], 16)
        if (hi < 0 || lo < 0) return null
        out[i / 2] = ((hi shl 4) or lo).toByte()
        i += 2
      }
      return out
    }

    private fun encodeFrame(record: SpoolRecord): ByteArray {
      val baos = ByteArrayOutputStream(256)
      DataOutputStream(baos).use { out ->
        out.writeByte(FRAME_VERSION)
        out.writeUTF(record.eventId)
        out.writeUTF(record.packageName)
        out.writeBoolean(record.title != null)
        if (record.title != null) {
          out.writeUTF(record.title)
        }
        out.writeUTF(record.body)
        out.writeLong(record.postedAt)
        out.writeUTF(record.parserVersion)
      }
      return baos.toByteArray()
    }

    private fun decodeFrame(bytes: ByteArray): SpoolRecord? {
      return try {
        DataInputStream(ByteArrayInputStream(bytes)).use { input ->
          val version = input.readByte().toInt()
          if (version != FRAME_VERSION) return null
          val eventId = input.readUTF()
          val packageName = input.readUTF()
          val hasTitle = input.readBoolean()
          val title = if (hasTitle) input.readUTF() else null
          val body = input.readUTF()
          val postedAt = input.readLong()
          val parserVersion = input.readUTF()
          SpoolRecord(
            eventId = eventId,
            packageName = packageName,
            title = title,
            body = body,
            postedAt = postedAt,
            parserVersion = parserVersion
          )
        }
      } catch (_: Exception) {
        null
      }
    }
  }

  private fun purgeLegacyPlaintextUnlocked() {
    val legacy = File(dir, LEGACY_PLAINTEXT_FILE)
    if (legacy.exists()) {
      legacy.delete()
    }
  }

  private fun readOwnerUnlocked(): String? {
    val file = File(dir, OWNER_FILE)
    if (!file.exists()) return null
    return try {
      file.readText(Charsets.UTF_8).trim().takeIf { it.isNotEmpty() }
    } catch (_: Exception) {
      null
    }
  }

  /** The provider may cache its key; a stale handle is dropped and fetched once more. A bad tag is bad data, not a bad key. */
  private fun <T> withKey(block: (SecretKey) -> T): T =
    try {
      block(keyProvider())
    } catch (e: AEADBadTagException) {
      throw e
    } catch (_: Exception) {
      forgetKey()
      block(keyProvider())
    }

  private fun sealRecord(record: SpoolRecord, ownerUserId: String): String = withKey { key ->
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key)
    val iv = cipher.iv ?: throw IllegalStateException("Missing AES-GCM IV")
    require(iv.size == GCM_IV_BYTES) { "Unexpected AES-GCM IV size: ${iv.size}" }
    cipher.updateAAD(aadForOwner(ownerUserId))
    val plaintext = encodeFrame(record)
    val ciphertext = try {
      cipher.doFinal(plaintext)
    } finally {
      plaintext.fill(0)
    }
    "v1:${toHex(iv + ciphertext)}"
  }

  private fun unsealRecord(line: String, ownerUserId: String): SpoolRecord? {
    val trimmed = line.trim()
    if (!trimmed.startsWith("v1:")) return null
    val raw = fromHex(trimmed.substring(3)) ?: return null
    if (raw.size < GCM_IV_BYTES + GCM_TAG_BITS / 8) return null
    return try {
      withKey { key ->
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, raw, 0, GCM_IV_BYTES))
        cipher.updateAAD(aadForOwner(ownerUserId))
        val plaintext = cipher.doFinal(raw, GCM_IV_BYTES, raw.size - GCM_IV_BYTES)
        try {
          decodeFrame(plaintext)
        } finally {
          plaintext.fill(0)
        }
      }
    } catch (_: Exception) {
      null
    }
  }

  fun spoolFileFor(userId: String): File = File(dir, spoolFileName(userId.trim()))
  private fun quarantineFileFor(userId: String) = File(dir, spoolFileName(userId.trim()) + ".quarantine")
  private fun overflowFileFor(userId: String) = File(dir, spoolFileName(userId.trim()) + ".overflow")
  private fun failedFileFor(userId: String) = File(dir, spoolFileName(userId.trim()) + ".failed")
  private fun seenFileFor(userId: String) = File(dir, spoolFileName(userId.trim()) + ".seen")

  /** The pre-v2 single spool belongs to whoever owned capture when it was written; move it into that owner's file. */
  private fun migrateSingleSpoolUnlocked() {
    val single = File(dir, ENCRYPTED_SPOOL_FILE)
    if (!single.exists()) return
    val owner = readOwnerUnlocked() ?: return
    val target = spoolFileFor(owner)
    if (!target.exists() && single.renameTo(target)) return
    target.appendText(single.readText(Charsets.UTF_8), Charsets.UTF_8)
    single.delete()
  }

  private class SpoolContents(val valid: List<Pair<String, SpoolRecord>>, val unreadable: List<String>)

  /** Throws on I/O failure so callers never mistake an unreadable file for an empty queue. */
  private fun readSpoolUnlocked(userId: String): SpoolContents {
    val file = spoolFileFor(userId)
    if (!file.exists()) return SpoolContents(emptyList(), emptyList())
    val valid = mutableListOf<Pair<String, SpoolRecord>>()
    val unreadable = mutableListOf<String>()
    for (line in file.readLines(Charsets.UTF_8)) {
      val t = line.trim()
      if (t.isEmpty()) continue
      val rec = unsealRecord(t, userId)
      if (rec == null) unreadable.add(t) else valid.add(t to rec)
    }
    return SpoolContents(valid, unreadable)
  }

  /**
   * Rewrites one owner's queue. Lines that cannot be decrypted are first moved, still sealed, to a
   * quarantine file so a rewrite never destroys evidence; the queue itself is replaced write-then-rename.
   */
  private fun rewriteSpoolUnlocked(userId: String, contents: SpoolContents, lines: List<String>) {
    if (contents.unreadable.isNotEmpty()) {
      FileOutputStream(quarantineFileFor(userId), true).use { out ->
        out.write((contents.unreadable.joinToString("\n") + "\n").toByteArray(Charsets.UTF_8))
        out.fd.sync()
      }
    }
    val target = spoolFileFor(userId)
    if (lines.isEmpty()) {
      if (target.exists()) target.delete()
      return
    }
    val tmp = File(dir, target.name + ".tmp")
    FileOutputStream(tmp).use { out ->
      out.write((lines.joinToString("\n") + "\n").toByteArray(Charsets.UTF_8))
      out.fd.sync()
    }
    if (!tmp.renameTo(target)) {
      // Windows (JVM tests) will not rename over an existing file; Android does so atomically above.
      target.delete()
      check(tmp.renameTo(target)) { "Could not replace the notification spool" }
    }
  }

  private fun readCounter(file: File): Int =
    try { if (file.exists()) file.readText(Charsets.UTF_8).trim().toInt() else 0 } catch (_: Exception) { 0 }

  private fun countLines(file: File): Int =
    try { if (file.exists()) file.readLines(Charsets.UTF_8).count { it.isNotBlank() } else 0 } catch (_: Exception) { 0 }

  private fun bump(file: File) = file.writeText((readCounter(file) + 1).toString(), Charsets.UTF_8)

  /** Adds one line without reading the rest. A line cut short by a power loss is closed first, so it cannot damage this one. */
  private fun appendLineUnlocked(file: File, line: String) {
    val cutShort = file.length() > 0 && RandomAccessFile(file, "r").use { it.seek(it.length() - 1); it.read() != '\n'.code }
    FileOutputStream(file, true).use { out ->
      out.write(((if (cutShort) "\n" else "") + line + "\n").toByteArray(Charsets.UTF_8))
      out.fd.sync()
    }
  }

  /**
   * Ids (hashes, never content) of events already queued, kept after they leave the queue so a re-posted
   * alert is not caught twice. The first call after an update starts from what the old version left queued.
   */
  private fun seenUnlocked(userId: String): List<String> {
    val file = seenFileFor(userId)
    if (!file.exists()) {
      val queued = readSpoolUnlocked(userId).valid.map { it.second.eventId }
      file.writeText(queued.joinToString("") { "$it\n" }, Charsets.UTF_8)
    }
    return file.readLines(Charsets.UTF_8).filter { it.isNotBlank() }
  }

  private fun rememberUnlocked(userId: String, seen: List<String>, eventId: String) {
    try {
      if (seen.size < maxLines * 2) appendLineUnlocked(seenFileFor(userId), eventId)
      else seenFileFor(userId).writeText((seen.takeLast(maxLines) + eventId).joinToString("") { "$it\n" }, Charsets.UTF_8)
    } catch (_: Exception) {
      // The event itself is queued; at worst a re-post is caught again and ingested idempotently.
    }
  }

  /** Sources switched on in Paisa; no file (never set, or before an update) means all of them. */
  private fun sourcesUnlocked(): Set<String> {
    val file = File(dir, SOURCES_FILE)
    return if (file.exists()) file.readText(Charsets.UTF_8)
      .trim().split(',').filter { it.isNotEmpty() }.toSet() else setOf("sms", "notification")
  }

  fun setCaptureSources(sms: Boolean, notification: Boolean) {
    synchronized(lock) {
      if (!dir.exists()) dir.mkdirs()
      val next = setOfNotNull("sms".takeIf { sms }, "notification".takeIf { notification })
      // Written only on a change: its date is when the current choice began (captureSince).
      if (next != sourcesUnlocked()) File(dir, SOURCES_FILE).writeText(next.joinToString(","), Charsets.UTF_8)
    }
  }

  /**
   * Alerts shown before this are not picked up when the listener reconnects: capture was off or belonged to
   * another profile, or (nothing remembered yet) an older version may already have handled them.
   */
  fun captureSince(appUpdatedAt: Long): Long = synchronized(lock) {
    val remembered = readOwnerUnlocked()?.let { seenFileFor(it).exists() } == true
    maxOf(File(dir, OWNER_FILE).lastModified(), File(dir, SOURCES_FILE).lastModified(), if (remembered) 0L else appUpdatedAt)
  }

  fun getOwnerUserId(): String? = synchronized(lock) {
    purgeLegacyPlaintextUnlocked()
    readOwnerUnlocked()
  }

  /**
   * Changes which profile new events are captured for. Queues are per profile and survive the change,
   * so events already captured for one profile are never deleted or handed to another.
   */
  fun setOwnerUserId(userId: String?) {
    synchronized(lock) {
      if (!dir.exists()) dir.mkdirs()
      purgeLegacyPlaintextUnlocked()
      migrateSingleSpoolUnlocked()
      val next = userId?.trim()?.takeIf { it.isNotEmpty() }
      val ownerFile = File(dir, OWNER_FILE)
      if (next == null) {
        if (ownerFile.exists()) ownerFile.delete()
      } else if (next != readOwnerUnlocked()) {
        ownerFile.writeText(next, Charsets.UTF_8)
      }
    }
  }

  /** Erases one profile's queue, quarantine and counters. Only for profile deletion. */
  fun purgeOwner(userId: String) {
    val id = userId.trim()
    if (id.isEmpty()) return
    synchronized(lock) {
      migrateSingleSpoolUnlocked()
      listOf(spoolFileFor(id), quarantineFileFor(id), overflowFileFor(id), failedFileFor(id), seenFileFor(id)).forEach { if (it.exists()) it.delete() }
    }
  }

  /** The user has read the warning: later losses count from zero. The queue and quarantine are not touched. */
  fun clearLossCounters(userId: String) {
    val id = userId.trim()
    if (id.isEmpty()) return
    synchronized(lock) {
      listOf(overflowFileFor(id), failedFileFor(id)).forEach { if (it.exists()) it.delete() }
    }
  }

  fun append(packageName: String, title: String?, body: String, postedAt: Long): Boolean {
    val safeTitle = NotificationSpool.cleanTitle(title)
    val safeBody = NotificationSpool.cleanBody(body)
    if (safeBody.isEmpty()) return false
    if (!NotificationSpool.shouldCapture(packageName, safeTitle, safeBody)) return false

    synchronized(lock) {
      if (!dir.exists()) dir.mkdirs()
      purgeLegacyPlaintextUnlocked()
      val owner = readOwnerUnlocked() ?: return false
      return try {
        if ((if (packageName.startsWith(NotificationSpool.SMS_PREFIX)) "sms" else "notification") !in sourcesUnlocked()) return false
        migrateSingleSpoolUnlocked()
        val eventId = NotificationSpool.computeEventId(packageName, postedAt, safeTitle, safeBody)
        val seen = seenUnlocked(owner)
        if (eventId in seen) return false
        if (countLines(spoolFileFor(owner)) >= maxLines) {
          // Never evict queued events to make room; count the refusal so the app can report the backlog.
          bump(overflowFileFor(owner))
          return false
        }
        val record = SpoolRecord(eventId, packageName, safeTitle, safeBody, postedAt, "kotlin-nl-2")
        appendLineUnlocked(spoolFileFor(owner), sealRecord(record, owner))
        rememberUnlocked(owner, seen, eventId)
        true
      } catch (_: Exception) {
        try { bump(failedFileFor(owner)) } catch (_: Exception) {}
        false
      }
    }
  }

  /** Remembers an event that was dropped on purpose, so a later re-post of the same alert is dropped too. */
  fun remember(eventId: String) {
    synchronized(lock) {
      val owner = readOwnerUnlocked() ?: return
      try {
        migrateSingleSpoolUnlocked()
        val seen = seenUnlocked(owner)
        if (eventId !in seen) rememberUnlocked(owner, seen, eventId)
      } catch (_: Exception) {
        // At worst a re-post is caught again and can be crossed again.
      }
    }
  }

  /**
   * Retries quarantined lines (e.g. the Keystore was briefly unavailable when they were read). Lines that
   * now decrypt rejoin the queue; the rest stay quarantined. Never deletes a line it could not move.
   */
  private fun recoverQuarantineUnlocked(userId: String) {
    val q = quarantineFileFor(userId)
    if (!q.exists()) return
    val lines = q.readLines(Charsets.UTF_8).map { it.trim() }.filter { it.isNotEmpty() }
    val recovered = lines.filter { unsealRecord(it, userId) != null }
    if (recovered.isEmpty()) return
    val contents = readSpoolUnlocked(userId)
    val known = contents.valid.map { it.second.eventId }.toMutableSet()
    val fresh = recovered.filter { line -> unsealRecord(line, userId)!!.eventId.let { known.add(it) } }
    rewriteSpoolUnlocked(userId, contents, contents.valid.map { it.first } + fresh)
    val left = lines - recovered.toSet()
    if (left.isEmpty()) q.delete() else q.writeText(left.joinToString("\n") + "\n", Charsets.UTF_8)
  }

  /** Reads the caller's own queue; records are sealed to their profile, so no other profile can read them. */
  fun readAll(userId: String): List<Map<String, Any?>> = synchronized(lock) {
    purgeLegacyPlaintextUnlocked()
    val caller = userId.trim()
    if (caller.isEmpty()) return emptyList()
    try {
      migrateSingleSpoolUnlocked()
      try { recoverQuarantineUnlocked(caller) } catch (_: Exception) {}
      readSpoolUnlocked(caller).valid.map { it.second.toMap() }
    } catch (_: Exception) {
      emptyList()
    }
  }

  /** Removes only acknowledged (durably persisted) events from the caller's own queue. */
  fun acknowledge(userId: String, eventIds: List<String>) {
    if (eventIds.isEmpty()) return
    val idSet = eventIds.toSet()
    synchronized(lock) {
      purgeLegacyPlaintextUnlocked()
      val caller = userId.trim()
      if (caller.isEmpty()) return
      try {
        migrateSingleSpoolUnlocked()
        if (!spoolFileFor(caller).exists()) return
        seenUnlocked(caller)
        val contents = readSpoolUnlocked(caller)
        val kept = contents.valid.filter { !idSet.contains(it.second.eventId) }.map { it.first }
        rewriteSpoolUnlocked(caller, contents, kept)
      } catch (_: Exception) {
        // Leave the queue untouched: unacknowledged events are re-ingested idempotently next time.
      }
    }
  }

  /** Counts only, never content or decryption: queued lines (an unreadable one counts until it is set aside), quarantined unreadable lines, events refused while full, events that could not be stored. */
  fun health(userId: String): Map<String, Any?> = synchronized(lock) {
    val caller = userId.trim()
    if (caller.isEmpty()) return mapOf("pending" to 0, "quarantined" to 0, "overflowDropped" to 0, "failed" to 0)
    try { migrateSingleSpoolUnlocked() } catch (_: Exception) {}
    mapOf(
      "pending" to countLines(spoolFileFor(caller)),
      "quarantined" to countLines(quarantineFileFor(caller)),
      "overflowDropped" to readCounter(overflowFileFor(caller)),
      "failed" to readCounter(failedFileFor(caller)),
    )
  }
}

object NotificationSpool {
  private const val ANDROID_KEYSTORE = "AndroidKeyStore"
  private const val KEY_ALIAS = "paisa.notification.spool.aes256.v1"
  private val sharedLock = Any()

  /** Keystore and disk work stays off the main thread, one event at a time and in order. */
  private val executor = Executors.newSingleThreadExecutor()

  @Volatile
  private var cachedKey: SecretKey? = null

  /** Set by the module while the app is running; told only that something was caught. */
  @Volatile
  var onCaptured: (() -> Unit)? = null

  fun inBackground(done: () -> Unit = {}, work: () -> Unit) {
    executor.execute {
      try {
        work()
      } catch (e: Exception) {
        android.util.Log.w("PaisaCapture", "Capture failed: ${e.javaClass.simpleName}")
      } finally {
        done()
      }
    }
  }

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
    "com.idfcfirstbank.optimus",              // IDFC FIRST
    "com.hdfcbank.android.now",               // HDFC Bank (current app)
    "com.kotak811mobilebankingapp.instantsavingsupiscanandpayrecharge", // Kotak Bank (current app)
    "com.canarabank.mobility",                // Canara ai1
    "com.Version1",                           // PNB ONE
    "com.fedmobile",                          // Federal Bank
    "com.infrasoft.uboi",                     // Union Bank
    "com.indusind.indie",                     // IndusInd
    "com.ausmallfinancebank.amb",             // AU Small Finance Bank
    "com.bankofbaroda.upi",                   // Bank of Baroda UPI
    "com.sbi.upi",                            // BHIM SBI Pay
    "com.hdfcbank.payzapp",                   // PayZapp
    "com.dreamplug.androidapp",               // CRED
    "com.naviapp",                            // Navi
    "money.super.payments",                   // super.money
    "com.mobikwik_new",                       // MobiKwik
    "com.freecharge.android"                  // Freecharge
  )

  private val OTP_OR_PRIVATE_REGEX = Regex(
    "\\b(otp|one[\\s-]?time[\\s-]?password|verification\\s*code|cvv|mpin|upi\\s*pin|do\\s*not\\s*share)\\b|\\b\\d{4,8}\\s+is\\s+(?:the|your)\\s+(?:\\w+\\s+){0,2}code\\b",
    RegexOption.IGNORE_CASE
  )

  private val CURRENCY_OR_TX_REGEX = Regex(
    "(₹|rs\\.?|inr|\\bpaid\\b|\\bcredited\\b|\\bdebited\\b|\\breceived\\b|\\bsent\\b|\\bupi\\b|\\bwithdrawn\\b|\\brefund\\b)",
    RegexOption.IGNORE_CASE
  )

  // Safety footers on genuine bank alerts ("Bank never asks for OTP", "Do not share your card details").
  private val SECRET_SENTENCE_REGEX = Regex(
    "[^.!?;\\n]*\\b(?:(?:otp|one[\\s-]?time[\\s-]?password|m?pin|cvv|password)\\b|(?:do\\s*not|don'?t|never)\\s+(?:share|disclose)\\s+(?!it\\b|this\\b))[^.!?;\\n]*",
    RegexOption.IGNORE_CASE
  )
  private val MONEY_MOVED_REGEX = Regex("\\b(debited|credited|withdrawn|spent|received|paid|sent|deducted|deposited|transferred|dr|cr)\\b", RegexOption.IGNORE_CASE)
  // Weaker words: they count only outside the sentences about an OTP or PIN ("OTP verification successful for payment").
  private val PAYMENT_DONE_REGEX = Regex(
    "\\b(?:charged|refunded|reversed|(?:done|made)\\s+(?:at|using)|(?:payment|txn|transaction)\\b(?:rs\\.|\\.(?=\\d)|[^.!?\\n]){0,60}\\bsuccessful)\\b",
    RegexOption.IGNORE_CASE
  )
  private val NOT_YET_REGEX = Regex("\\b(will|shall|to)\\s+(be\\s+)?\\w+", RegexOption.IGNORE_CASE)
  // "OTP has been sent": the code moved, not the money. "Sent Rs 500, never share your OTP" is not one.
  private val CODE_SENT_REGEX = Regex(
    "\\b(?:otp|one[\\s-]?time[\\s-]?password|password|code)\\b[^.!?\\n]{0,30}\\bsent\\b" +
      // "OTP for your payment of Rs.500 at SHOP has been sent to your mobile": the payment is only named, not made.
      "|\\b(?:otp|one[\\s-]?time[\\s-]?password)\\b(?:rs\\.|\\.(?=\\d)|[^.!?\\n]){0,140}\\bsent\\b(?=\\s+(?:to|on|via)\\s+(?:your|registered)\\b|\\s*(?:[.!?]|$))" +
      "|\\bsent\\b(?:(?!\\b(?:not|never|don'?t)\\b)[^.!?\\n]){0,30}\\b(?:otp|code|password)\\b",
    RegexOption.IGNORE_CASE
  )
  private val CODE_REGEX = Regex("\\b\\d{4,8}\\b")

  private const val WHATSAPP_AMOUNT = "(?:₹|rs\\.?|inr)\\s*[\\d,.]+"

  /** The whole message must be a payment status line, never a chat that mentions money. shortcut: real WhatsApp Pay wording is unconfirmed; the bank SMS covers a miss. */
  private val WHATSAPP_PAYMENT_REGEX = Regex(
    "^\\s*(?:you\\s+(?:sent|paid|received)\\s+$WHATSAPP_AMOUNT|$WHATSAPP_AMOUNT\\s+(?:sent|paid|received|credited|debited))" +
      "(?:\\s+(?:to|from)(?!\\s+(?:your?|u|me|my|be)\\b)\\s+[^.,!?\\n]{1,60})?\\s*$",
    RegexOption.IGNORE_CASE
  )

  /** SMS share the spool as "sms:<sender>"; keep in step with SMS_SPOOL_PREFIX in index.ts. */
  const val SMS_PREFIX = "sms:"

  // DLT sender headers look like "AX-HDFCBK" or "AX-HDFCBK-S"; "-P" marks promotions. Phone numbers never match.
  private val SMS_HEADER_REGEX = Regex("^(?:[A-Z]{2}-)?([A-Z]{6})(?:-([STGP]))?$")

  // shortcut: token match on the 6-letter header (banks in bankRegistry.ts); may miss a bank's unusual header, extend from real SMS seen on test phones.
  private val BANK_HEADER_TOKENS = listOf("SBI", "HDFC", "ICICI", "AXIS", "KOTAK", "IDFC", "INDUS", "BOB", "PNB", "CANBNK", "FEDBNK", "YESB", "UNION", "INDBNK", "IOB", "BOI", "CBI", "CENTBK", "IDBI", "AUBANK", "RBL", "SIBSMS", "KBLBNK", "UCOBNK", "DBSBNK", "BANDHN", "ONECRD", "AMEX")

  /** Decided from the sender alone, so a personal SMS is discarded without its text being read. */
  fun isBankSmsSender(sender: String): Boolean {
    val m = SMS_HEADER_REGEX.matchEntire(sender.trim().uppercase()) ?: return false
    if (m.groupValues[2] == "P") return false
    return BANK_HEADER_TOKENS.any { m.groupValues[1].contains(it) }
  }

  fun shouldCapture(packageName: String, title: String?, body: String): Boolean {
    val allowed =
      if (packageName.startsWith(SMS_PREFIX)) isBankSmsSender(packageName.removePrefix(SMS_PREFIX))
      else ALLOWED_PACKAGES.contains(packageName)
    if (!allowed) return false
    val combined = "${title ?: ""} $body".trim()
    if (combined.isEmpty()) return false
    // Drop the footer before the OTP test only when money moved; a footer carrying a code stays.
    val happened = combined.replace(CODE_SENT_REGEX, " ").replace(NOT_YET_REGEX, " ")
    val moved = MONEY_MOVED_REGEX.containsMatchIn(happened) || PAYMENT_DONE_REGEX.containsMatchIn(happened.replace(SECRET_SENTENCE_REGEX, " "))
    val screened =
      if (!moved) combined
      else SECRET_SENTENCE_REGEX.replace(combined) { if (CODE_REGEX.containsMatchIn(it.value)) it.value else " " }
    if (OTP_OR_PRIVATE_REGEX.containsMatchIn(screened)) return false
    if (packageName == "com.whatsapp" && !WHATSAPP_PAYMENT_REGEX.containsMatchIn(body)) return false
    // Never capture private WhatsApp chats or generic bank promo notifications without financial signals
    if (!CURRENCY_OR_TX_REGEX.containsMatchIn(combined)) return false
    return true
  }

  /** Some alerts put everything in the title or in list lines; only the last line is new, earlier ones were announced before. */
  internal fun pickBody(bigText: String?, text: String?, lines: List<String>, title: String?): String? =
    listOf(bigText, text, lines.lastOrNull(), title).firstOrNull { !it.isNullOrBlank() }

  fun computeEventId(packageName: String, postedAt: Long, title: String?, body: String): String {
    val raw = "$packageName|$postedAt|${title ?: ""}|$body"
    val digest = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { "%02x".format(it) }.take(32)
  }

  @Synchronized
  internal fun getOrCreateKeystoreKey(): SecretKey {
    val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    val existing = (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
    if (existing != null) return existing

    val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
    val spec = KeyGenParameterSpec.Builder(
      KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    keyGenerator.init(spec)
    return keyGenerator.generateKey()
  }

  private fun storeFor(context: Context): NotificationSpoolStore =
    NotificationSpoolStore(context.filesDir, sharedLock, forgetKey = { cachedKey = null }) {
      cachedKey ?: getOrCreateKeystoreKey().also { cachedKey = it }
    }

  fun getOwnerUserId(context: Context): String? = storeFor(context).getOwnerUserId()

  fun setOwnerUserId(context: Context, userId: String?) {
    storeFor(context).setOwnerUserId(userId)
  }

  fun setCaptureSources(context: Context, sms: Boolean, notification: Boolean) {
    storeFor(context).setCaptureSources(sms, notification)
  }

  fun captureSince(context: Context): Long =
    storeFor(context).captureSince(context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime)

  /** Queues the event and, when it is new, tells the user at once. */
  fun append(context: Context, packageName: String, title: String?, body: String, postedAt: Long): Boolean {
    val id = computeEventId(packageName, postedAt, cleanTitle(title), cleanBody(body))
    if (CaptureAlert.wasRejected(context, packageName, cleanTitle(title), cleanBody(body))) {
      storeFor(context).remember(id)
      return false
    }
    val added = storeFor(context).append(packageName, title, body, postedAt)
    if (added) {
      CaptureAlert.show(context, packageName, cleanTitle(title), cleanBody(body), id)
      try { onCaptured?.invoke() } catch (_: Exception) {}
    }
    return added
  }

  internal fun cleanTitle(title: String?): String? = title?.trim()?.take(512)?.takeIf { it.isNotEmpty() }
  internal fun cleanBody(body: String): String = body.trim().take(4096)

  fun readAll(context: Context, userId: String): List<Map<String, Any?>> =
    storeFor(context).readAll(userId)

  fun acknowledge(context: Context, userId: String, eventIds: List<String>) {
    storeFor(context).acknowledge(userId, eventIds)
  }

  fun health(context: Context, userId: String): Map<String, Any?> =
    storeFor(context).health(userId) + ("connected" to PaisaNotificationListenerService.connected)

  fun clearLossCounters(context: Context, userId: String) {
    storeFor(context).clearLossCounters(userId)
  }

  fun purgeOwner(context: Context, userId: String) {
    storeFor(context).purgeOwner(userId)
    CaptureAlert.forgetAll(context)
  }
}

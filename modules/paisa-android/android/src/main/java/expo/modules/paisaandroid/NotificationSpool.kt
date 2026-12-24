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
import java.security.KeyStore
import java.security.MessageDigest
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
  private val keyProvider: () -> SecretKey
) {
  companion object {
    const val LEGACY_PLAINTEXT_FILE = "paisa_notification_spool.jsonl"
    const val ENCRYPTED_SPOOL_FILE = "paisa_notification_spool.enc"
    const val OWNER_FILE = "paisa_notification_owner.txt"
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

  private fun sealRecord(record: SpoolRecord, ownerUserId: String): String {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, keyProvider())
    val iv = cipher.iv ?: throw IllegalStateException("Missing AES-GCM IV")
    require(iv.size == GCM_IV_BYTES) { "Unexpected AES-GCM IV size: ${iv.size}" }
    cipher.updateAAD(aadForOwner(ownerUserId))
    val plaintext = encodeFrame(record)
    val ciphertext = try {
      cipher.doFinal(plaintext)
    } finally {
      plaintext.fill(0)
    }
    return "v1:${toHex(iv + ciphertext)}"
  }

  private fun unsealRecord(line: String, ownerUserId: String): SpoolRecord? {
    val trimmed = line.trim()
    if (!trimmed.startsWith("v1:")) return null
    val raw = fromHex(trimmed.substring(3)) ?: return null
    if (raw.size < GCM_IV_BYTES + GCM_TAG_BITS / 8) return null
    return try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, keyProvider(), GCMParameterSpec(GCM_TAG_BITS, raw, 0, GCM_IV_BYTES))
      cipher.updateAAD(aadForOwner(ownerUserId))
      val plaintext = cipher.doFinal(raw, GCM_IV_BYTES, raw.size - GCM_IV_BYTES)
      try {
        decodeFrame(plaintext)
      } finally {
        plaintext.fill(0)
      }
    } catch (_: Exception) {
      null
    }
  }

  fun spoolFileFor(userId: String): File = File(dir, spoolFileName(userId.trim()))
  private fun quarantineFileFor(userId: String) = File(dir, spoolFileName(userId.trim()) + ".quarantine")
  private fun overflowFileFor(userId: String) = File(dir, spoolFileName(userId.trim()) + ".overflow")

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
      } else {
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
      listOf(spoolFileFor(id), quarantineFileFor(id), overflowFileFor(id)).forEach { if (it.exists()) it.delete() }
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
        migrateSingleSpoolUnlocked()
        val eventId = NotificationSpool.computeEventId(packageName, postedAt, safeTitle, safeBody)
        val contents = readSpoolUnlocked(owner)
        if (contents.valid.any { it.second.eventId == eventId }) return false
        if (contents.valid.size >= maxLines) {
          // Never evict queued events to make room; count the refusal so the app can report the backlog.
          val overflow = overflowFileFor(owner)
          overflow.writeText((readCounter(overflow) + 1).toString(), Charsets.UTF_8)
          return false
        }
        val record = SpoolRecord(eventId, packageName, safeTitle, safeBody, postedAt, "kotlin-nl-2")
        rewriteSpoolUnlocked(owner, contents, contents.valid.map { it.first } + sealRecord(record, owner))
        true
      } catch (_: Exception) {
        false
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
        val contents = readSpoolUnlocked(caller)
        val kept = contents.valid.filter { !idSet.contains(it.second.eventId) }.map { it.first }
        rewriteSpoolUnlocked(caller, contents, kept)
      } catch (_: Exception) {
        // Leave the queue untouched: unacknowledged events are re-ingested idempotently next time.
      }
    }
  }

  /** Counts only, never content: queued events, quarantined unreadable lines, events refused while full. */
  fun health(userId: String): Map<String, Any?> = synchronized(lock) {
    val caller = userId.trim()
    if (caller.isEmpty()) return mapOf("pending" to 0, "quarantined" to 0, "overflowDropped" to 0)
    val pending = try {
      migrateSingleSpoolUnlocked()
      readSpoolUnlocked(caller).valid.size
    } catch (_: Exception) {
      countLines(spoolFileFor(caller))
    }
    mapOf(
      "pending" to pending,
      "quarantined" to countLines(quarantineFileFor(caller)),
      "overflowDropped" to readCounter(overflowFileFor(caller)),
    )
  }
}

object NotificationSpool {
  private const val ANDROID_KEYSTORE = "AndroidKeyStore"
  private const val KEY_ALIAS = "paisa.notification.spool.aes256.v1"
  private val sharedLock = Any()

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

  // Safety footer on genuine bank alerts ("Do not share OTP with anyone"); it must name a secret.
  private val NEVER_SHARE_FOOTER_REGEX = Regex(
    "\\b(never|do\\s*not|don'?t)\\s+share\\b[^.!\\n]*\\b(otp|pin|mpin|cvv|password)\\b[^.!\\n]*",
    RegexOption.IGNORE_CASE
  )
  private val MONEY_MOVED_REGEX = Regex("\\b(debited|credited|withdrawn|spent|received|paid|sent)\\b", RegexOption.IGNORE_CASE)
  private val CODE_REGEX = Regex("\\b\\d{4,8}\\b")
  private val AMOUNT_REGEX = Regex("(₹|\\brs\\.?|\\binr)\\s*\\d", RegexOption.IGNORE_CASE)

  /** SMS share the spool as "sms:<sender>"; keep in step with SMS_SPOOL_PREFIX in index.ts. */
  const val SMS_PREFIX = "sms:"

  // DLT sender headers look like "AX-HDFCBK" or "AX-HDFCBK-S"; "-P" marks promotions. Phone numbers never match.
  private val SMS_HEADER_REGEX = Regex("^(?:[A-Z]{2}-)?([A-Z]{6})(?:-([STGP]))?$")

  // shortcut: token match on the 6-letter header (banks in bankRegistry.ts); may miss a bank's unusual header, extend from real SMS seen on test phones.
  private val BANK_HEADER_TOKENS = listOf("SBI", "HDFC", "ICICI", "AXIS", "KOTAK", "IDFC", "INDUS", "BOB", "PNB", "CANBNK", "FEDBNK", "YESB", "UNION", "INDBNK", "IOB", "BOI", "CBI", "CENTBK", "IDBI", "AUBANK", "RBL")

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
    val screened =
      if (!MONEY_MOVED_REGEX.containsMatchIn(combined.replace(Regex("\\b(will|shall|to)\\s+(be\\s+)?\\w+", RegexOption.IGNORE_CASE), " "))) combined
      else NEVER_SHARE_FOOTER_REGEX.replace(combined) { if (CODE_REGEX.containsMatchIn(it.value)) it.value else " " }
    if (OTP_OR_PRIVATE_REGEX.containsMatchIn(screened)) return false
    // Chats mention "sent" or "paid" all the time; WhatsApp needs an actual amount.
    if (packageName == "com.whatsapp" && !AMOUNT_REGEX.containsMatchIn(combined)) return false
    // Never capture private WhatsApp chats or generic bank promo notifications without financial signals
    if (!CURRENCY_OR_TX_REGEX.containsMatchIn(combined)) return false
    return true
  }

  fun computeEventId(packageName: String, postedAt: Long, title: String?, body: String): String {
    val raw = "$packageName|$postedAt|${title ?: ""}|$body"
    val digest = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { "%02x".format(it) }.take(32)
  }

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
    NotificationSpoolStore(context.filesDir, sharedLock) { getOrCreateKeystoreKey() }

  fun getOwnerUserId(context: Context): String? = storeFor(context).getOwnerUserId()

  fun setOwnerUserId(context: Context, userId: String?) {
    storeFor(context).setOwnerUserId(userId)
  }

  /** Queues the event and, when it is new, tells the user at once. */
  fun append(context: Context, packageName: String, title: String?, body: String, postedAt: Long): Boolean {
    val added = storeFor(context).append(packageName, title, body, postedAt)
    if (added) {
      val id = computeEventId(packageName, postedAt, cleanTitle(title), cleanBody(body))
      CaptureAlert.show(context, packageName, cleanTitle(title), cleanBody(body), id)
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

  fun health(context: Context, userId: String): Map<String, Any?> = storeFor(context).health(userId)

  fun purgeOwner(context: Context, userId: String) {
    storeFor(context).purgeOwner(userId)
  }
}

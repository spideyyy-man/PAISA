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
  private val keyProvider: () -> SecretKey
) {
  companion object {
    const val LEGACY_PLAINTEXT_FILE = "paisa_notification_spool.jsonl"
    const val ENCRYPTED_SPOOL_FILE = "paisa_notification_spool.enc"
    const val OWNER_FILE = "paisa_notification_owner.txt"
    const val MAX_SPOOL_LINES = 500
    private const val FRAME_VERSION: Int = 1
    private const val GCM_IV_BYTES = 12
    private const val GCM_TAG_BITS = 128
    private const val MAX_TITLE_CHARS = 512
    private const val MAX_BODY_CHARS = 4096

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

  private fun readValidEntriesUnlocked(ownerUserId: String): List<Pair<String, SpoolRecord>> {
    val file = File(dir, ENCRYPTED_SPOOL_FILE)
    if (!file.exists()) return emptyList()
    return try {
      file.readLines(Charsets.UTF_8).mapNotNull { line ->
        val rec = unsealRecord(line, ownerUserId) ?: return@mapNotNull null
        line.trim() to rec
      }
    } catch (_: Exception) {
      emptyList()
    }
  }

  /** Write-then-rename, so a crash mid-write cannot truncate events already queued. */
  private fun replaceSpoolUnlocked(lines: List<String>) {
    val target = File(dir, ENCRYPTED_SPOOL_FILE)
    val tmp = File(dir, "$ENCRYPTED_SPOOL_FILE.tmp")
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

  fun getOwnerUserId(): String? = synchronized(lock) {
    purgeLegacyPlaintextUnlocked()
    readOwnerUnlocked()
  }

  fun setOwnerUserId(userId: String?) {
    synchronized(lock) {
      if (!dir.exists()) dir.mkdirs()
      purgeLegacyPlaintextUnlocked()
      val next = userId?.trim()?.takeIf { it.isNotEmpty() }
      val current = readOwnerUnlocked()
      if (current != next) {
        val spoolFile = File(dir, ENCRYPTED_SPOOL_FILE)
        if (spoolFile.exists()) spoolFile.delete()
      }
      val ownerFile = File(dir, OWNER_FILE)
      if (next == null) {
        if (ownerFile.exists()) ownerFile.delete()
      } else {
        ownerFile.writeText(next, Charsets.UTF_8)
      }
    }
  }

  fun append(packageName: String, title: String?, body: String, postedAt: Long): Boolean {
    val safeTitle = title?.trim()?.take(MAX_TITLE_CHARS)?.takeIf { it.isNotEmpty() }
    val safeBody = body.trim().take(MAX_BODY_CHARS)
    if (safeBody.isEmpty()) return false
    if (!NotificationSpool.shouldCapture(packageName, safeTitle, safeBody)) return false

    synchronized(lock) {
      if (!dir.exists()) dir.mkdirs()
      purgeLegacyPlaintextUnlocked()
      val owner = readOwnerUnlocked() ?: return false
      val eventId = NotificationSpool.computeEventId(packageName, postedAt, safeTitle, safeBody)
      val existing = readValidEntriesUnlocked(owner)
      if (existing.any { it.second.eventId == eventId }) return false

      val record = SpoolRecord(
        eventId = eventId,
        packageName = packageName,
        title = safeTitle,
        body = safeBody,
        postedAt = postedAt,
        parserVersion = "kotlin-nl-2"
      )
      val sealedLine = try {
        sealRecord(record, owner)
      } catch (_: Exception) {
        return false
      }
      val lines = (existing.map { it.first } + sealedLine).let { all ->
        if (all.size > MAX_SPOOL_LINES) all.takeLast(MAX_SPOOL_LINES) else all
      }
      replaceSpoolUnlocked(lines)
      return true
    }
  }

  fun readAll(userId: String): List<Map<String, Any?>> = synchronized(lock) {
    purgeLegacyPlaintextUnlocked()
    val caller = userId.trim()
    val owner = readOwnerUnlocked() ?: return emptyList()
    if (caller.isEmpty() || caller != owner) return emptyList()
    readValidEntriesUnlocked(owner).map { it.second.toMap() }
  }

  fun acknowledge(userId: String, eventIds: List<String>) {
    if (eventIds.isEmpty()) return
    val idSet = eventIds.toSet()
    synchronized(lock) {
      purgeLegacyPlaintextUnlocked()
      val caller = userId.trim()
      val owner = readOwnerUnlocked() ?: return
      if (caller.isEmpty() || caller != owner) return
      val file = File(dir, ENCRYPTED_SPOOL_FILE)
      if (!file.exists()) return
      val kept = readValidEntriesUnlocked(owner)
        .filter { !idSet.contains(it.second.eventId) }
        .map { it.first }
      if (kept.isEmpty()) {
        file.delete()
      } else {
        replaceSpoolUnlocked(kept)
      }
    }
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

  /** SMS share the spool as "sms:<sender>"; keep in step with SMS_SPOOL_PREFIX in index.ts. */
  const val SMS_PREFIX = "sms:"

  // DLT sender headers look like "AX-HDFCBK" or "AX-HDFCBK-S"; "-P" marks promotions. Phone numbers never match.
  private val SMS_HEADER_REGEX = Regex("^(?:[A-Z]{2}-)?([A-Z]{6})(?:-([STGP]))?$")

  // shortcut: token match on the 6-letter header (banks in bankRegistry.ts); may miss a bank's unusual header, extend from real SMS seen on test phones.
  private val BANK_HEADER_TOKENS = listOf("SBI", "HDFC", "ICICI", "AXIS", "KOTAK", "IDFC", "INDUS", "BOB", "PNB", "CANBNK", "FEDBNK", "YESB")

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

  fun append(context: Context, packageName: String, title: String?, body: String, postedAt: Long): Boolean =
    storeFor(context).append(packageName, title, body, postedAt)

  fun readAll(context: Context, userId: String): List<Map<String, Any?>> =
    storeFor(context).readAll(userId)

  fun acknowledge(context: Context, userId: String, eventIds: List<String>) {
    storeFor(context).acknowledge(userId, eventIds)
  }
}

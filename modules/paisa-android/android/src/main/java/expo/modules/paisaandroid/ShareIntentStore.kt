package expo.modules.paisaandroid

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

/**
 * The one pending share, kept on disk so it survives process death.
 * Metadata and shared text are sealed with the Keystore key; the image copy is in app-private storage.
 */
object ShareIntentStore {
  private const val MAX_FILE_BYTES = 10L * 1024L * 1024L // 10 MB
  private const val PENDING_FILE = "paisa_pending_share.enc"
  private const val IMAGE_PREFIX = "paisa_shared_receipt_"
  private const val GCM_IV_BYTES = 12
  private const val MAX_TEXT_CHARS = 10_000

  /** The sender did not state the size and the copy ran past the limit. */
  private class TooLargeException : Exception()

  fun handleIntent(context: Context, intent: Intent?) {
    if (intent == null) return
    // Reopening from Recents replays the original intent; that share was already handled.
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
    if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return
    val type = intent.type ?: return

    // Some apps attach the receipt as a list, and some send only text whatever type they declare.
    @Suppress("DEPRECATION")
    val uris: List<Uri> =
      if (intent.action == Intent.ACTION_SEND_MULTIPLE) intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.filterNotNull().orEmpty()
      else listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
    val uri = uris.firstOrNull()
    val count = uris.size.coerceAtLeast(1)
    val sharedText = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim()
    val mime = uri?.let { context.contentResolver.getType(it)?.takeIf { t -> known(t) } ?: sniff(context, it) } ?: type
    val kind = when {
      uri == null -> "text"
      mime.startsWith("image/") -> "image"
      mime == "application/pdf" -> "pdf"
      else -> "text"
    }

    if (kind == "text") {
      if (uri == null && sharedText.isNullOrEmpty()) return
      val fileType = uri?.let { context.contentResolver.getType(it) } ?: type
      val text = sharedText?.takeIf { it.isNotEmpty() } ?: uri?.takeIf { fileType == "text/plain" }?.let { readText(context, it) }
      // Without text this is a file Paisa cannot read; it is kept so the share screen can say so.
      val size = text?.toByteArray(Charsets.UTF_8)?.size?.toLong() ?: 0L
      save(context, if (text != null) "text/plain" else fileType, "text", text?.take(MAX_TEXT_CHARS), null, size, count)
      return
    }

    val size = queryFileSize(context, uri!!)
    if (size != null && size > MAX_FILE_BYTES) {
      save(context, mime, kind, null, null, size, count)
      return
    }
    // Kept even when unreadable, so the share screen can say so instead of nothing happening.
    val copied = try {
      copyToPrivate(context, uri)
    } catch (_: TooLargeException) {
      save(context, mime, kind, null, null, MAX_FILE_BYTES + 1, count)
      return
    }
    save(context, mime, kind, null, copied, copied?.length() ?: 0, count)
  }

  private fun known(type: String) = type.startsWith("image/") || type == "application/pdf"

  private fun readText(context: Context, uri: Uri): String? = try {
    context.contentResolver.openInputStream(uri)?.bufferedReader(Charsets.UTF_8)?.use { reader ->
      val buf = CharArray(MAX_TEXT_CHARS)
      var filled = 0
      while (filled < buf.size) {
        val n = reader.read(buf, filled, buf.size - filled)
        if (n < 0) break
        filled += n
      }
      String(buf, 0, filled).trim()
    }
  } catch (_: Exception) {
    null
  }

  /** Some apps label a receipt as a generic file; its first bytes say what it is. */
  private fun sniff(context: Context, uri: Uri): String? = try {
    val head = ByteArray(4)
    context.contentResolver.openInputStream(uri)?.use { it.read(head) }
    when {
      head.decodeToString() == "%PDF" -> "application/pdf"
      head[0] == 0xFF.toByte() && head[1] == 0xD8.toByte() -> "image/jpeg"
      head[0] == 0x89.toByte() && head[1] == 'P'.code.toByte() -> "image/png"
      head.decodeToString() == "RIFF" -> "image/webp"
      else -> null
    }
  } catch (_: Exception) {
    null
  }

  private fun save(context: Context, mimeType: String, kind: String, text: String?, image: File?, size: Long, count: Int) {
    try {
      val plain = ByteArrayOutputStream().also { bytes ->
        DataOutputStream(bytes).use { out ->
          out.writeUTF(kind)
          out.writeUTF(mimeType)
          out.writeUTF(text ?: "")
          out.writeUTF(image?.name ?: "")
          out.writeLong(size)
          out.writeLong(System.currentTimeMillis())
          out.writeInt(count)
        }
      }.toByteArray()
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, NotificationSpool.getOrCreateKeystoreKey())
      val sealed = cipher.iv + cipher.doFinal(plain)
      val tmp = File(context.filesDir, "$PENDING_FILE.tmp")
      tmp.writeBytes(sealed)
      check(tmp.renameTo(File(context.filesDir, PENDING_FILE)))
      deleteImagesExcept(context, image?.name)
    } catch (e: Exception) {
      android.util.Log.e("PaisaShare", "Could not keep the shared receipt: ${e.javaClass.simpleName}")
      image?.delete()
    }
  }

  fun get(context: Context): Map<String, Any?>? {
    val file = File(context.filesDir, PENDING_FILE)
    if (!file.exists()) return null
    return try {
      val sealed = file.readBytes()
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(
        Cipher.DECRYPT_MODE,
        NotificationSpool.getOrCreateKeystoreKey(),
        GCMParameterSpec(128, sealed, 0, GCM_IV_BYTES)
      )
      val plain = cipher.doFinal(sealed, GCM_IV_BYTES, sealed.size - GCM_IV_BYTES)
      DataInputStream(ByteArrayInputStream(plain)).use { input ->
        val kind = input.readUTF()
        val mimeType = input.readUTF()
        val text = input.readUTF().ifEmpty { null }
        val image = input.readUTF().ifEmpty { null }?.let { File(context.filesDir, it) }
        mapOf(
          "kind" to kind,
          "mimeType" to mimeType,
          "text" to text,
          "fileUri" to image?.takeIf { it.exists() }?.let { Uri.fromFile(it).toString() },
          "fileSizeBytes" to input.readLong().toDouble(),
          "receivedAt" to input.readLong().toDouble(),
          // Last, and optional: a share saved before the update ends here.
          "sharedCount" to if (input.available() > 0) input.readInt() else 1
        )
      }
    } catch (e: Exception) {
      android.util.Log.e("PaisaShare", "Discarding unreadable pending share: ${e.javaClass.simpleName}")
      clear(context)
      null
    }
  }

  fun clear(context: Context) {
    File(context.filesDir, PENDING_FILE).delete()
    deleteImagesExcept(context, null)
  }

  private fun deleteImagesExcept(context: Context, keep: String?) {
    context.filesDir.listFiles { f -> f.name.startsWith(IMAGE_PREFIX) && f.name != keep }?.forEach { it.delete() }
  }

  private fun queryFileSize(context: Context, uri: Uri): Long? {
    return try {
      context.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
        if (c.moveToFirst()) {
          val idx = c.getColumnIndex(OpenableColumns.SIZE)
          if (idx >= 0 && !c.isNull(idx)) c.getLong(idx) else null
        } else null
      }
    } catch (_: Exception) {
      null
    }
  }

  private fun copyToPrivate(context: Context, uri: Uri): File? {
    val out = File(context.filesDir, "$IMAGE_PREFIX${System.currentTimeMillis()}.img")
    return try {
      context.contentResolver.openInputStream(uri)?.use { input ->
        out.outputStream().use { output ->
          val buf = ByteArray(8192)
          var total = 0L
          while (true) {
            val read = input.read(buf)
            if (read <= 0) break
            total += read
            if (total > MAX_FILE_BYTES) {
              throw TooLargeException()
            }
            output.write(buf, 0, read)
          }
        }
      } ?: return null
      out
    } catch (e: TooLargeException) {
      out.delete()
      throw e
    } catch (_: Exception) {
      out.delete()
      null
    }
  }
}

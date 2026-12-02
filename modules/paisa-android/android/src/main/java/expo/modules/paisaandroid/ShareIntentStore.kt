package expo.modules.paisaandroid

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import java.io.File

object ShareIntentStore {
  private const val MAX_FILE_BYTES = 10L * 1024L * 1024L // 10 MB

  @Volatile
  private var pending: Map<String, Any?>? = null

  fun handleIntent(context: Context, intent: Intent?) {
    if (intent == null) return
    val action = intent.action ?: return
    val type = intent.type ?: return
    if (action != Intent.ACTION_SEND) return

    if (type == "text/plain") {
      val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()
      if (!sharedText.isNullOrEmpty()) {
        pending = mapOf(
          "kind" to "text",
          "mimeType" to type,
          "text" to sharedText.take(10000),
          "fileUri" to null,
          "fileSizeBytes" to sharedText.toByteArray(Charsets.UTF_8).size.toDouble(),
          "receivedAt" to System.currentTimeMillis().toDouble()
        )
      }
      return
    }

    if (type.startsWith("image/")) {
      @Suppress("DEPRECATION")
      val uri: Uri? = intent.getParcelableExtra(Intent.EXTRA_STREAM)
      if (uri == null) return
      val size = queryFileSize(context, uri)
      if (size != null && size > MAX_FILE_BYTES) {
        pending = mapOf(
          "kind" to "image",
          "mimeType" to type,
          "text" to null,
          "fileUri" to null,
          "fileSizeBytes" to size.toDouble(),
          "receivedAt" to System.currentTimeMillis().toDouble()
        )
        return
      }
      val copied = copyToCache(context, uri) ?: return
      pending = mapOf(
        "kind" to "image",
        "mimeType" to type,
        "text" to null,
        "fileUri" to Uri.fromFile(copied).toString(),
        "fileSizeBytes" to copied.length().toDouble(),
        "receivedAt" to System.currentTimeMillis().toDouble()
      )
    }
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

  private fun copyToCache(context: Context, uri: Uri): File? {
    return try {
      val out = File(context.cacheDir, "paisa_shared_receipt_${System.currentTimeMillis()}.img")
      context.contentResolver.openInputStream(uri)?.use { input ->
        out.outputStream().use { output ->
          val buf = ByteArray(8192)
          var total = 0L
          while (true) {
            val read = input.read(buf)
            if (read <= 0) break
            total += read
            if (total > MAX_FILE_BYTES) {
              out.delete()
              return null
            }
            output.write(buf, 0, read)
          }
        }
      } ?: return null
      out
    } catch (_: Exception) {
      null
    }
  }

  fun get(): Map<String, Any?>? = pending

  fun clear(context: Context) {
    val fileUri = pending?.get("fileUri") as? String
    if (fileUri != null) {
      try {
        Uri.parse(fileUri).path?.let { File(it).delete() }
      } catch (_: Exception) {}
    }
    pending = null
    // Clean up any stale cached receipts older than 1 hour
    context.cacheDir.listFiles { f -> f.name.startsWith("paisa_shared_receipt_") }?.forEach { f ->
      if (System.currentTimeMillis() - f.lastModified() > 3600_000L) f.delete()
    }
  }
}

package expo.modules.paisaandroid

import android.content.Context
import android.net.Uri
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.pdmodel.encryption.InvalidPasswordException
import com.tom_roush.pdfbox.text.PDFTextStripper

/**
 * Text of a PDF statement, read entirely on the device. Never logs or stores the text or password.
 * Result map: { status: "ok", text } | { status: "password_required" | "wrong_password" | "too_large" | "unreadable" }.
 */
object PdfStatementText {
  private const val MAX_PAGES = 200
  private const val MAX_BYTES = 20L * 1024 * 1024

  fun extract(context: Context, uriString: String, password: String?): Map<String, Any?> {
    PDFBoxResourceLoader.init(context.applicationContext)
    val uri = Uri.parse(uriString)
    return try {
      val size = context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: -1L
      if (size > MAX_BYTES) return mapOf("status" to "too_large")
      val input = context.contentResolver.openInputStream(uri) ?: return mapOf("status" to "unreadable")
      input.use { stream ->
        val doc = if (password.isNullOrEmpty()) PDDocument.load(stream) else PDDocument.load(stream, password)
        doc.use {
          if (it.numberOfPages > MAX_PAGES) return mapOf("status" to "too_large")
          val stripper = PDFTextStripper().apply { sortByPosition = true }
          mapOf("status" to "ok", "text" to stripper.getText(it))
        }
      }
    } catch (_: InvalidPasswordException) {
      mapOf("status" to if (password.isNullOrEmpty()) "password_required" else "wrong_password")
    } catch (_: Exception) {
      mapOf("status" to "unreadable")
    }
  }
}

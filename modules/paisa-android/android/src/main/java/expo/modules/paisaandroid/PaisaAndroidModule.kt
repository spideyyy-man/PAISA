package expo.modules.paisaandroid

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PaisaAndroidModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PaisaAndroid")

    AsyncFunction("isNotificationAccessEnabled") {
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      NotificationManagerCompat.getEnabledListenerPackages(ctx).contains(ctx.packageName)
    }

    AsyncFunction("openNotificationAccessSettings") {
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      ctx.startActivity(intent)
      true
    }

    AsyncFunction("getNotificationOwnerUserId") {
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      NotificationSpool.getOwnerUserId(ctx)
    }

    AsyncFunction("setNotificationOwnerUserId") { userId: String? ->
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      NotificationSpool.setOwnerUserId(ctx, userId)
    }

    AsyncFunction("drainNotificationSpool") { userId: String ->
      val ctx = appContext.reactContext ?: return@AsyncFunction emptyList<Map<String, Any?>>()
      NotificationSpool.readAll(ctx, userId)
    }

    AsyncFunction("acknowledgeNotificationSpool") { userId: String, eventIds: List<String> ->
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      NotificationSpool.acknowledge(ctx, userId, eventIds)
    }

    AsyncFunction("getPendingShare") {
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      ShareIntentStore.get(ctx)
    }

    AsyncFunction("clearPendingShare") {
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      ShareIntentStore.clear(ctx)
    }

    AsyncFunction("recognizeTextFromImage") { uriString: String, promise: Promise ->
      val ctx = appContext.reactContext
      if (ctx == null) {
        promise.resolve("")
        return@AsyncFunction
      }
      try {
        val image = InputImage.fromFilePath(ctx, Uri.parse(uriString))
        val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
        recognizer.process(image)
          .addOnSuccessListener { visionText -> promise.resolve(visionText.text ?: "") }
          .addOnFailureListener { e -> promise.reject("OCR_FAILED", e.message, e) }
      } catch (e: Exception) {
        promise.reject("OCR_ERROR", e.message, e)
      }
    }

    AsyncFunction("scheduleDailyReminder") { hour: Int, minute: Int, enabled: Boolean, title: String, body: String, skipDate: String? ->
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      ReconcileReminderWorker.configureAndSchedule(ctx, hour, minute, enabled, title, body, skipDate)
      true
    }

    AsyncFunction("cancelDailyReminder") {
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      ReconcileReminderWorker.cancel(ctx)
    }

    AsyncFunction("areNotificationsEnabled") {
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      NotificationManagerCompat.from(ctx).areNotificationsEnabled()
    }
  }
}

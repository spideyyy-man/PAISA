package expo.modules.paisaandroid

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.io.File
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PaisaAndroidModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PaisaAndroid")

    // Says only that a payment was caught, never what it was; JS then drains the queue.
    Events("onCapture")
    OnCreate { NotificationSpool.onCaptured = { sendEvent("onCapture") } }
    OnDestroy { NotificationSpool.onCaptured = null }

    AsyncFunction("isNotificationAccessEnabled") {
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      NotificationManagerCompat.getEnabledListenerPackages(ctx).contains(ctx.packageName).also { granted ->
        if (granted) PaisaNotificationListenerService.ensureBound(ctx)
      }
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

    /** A source switched off in Paisa is not read, stored or popped up. */
    AsyncFunction("setCaptureSources") { sms: Boolean, notification: Boolean ->
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      NotificationSpool.setCaptureSources(ctx, sms, notification)
    }

    AsyncFunction("drainNotificationSpool") { userId: String ->
      val ctx = appContext.reactContext ?: return@AsyncFunction emptyList<Map<String, Any?>>()
      NotificationSpool.readAll(ctx, userId)
    }

    AsyncFunction("acknowledgeNotificationSpool") { userId: String, eventIds: List<String> ->
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      NotificationSpool.acknowledge(ctx, userId, eventIds)
      CaptureAlert.cancelRead(ctx, eventIds)
    }

    AsyncFunction("getNotificationSpoolHealth") { userId: String ->
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      NotificationSpool.health(ctx, userId)
    }

    AsyncFunction("clearNotificationLossCounters") { userId: String ->
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      NotificationSpool.clearLossCounters(ctx, userId)
    }

    AsyncFunction("purgeNotificationSpool") { userId: String ->
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      NotificationSpool.purgeOwner(ctx, userId)
    }

    AsyncFunction("extractPdfText") { uriString: String, password: String? ->
      val ctx = appContext.reactContext ?: return@AsyncFunction mapOf("status" to "unreadable")
      PdfStatementText.extract(ctx, uriString, password)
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
      // A native crash in the recogniser cannot be caught, and the saved share would replay it on every launch.
      val running = File(ctx.filesDir, "paisa_ocr_running")
      if (running.delete()) {
        promise.reject("OCR_CRASHED", "Paisa could not read this picture. Add the payment by hand.", null)
        return@AsyncFunction
      }
      try {
        running.createNewFile()
        val image = InputImage.fromFilePath(ctx, Uri.parse(uriString))
        val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
        recognizer.process(image)
          .addOnSuccessListener { visionText -> promise.resolve(visionText.text ?: "") }
          .addOnFailureListener { e -> promise.reject("OCR_FAILED", e.message, e) }
          .addOnCompleteListener { running.delete() }
      } catch (e: Exception) {
        running.delete()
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

    AsyncFunction("cancelAllNotifications") {
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      NotificationManagerCompat.from(ctx).cancelAll()
    }

    AsyncFunction("areNotificationsEnabled") {
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      NotificationManagerCompat.from(ctx).areNotificationsEnabled()
    }

    /** False in link builds (PAISA_CHANNEL=link): the plugin strips the listener from the manifest. */
    AsyncFunction("isNotificationCaptureAvailable") {
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      try {
        val cn = android.content.ComponentName(ctx.packageName, "expo.modules.paisaandroid.PaisaNotificationListenerService")
        ctx.packageManager.getServiceInfo(cn, 0) != null
      } catch (e: Exception) {
        false
      }
    }

    /** Whether this build includes the SMS receiver at all (PAISA_SMS=1), regardless of permission. */
    AsyncFunction("isSmsReceiverDeclared") {
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      try {
        val cn = android.content.ComponentName(ctx.packageName, "expo.modules.paisaandroid.PaisaSmsReceiver")
        ctx.packageManager.getReceiverInfo(cn, 0) != null
      } catch (e: Exception) {
        false
      }
    }

    /** True only in builds made with PAISA_SMS=1, and only once the user grants RECEIVE_SMS. */
    AsyncFunction("isSmsCaptureAvailable") {
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      try {
        val cn = android.content.ComponentName(ctx.packageName, "expo.modules.paisaandroid.PaisaSmsReceiver")
        val pm = ctx.packageManager
        pm.getReceiverInfo(cn, 0) != null &&
          pm.checkPermission(android.Manifest.permission.RECEIVE_SMS, ctx.packageName) == android.content.pm.PackageManager.PERMISSION_GRANTED
      } catch (e: Exception) {
        false
      }
    }

    /** Fires the "Transaction tracked" notification; only ever called after the row is durable. */
    AsyncFunction("showTransactionTracked") { event: Map<String, Any?> ->
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      TransactionNotifier.show(ctx, event)
    }

    AsyncFunction("cancelTransactionTracked") { transactionId: String ->
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      TransactionNotifier.cancel(ctx, transactionId)
    }

    AsyncFunction("cancelCaptureAlerts") {
      val ctx = appContext.reactContext ?: return@AsyncFunction null
      CaptureAlert.cancelAll(ctx)
    }

    AsyncFunction("canNotifyUser") {
      val ctx = appContext.reactContext ?: return@AsyncFunction false
      NotificationManagerCompat.from(ctx).areNotificationsEnabled()
    }

    /**
     * Reads and clears the transaction id carried by a notification tap. MainActivity replays the tap
     * intent through `setIntent`, so the running app sees it here without any extra receiver.
     */
    AsyncFunction("consumePendingTransaction") {
      val activity = appContext.currentActivity ?: return@AsyncFunction null
      val intent = activity.intent ?: return@AsyncFunction null
      val txId = intent.getStringExtra(TransactionNotifier.EXTRA_TX_ID)?.trim().orEmpty()
      if (txId.isEmpty()) return@AsyncFunction null
      intent.removeExtra(TransactionNotifier.EXTRA_TX_ID)
      txId
    }
  }
}

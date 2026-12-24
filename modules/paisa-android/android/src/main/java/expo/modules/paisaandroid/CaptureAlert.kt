package expo.modules.paisaandroid

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat

/**
 * The pop-up posted the moment a payment is captured, before the app is ever opened. The vault is locked
 * then, so ✓ opens Paisa and ✕ only drops the queued message.
 */
object CaptureAlert {
  private const val CHANNEL_ID = "paisa.capture"
  private const val TAG = "paisa.capture"
  private const val PREFS = "paisa_capture_alerts"
  private const val MERGE_WINDOW_MS = 2 * 60_000L
  const val ACTION_REJECT = "expo.modules.paisaandroid.REJECT_CAPTURE"
  const val EXTRA_EVENT_IDS = "eventIds"
  const val EXTRA_NOTIFICATION_ID = "notificationId"

  data class Seen(val amount: String, val credit: Boolean)

  private val AMOUNT = Regex("(?:₹|\\brs\\.?|\\binr)\\s*([0-9][0-9,]*(?:\\.[0-9]{1,2})?)", RegexOption.IGNORE_CASE)
  private val DEBIT = Regex("\\b(debited|paid|sent|spent|withdrawn)\\b", RegexOption.IGNORE_CASE)
  private val CREDIT = Regex("\\b(credited|received|refunded|deposited|paid you|sent you)\\b", RegexOption.IGNORE_CASE)
  // SBI names no currency: "debited by 500.0".
  private val BARE_AMOUNT = Regex("\\b(?:debited|credited)\\s+(?:by|for|with)\\s+([0-9][0-9,]*(?:\\.[0-9]{1,2})?)", RegexOption.IGNORE_CASE)
  // A balance or limit quoted before the payment is not the payment.
  private val BALANCE = Regex("\\b(?:bal(?:ance)?|limit|lmt)\\b\\s*(?:is\\s*)?[:=-]*\\s*(?:₹|rs\\.?|inr)?\\s*[0-9][0-9,.]*", RegexOption.IGNORE_CASE)
  private val SENTENCE = Regex("[\n!?;]+|(?<!\\brs)\\.\\s+", RegexOption.IGNORE_CASE)
  private val PROMO = Regex("\\b(?:cashback|voucher|offer|coupon|win|discount)\\b", RegexOption.IGNORE_CASE)
  private val POSTED = Regex("\\b(?:debited|credited|a/c|acct|upi|ref)\\b", RegexOption.IGNORE_CASE)
  private val NOT_YET = Regex(
    "\\b(will\\s+be|shall\\s+be|requested|requesting|request\\s+(?:of|for)|due|failed|declined)\\b",
    RegexOption.IGNORE_CASE,
  )

  /** Null when the message does not clearly say money moved; such messages stay queued without a pop-up. */
  fun read(title: String?, body: String): Seen? {
    val all = "${title ?: ""}\n$body"
    if (PROMO.containsMatchIn(all) && !POSTED.containsMatchIn(all)) return null
    // Judged sentence by sentence, so a "your card will be blocked" footer cannot silence a real debit.
    val text = all.split(SENTENCE).filterNot { NOT_YET.containsMatchIn(it) }.joinToString(". ").replace(BALANCE, " ")
    val amount = (AMOUNT.find(text) ?: BARE_AMOUNT.find(text))?.groupValues?.get(1) ?: return null
    val toYou = Regex("\\b(paid|sent) you\\b", RegexOption.IGNORE_CASE).containsMatchIn(text)
    val debit = !toYou && DEBIT.containsMatchIn(text)
    if (!debit && !CREDIT.containsMatchIn(text)) return null
    // "500.0" and "500.00" read as 500, "99.5" as 99.50.
    val tidy = amount.replace(Regex("\\.0+$"), "").replace(Regex("\\.\\d$")) { it.value + "0" }
    return Seen(tidy, !debit)
  }

  fun show(context: Context, packageName: String, title: String?, body: String, eventId: String) {
    try {
      val seen = read(title, body) ?: return
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL_ID) == null) {
        nm.createNotificationChannel(
          NotificationChannel(CHANNEL_ID, "New payments", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Pops up as soon as Paisa catches a payment."
          },
        )
      }

      // One payment is often announced twice (bank SMS and payment app): those share one pop-up.
      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val key = "${seen.amount.replace(",", "").removeSuffix(".00")}|${seen.credit}"
      val now = System.currentTimeMillis()
      val stored = prefs.getString(key, null)?.split(';')
      val merge = stored != null && stored.size == 3 && now - stored[0].toLong() < MERGE_WINDOW_MS && packageName !in stored[1].split(',')
      val packages = if (merge) "${stored!![1]},$packageName" else packageName
      val ids = if (merge) "${stored!![2]},$eventId" else eventId
      prefs.edit().putString(key, "$now;$packages;$ids").apply()
      val notificationId = (if (merge) stored!![2].substringBefore(',') else eventId).hashCode()

      val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
      launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      launch.putExtra(TransactionNotifier.EXTRA_TX_ID, "pending")
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      val open = PendingIntent.getActivity(context, notificationId, launch, flags)
      val reject = PendingIntent.getBroadcast(
        context,
        notificationId,
        Intent(context, CaptureActionReceiver::class.java)
          .setAction(ACTION_REJECT)
          .putExtra(EXTRA_EVENT_IDS, ids)
          .putExtra(EXTRA_NOTIFICATION_ID, notificationId),
        flags,
      )

      val heading = "₹${seen.amount} ${if (seen.credit) "received" else "paid"}"
      val hidden = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(android.R.drawable.stat_notify_chat)
        .setContentTitle("Paisa")
        .setContentText("New payment caught")
        .build()
      nm.notify(
        TAG,
        notificationId,
        NotificationCompat.Builder(context, CHANNEL_ID)
          .setSmallIcon(android.R.drawable.stat_notify_chat)
          .setContentTitle(heading)
          .setContentText("Caught by Paisa. Tap to add details.")
          .setContentIntent(open)
          .addAction(0, "✕ Not a payment", reject)
          .addAction(0, "✓ Record", open)
          .setAutoCancel(true)
          .setOnlyAlertOnce(true)
          .setPriority(NotificationCompat.PRIORITY_HIGH)
          .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
          .setPublicVersion(hidden)
          .build(),
      )
    } catch (e: Exception) {
      // The message is already safely queued; a missing pop-up must not take the receiver down.
      android.util.Log.w("PaisaCapture", "Could not post the capture alert: ${e.javaClass.simpleName}")
    }
  }

  fun cancelAll(context: Context) {
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      nm.activeNotifications.filter { it.tag == TAG }.forEach { nm.cancel(TAG, it.id) }
    }
  }

  fun dismiss(context: Context, notificationId: Int) {
    (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(TAG, notificationId)
  }
}

/** ✕ on the pop-up: forget the queued message so it never reaches Pending. */
class CaptureActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != CaptureAlert.ACTION_REJECT) return
    val ids = intent.getStringExtra(CaptureAlert.EXTRA_EVENT_IDS)?.split(',') ?: return
    val owner = NotificationSpool.getOwnerUserId(context) ?: return
    NotificationSpool.acknowledge(context, owner, ids)
    CaptureAlert.dismiss(context, intent.getIntExtra(CaptureAlert.EXTRA_NOTIFICATION_ID, 0))
  }
}

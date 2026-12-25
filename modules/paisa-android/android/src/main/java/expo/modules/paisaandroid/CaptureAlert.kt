package expo.modules.paisaandroid

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat

/** The app's lime (tokens.ts); Android decides how much of it a notification shows. */
internal val PAISA_LIME = 0xFFCFF008.toInt()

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
  const val EXTRA_MERGE_KEY = "mergeKey"
  const val EXTRA_NOTIFICATION_ID = "notificationId"

  data class Seen(val amount: String, val credit: Boolean)

  // A whole number only: "10 lakh" and "10k" are advertised, never paid.
  private const val NUMBER =
    "([0-9]+(?:,[0-9]+)*(?![0-9]|,[0-9])(?:\\.[0-9]{1,2}(?![0-9]))?)(?!\\.?[0-9]|\\s*(?:lakhs?|lacs?|crores?|k)\\b)"
  private const val CURRENCY = "(?:₹|\\brs[.:]?|\\binr)"
  private const val SOME_AMOUNT = "(?:(?:₹|rs[.:]?|inr)\\s*[0-9][0-9,.]*\\s+)?"
  // What "Dr" and "Cr" must stand next to, so a doctor or a crore is not a payment.
  private const val RUPEES_NEXT = "(?:inr|rs)(?![a-z])|₹"
  private val AMOUNT = Regex("$CURRENCY\\s*$NUMBER", RegexOption.IGNORE_CASE)
  private val DEBIT = Regex(
    "\\b(?:debited|paid|sent|spent|withdrawn|transferred|deducted|charged|payment\\b[^.!?\\n]{0,60}\\bsuccessful|(?:done|made)\\s+(?:at|using))\\b" +
      "|\\bdr\\b\\.?\\s*(?=$RUPEES_NEXT|from\\b)" +
      // Federal: "SHOP has received Rs 21.00 from your A/c".
      "|\\breceived\\b(?=.{0,60}\\bfrom\\s+your\\s+a(?:/c|cct|ccount)\\b)",
    RegexOption.IGNORE_CASE,
  )
  private val CREDIT = Regex("\\b(?:credited|received|refunded|reversed|deposited)\\b|\\bcr\\b\\.?\\s*(?=$RUPEES_NEXT|to\\b)", RegexOption.IGNORE_CASE)
  // "Rahul has sent ₹500 to your bank account" is money in; "You sent ₹500 to your card" is not.
  private val TO_YOU = Regex(
    "\\b(?:paid|sent)\\s+$SOME_AMOUNT(?:to\\s+)?you\\b" +
      "|(?<=[a-z]\\s)(?<!\\byou\\s)(?<!\\byou have\\s)(?<!\\byou.ve\\s)(?:paid|sent)\\s+${SOME_AMOUNT}to\\s+your\\b" +
      "|\\btransferred\\s+to\\s+your\\b",
    RegexOption.IGNORE_CASE,
  )
  // SBI names no currency: "debited by 500.0".
  private val BARE_AMOUNT = Regex("\\b(?:debited|credited)\\s+(?:by|for|with)\\s+$NUMBER", RegexOption.IGNORE_CASE)
  // A balance or limit quoted before the payment is not the payment.
  private val BALANCE = Regex("\\b(?:bal(?:ance)?|limit|lmt)\\b\\s*(?:is\\s*)?[:=-]*\\s*(?:₹|rs[.:]?|inr)?\\s*[0-9][0-9,.]*", RegexOption.IGNORE_CASE)
  private val SENTENCE = Regex("[\n!?;]+|(?<!\\brs)\\.\\s+", RegexOption.IGNORE_CASE)
  private val PROMO = Regex("\\b(?:cashback|voucher|offer|coupon|win|discount)\\b", RegexOption.IGNORE_CASE)
  private val POSTED = Regex("\\b(?:debited|credited|a/c|acct|upi|ref)\\b", RegexOption.IGNORE_CASE)
  private val NOT_YET = Regex(
    "\\b(will\\s+be|shall\\s+be|requested|requesting|request\\s+(?:of|for)|due|failed|declined|unsuccessful|not\\s+(?:been\\s+)?(?:debited|credited|charged|reversed)|pre[-\\s]?approved" +
      // With its verb, so a shop called "Be Natural" is still paid.
      "|(?:can|may|to)\\s+be\\s+(?:\\w+\\s+)?(?:debited|credited|paid|sent|deducted|deposited|transferred|received|refunded|charged|reversed))\\b",
    RegexOption.IGNORE_CASE,
  )
  // "Get a loan of Rs 5,00,000 credited" is an offer; an instant loan's EMI being debited is not.
  private val LOAN_OFFER = Regex(
    "^(?=.*\\bloans?\\b)(?!.*\\bdebited\\b).*\\b(?:get|apply|avail|approved|instant|up\\s?to)\\b",
    RegexOption.IGNORE_CASE,
  )
  // Failed payments, mandates and loan offers need a sentence that says the account itself moved.
  private val DOUBT = Regex("\\b(?:failed|declined|unsuccessful|not\\s+debited|mandate|loan)\\b", RegexOption.IGNORE_CASE)
  private val MOVED = Regex("\\b(?:debited|credited|spent|withdrawn|deducted|deposited|charged|reversed)\\b", RegexOption.IGNORE_CASE)

  /** Null when the message does not clearly say money moved; such messages stay queued without a pop-up. */
  fun read(title: String?, body: String): Seen? {
    val all = "${title ?: ""}\n$body"
    if (PROMO.containsMatchIn(all) && !POSTED.containsMatchIn(all)) return null
    // Judged sentence by sentence, so a "your card will be blocked" footer cannot silence a real debit.
    val text = all.split(SENTENCE).filterNot { NOT_YET.containsMatchIn(it) || LOAN_OFFER.containsMatchIn(it) }.joinToString(". ").replace(BALANCE, " ")
    val amount = (AMOUNT.find(text) ?: BARE_AMOUNT.find(text))?.groupValues?.get(1) ?: return null
    if (DOUBT.containsMatchIn(all) && !MOVED.containsMatchIn(text)) return null
    // The first verb is the one about this account: "debited; merchant credited".
    val debitAt = DEBIT.find(text)?.range?.first
    val creditAt = CREDIT.find(text)?.range?.first
    val credit = TO_YOU.containsMatchIn(text) || (creditAt != null && (debitAt == null || creditAt < debitAt))
    if (!credit && debitAt == null) return null
    // "500.0" and "500.00" read as 500, "99.5" as 99.50.
    val tidy = amount.replace(Regex("\\.0+$"), "").replace(Regex("\\.\\d$")) { it.value + "0" }
    return Seen(tidy, credit)
  }

  /** 1234567 as 12,34,567. */
  internal fun grouped(amount: String): String {
    val parts = amount.replace(",", "").split('.')
    return parts[0].replace(Regex("(?<=\\d)(?=(\\d{2})*\\d{3}$)"), ",") + (parts.getOrNull(1)?.let { ".$it" } ?: "")
  }

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
  private fun keyOf(seen: Seen) = "${seen.amount.replace(",", "").removeSuffix(".00")}|${seen.credit}"
  private fun timeOf(stored: Any?) = (stored as? String)?.substringBefore(';')?.toLongOrNull() ?: 0L

  /** Amounts are in clear here, so they are kept only as long as two announcements can still be paired. */
  private fun prune(context: Context, now: Long = System.currentTimeMillis()) {
    val prefs = prefs(context)
    val old = prefs.all.filterValues { now - timeOf(it) > MERGE_WINDOW_MS }.keys
    if (old.isEmpty()) return
    prefs.edit().apply { old.forEach { remove(it) } }.apply()
  }

  fun forgetAll(context: Context) {
    prefs(context).edit().clear().apply()
  }

  /** `rejected` is "time;apps;ids" of a crossed pop-up. The same app announcing again is a new payment; another app is the same one. */
  internal fun isSecondNotice(rejected: String?, packageName: String, now: Long): Boolean {
    val parts = rejected?.split(';') ?: return false
    return parts.size == 3 && now - timeOf(rejected) in 0 until MERGE_WINDOW_MS && packageName !in parts[1].split(',')
  }

  /** ✕ was pressed on this payment before its second announcement (usually the bank SMS) came in. */
  fun wasRejected(context: Context, packageName: String, title: String?, body: String): Boolean {
    val seen = read(title, body) ?: return false
    return isSecondNotice(prefs(context).getString("rejected:${keyOf(seen)}", null), packageName, System.currentTimeMillis())
  }

  fun rememberRejected(context: Context, key: String, ids: String) {
    val stored = prefs(context).getString(key, null) ?: return
    // A later payment of the same amount may have taken the key; only this pop-up was crossed.
    if (stored.endsWith(";$ids")) prefs(context).edit().putString("rejected:$key", stored).apply()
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
      prune(context)
      val prefs = prefs(context)
      val key = keyOf(seen)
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
          .putExtra(EXTRA_MERGE_KEY, key)
          .putExtra(EXTRA_NOTIFICATION_ID, notificationId),
        flags,
      )

      val heading = "₹${grouped(seen.amount)} ${if (seen.credit) "received" else "paid"}"
      val hidden = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(R.drawable.ic_stat_paisa)
        .setColor(PAISA_LIME)
        .setContentTitle("Paisa")
        .setContentText("New payment caught")
        .build()
      nm.notify(
        TAG,
        notificationId,
        NotificationCompat.Builder(context, CHANNEL_ID)
          .setSmallIcon(R.drawable.ic_stat_paisa)
          .setColor(PAISA_LIME)
          .addExtras(Bundle().apply { putString(EXTRA_EVENT_IDS, ids) })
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

  /** Once Paisa has read a message, ✕ on its pop-up could no longer take it back; Pending is the place for that. */
  fun cancelRead(context: Context, eventIds: List<String>) {
    prune(context)
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      nm.activeNotifications
        .filter { n -> n.tag == TAG && n.notification.extras.getString(EXTRA_EVENT_IDS)?.split(',')?.any { it in eventIds } == true }
        .forEach { nm.cancel(TAG, it.id) }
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
    val ids = intent.getStringExtra(CaptureAlert.EXTRA_EVENT_IDS) ?: return
    val app = context.applicationContext
    val pending = goAsync()
    NotificationSpool.inBackground(done = { pending.finish() }) {
      val owner = NotificationSpool.getOwnerUserId(app) ?: return@inBackground
      intent.getStringExtra(CaptureAlert.EXTRA_MERGE_KEY)?.let { CaptureAlert.rememberRejected(app, it, ids) }
      NotificationSpool.acknowledge(app, owner, ids.split(','))
      CaptureAlert.dismiss(app, intent.getIntExtra(CaptureAlert.EXTRA_NOTIFICATION_ID, 0))
    }
  }
}

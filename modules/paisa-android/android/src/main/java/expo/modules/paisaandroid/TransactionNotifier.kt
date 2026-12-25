package expo.modules.paisaandroid

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat

/**
 * Posts the "Paisa — Transaction tracked" notification after a transaction is durably in the vault.
 *
 * Rules
 *   - One notification per persisted transaction: the tag is the tx id, so a repeat event replaces
 *     instead of stacking.
 *   - A tap opens Paisa and carries the tx id in an extra; MainActivity replays the launch intent via
 *     `setIntent`, and `consumePendingTransaction()` picks the id up so the UI can open the row.
 *   - When the lock screen is set to hide content, the public version drops merchant and account.
 *   - If Android denies notifications the call returns false instead of throwing.
 */
object TransactionNotifier {
  private const val CHANNEL_ID = "paisa.tracker"
  private const val CHANNEL_NAME = "Paisa notifications"
  private const val TAG = "paisa.tx"
  const val EXTRA_TX_ID = "paisa.txId"

  @Volatile
  private var registered = false

  fun ensureChannel(context: Context) {
    if (registered) return
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      registered = true
      return
    }
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (nm.getNotificationChannel(CHANNEL_ID) == null) {
      val ch = NotificationChannel(
        CHANNEL_ID,
        CHANNEL_NAME,
        NotificationManager.IMPORTANCE_DEFAULT,
      ).apply {
        description = "Tells you when Paisa has saved a transaction."
        setShowBadge(true)
      }
      nm.createNotificationChannel(ch)
    }
    registered = true
  }

  /** Source-label copy mirrors the JS `TRACKER_SOURCE_LABEL` table; both must stay in lock-step. */
  private fun sourceLabel(source: String): String = when (source) {
    "manual" -> "Added manually"
    "csv_import" -> "Added from statement import"
    "sms" -> "Tracked from bank SMS"
    "notification" -> "Tracked from payment notification"
    "share_intent" -> "Added from shared receipt"
    "account_aggregator" -> "Tracked from bank connection"
    "system" -> "Added automatically"
    else -> "Tracked by Paisa"
  }

  private fun title(event: Map<String, Any?>): String {
    val amount = (event["amountDisplay"] as? String)?.trim().orEmpty()
    val direction = (event["direction"] as? String) ?: "debit"
    val verb = if (direction == "credit") "credited" else "debited"
    val maybeAmount = if (amount.isNotEmpty()) "₹$amount " else ""
    return "Paisa · ${maybeAmount}$verb"
  }

  private fun text(event: Map<String, Any?>): String {
    val merchant = (event["merchant"] as? String)?.trim().orEmpty().ifEmpty { "Payment" }
    val accountName = (event["accountName"] as? String)?.trim().orEmpty()
    val source = sourceLabel((event["source"] as? String) ?: "system")
    val needsAttention = (event["needsAttention"] as? Boolean) == true
    val tail = if (accountName.isNotEmpty()) " · $accountName" else ""
    val footer = if (needsAttention) " · confirm when you open Paisa" else ""
    return "$merchant$tail · $source$footer"
  }

  fun show(context: Context, event: Map<String, Any?>): Boolean {
    return try {
      ensureChannel(context)
      val txId = (event["transactionId"] as? String)?.trim().orEmpty()
      if (txId.isEmpty()) return false
      // CaptureAlert already announced these the moment they arrived.
      if (event["source"] == "sms" || event["source"] == "notification") return false

      // Tapping brings Paisa forward; the id travels in the launch intent.
      val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
        ?: Intent(Intent.ACTION_MAIN).setPackage(context.packageName)
      launch.addFlags(
        Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP,
      )
      launch.putExtra(EXTRA_TX_ID, txId)
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      val openPi = PendingIntent.getActivity(context, txId.hashCode(), launch, flags)

      val builder = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(R.drawable.ic_stat_paisa)
        .setColor(PAISA_LIME)
        .setContentTitle(title(event))
        .setContentText(text(event))
        .setStyle(NotificationCompat.BigTextStyle().bigText(text(event)))
        .setContentIntent(openPi)
        .setAutoCancel(true)
        .setCategory(NotificationCompat.CATEGORY_STATUS)
        .setPriority(NotificationCompat.PRIORITY_DEFAULT)
        .setOnlyAlertOnce(true)

      if (PaisaScreenSecurity.shouldHideOnLock(context)) {
        val amt = (event["amountDisplay"] as? String)?.trim().orEmpty()
        val publicText = if (amt.isEmpty()) "Paisa tracked a transaction" else "Paisa tracked ₹$amt"
        builder.setPublicVersion(
          NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_paisa)
            .setColor(PAISA_LIME)
            .setContentTitle("Paisa")
            .setContentText(publicText)
            .build(),
        )
      }

      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.notify(TAG + txId, txId.hashCode(), builder.build())
      true
    } catch (e: Exception) {
      false
    }
  }

  fun cancel(context: Context, transactionId: String) {
    try {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.cancel(TAG + transactionId, transactionId.hashCode())
    } catch (e: Exception) {
      // no-op: cancellation is best effort.
    }
  }
}

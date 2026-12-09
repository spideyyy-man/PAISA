package expo.modules.paisaandroid

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony

/** Registered only in Play builds made with PAISA_SMS=1 (plugins/withAutoCapture.js); bank SMS go to the same encrypted spool as payment notifications. */
class PaisaSmsReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
    val parts = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
    // A long SMS arrives as several parts from one sender.
    parts.filterNotNull().groupBy { it.originatingAddress ?: "" }.forEach { (sender, msgs) ->
      if (!NotificationSpool.isBankSmsSender(sender)) return@forEach
      val body = msgs.joinToString("") { it.messageBody ?: "" }
      NotificationSpool.append(context.applicationContext, NotificationSpool.SMS_PREFIX + sender, null, body, msgs.first().timestampMillis)
    }
  }
}

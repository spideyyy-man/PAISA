package expo.modules.paisaandroid

import android.app.Notification
import android.content.ComponentName
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

class PaisaNotificationListenerService : NotificationListenerService() {

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    if (sbn == null) return
    val pkg = sbn.packageName ?: return
    val notification = sbn.notification ?: return
    if ((notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return

    val extras = notification.extras ?: return
    val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim()
    val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim()
    val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim()
    val body = listOfNotNull(bigText, text).firstOrNull { it.isNotEmpty() } ?: return

    if (!NotificationSpool.shouldCapture(pkg, title, body)) return

    // `when` stays the same when an app re-posts one notification, so it is not counted twice.
    NotificationSpool.append(applicationContext, pkg, title, body, notification.`when`.takeIf { it > 0 } ?: sbn.postTime)
  }

  override fun onListenerDisconnected() {
    super.onListenerDisconnected()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      requestRebind(ComponentName(this, PaisaNotificationListenerService::class.java))
    }
  }
}

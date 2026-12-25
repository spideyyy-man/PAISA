package expo.modules.paisaandroid

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

class PaisaNotificationListenerService : NotificationListenerService() {
  companion object {
    /** Whether Android is delivering notifications now; access can be granted while the connection is gone. */
    @Volatile
    var connected = false
      private set

    /** Phone makers kill the process without calling onListenerDisconnected, so ask again whenever Paisa runs. */
    fun ensureBound(context: Context) {
      if (connected || Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return
      try {
        NotificationListenerService.requestRebind(ComponentName(context, PaisaNotificationListenerService::class.java))
      } catch (_: Exception) {
        // Access was withdrawn or this build has no listener.
      }
    }
  }

  override fun onListenerConnected() {
    super.onListenerConnected()
    connected = true
    try {
      // Payments announced while disconnected are still in the shade; ones already caught are skipped by id.
      val since = NotificationSpool.captureSince(applicationContext)
      activeNotifications?.filter { it.postTime >= since }?.forEach { onNotificationPosted(it) }
    } catch (e: Exception) {
      android.util.Log.w("PaisaCapture", "Could not catch up: ${e.javaClass.simpleName}")
    }
  }

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    if (sbn == null) return
    val pkg = sbn.packageName ?: return
    val notification = sbn.notification ?: return
    if ((notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return

    val extras = notification.extras ?: return
    val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim()
    val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim()
    val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim()
    val lines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)?.mapNotNull { it?.toString()?.trim() } ?: emptyList()
    val body = NotificationSpool.pickBody(bigText, text, lines, title) ?: return
    val heading = title.takeIf { it != body }

    if (!NotificationSpool.shouldCapture(pkg, heading, body)) return

    // `when` stays the same when an app re-posts one notification, so it is not counted twice.
    val at = notification.`when`.takeIf { it > 0 } ?: sbn.postTime
    val app = applicationContext
    NotificationSpool.inBackground { NotificationSpool.append(app, pkg, heading, body, at) }
  }

  override fun onListenerDisconnected() {
    super.onListenerDisconnected()
    connected = false
    ensureBound(this)
  }
}

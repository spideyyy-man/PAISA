package expo.modules.paisaandroid

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.concurrent.TimeUnit

class ReconcileReminderWorker(
  appContext: Context,
  params: WorkerParameters
) : Worker(appContext, params) {

  override fun doWork(): Result {
    PaisaNotificationListenerService.ensureBound(applicationContext)
    val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    if (!prefs.getBoolean(KEY_ENABLED, false)) return Result.success()

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val granted = ContextCompat.checkSelfPermission(
        applicationContext,
        Manifest.permission.POST_NOTIFICATIONS
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) return Result.success()
    }

    val title = prefs.getString(KEY_TITLE, DEFAULT_TITLE) ?: DEFAULT_TITLE
    val body = prefs.getString(KEY_BODY, DEFAULT_BODY) ?: DEFAULT_BODY
    showNotification(applicationContext, title, body)

    // Schedule next day's reminder
    val hour = prefs.getInt(KEY_HOUR, 21)
    val minute = prefs.getInt(KEY_MINUTE, 0)
    scheduleNext(applicationContext, hour, minute)
    return Result.success()
  }

  private fun showNotification(context: Context, title: String, body: String) {
    val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(
        CHANNEL_ID,
        "Daily Reconciliation Reminders",
        NotificationManager.IMPORTANCE_DEFAULT
      )
      mgr.createNotificationChannel(channel)
    }

    val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
    val pendingIntent = if (launchIntent != null) {
      PendingIntent.getActivity(
        context,
        1001,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    } else null

    val notif = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_stat_paisa)
      .setColor(PAISA_LIME)
      .setContentTitle(title)
      .setContentText(body)
      .setAutoCancel(true)
      .apply { if (pendingIntent != null) setContentIntent(pendingIntent) }
      .build()

    mgr.notify(NOTIFICATION_ID, notif)
  }

  companion object {
    private const val PREFS_NAME = "paisa_reconcile_reminder"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_HOUR = "hour"
    private const val KEY_MINUTE = "minute"
    private const val KEY_TITLE = "title"
    private const val KEY_BODY = "body"
    private const val KEY_SKIP_DATE = "skip_date"
    private const val WORK_NAME = "paisa_daily_reconcile_reminder"
    private const val CHANNEL_ID = "paisa_reconcile_reminders"
    private const val NOTIFICATION_ID = 9001
    private const val DEFAULT_TITLE = "Daily balance check"
    private const val DEFAULT_BODY = "Review today's transactions and reconcile your accounts in Paisa."

    fun configureAndSchedule(
      context: Context,
      hour: Int,
      minute: Int,
      enabled: Boolean,
      title: String,
      body: String,
      skipDate: String?
    ) {
      val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      prefs.edit()
        .putBoolean(KEY_ENABLED, enabled)
        .putInt(KEY_HOUR, hour.coerceIn(0, 23))
        .putInt(KEY_MINUTE, minute.coerceIn(0, 59))
        .putString(KEY_TITLE, title.ifBlank { DEFAULT_TITLE })
        .putString(KEY_BODY, body.ifBlank { DEFAULT_BODY })
        .putString(KEY_SKIP_DATE, skipDate)
        .apply()

      if (!enabled) {
        cancel(context)
        return
      }
      scheduleNext(context, hour.coerceIn(0, 23), minute.coerceIn(0, 59))
    }

    fun scheduleNext(context: Context, hour: Int, minute: Int) {
      val now = Calendar.getInstance()
      val target = Calendar.getInstance().apply {
        set(Calendar.HOUR_OF_DAY, hour)
        set(Calendar.MINUTE, minute)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
        if (timeInMillis <= now.timeInMillis) {
          add(Calendar.DAY_OF_YEAR, 1)
        }
      }
      val skipDate = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getString(KEY_SKIP_DATE, null)
      if (skipDate == SimpleDateFormat("yyyy-MM-dd", Locale.US).format(target.time)) {
        target.add(Calendar.DAY_OF_YEAR, 1)
      }
      val delayMs = (target.timeInMillis - now.timeInMillis).coerceAtLeast(1000L)
      val req = OneTimeWorkRequestBuilder<ReconcileReminderWorker>()
        .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
        .build()
      WorkManager.getInstance(context).enqueueUniqueWork(
        WORK_NAME,
        ExistingWorkPolicy.REPLACE,
        req
      )
    }

    fun rescheduleIfEnabled(context: Context) {
      val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      if (!prefs.getBoolean(KEY_ENABLED, false)) return
      scheduleNext(context, prefs.getInt(KEY_HOUR, 21), prefs.getInt(KEY_MINUTE, 0))
    }

    fun cancel(context: Context) {
      val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      prefs.edit().putBoolean(KEY_ENABLED, false).remove(KEY_BODY).apply()
      WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
    }
  }
}

class ReconcileBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val action = intent?.action ?: return
    if (
      action == Intent.ACTION_BOOT_COMPLETED ||
      action == Intent.ACTION_MY_PACKAGE_REPLACED ||
      action == Intent.ACTION_TIMEZONE_CHANGED ||
      action == Intent.ACTION_TIME_CHANGED
    ) {
      ReconcileReminderWorker.rescheduleIfEnabled(context)
      PaisaNotificationListenerService.ensureBound(context)
    }
  }
}

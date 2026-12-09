package expo.modules.paisaandroid

import android.content.Context
import android.provider.Settings

/**
 * Whether sensitive transaction text should be redacted on the lock screen.
 *
 * Paisa's W6 feature toggles FLAG_SECURE, which blocks screenshots and recents previews entirely,
 * so this is a smaller additional check: if the user has Android's "Hide sensitive content"
 * enabled on the lock screen, we publish a public version that drops the merchant.
 */
object PaisaScreenSecurity {
  fun shouldHideOnLock(context: Context): Boolean {
    return try {
      Settings.Secure.getInt(context.contentResolver, "lock_screen_notifications_hide_content", 0) == 1
    } catch (e: Throwable) {
      false
    }
  }
}

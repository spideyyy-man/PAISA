const { withAndroidManifest, AndroidConfig } = require('expo/config-plugins');

const RECEIVE_SMS = 'android.permission.RECEIVE_SMS';
const SMS_RECEIVER = 'expo.modules.paisaandroid.PaisaSmsReceiver';
const LISTENER = 'expo.modules.paisaandroid.PaisaNotificationListenerService';

/**
 * Automatic capture per distribution channel (DECISION_LOG D-033):
 * - `PAISA_CHANNEL=link`: no notification listener and no SMS, because Play Protect blocks sideloaded apps that request either.
 * - otherwise (Play): notification listener; bank SMS only with `PAISA_SMS=1`, once Google approves the SMS declaration.
 * Each mode also undoes the other, so switching does not need `prebuild --clean`.
 *
 * The "Transaction tracked" notification needs no manifest entry: its tap uses a launch-intent
 * PendingIntent into MainActivity.
 */
module.exports = function withAutoCapture(config) {
  const link = process.env.PAISA_CHANNEL === 'link';
  const sms = !link && process.env.PAISA_SMS === '1';
  if (sms && config.android?.blockedPermissions) {
    // User plugins run before Expo's built-in permission plugins, so this edit is seen by them.
    config.android.blockedPermissions = config.android.blockedPermissions.filter((p) => p !== RECEIVE_SMS);
  }
  return withAndroidManifest(config, (mod) => {
    mod.modResults = AndroidConfig.Manifest.ensureToolsAvailable(mod.modResults);
    const manifest = mod.modResults.manifest;
    const isBlockEntry = (p) => p.$['tools:node'] === 'remove';
    const perms = (manifest['uses-permission'] ?? []).filter(
      (p) => p.$['android:name'] !== RECEIVE_SMS || (sms ? !isBlockEntry(p) : isBlockEntry(p)),
    );
    if (sms && !perms.some((p) => p.$['android:name'] === RECEIVE_SMS)) perms.push({ $: { 'android:name': RECEIVE_SMS } });
    manifest['uses-permission'] = perms;

    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.receiver = (app.receiver ?? []).filter((r) => r.$['android:name'] !== SMS_RECEIVER);
    if (sms) {
      app.receiver.push({
        $: { 'android:name': SMS_RECEIVER, 'android:exported': 'true', 'android:permission': 'android.permission.BROADCAST_SMS' },
        'intent-filter': [{ action: [{ $: { 'android:name': 'android.provider.Telephony.SMS_RECEIVED' } }] }],
      });
    }
    // The listener is declared by modules/paisa-android; link builds strip it during the manifest merge.
    app.service = (app.service ?? []).filter((s) => s.$['android:name'] !== LISTENER);
    if (link) app.service.push({ $: { 'android:name': LISTENER, 'tools:node': 'remove' } });
    return mod;
  });
};

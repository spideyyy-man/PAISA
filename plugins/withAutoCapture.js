const { withAndroidManifest, AndroidConfig } = require('expo/config-plugins');

const RECEIVE_SMS = 'android.permission.RECEIVE_SMS';
const SMS_RECEIVER = 'expo.modules.paisaandroid.PaisaSmsReceiver';

/**
 * Every build captures bank SMS and payment-app notifications (DECISION_LOG D-034).
 * The notification listener is declared by modules/paisa-android; only the SMS parts are added here.
 *
 * The "Transaction tracked" notification needs no manifest entry: its tap uses a launch-intent
 * PendingIntent into MainActivity.
 */
module.exports = function withAutoCapture(config) {
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    const perms = (manifest['uses-permission'] ?? []).filter((p) => p.$['android:name'] !== RECEIVE_SMS);
    perms.push({ $: { 'android:name': RECEIVE_SMS } });
    manifest['uses-permission'] = perms;

    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.receiver = (app.receiver ?? []).filter((r) => r.$['android:name'] !== SMS_RECEIVER);
    app.receiver.push({
      $: { 'android:name': SMS_RECEIVER, 'android:exported': 'true', 'android:permission': 'android.permission.BROADCAST_SMS' },
      'intent-filter': [{ action: [{ $: { 'android:name': 'android.provider.Telephony.SMS_RECEIVED' } }] }],
    });
    return mod;
  });
};

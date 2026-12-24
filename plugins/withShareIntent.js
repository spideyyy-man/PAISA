const { withAndroidManifest, withMainActivity, AndroidConfig } = require('expo/config-plugins');

// Payment apps share receipts as text, one or several screenshots, or a PDF.
const SHARES = [
  ['SEND', 'text/*'],
  ['SEND', 'image/*'],
  ['SEND', 'application/pdf'],
  ['SEND_MULTIPLE', 'image/*'],
  // Some apps share a receipt as a file of no particular type.
  ['SEND', '*/*'],
];

/** Share-to-Paisa: SEND intent filters plus MainActivity forwarding, so a regenerated android/ keeps the feature. */
module.exports = function withShareIntent(config) {
  config = withAndroidManifest(config, (mod) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    const filters = (activity['intent-filter'] ??= []);
    for (const [action, mimeType] of SHARES) {
      const name = `android.intent.action.${action}`;
      const present = filters.some(
        (f) => f.action?.some((a) => a.$['android:name'] === name) && f.data?.some((d) => d.$['android:mimeType'] === mimeType),
      );
      if (present) continue;
      filters.push({
        action: [{ $: { 'android:name': name } }],
        category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
        data: [{ $: { 'android:mimeType': mimeType } }],
      });
    }
    return mod;
  });

  return withMainActivity(config, (mod) => {
    let src = mod.modResults.contents;
    if (!src.includes('ShareIntentStore')) {
      const onCreate = /super\.onCreate\((?:null|savedInstanceState)\);?/;
      if (!onCreate.test(src)) throw new Error('withShareIntent: onCreate not found in MainActivity');
      src = src
        .replace(/^package .*$/m, (line) => `${line}\n\nimport android.content.Intent\nimport expo.modules.paisaandroid.ShareIntentStore`)
        .replace(
          onCreate,
          (line) => `${line}\n    // A restored activity redelivers its old intent; that share was already handled.\n    if (savedInstanceState == null) ShareIntentStore.handleIntent(applicationContext, intent)\n  }\n\n  override fun onNewIntent(intent: Intent) {\n    super.onNewIntent(intent)\n    setIntent(intent)\n    ShareIntentStore.handleIntent(applicationContext, intent)`,
        );
      // The template may already import Intent.
      src = src.replace(/(import android\.content\.Intent\n)([\s\S]*?)import android\.content\.Intent\n/, '$1$2');
      mod.modResults.contents = src;
    }
    return mod;
  });
};

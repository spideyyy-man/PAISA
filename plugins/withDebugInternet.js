const { withDangerousMod } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

const INTERNET = '<uses-permission android:name="android.permission.INTERNET"/>';

/** The release app is offline (INTERNET is blocked in app.json), but debug builds need it to reach Metro. */
module.exports = function withDebugInternet(config) {
  return withDangerousMod(config, [
    'android',
    (mod) => {
      for (const variant of ['debug', 'debugOptimized']) {
        const file = path.join(mod.modRequest.platformProjectRoot, 'app/src', variant, 'AndroidManifest.xml');
        if (!fs.existsSync(file)) continue;
        const xml = fs.readFileSync(file, 'utf8');
        if (xml.includes(INTERNET)) continue;
        if (!xml.includes('<application')) throw new Error(`withDebugInternet: <application> not found in ${file}`);
        fs.writeFileSync(file, xml.replace('<application', `${INTERNET}\n    <application`));
      }
      return mod;
    },
  ]);
};

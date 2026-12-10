const { withAppBuildGradle } = require('expo/config-plugins');

/**
 * Release builds are signed with the Paisa release key when the machine has it configured in
 * ~/.gradle/gradle.properties (never in the repo):
 *   PAISA_RELEASE_STORE_FILE, PAISA_RELEASE_STORE_PASSWORD, PAISA_RELEASE_KEY_ALIAS, PAISA_RELEASE_KEY_PASSWORD
 * Without them the build fails instead of silently falling back to the debug key, which would
 * produce an APK that cannot update an installed release.
 */
module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (mod) => {
    let g = mod.modResults.contents;
    if (g.includes('PAISA_RELEASE_STORE_FILE')) return mod;
    g = g.replace(
      /signingConfigs \{\n(\s+)debug \{/,
      `signingConfigs {
$1release {
$1    if (project.hasProperty('PAISA_RELEASE_STORE_FILE')) {
$1        storeFile file(PAISA_RELEASE_STORE_FILE)
$1        storePassword PAISA_RELEASE_STORE_PASSWORD
$1        keyAlias PAISA_RELEASE_KEY_ALIAS
$1        keyPassword PAISA_RELEASE_KEY_PASSWORD
$1    }
$1}
$1debug {`,
    );
    g = g.replace(
      /(release \{\n\s+\/\/ Caution![^\n]*\n[^\n]*\n\s+)signingConfig signingConfigs\.debug/,
      `$1if (!project.hasProperty('PAISA_RELEASE_STORE_FILE') && gradle.startParameter.taskNames.any { it.toLowerCase().contains('release') }) throw new GradleException('Release signing key not configured: set PAISA_RELEASE_* in ~/.gradle/gradle.properties')
            signingConfig signingConfigs.release`,
    );
    if (!g.includes('signingConfig signingConfigs.release')) throw new Error('withReleaseSigning: build.gradle layout changed; update the plugin');
    mod.modResults.contents = g;
    return mod;
  });
};

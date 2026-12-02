const { withAppBuildGradle } = require('expo/config-plugins');

/**
 * Restores CMake's 250-char object path limit on Windows (AGP overrides it to 1024,
 * which exceeds Ninja 1.10.2's 260-char Stat() limit on long React Native codegen paths).
 */
module.exports = function withShortCmakePaths(config) {
  return withAppBuildGradle(config, (mod) => {
    if (!mod.modResults.contents.includes('CMAKE_OBJECT_PATH_MAX')) {
      mod.modResults.contents = mod.modResults.contents.replace(
        /defaultConfig\s*\{/,
        `defaultConfig {\n        externalNativeBuild {\n            cmake {\n                arguments "-DCMAKE_OBJECT_PATH_MAX=250"\n            }\n        }`,
      );
    }
    return mod;
  });
};

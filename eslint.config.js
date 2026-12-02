// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

const noSqlite = { name: 'expo-sqlite', message: 'Only src/data/db and src/platform may talk to SQLite (ARCHITECTURE §2).' };
const noLucide = { name: 'lucide-react-native', message: 'Import icons from src/design-system/icons (DESIGN_SYSTEM §5).' };

module.exports = defineConfig([
  expoConfig,
  { ignores: ['dist/*', 'android/*', '**/android/**', 'ios/*', '.expo/*'] },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/design-system/icons.tsx', 'src/platform/**'],
    rules: { 'no-restricted-imports': ['error', { paths: [noSqlite, noLucide] }] },
  },
  {
    // Presentation never reaches the data layer directly; it goes through use cases.
    files: ['src/features/**/*.{ts,tsx}', 'src/design-system/**/*.{ts,tsx}'],
    ignores: ['src/design-system/icons.tsx'],
    rules: {
      'no-restricted-imports': ['error', { paths: [noSqlite, noLucide], patterns: [{ group: ['**/data/**'], message: 'Call a use case instead of the data layer (ARCHITECTURE §2).' }] }],
    },
  },
  {
    // The domain is pure TypeScript.
    files: ['src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ group: ['react', 'react-native', 'expo*', '**/data/**', '**/application/**', '**/features/**'], message: 'The domain layer must not depend on UI, Expo or infrastructure.' }] }],
    },
  },
]);

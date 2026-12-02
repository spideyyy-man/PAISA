// Shared Jest setup. Worklets' own mock replaces the native runtime (it is not available in Node).
// eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.mock factories must use require
jest.mock('react-native-worklets', () => require('react-native-worklets/src/mock'));

import { render } from '@testing-library/react-native';
import type { ReactElement, ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { usePreferences } from '../src/app/state/preferences';

const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };

/** Renders with safe-area metrics and reduced motion, so values show their final state immediately. */
export function renderUi(ui: ReactElement) {
  usePreferences.getState().set({ reduceMotion: true, privacyMode: false });
  // As a wrapper, so rerender() updates the same tree instead of mounting a new one.
  return render(ui, { wrapper: ({ children }: { children: ReactNode }) => <SafeAreaProvider initialMetrics={metrics}>{children}</SafeAreaProvider> });
}

/** Minimal navigation double: records calls, never navigates. */
export function fakeNavigation() {
  const calls: unknown[][] = [];
  const record = (name: string) => (...args: unknown[]) => void calls.push([name, ...args]);
  return {
    calls,
    nav: { navigate: record('navigate'), goBack: record('goBack'), push: record('push'), replace: record('replace'), popTo: record('popTo'), isFocused: () => true, canGoBack: () => true, addListener: () => () => undefined, setOptions: () => undefined } as never,
  };
}

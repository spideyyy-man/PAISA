import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { Appearance } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { nativeCrypto } from './modules/paisa-crypto';
import { RootNavigator } from './src/app/navigation/RootNavigator';
import { boot, watchAppState } from './src/app/sessionController';
import Constants from 'expo-constants';
import { expoFiles, expoScreenSecurity } from './src/platform/expoFiles';
import { deviceClock, expoDatabaseOpener, expoIds, expoSecureStore, expoTracker } from './src/platform/expoPlatform';

// Paisa is dark only; without this the native date and time pickers open light on phones in light mode.
Appearance.setColorScheme('dark');

/** Composition root: the only place that wires real device adapters (ARCHITECTURE §4). */
export default function App() {
  useEffect(() => {
    void boot({
      opener: expoDatabaseOpener, crypto: nativeCrypto, secureStore: expoSecureStore, clock: deviceClock, ids: expoIds,
      files: expoFiles, screen: expoScreenSecurity, tracker: expoTracker,
      appVersion: Constants.expoConfig?.version ?? '1.0.0',
    });
    return watchAppState();
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <StatusBar style="light" />
        <RootNavigator />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

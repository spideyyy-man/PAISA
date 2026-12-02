import { create } from 'zustand';

/** Per-user UI preferences, loaded from app_settings when a vault unlocks and reset on sign-out. */
type Preferences = {
  privacyMode: boolean;
  reduceMotion: boolean;
  autoLockMinutes: number;
  blockScreenshots: boolean;
  set: (p: Partial<Omit<Preferences, 'set' | 'reset'>>) => void;
  reset: () => void;
};

const defaults = { privacyMode: false, reduceMotion: false, autoLockMinutes: 5, blockScreenshots: false };

export const usePreferences = create<Preferences>((set) => ({
  ...defaults,
  set: (p) => set(p),
  reset: () => set(defaults),
}));

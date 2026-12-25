import { useEffect } from 'react';
import { AccessibilityInfo } from 'react-native';
import {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { create } from 'zustand';
import { usePreferences } from '../app/state/preferences';
import { motion } from './tokens';

/** Reanimated reads the OS setting only at launch; this follows changes made while the app runs. */
const useOsMotion = create<{ off: boolean | null }>(() => ({ off: null }));
AccessibilityInfo.addEventListener('reduceMotionChanged', (off) => useOsMotion.setState({ off }));

/** OS "remove animations" or the in-app override (App preferences). */
export function useMotionOff(): boolean {
  const atLaunch = useReducedMotion();
  const os = useOsMotion((s) => s.off) ?? atLaunch;
  const app = usePreferences((s) => s.reduceMotion);
  return os || app;
}

/** Card/button press feedback: scale down while pressed (DESIGN_SYSTEM §6.2). */
export function usePressScale(pressedScale = 0.97) {
  const off = useMotionOff();
  const scale = useSharedValue(1);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return {
    style,
    onPressIn: () => {
      if (!off) scale.set(withTiming(pressedScale, { duration: motion.press, easing: Easing.out(Easing.quad) }));
    },
    onPressOut: () => {
      scale.set(off ? 1 : withTiming(1, { duration: motion.press, easing: Easing.out(Easing.quad) }));
    },
  };
}

/** Horizontal error shake; a no-op under reduced motion (the danger border carries the meaning). */
export function useShake() {
  const off = useMotionOff();
  const x = useSharedValue(0);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const shake = () => {
    if (off) return;
    cancelAnimation(x);
    const d = motion.shake / 8;
    x.set(
      withSequence(
        withTiming(-6, { duration: d }), withTiming(6, { duration: d * 2 }), withTiming(-4, { duration: d * 2 }),
        withTiming(3, { duration: d * 2 }), withTiming(0, { duration: d }),
      ),
    );
  };
  return { style, shake };
}

/** Fade + rise on mount (card reveal, 250 ms). */
export function useReveal() {
  const off = useMotionOff();
  const v = useSharedValue(off ? 1 : 0);
  useEffect(() => {
    v.set(off ? 1 : withTiming(1, { duration: motion.reveal, easing: Easing.out(Easing.cubic) }));
  }, [off, v]);
  return useAnimatedStyle(() => ({ opacity: v.value, transform: [{ translateY: (1 - v.value) * 8 }] }));
}

/** Rotates an icon between 0 and `degrees` (chevrons, the Add plus). */
export function useRotation(active: boolean, degrees: number) {
  const off = useMotionOff();
  const r = useSharedValue(active ? degrees : 0);
  useEffect(() => {
    r.set(off ? (active ? degrees : 0) : withTiming(active ? degrees : 0, { duration: motion.icon, easing: Easing.inOut(Easing.cubic) }));
  }, [active, degrees, off, r]);
  return useAnimatedStyle(() => ({ transform: [{ rotate: `${r.value}deg` }] }));
}

/** Lime check reveal after a confirmed success. */
export function useSuccessPop(visible: boolean) {
  const off = useMotionOff();
  const s = useSharedValue(0);
  useEffect(() => {
    s.set(visible ? (off ? 1 : withSpring(1, { mass: 1, damping: 18, stiffness: 220 })) : 0);
  }, [visible, off, s]);
  return useAnimatedStyle(() => ({ opacity: s.value, transform: [{ scale: 0.6 + s.value * 0.4 }] }));
}

import { StyleSheet, type TextStyle } from 'react-native';

/** DESIGN_SYSTEM §1. Brand primitives are fixed by the brief. */
export const colors = {
  bg: '#131313',
  card: '#202020',
  /** Icon tiles and loading blocks on a page or a card. Not a background for small grey text (4.44:1). */
  elevated: '#2A2A2A',
  input: '#1C1C1C',
  divider: '#303030',
  /** Field edges: 3:1 against a card (WCAG 1.4.11). */
  outline: '#6B6B6B',
  white: '#FFFFFF',
  grey: '#8F8F8F',
  disabled: '#5C5C5C',
  lime: '#CFF008',
  limeSoft: 'rgba(207,240,8,0.12)',
  limeGlow: 'rgba(207,240,8,0.10)',
  onLime: '#131313',
  warning: '#E0B341',
  danger: '#E5674F',
  backdrop: 'rgba(0,0,0,0.6)',
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, x3: 40, x4: 48 } as const;
export const radius = { card: 16, button: 14, input: 12, badge: 8, pill: 18 } as const;
export const size = { control: 54, touch: 48, iconSm: 20, icon: 24, tabBar: 64, addButton: 56, row: 64, accountRow: 72 } as const;
export const pagePadding = 24;

/** Urbanist families registered by the expo-font config plugin (app.json). */
export const fonts = {
  regular: 'Urbanist_400Regular',
  medium: 'Urbanist_500Medium',
  semibold: 'Urbanist_600SemiBold',
  bold: 'Urbanist_700Bold',
} as const;

const t = (fontFamily: string, fontSize: number, lineHeight: number, color: string = colors.white): TextStyle => ({ fontFamily, fontSize, lineHeight, color });

/** DESIGN_SYSTEM §2. */
export const type = StyleSheet.create({
  money: t(fonts.bold, 34, 40),
  page: t(fonts.bold, 27, 34),
  section: t(fonts.semibold, 19, 26),
  cardTitle: t(fonts.semibold, 16, 22),
  metric: t(fonts.bold, 20, 26),
  body: t(fonts.regular, 15, 22),
  bodyMedium: t(fonts.medium, 15, 22),
  bodyMoney: { ...t(fonts.semibold, 15, 22), fontVariant: ['tabular-nums'] },
  caption: t(fonts.regular, 13, 18, colors.grey),
  captionMedium: t(fonts.medium, 13, 18, colors.grey),
  nav: t(fonts.medium, 11, 14, colors.grey),
  button: t(fonts.semibold, 15, 20),
  badge: t(fonts.semibold, 12, 16),
});

/** Press feedback for anything that does not scale. Opacity is not motion, so it also applies under reduced motion. */
export const pressedStyle = { opacity: 0.7 } as const;

/** DESIGN_SYSTEM §6.1, in ms. */
export const motion = { press: 140, icon: 200, reveal: 250, page: 350, success: 500, shake: 300, count: 400, sheetIn: 300, sheetOut: 200 } as const;

/**
 * Hoppr visual direction (from the UI reels, Jan 2027): duotone + liquid
 * glass. One brand orange (#FF5A1F) on white, near-black text, frosted glass
 * only where it already exists (Deliver sheet, orders list, modals). No
 * extra pastel tiles: green stays only where it carries meaning (the
 * Verified checkmark). Pick one direction and commit — stop mixing looks.
 *
 * ONE CARD TREATMENT (use everywhere): radius `cardRadius`, borderWidth 1,
 * borderColor `border`, background `#FFFFFF` (or `card` for a muted card),
 * neutral shadow `shadow` at low opacity. Orange elements use the
 * orange-tinted shadow `shadowAccent` instead. Inputs inside a card use the
 * smaller `cardInnerRadius`.
 */
const hopper = {
  background: '#FFFFFF',
  card: '#F8F9FA',
  border: '#E5E7EB',
  text: '#111827',
  muted: '#4B5563',
  hint: '#6B7280',
  selectedBg: '#FF5A1F',
  selectedText: '#FFFFFF',
  buttonBg: '#FF5A1F',
  buttonText: '#FFFFFF',
  track: '#E5E7EB',
  spinner: '#FF5A1F',
  inputBg: '#F3F4F6',
  error: '#DC2626',
  errorSoft: '#FEF2F2',
  accent: '#FF5A1F',
  accentSoft: '#FFF3EC',
  accentText: '#C2410C',
  success: '#059669',
  successSoft: '#ECFDF5',
  warning: '#D97706',
  warningSoft: '#FFFBEB',
  info: '#2563EB',
  infoSoft: '#EFF6FF',
  tabBar: '#FFFFFF',
  tabInactive: '#9CA3AF',
  shadow: '#0F172A',
  /** Orange-tinted shadow for orange elements (buttons, chips, pills). */
  shadowAccent: '#FF5A1F',
  /** Near-black, the dark half of the duotone palette. */
  tileDark: '#111827',
  /** The one card radius. Inputs nested inside a card use cardInnerRadius. */
  cardRadius: 16,
  cardInnerRadius: 10,
  tint: '#FF5A1F',
  tabIconDefault: '#9CA3AF',
  tabIconSelected: '#FF5A1F',
} as const;

export const theme = {
  light: { ...hopper },
  // Same Hopper palette so system/dark preference does not revive teal prototype styling.
  dark: { ...hopper },
} as const;

export type ThemeColors = (typeof theme)[keyof typeof theme];

export default {
  light: {
    text: theme.light.text,
    background: theme.light.background,
    tint: theme.light.tint,
    tabIconDefault: theme.light.tabIconDefault,
    tabIconSelected: theme.light.tabIconSelected,
  },
  dark: {
    text: theme.dark.text,
    background: theme.dark.background,
    tint: theme.dark.tint,
    tabIconDefault: theme.dark.tabIconDefault,
    tabIconSelected: theme.dark.tabIconSelected,
  },
};

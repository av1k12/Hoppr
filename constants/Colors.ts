const hopper = {
  background: '#FFFFFF',
  card: '#F8F9FA',
  border: '#E5E7EB',
  text: '#111827',
  muted: '#4B5563',
  hint: '#6B7280',
  selectedBg: '#FF5A00',
  selectedText: '#FFFFFF',
  buttonBg: '#FF5A00',
  buttonText: '#FFFFFF',
  track: '#E5E7EB',
  spinner: '#FF5A00',
  inputBg: '#F3F4F6',
  error: '#DC2626',
  errorSoft: '#FEF2F2',
  accent: '#FF5A00',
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
  tint: '#FF5A00',
  tabIconDefault: '#9CA3AF',
  tabIconSelected: '#FF5A00',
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

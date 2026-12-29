import type { ComponentProps } from 'react';
import { Text as RNText, TextInput as RNTextInput } from 'react-native';

export type { TextProps, TextInputProps } from 'react-native';

/**
 * App-wide cap on Dynamic Type scaling (Expo SDK 58 / React Native 0.88).
 *
 * With no cap, a huge system font size overflows layouts measured at
 * default size — the same class of bug as the clipped detour pill.
 * `Text.defaultProps` does NOT work here: RN 0.88's Text is a function
 * component and React 19 ignores defaultProps on function components, so
 * the cap has to be applied per element. Import Text/TextInput from here
 * instead of 'react-native' and every screen gets it.
 *
 * The cap is 1.5x: large-text users still scale up, layouts stay intact.
 * This deliberately does NOT set allowFontScaling to false, which would
 * remove scaling entirely. An explicit maxFontSizeMultiplier on an element
 * overrides the cap.
 */
export const MAX_FONT_SIZE_MULTIPLIER = 1.5;

export function Text(props: ComponentProps<typeof RNText>) {
  const { ref, ...rest } = props;
  return <RNText ref={ref} maxFontSizeMultiplier={MAX_FONT_SIZE_MULTIPLIER} {...rest} />;
}

export function TextInput(props: ComponentProps<typeof RNTextInput>) {
  const { ref, ...rest } = props;
  return <RNTextInput ref={ref} maxFontSizeMultiplier={MAX_FONT_SIZE_MULTIPLIER} {...rest} />;
}

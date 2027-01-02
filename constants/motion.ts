import { Easing } from 'react-native';

/**
 * One motion language for the whole app (Reel 4: "Can you tell why one app
 * looks cheaper?"). Ease-out, 200–300 ms in, faster out, sheets close the
 * way they came in, and elements that appear together fade in together.
 */
export const MOTION = {
  /** Entrance duration for sheets, modals, and tab transitions (ms). */
  durationIn: 250,
  /** Exit duration: leave faster than you arrive (ms). */
  durationOut: 180,
  /** Fast start, short stop — never linear. */
  easeOut: Easing.out(Easing.cubic),
  easeInOut: Easing.inOut(Easing.cubic),
} as const;

/**
 * @gorhom/bottom-sheet spring that lands in ~250 ms with an ease-out feel.
 * Pass as `animationConfigs` on every BottomSheet so sheets share one
 * motion. The spring is the same both ways, so a sheet always closes along
 * the path it came in on.
 */
export const SHEET_SPRING = {
  damping: 28,
  stiffness: 380,
  mass: 1,
  overshootClamping: true,
  restDisplacementThreshold: 0.01,
  restSpeedThreshold: 0.01,
} as const;

/** Reanimated spring for the tab-bar stretchy highlight: stretches toward
 *  the next tab, then snaps into place. */
export const TAB_HIGHLIGHT_SPRING = {
  damping: 22,
  stiffness: 260,
  mass: 0.9,
  overshootClamping: false,
} as const;

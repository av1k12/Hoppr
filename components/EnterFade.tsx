import { MOTION } from '@/constants/motion';
import { useEffect, useRef, type ReactNode } from 'react';
import { Animated } from 'react-native';

/**
 * Entrance wrapper for modal/sheet content (Reel 4 + Reel 5): elements that
 * appear together fade in together — one 250 ms ease-out fade with a slight
 * rise, no staggered pops. Mount-only; exit stays the native slide/dismiss,
 * which already closes the way the sheet came in.
 */
export default function EnterFade({ children }: { children: ReactNode }) {
  const opacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(8)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: MOTION.durationIn,
        easing: MOTION.easeOut,
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration: MOTION.durationIn,
        easing: MOTION.easeOut,
        useNativeDriver: true,
      }),
    ]).start();
  }, [opacity, translateY]);

  return (
    <Animated.View style={{ flex: 1, opacity, transform: [{ translateY }] }}>
      {children}
    </Animated.View>
  );
}

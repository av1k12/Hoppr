import { ThemeColors } from '@/constants/Colors';
import { useEffect, useRef } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { Text } from '@/components/AppText';

export default function SearchingRadar({
  colors,
  label = 'Searching nearby walkers…',
  compact = false,
}: {
  colors: ThemeColors;
  label?: string;
  compact?: boolean;
}) {
  const pulseA = useRef(new Animated.Value(0)).current;
  const pulseB = useRef(new Animated.Value(0)).current;
  const pulseC = useRef(new Animated.Value(0)).current;
  const pulses = [pulseA, pulseB, pulseC];

  useEffect(() => {
    const loops = [pulseA, pulseB, pulseC].map((value, index) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(index * 420),
          Animated.timing(value, {
            toValue: 1,
            duration: 1600,
            useNativeDriver: true,
          }),
          Animated.timing(value, {
            toValue: 0,
            duration: 0,
            useNativeDriver: true,
          }),
        ])
      )
    );

    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [pulseA, pulseB, pulseC]);

  const size = compact ? 32 : 120;
  const tint = compact ? colors.accent : colors.warning;

  return (
    <View style={[styles.wrap, compact && styles.wrapCompact]}>
      <View style={[styles.radar, { width: size, height: size }]}>
        {pulses.map((value, index) => (
          <Animated.View
            key={index}
            style={[
              styles.ring,
              {
                width: size,
                height: size,
                borderColor: tint,
                opacity: value.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.45, 0],
                }),
                transform: [
                  {
                    scale: value.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.35, 1.15],
                    }),
                  },
                ],
              },
            ]}
          />
        ))}
        <View
          style={[
            compact ? styles.coreCompact : styles.core,
            { backgroundColor: tint },
          ]}
        />
      </View>
      {compact ? null : <Text style={[styles.label, { color: colors.muted }]}>{label}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    marginTop: 18,
    marginBottom: 4,
  },
  wrapCompact: {
    marginTop: 0,
    marginBottom: 0,
  },
  radar: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: {
    position: 'absolute',
    borderRadius: 999,
    borderWidth: 1.5,
  },
  core: {
    width: 14,
    height: 14,
    borderRadius: 999,
  },
  coreCompact: {
    width: 8,
    height: 8,
    borderRadius: 999,
  },
  label: {
    marginTop: 8,
    fontSize: 13,
    fontWeight: '600',
  },
});

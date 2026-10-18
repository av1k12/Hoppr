import { ThemeColors } from '@/constants/Colors';
import { useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';

export default function SearchingRadar({
  colors,
  label = 'Searching nearby walkers…',
}: {
  colors: ThemeColors;
  label?: string;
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

  return (
    <View style={styles.wrap}>
      <View style={styles.radar}>
        {pulses.map((value, index) => (
          <Animated.View
            key={index}
            style={[
              styles.ring,
              {
                borderColor: colors.warning,
                opacity: value.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.42, 0],
                }),
                transform: [
                  {
                    scale: value.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.35, 1.2],
                    }),
                  },
                ],
              },
            ]}
          />
        ))}
        <View style={[styles.core, { backgroundColor: colors.warning }]} />
      </View>
      <Text style={[styles.label, { color: colors.muted }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    marginTop: 18,
    marginBottom: 4,
  },
  radar: {
    width: 120,
    height: 120,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: {
    position: 'absolute',
    width: 120,
    height: 120,
    borderRadius: 999,
    borderWidth: 2,
  },
  core: {
    width: 14,
    height: 14,
    borderRadius: 999,
  },
  label: {
    marginTop: 8,
    fontSize: 13,
    fontWeight: '600',
  },
});

import { MOTION } from '@/constants/motion';
import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef } from 'react';
import { Animated, Modal, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Text } from '@/components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ThemeColors } from '@/constants/Colors';

type DeliveryCompleteCelebrationProps = {
  colors: ThemeColors;
  /** Walker payout for this order, in cents. Null when it is not known yet. */
  amountCents: number | null;
  onDone: () => void;
};

function formatAmount(cents: number): string {
  return `+$${(cents / 100).toFixed(2)}`;
}

/**
 * Full-screen celebration shown to the walker the moment a delivery
 * completes: a green check pops in, then the payout lands in big green.
 * No extra copy — the check, the amount, and Done.
 */
export default function DeliveryCompleteCelebration({
  colors,
  amountCents,
  onDone,
}: DeliveryCompleteCelebrationProps) {
  const insets = useSafeAreaInsets();
  const checkScale = useRef(new Animated.Value(0.5)).current;
  const checkOpacity = useRef(new Animated.Value(0)).current;
  const titleOpacity = useRef(new Animated.Value(0)).current;
  const amountOpacity = useRef(new Animated.Value(0)).current;
  const amountRise = useRef(new Animated.Value(16)).current;

  useEffect(() => {
    Animated.sequence([
      Animated.parallel([
        Animated.spring(checkScale, {
          toValue: 1,
          friction: 6,
          tension: 120,
          useNativeDriver: true,
        }),
        Animated.timing(checkOpacity, {
          toValue: 1,
          duration: MOTION.durationIn,
          easing: MOTION.easeOut,
          useNativeDriver: true,
        }),
        Animated.timing(titleOpacity, {
          toValue: 1,
          duration: MOTION.durationIn,
          easing: MOTION.easeOut,
          useNativeDriver: true,
        }),
      ]),
      Animated.parallel([
        Animated.timing(amountOpacity, {
          toValue: 1,
          duration: MOTION.durationIn,
          easing: MOTION.easeOut,
          useNativeDriver: true,
        }),
        Animated.timing(amountRise, {
          toValue: 0,
          duration: MOTION.durationIn,
          easing: MOTION.easeOut,
          useNativeDriver: true,
        }),
      ]),
    ]).start();
  }, [checkScale, checkOpacity, titleOpacity, amountOpacity, amountRise]);

  return (
    <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={onDone}>
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        <View style={styles.content}>
          <Animated.View
            style={[
              styles.checkCircle,
              { backgroundColor: colors.success, opacity: checkOpacity, transform: [{ scale: checkScale }] },
            ]}
          >
            <Ionicons name="checkmark" size={48} color="#FFFFFF" />
          </Animated.View>
          <Animated.View style={{ opacity: titleOpacity }}>
            <Text style={[styles.title, { color: colors.text }]}>Delivery complete</Text>
          </Animated.View>
          {amountCents !== null ? (
            <Animated.View
              style={{ opacity: amountOpacity, transform: [{ translateY: amountRise }] }}
            >
              <Text style={[styles.amount, { color: colors.success }]}>
                {formatAmount(amountCents)}
              </Text>
            </Animated.View>
          ) : null}
        </View>
        <TouchableOpacity
          onPress={onDone}
          activeOpacity={0.85}
          style={[
            styles.doneBtn,
            { backgroundColor: colors.buttonBg, marginBottom: Math.max(insets.bottom, 12) },
          ]}
        >
          <Text style={[styles.doneBtnText, { color: colors.buttonText }]}>Done</Text>
        </TouchableOpacity>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    paddingHorizontal: 32,
    paddingTop: 32,
  },
  content: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
  checkCircle: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.4,
    textAlign: 'center',
  },
  amount: {
    fontSize: 48,
    fontWeight: '800',
    letterSpacing: -1,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  doneBtn: {
    borderRadius: 16,
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneBtnText: {
    fontSize: 17,
    fontWeight: '700',
  },
});

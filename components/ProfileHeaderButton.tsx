import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

export default function ProfileHeaderButton({ floating = false }: { floating?: boolean }) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];

  return (
    <Pressable
      onPress={() => router.push('/profile')}
      hitSlop={10}
      style={({ pressed }) => [styles.hit, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel="Open profile and account settings"
    >
      <View
        style={[
          styles.avatar,
          floating ? styles.floating : { backgroundColor: colors.inputBg, borderColor: colors.border },
        ]}
      >
        <Ionicons name="person-outline" size={18} color={colors.text} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hit: {
    flexShrink: 0,
  },
  pressed: {
    opacity: 0.7,
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floating: {
    width: 40,
    height: 40,
    backgroundColor: '#FFFFFF',
    borderColor: '#FFFFFF',
    shadowColor: '#0F172A',
    shadowOpacity: 0.14,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
});

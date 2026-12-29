import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, View } from 'react-native';
import { Text } from '@/components/AppText';

export default function RoleLockView({ message }: { message: string }) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];

  return (
    <View style={styles.wrap}>
      <View style={[styles.iconChip, { backgroundColor: colors.inputBg, borderColor: colors.border }]}>
        <Ionicons name="lock-closed-outline" size={28} color={colors.text} />
      </View>
      <Text style={[styles.message, { color: colors.muted }]}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    paddingVertical: 64,
    gap: 18,
  },
  iconChip: {
    width: 64,
    height: 64,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  message: {
    fontSize: 16,
    lineHeight: 24,
    fontWeight: '500',
    textAlign: 'center',
    letterSpacing: 0,
    maxWidth: 320,
  },
});

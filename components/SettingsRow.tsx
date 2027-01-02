import { ThemeColors } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import { ReactNode } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';
import { Text } from '@/components/AppText';

type SettingsRowProps = {
  colors: ThemeColors;
  title: string;
  icon?: keyof typeof Ionicons.glyphMap;
  value?: string;
  showChevron?: boolean;
  /**
   * Kept for callers: space (not a hairline) separates this row from the
   * next one when true. The last row in a group passes false.
   */
  showDivider?: boolean;
  /** When set, chevron faces down when true and forward when false. */
  expanded?: boolean;
  onPress?: () => void;
  right?: ReactNode;
  destructive?: boolean;
  disabled?: boolean;
};

export function SettingsRow({
  colors,
  title,
  icon,
  value,
  showChevron = true,
  showDivider = true,
  expanded,
  onPress,
  right,
  destructive = false,
  disabled = false,
}: SettingsRowProps) {
  const trailing = (
    <View style={styles.trailing}>
      {value ? (
        <Text style={[styles.value, { color: colors.muted }]} numberOfLines={1}>
          {value}
        </Text>
      ) : null}
      {right}
      {showChevron && (!right || expanded !== undefined) ? (
        <Ionicons
          name={expanded ? 'chevron-down' : 'chevron-forward'}
          size={18}
          color={colors.hint}
        />
      ) : null}
    </View>
  );

  const content = (
    <>
      <View style={styles.leading}>
        {icon ? (
          <Ionicons
            name={icon}
            size={20}
            color={destructive ? '#EF4444' : colors.muted}
            style={styles.leadingIcon}
          />
        ) : null}
        <Text
          style={[styles.title, { color: destructive ? '#EF4444' : colors.text }]}
          numberOfLines={1}
        >
          {title}
        </Text>
      </View>
      {trailing}
    </>
  );

  if (onPress) {
    return (
      <View style={showDivider ? styles.rowGap : undefined}>
        <Pressable
          onPress={onPress}
          disabled={disabled}
          style={({ pressed }) => [
            styles.row,
            pressed && !disabled && { backgroundColor: colors.inputBg },
            disabled && styles.disabled,
          ]}
        >
          {content}
        </Pressable>
      </View>
    );
  }

  return (
    <View style={showDivider ? styles.rowGap : undefined}>
      <View style={styles.row}>{content}</View>
    </View>
  );
}

export function SettingsToggleRow({
  colors,
  title,
  icon,
  value,
  onValueChange,
  showDivider = true,
}: {
  colors: ThemeColors;
  title: string;
  icon?: keyof typeof Ionicons.glyphMap;
  value: boolean;
  onValueChange: (next: boolean) => void;
  showDivider?: boolean;
}) {
  return (
    <View style={showDivider ? styles.rowGap : undefined}>
      <View style={styles.row}>
        <View style={styles.leading}>
          {icon ? (
            <Ionicons name={icon} size={20} color={colors.muted} style={styles.leadingIcon} />
          ) : null}
          <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
            {title}
          </Text>
        </View>
        <Switch
          value={value}
          onValueChange={onValueChange}
          trackColor={{ false: colors.track, true: colors.accent }}
          thumbColor="#FFFFFF"
        />
      </View>
    </View>
  );
}

export function SettingsGroup({
  children,
  colors,
}: {
  children: ReactNode;
  colors: ThemeColors;
}) {
  return (
    <View
      style={[
        styles.group,
        {
          backgroundColor: colors.background,
          borderColor: colors.border,
          shadowColor: colors.shadow,
        },
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  group: {
    borderRadius: 16,
    borderWidth: 1,
    overflow: 'hidden',
    marginBottom: 20,
    paddingVertical: 6,
    shadowOpacity: 0.05,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  row: {
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  // Space, not boxes: the gap between rows replaces the old hairline.
  rowGap: {
    marginBottom: 8,
  },
  leading: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minWidth: 0,
  },
  leadingIcon: {
    width: 22,
  },
  title: {
    flexShrink: 1,
    fontSize: 16,
    fontWeight: '500',
    letterSpacing: -0.2,
  },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  value: {
    fontSize: 15,
    maxWidth: 140,
    textAlign: 'right',
  },
  disabled: {
    opacity: 0.5,
  },
});

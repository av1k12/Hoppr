import { ThemeColors } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import { ReactNode } from 'react';
import { StyleSheet, Switch, TouchableOpacity, View } from 'react-native';
import { Text } from '@/components/AppText';

type SettingsRowProps = {
  colors: ThemeColors;
  title: string;
  icon?: keyof typeof Ionicons.glyphMap;
  value?: string;
  showChevron?: boolean;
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
      <View>
        <TouchableOpacity
          onPress={onPress}
          disabled={disabled}
          activeOpacity={0.7}
          style={[styles.row, disabled && styles.disabled]}
        >
          {content}
        </TouchableOpacity>
        {showDivider ? (
          <View style={[styles.divider, { backgroundColor: colors.border }]} />
        ) : null}
      </View>
    );
  }

  return (
    <View>
      <View style={styles.row}>{content}</View>
      {showDivider ? <View style={[styles.divider, { backgroundColor: colors.border }]} /> : null}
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
    <View>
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
      {showDivider ? <View style={[styles.divider, { backgroundColor: colors.border }]} /> : null}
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
    <View style={[styles.group, { backgroundColor: '#FFFFFF', borderColor: colors.border }]}>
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
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 50,
  },
  disabled: {
    opacity: 0.5,
  },
});

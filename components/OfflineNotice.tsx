import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { isOnlineFromNetInfo, useNetworkStore } from '@/stores/network';
import { Ionicons } from '@expo/vector-icons';
import NetInfo from '@react-native-community/netinfo';
import { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import { Text } from '@/components/AppText';
import Animated, { SlideInDown, SlideOutUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export default function OfflineNotice() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();
  const isConnected = useNetworkStore((state) => state.isConnected);
  const setConnected = useNetworkStore((state) => state.setConnected);

  useEffect(() => {
    const apply = (state: { isConnected: boolean | null; isInternetReachable: boolean | null }) => {
      setConnected(isOnlineFromNetInfo(state));
    };

    NetInfo.fetch().then(apply);
    return NetInfo.addEventListener(apply);
  }, [setConnected]);

  if (isConnected) return null;

  return (
    <Animated.View
      entering={SlideInDown.duration(260)}
      exiting={SlideOutUp.duration(220)}
      pointerEvents="none"
      style={[
        styles.banner,
        {
          paddingTop: Math.max(insets.top, 10) + 2,
          backgroundColor: colors.warningSoft,
          borderBottomColor: colors.warning,
        },
      ]}
    >
      <Ionicons name="warning" size={15} color={colors.warning} />
      <Text style={[styles.copy, { color: colors.warning }]}>
        No internet connection. Reconnecting...
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  banner: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingBottom: 10,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  copy: {
    fontSize: 13,
    fontWeight: '700',
  },
});

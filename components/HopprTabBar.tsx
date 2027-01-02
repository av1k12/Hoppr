import { TAB_HIGHLIGHT_SPRING } from '@/constants/motion';
import { TAB_BAR_HEIGHT } from '@/constants/tabBar';
import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { BlurView } from 'expo-blur';
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';

/**
 * The standard bottom tab bar (Deliver / Order) with one premium touch
 * (Reel 1): a stretchy highlight that stretches toward the next tab, then
 * snaps into place. The bar itself stays standard — no bending, no custom
 * nav pattern (Reel 3, Jakob's Law).
 *
 * The bar is glass (Reel 9, step 6): a light blur over a translucent white,
 * so scrolled content shows through frosted instead of a solid slab. Same
 * treatment as the route and tracking sheets (intensity 80, light tint).
 * No drop shadow — the hairline top border is the separation.
 *
 * Props are the tab-bar props expo-router passes to a custom `tabBar`
 * (state, descriptors, emitter, navigateToTab, insets), typed structurally
 * so this does not depend on @react-navigation being installed.
 */
type HopprTabBarProps = {
  state: { index: number; routes: { key: string; name: string }[] };
  descriptors: Record<
    string,
    {
      options: {
        title?: string;
        tabBarIcon?: (props: { focused: boolean; color: string; size: number }) => ReactNode;
      };
    }
  >;
  emitter: {
    emit: (event: {
      type: 'tabPress' | 'tabLongPress';
      target: string;
      canPreventDefault?: boolean;
    }) => { readonly type?: string; readonly target?: string; defaultPrevented?: boolean };
  };
  navigateToTab: (routeKey: string) => void;
};

const PILL_HEIGHT = 52;

export default function HopprTabBar({ state, descriptors, emitter, navigateToTab }: HopprTabBarProps) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();
  const [layouts, setLayouts] = useState<Record<string, { x: number; width: number }>>({});
  const pillLeft = useSharedValue(0);
  const pillWidth = useSharedValue(0);
  const pillOpacity = useSharedValue(0);

  const activeKey = state.routes[state.index]?.key;
  const activeLayout = activeKey ? layouts[activeKey] : undefined;

  // The highlight stretches toward the newly selected tab, then snaps in.
  // Both values ride the same overshooting spring, so the pill elongates
  // mid-travel and settles on the tab. Inset 10pt so it reads as a chip,
  // not a full-width block, and stays clear of the screen edges.
  useEffect(() => {
    if (!activeLayout) return;
    pillLeft.value = withSpring(activeLayout.x + 10, TAB_HIGHLIGHT_SPRING);
    pillWidth.value = withSpring(Math.max(0, activeLayout.width - 20), TAB_HIGHLIGHT_SPRING);
    pillOpacity.value = withSpring(1, TAB_HIGHLIGHT_SPRING);
  }, [activeLayout, pillLeft, pillWidth, pillOpacity]);

  const pillStyle = useAnimatedStyle(() => ({
    left: pillLeft.value,
    width: pillWidth.value,
    opacity: pillOpacity.value,
  }));

  return (
    <View
      style={[
        styles.bar,
        {
          borderTopColor: colors.border,
          // The bar is absolute over the screen, so it must carry the
          // bottom safe-area inset itself — otherwise the home indicator
          // eats the labels and the highlight pill. Screens and sheets
          // reserve TAB_BAR_HEIGHT + insets.bottom for it.
          height: TAB_BAR_HEIGHT + insets.bottom,
          paddingBottom: 10 + insets.bottom,
        },
      ]}
    >
      {/* Glass: the blur fills the bar; the pill and tabs paint above it.
          No solid background here on purpose — the bar is translucent. */}
      <BlurView intensity={80} tint="light" style={styles.blurBackground} />
      <Animated.View
        pointerEvents="none"
        style={[
          styles.pill,
          { backgroundColor: colors.accentSoft },
          pillStyle,
        ]}
      />
      {state.routes.map((route, index) => {
        const focused = index === state.index;
        const { options } = descriptors[route.key];
        const label = options.title ?? route.name;
        const color = focused ? colors.tint : colors.tabInactive;
        const onPress = () => {
          const event = emitter.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
          });
          if (!focused && !event.defaultPrevented) {
            navigateToTab(route.key);
          }
        };
        const onLongPress = () => {
          emitter.emit({ type: 'tabLongPress', target: route.key });
        };
        return (
          <Pressable
            key={route.key}
            role="tab"
            accessibilityRole="tab"
            accessibilityState={{ selected: focused }}
            accessibilityLabel={`${label}, tab, ${index + 1} of ${state.routes.length}`}
            onPress={onPress}
            onLongPress={onLongPress}
            onLayout={(event) => {
              const { x, width } = event.nativeEvent.layout;
              setLayouts((current) => {
                const previous = current[route.key];
                if (previous && previous.x === x && previous.width === width) return current;
                return { ...current, [route.key]: { x, width } };
              });
            }}
            style={styles.tab}
          >
            {options.tabBarIcon
              ? options.tabBarIcon({ focused, color, size: 22 })
              : null}
            <Text style={[styles.label, { color }]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    paddingTop: 8,
    borderTopWidth: 1,
    elevation: 0,
    shadowOpacity: 0,
  },
  blurBackground: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(255,255,255,0.65)',
  },
  pill: {
    position: 'absolute',
    top: 8 + (TAB_BAR_HEIGHT - 8 - 10 - PILL_HEIGHT) / 2,
    height: PILL_HEIGHT,
    borderRadius: 16,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.4,
    marginTop: 2,
  },
});

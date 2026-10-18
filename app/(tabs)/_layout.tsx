import ProfileHeaderButton from '@/components/ProfileHeaderButton';
import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { Platform, StyleSheet, View } from 'react-native';

export default function TabLayout() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];

  return (
    <Tabs
      screenOptions={{
        headerShown: true,
        headerTransparent: true,
        headerTitle: '',
        headerShadowVisible: false,
        headerRight: () => <ProfileHeaderButton />,
        tabBarActiveTintColor: colors.tint,
        tabBarInactiveTintColor: colors.tabInactive,
        tabBarShowLabel: true,
        tabBarHideOnKeyboard: true,
        tabBarLabelStyle: styles.tabLabel,
        tabBarItemStyle: styles.tabItem,
        tabBarStyle: [
          styles.tabBar,
          {
            backgroundColor: colors.tabBar,
            borderColor: colors.border,
            ...Platform.select({
              ios: {
                shadowColor: colors.shadow,
                shadowOpacity: colorScheme === 'dark' ? 0.45 : 0.12,
                shadowRadius: 24,
                shadowOffset: { width: 0, height: 10 },
              },
              android: { elevation: 16 },
              default: {},
            }),
          },
        ],
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Courier',
          tabBarIcon: ({ color, focused }) => (
            <View style={[styles.iconWrap, focused && { backgroundColor: colors.accentSoft }]}>
              <Ionicons name={focused ? 'walk' : 'walk-outline'} size={22} color={color} />
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="two"
        options={{
          title: 'Order',
          tabBarIcon: ({ color, focused }) => (
            <View style={[styles.iconWrap, focused && { backgroundColor: colors.accentSoft }]}>
              <Ionicons name={focused ? 'fast-food' : 'fast-food-outline'} size={22} color={color} />
            </View>
          ),
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  tabBar: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 18,
    height: 72,
    borderRadius: 24,
    borderTopWidth: 0,
    borderWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
    paddingBottom: 8,
  },
  tabItem: {
    borderRadius: 16,
  },
  tabLabel: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.4,
    marginTop: 2,
  },
  iconWrap: {
    width: 36,
    height: 28,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { TAB_BAR_HEIGHT } from '@/constants/tabBar';
import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { StyleSheet } from 'react-native';

export default function TabLayout() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.tint,
        tabBarInactiveTintColor: colors.tabInactive,
        tabBarShowLabel: true,
        tabBarHideOnKeyboard: true,
        tabBarLabelStyle: styles.tabLabel,
        tabBarItemStyle: styles.tabItem,
        tabBarStyle: styles.tabBar,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Deliver',
          tabBarIcon: ({ color }) => (
            <Ionicons
              name="walk-outline"
              size={22}
              color={typeof color === 'string' ? color : colors.tabInactive}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="two"
        options={{
          title: 'Order',
          tabBarIcon: ({ color }) => (
            <Ionicons
              name="fast-food-outline"
              size={22}
              color={typeof color === 'string' ? color : colors.tabInactive}
            />
          ),
        }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  tabBar: {
    position: 'absolute',
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
    height: TAB_BAR_HEIGHT,
    paddingTop: 8,
    paddingBottom: 10,
    elevation: 0,
    shadowOpacity: 0,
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
});

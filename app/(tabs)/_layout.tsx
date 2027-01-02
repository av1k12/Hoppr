import HopprTabBar from '@/components/HopprTabBar';
import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';

export default function TabLayout() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarHideOnKeyboard: true,
      }}
      tabBar={(props) => <HopprTabBar {...props} />}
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

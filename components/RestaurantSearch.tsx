import { useColorScheme } from '@/components/useColorScheme';
import { theme, ThemeColors } from '@/constants/Colors';
import { Restaurant } from '@/types/database';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useMemo, useState } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

type RestaurantSearchProps = {
  restaurants: Restaurant[];
  selectedId: string | null;
  onSelect: (restaurantId: string) => void;
};

export default function RestaurantSearch({
  restaurants,
  selectedId,
  onSelect,
}: RestaurantSearchProps) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);

  const selected = useMemo(
    () => restaurants.find((r) => r.id === selectedId) ?? null,
    [restaurants, selectedId]
  );

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return restaurants
      .filter((r) => r.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 8);
  }, [restaurants, query]);

  const showResults = focused && query.trim().length > 0;

  return (
    <View style={styles.wrap}>
      <View
        style={[
          styles.searchRow,
          { backgroundColor: colors.inputBg, borderColor: colors.border },
        ]}
      >
        <Ionicons name="search-outline" size={18} color={colors.hint} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            // Delay so a tap on a result can register before hiding.
            setTimeout(() => setFocused(false), 180);
          }}
          placeholder="Search restaurants"
          placeholderTextColor={colors.hint}
          autoCapitalize="words"
          autoCorrect={false}
          clearButtonMode="while-editing"
          style={[styles.searchInput, { color: colors.text }]}
        />
      </View>

      {showResults ? (
        <View style={styles.results}>
          {matches.length === 0 ? (
            <Text style={[styles.emptyText, { color: colors.muted }]}>
              No restaurants match “{query.trim()}”.
            </Text>
          ) : (
            matches.map((restaurant) => (
              <ResultRow
                key={restaurant.id}
                name={restaurant.name}
                selected={selectedId === restaurant.id}
                colors={colors}
                onPress={() => {
                  if (restaurant.id !== selectedId) {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  }
                  onSelect(restaurant.id);
                  setQuery(restaurant.name);
                  setFocused(false);
                }}
              />
            ))
          )}
        </View>
      ) : null}

      {!showResults && selected ? (
        <View
          style={[
            styles.selectedRow,
            { backgroundColor: colors.selectedBg, borderColor: colors.selectedBg },
          ]}
        >
          <View style={[styles.iconChip, { backgroundColor: 'rgba(255,255,255,0.22)' }]}>
            <Ionicons name="fast-food-outline" size={18} color={colors.selectedText} />
          </View>
          <View style={styles.selectCopy}>
            <Text style={[styles.selectTitle, { color: colors.selectedText }]} numberOfLines={1}>
              {selected.name}
            </Text>
            <Text style={[styles.selectSubtitle, { color: colors.selectedText }]}>
              Open now · campus pickup
            </Text>
          </View>
          <Ionicons name="checkmark-circle" size={20} color={colors.selectedText} />
        </View>
      ) : null}

      {restaurants.length === 0 ? (
        <Text style={[styles.emptyText, { color: colors.muted, marginTop: 8 }]}>
          No active restaurants available right now.
        </Text>
      ) : null}
    </View>
  );
}

function ResultRow({
  name,
  selected,
  colors,
  onPress,
}: {
  name: string;
  selected: boolean;
  colors: ThemeColors;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.85}
      style={[
        styles.resultRow,
        {
          backgroundColor: selected ? colors.accentSoft : '#FFFFFF',
          borderColor: selected ? colors.accent : colors.border,
        },
      ]}
    >
      <Ionicons
        name="fast-food-outline"
        size={18}
        color={selected ? colors.accent : colors.muted}
      />
      <Text
        style={[styles.resultName, { color: selected ? colors.accentText : colors.text }]}
        numberOfLines={1}
      >
        {name}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginBottom: 18,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 16,
    fontWeight: '500',
    paddingVertical: 0,
  },
  results: {
    marginTop: 8,
    gap: 6,
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  resultName: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  selectedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 12,
    marginTop: 10,
  },
  iconChip: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectCopy: {
    flex: 1,
    gap: 2,
  },
  selectTitle: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  selectSubtitle: {
    fontSize: 13,
    fontWeight: '500',
  },
  emptyText: {
    fontSize: 14,
    fontWeight: '500',
    lineHeight: 20,
    paddingVertical: 4,
  },
});

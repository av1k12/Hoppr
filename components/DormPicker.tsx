import { useColorScheme } from '@/components/useColorScheme';
import { theme, ThemeColors } from '@/constants/Colors';
import { CampusNode } from '@/types/database';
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

type DormPickerProps = {
  nodes: CampusNode[];
  selectedId: string | null;
  onSelect: (nodeId: string) => void;
  subtitle?: string;
  emptyMessage?: string;
  placeholder?: string;
};

export default function DormPicker({
  nodes,
  selectedId,
  onSelect,
  subtitle = 'Campus dropoff node',
  emptyMessage = 'No campus locations available right now.',
  placeholder = 'Search dorms',
}: DormPickerProps) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);

  const selected = useMemo(
    () => nodes.find((node) => node.id === selectedId) ?? null,
    [nodes, selectedId]
  );

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return nodes
      .filter((node) => node.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 8);
  }, [nodes, query]);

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
            setTimeout(() => setFocused(false), 180);
          }}
          placeholder={placeholder}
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
              No dorms match “{query.trim()}”.
            </Text>
          ) : (
            matches.map((node) => (
              <ResultRow
                key={node.id}
                name={node.name}
                selected={selectedId === node.id}
                colors={colors}
                onPress={() => {
                  if (node.id !== selectedId) {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  }
                  onSelect(node.id);
                  setQuery(node.name);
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
            <Ionicons name="home-outline" size={18} color={colors.selectedText} />
          </View>
          <View style={styles.selectCopy}>
            <Text style={[styles.selectTitle, { color: colors.selectedText }]} numberOfLines={1}>
              {selected.name}
            </Text>
            <Text style={[styles.selectSubtitle, { color: colors.selectedText }]} numberOfLines={1}>
              {subtitle}
            </Text>
          </View>
          <Ionicons name="checkmark-circle" size={20} color={colors.selectedText} />
        </View>
      ) : null}

      {nodes.length === 0 ? (
        <Text style={[styles.emptyText, { color: colors.muted, marginTop: 8 }]}>
          {emptyMessage}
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
        name="home-outline"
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

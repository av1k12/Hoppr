import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { LatLngPoint } from '@/lib/geo';
import { reportError } from '@/lib/logger';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Text, TextInput } from '@/components/AppText';

const AUTOCOMPLETE_URL = 'https://places.googleapis.com/v1/places:autocomplete';
const PURDUE_LATITUDE = 40.4259;
const PURDUE_LONGITUDE = -86.9201;
const PURDUE_RADIUS_METERS = 5000;

export type SelectedLocation = {
  name: string;
  lat: number;
  lng: number;
  placeId: string;
};

type LocationSearchBarProps = {
  placeholder: string;
  onLocationSelect: (location: SelectedLocation) => void;
  /**
   * Center for the Places autocomplete location bias. When null or omitted
   * the search falls back to the Purdue campus center, so callers that do
   * not know the device location keep working unchanged.
   */
  biasCenter?: LatLngPoint | null;
  /**
   * Name to show in the field when the parent prefills a place (default
   * dorm, reorder). The field only follows changes to this value, so the
   * student can still type freely after a prefill.
   */
  selectedLabel?: string | null;
  /**
   * How the suggestions list is shown. 'overlay' (default) floats the list
   * over whatever sits below the field — right for the map screen. 'inline'
   * renders it in the normal flow under the field, so it scrolls with the
   * form and can never paint over the sticky footer. Use it on the Order
   * form steps: the form ScrollView has overflow visible, so the absolute
   * list used to escape it and land on top of Back/Continue.
   */
  dropdownMode?: 'overlay' | 'inline';
};

type PlaceSuggestion = {
  placeId: string;
  name: string;
  secondary: string;
};

type AutocompleteResponse = {
  suggestions?: Array<{
    placePrediction?: {
      placeId?: string;
      text?: { text?: string };
      structuredFormat?: {
        mainText?: { text?: string };
        secondaryText?: { text?: string };
      };
    };
  }>;
  error?: { message?: string };
};

type PlaceDetailsResponse = {
  id?: string;
  displayName?: { text?: string };
  location?: { latitude?: number; longitude?: number };
  error?: { message?: string };
};

function suggestionFromPrediction(
  prediction: NonNullable<AutocompleteResponse['suggestions']>[number]['placePrediction']
): PlaceSuggestion | null {
  const placeId = prediction?.placeId?.trim();
  const name =
    prediction?.structuredFormat?.mainText?.text?.trim() ||
    prediction?.text?.text?.trim() ||
    '';
  if (!placeId || !name) return null;
  return {
    placeId,
    name,
    secondary: prediction?.structuredFormat?.secondaryText?.text?.trim() || '',
  };
}

export default function LocationSearchBar({
  placeholder,
  onLocationSelect,
  biasCenter,
  selectedLabel,
  dropdownMode = 'overlay',
}: LocationSearchBarProps) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const apiKey = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY ?? '';
  // The bias follows the orderer's device when known; otherwise it stays on
  // the Purdue default. Derived as primitives so the search effect below
  // re-runs only when the actual center changes, not on object identity.
  const biasLatitude = biasCenter?.latitude ?? PURDUE_LATITUDE;
  const biasLongitude = biasCenter?.longitude ?? PURDUE_LONGITUDE;
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [open, setOpen] = useState(false);
  const skipSearch = useRef(false);
  // Suggestions only appear after the walker actually types. A prefilled
  // place (default dorm, reorder) must never pop the list open on its own,
  // including when the location bias arrives later and re-runs the search.
  const typedRef = useRef(false);
  const appliedLabelRef = useRef<string | null>(null);
  const onSelectRef = useRef(onLocationSelect);
  onSelectRef.current = onLocationSelect;

  // A prefilled place (default dorm, reorder) shows its name in the field.
  // Only a new label applies, so typing after a prefill is never clobbered.
  useEffect(() => {
    if (!selectedLabel) return;
    if (appliedLabelRef.current === selectedLabel) return;
    appliedLabelRef.current = selectedLabel;
    skipSearch.current = true;
    typedRef.current = false;
    setQuery(selectedLabel);
    setSuggestions([]);
    setOpen(false);
  }, [selectedLabel]);

  useEffect(() => {
    if (!apiKey) return;
    const trimmed = query.trim();
    if (skipSearch.current) {
      skipSearch.current = false;
      return;
    }
    // Never search (or open the list) for a prefilled value. Only a query
    // the walker typed may fetch and show suggestions.
    if (!typedRef.current) {
      setSuggestions([]);
      setOpen(false);
      return;
    }
    if (trimmed.length < 2) {
      setSuggestions([]);
      setSearched(false);
      setOpen(false);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        setSearching(true);
        try {
          const response = await fetch(AUTOCOMPLETE_URL, {
            method: 'POST',
            signal: controller.signal,
            headers: {
              'Content-Type': 'application/json',
              'X-Goog-Api-Key': apiKey,
            },
            body: JSON.stringify({
              input: trimmed,
              languageCode: 'en',
              includedRegionCodes: ['us'],
              locationBias: {
                circle: {
                  center: { latitude: biasLatitude, longitude: biasLongitude },
                  radius: PURDUE_RADIUS_METERS,
                },
              },
            }),
          });
          const payload = (await response.json()) as AutocompleteResponse;
          if (!response.ok) {
            throw new Error(payload.error?.message || `Places autocomplete failed (${response.status})`);
          }
          const next = (payload.suggestions ?? [])
            .map((suggestion) => suggestionFromPrediction(suggestion.placePrediction))
            .filter((suggestion): suggestion is PlaceSuggestion => suggestion !== null);
          setSuggestions(next);
          setSearched(true);
          setOpen(true);
        } catch (error) {
          if (controller.signal.aborted) return;
          reportError(error, { message: 'Places autocomplete failed' });
          setSuggestions([]);
          setSearched(true);
          setOpen(true);
        } finally {
          if (!controller.signal.aborted) setSearching(false);
        }
      })();
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [apiKey, query, biasLatitude, biasLongitude]);

  async function selectPlace(suggestion: PlaceSuggestion) {
    if (!apiKey) return;
    setSearching(true);
    try {
      const response = await fetch(
        `https://places.googleapis.com/v1/places/${encodeURIComponent(suggestion.placeId)}`,
        {
          headers: {
            'X-Goog-Api-Key': apiKey,
            'X-Goog-FieldMask': 'id,displayName,location',
          },
        }
      );
      const payload = (await response.json()) as PlaceDetailsResponse;
      if (!response.ok) {
        throw new Error(payload.error?.message || `Place details failed (${response.status})`);
      }
      const lat = payload.location?.latitude;
      const lng = payload.location?.longitude;
      const name = payload.displayName?.text?.trim() || suggestion.name;
      const placeId = payload.id?.trim() || suggestion.placeId;
      if (typeof lat !== 'number' || typeof lng !== 'number' || !name || !placeId) {
        throw new Error('Place details did not include a name and coordinates.');
      }

      skipSearch.current = true;
      typedRef.current = false;
      setQuery(name);
      setSuggestions([]);
      setOpen(false);
      Keyboard.dismiss();
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      onSelectRef.current({ name, lat, lng, placeId });
    } catch (error) {
      reportError(error, { message: 'Places details failed' });
    } finally {
      setSearching(false);
    }
  }

  if (!apiKey) {
    return (
      <View style={[styles.missingKey, { backgroundColor: colors.inputBg }]}>
        <Text style={[styles.missingKeyText, { color: colors.muted }]}>
          Search isn’t available right now. Please try again in a bit.
        </Text>
      </View>
    );
  }

  const showEmptyState =
    open && !searching && searched && suggestions.length === 0 && query.trim().length >= 2;
  const listStyle = dropdownMode === 'inline' ? styles.listInline : styles.list;

  return (
    <View style={styles.container}>
      <TextInput
        value={query}
        onChangeText={(text) => {
          typedRef.current = true;
          setQuery(text);
          setOpen(true);
        }}
        placeholder={placeholder}
        placeholderTextColor={colors.hint}
        autoCorrect={false}
        autoCapitalize="words"
        clearButtonMode="while-editing"
        style={[styles.input, { color: colors.text, backgroundColor: colors.inputBg }]}
      />
      {searching ? (
        <ActivityIndicator color="#FF5A1F" style={styles.spinner} size="small" />
      ) : null}
      {showEmptyState ? (
        <View style={listStyle}>
          <View style={styles.row}>
            <Text style={[styles.rowTitle, { color: colors.text }]}>No places found</Text>
            <Text style={[styles.rowMeta, { color: colors.muted }]}>
              Try the full name, or a nearby landmark.
            </Text>
          </View>
        </View>
      ) : open && suggestions.length > 0 ? (
        // The rows scroll inside the bounded list (maxHeight 240) so a long
        // result list stays reachable instead of painting past the box.
        <ScrollView
          style={listStyle}
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {suggestions.map((item, index) => (
            <View key={item.placeId}>
              {index > 0 ? <View style={styles.separator} /> : null}
              <TouchableOpacity
                onPress={() => void selectPlace(item)}
                activeOpacity={0.75}
                style={styles.row}
              >
                <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={1}>
                  {item.name}
                </Text>
                {item.secondary ? (
                  <Text style={[styles.rowMeta, { color: colors.muted }]} numberOfLines={1}>
                    {item.secondary}
                  </Text>
                ) : null}
              </TouchableOpacity>
            </View>
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 0,
    zIndex: 1000,
    elevation: 1000,
    marginBottom: 16,
    overflow: 'visible',
  },
  input: {
    borderRadius: 12,
    paddingHorizontal: 16,
    fontSize: 16,
    height: 48,
    letterSpacing: 0,
  },
  spinner: {
    position: 'absolute',
    right: 14,
    top: 14,
  },
  list: {
    position: 'absolute',
    top: 52,
    left: 0,
    right: 0,
    zIndex: 1000,
    elevation: 1000,
    maxHeight: 240,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
  },
  // Same card, in the normal flow under the field instead of floating over
  // what follows it. Used on the Order form steps.
  listInline: {
    position: 'relative',
    marginTop: 8,
    maxHeight: 240,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
  },
  row: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    backgroundColor: '#FFFFFF',
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  rowMeta: {
    fontSize: 13,
    marginTop: 2,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: '#E5E7EB',
  },
  missingKey: {
    minHeight: 48,
    borderRadius: 12,
    justifyContent: 'center',
    paddingHorizontal: 16,
    marginBottom: 16,
  },
  missingKeyText: {
    fontSize: 14,
    lineHeight: 20,
  },
});

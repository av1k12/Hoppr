import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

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

export default function LocationSearchBar({ placeholder, onLocationSelect }: LocationSearchBarProps) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const apiKey = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY ?? '';
  const [query, setQuery] = useState('');
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const [open, setOpen] = useState(false);
  const skipSearch = useRef(false);
  const onSelectRef = useRef(onLocationSelect);
  onSelectRef.current = onLocationSelect;

  useEffect(() => {
    if (!apiKey) return;
    const trimmed = query.trim();
    if (skipSearch.current) {
      skipSearch.current = false;
      return;
    }
    if (trimmed.length < 2) {
      setSuggestions([]);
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
                  center: { latitude: PURDUE_LATITUDE, longitude: PURDUE_LONGITUDE },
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
          setOpen(true);
        } catch (error) {
          if (controller.signal.aborted) return;
          console.error('Places API Error:', error);
          setSuggestions([]);
          setOpen(false);
        } finally {
          if (!controller.signal.aborted) setSearching(false);
        }
      })();
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [apiKey, query]);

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
      setQuery(name);
      setSuggestions([]);
      setOpen(false);
      Keyboard.dismiss();
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      onSelectRef.current({ name, lat, lng, placeId });
    } catch (error) {
      console.error('Places API Error:', error);
    } finally {
      setSearching(false);
    }
  }

  if (!apiKey) {
    return (
      <View style={[styles.missingKey, { backgroundColor: colors.inputBg }]}>
        <Text style={[styles.missingKeyText, { color: colors.muted }]}>
          Place search needs EXPO_PUBLIC_GOOGLE_MAPS_API_KEY.
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <TextInput
        value={query}
        onChangeText={(text) => {
          setQuery(text);
          setOpen(true);
        }}
        placeholder={placeholder}
        placeholderTextColor={colors.hint}
        autoCorrect={false}
        autoCapitalize="words"
        clearButtonMode="while-editing"
        style={[styles.input, { color: colors.text }]}
      />
      {searching ? (
        <ActivityIndicator color="#FF5A1F" style={styles.spinner} size="small" />
      ) : null}
      {open && suggestions.length > 0 ? (
        <View style={styles.list}>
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
        </View>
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
    backgroundColor: '#F4F4F5',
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

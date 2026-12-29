import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { Stack } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export type LegalSectionData = {
  heading: string;
  body: string;
};

type LegalScreenProps = {
  title: string;
  intro: string;
  updated: string;
  sections: LegalSectionData[];
};

/**
 * Shared shell for the in-app legal screens (Terms of Service, Privacy
 * Policy). Plain-language sections with headings, styled like the Account
 * screen: light gray background, white card, orange accent.
 */
export default function LegalScreen({ title, intro, updated, sections }: LegalScreenProps) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();

  return (
    <>
      <Stack.Screen
        options={{
          title,
          headerShown: true,
          headerShadowVisible: false,
          headerBackTitle: 'Back',
          headerStyle: { backgroundColor: '#F8F9FA' },
          headerTintColor: colors.text,
          headerTitleStyle: { fontWeight: '700' },
        }}
      />
      <ScrollView
        style={styles.screen}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 28 }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.card, { borderColor: colors.border }]}>
          <Text style={[styles.intro, { color: colors.muted }]}>{intro}</Text>
          {sections.map((section) => (
            <View key={section.heading} style={styles.section}>
              <Text style={[styles.heading, { color: colors.text }]}>{section.heading}</Text>
              <Text style={[styles.body, { color: colors.muted }]}>{section.body}</Text>
            </View>
          ))}
        </View>
        <Text style={styles.updated}>Last updated {updated}</Text>
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F8F9FA',
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    padding: 20,
  },
  intro: {
    fontSize: 16,
    lineHeight: 24,
    marginBottom: 20,
  },
  section: {
    marginBottom: 20,
  },
  heading: {
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: -0.2,
    marginBottom: 6,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
  },
  updated: {
    textAlign: 'center',
    fontSize: 13,
    color: '#9CA3AF',
    marginTop: 12,
    marginBottom: 12,
  },
});

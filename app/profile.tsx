import {
  BASE_EARNING_CENTS,
  EarningsEmptyState,
  EarningsHistoryRow,
  EarningsSummary,
  type EarningsDelivery,
} from '@/components/EarningsSummary';
import VerificationModal from '@/components/VerificationModal';
import { useColorScheme } from '@/components/useColorScheme';
import { theme, ThemeColors } from '@/constants/Colors';
import {
  HEALTH_CHECK_ORDER,
  runDiagnostics,
  type DiagnosticReport,
} from '@/lib/healthCheck';
import { resetDevData, seedDemoScenario } from '@/lib/seedTestData';
import { supabase } from '@/lib/supabase';
import { useAppStore, type AppearancePreference } from '@/stores/app';
import { CampusNode, Order, Profile } from '@/types/database';
import { Ionicons } from '@expo/vector-icons';
import { Stack, router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const APPEARANCE_OPTIONS: { key: AppearancePreference; label: string }[] = [
  { key: 'system', label: 'System' },
  { key: 'dark', label: 'Dark' },
  { key: 'light', label: 'Light' },
];

function cardElevation(colors: ThemeColors, isDark: boolean) {
  return Platform.select({
    ios: {
      shadowColor: colors.shadow,
      shadowOpacity: isDark ? 0.35 : 0.07,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
    },
    android: { elevation: 3 },
    default: {},
  });
}

function initialsFor(email: string | null, name?: string | null) {
  const fromName = name
    ?.split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('');
  if (fromName) return fromName.toUpperCase();
  if (email) return email.slice(0, 2).toUpperCase();
  return 'CC';
}

export default function ProfileScreen() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const isDark = colorScheme === 'dark';
  const insets = useSafeAreaInsets();
  const elevation = cardElevation(colors, isDark);

  const email = useAppStore((state) => state.email);
  const appearance = useAppStore((state) => state.appearance);
  const pushNotificationsEnabled = useAppStore((state) => state.pushNotificationsEnabled);
  const setAppearance = useAppStore((state) => state.setAppearance);
  const setPushNotificationsEnabled = useAppStore((state) => state.setPushNotificationsEnabled);
  const signOut = useAppStore((state) => state.signOut);

  const [profile, setProfile] = useState<Profile | null>(null);
  const [nodes, setNodes] = useState<CampusNode[]>([]);
  const [completedDeliveries, setCompletedDeliveries] = useState<EarningsDelivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingDorm, setSavingDorm] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [verificationVisible, setVerificationVisible] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [healthReport, setHealthReport] = useState<DiagnosticReport | null>(null);
  const [healthExpanded, setHealthExpanded] = useState(true);

  const loadCompletedDeliveries = useCallback(async (userId: string) => {
    const { data, error } = await supabase
      .from('orders')
      .select('id, dropoff_node_id, created_at, matched_at, tip_amount')
      .eq('walker_id', userId)
      .eq('status', 'delivered')
      .order('created_at', { ascending: false })
      .limit(20);

    if (error) throw error;

    const rows = (data ?? []) as Array<
      Pick<Order, 'id' | 'dropoff_node_id' | 'created_at' | 'matched_at' | 'tip_amount'>
    >;
    const dropoffIds = [...new Set(rows.map((row) => row.dropoff_node_id))];
    const namesById = new Map<string, string>();

    if (dropoffIds.length > 0) {
      const { data: dropoffs } = await supabase
        .from('campus_nodes')
        .select('id, name')
        .in('id', dropoffIds);

      for (const node of dropoffs ?? []) {
        namesById.set(node.id, node.name);
      }
    }

    setCompletedDeliveries(
      rows.map((row) => ({
        id: row.id,
        dropoffName: namesById.get(row.dropoff_node_id) ?? 'Campus dropoff',
        completedAt: row.matched_at ?? row.created_at,
        tipAmountCents: row.tip_amount ?? 0,
      }))
    );
  }, []);

  const load = useCallback(async () => {
    try {
      const { data: userData } = await supabase.auth.getUser();
      const [profileResult, nodesResult] = await Promise.all([
        userData?.user
          ? supabase.from('profiles').select('*').eq('id', userData.user.id).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        supabase.from('campus_nodes').select('id, name, location'),
      ]);

      if (profileResult.error) throw profileResult.error;
      if (nodesResult.error) throw nodesResult.error;

      setProfile((profileResult.data as Profile | null) ?? null);
      setNodes(nodesResult.data ?? []);

      if (userData?.user) {
        await loadCompletedDeliveries(userData.user.id);
      } else {
        setCompletedDeliveries([]);
      }
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to load your account.');
    } finally {
      setLoading(false);
    }
  }, [loadCompletedDeliveries]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleSelectDorm(nodeId: string) {
    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) {
      Alert.alert('Authentication', 'Sign in is required to save a default dorm.');
      return;
    }

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSavingDorm(true);
    const previous = profile;
    setProfile((current) => (current ? { ...current, default_dorm_id: nodeId } : current));

    try {
      const { data, error } = await supabase
        .from('profiles')
        .update({ default_dorm_id: nodeId })
        .eq('id', userData.user.id)
        .select('*')
        .maybeSingle();

      if (error) throw error;
      if (data) setProfile(data as Profile);
    } catch (err: any) {
      setProfile(previous);
      Alert.alert('Error', err.message || 'Failed to save your default dorm.');
    } finally {
      setSavingDorm(false);
    }
  }

  async function handleSeedDemo() {
    setSeeding(true);
    try {
      await seedDemoScenario();
      await load();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert(
        'Demo seeded',
        'Added Purdue campus spots (if missing), a completed Ford → Wiley order with tip and photo, a live walk toward Earhart, and a walker chat message.'
      );
    } catch (err: any) {
      Alert.alert('Seed failed', err.message || 'Could not seed the demo scenario.');
    } finally {
      setSeeding(false);
    }
  }

  async function handleHealthCheck() {
    setCheckingHealth(true);
    try {
      const report = await runDiagnostics();
      setHealthReport(report);
      setHealthExpanded(true);
      Haptics.notificationAsync(
        report.passed
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Warning
      );
    } catch (err: any) {
      Alert.alert('Health check failed', err.message || 'Could not finish diagnostics.');
    } finally {
      setCheckingHealth(false);
    }
  }

  async function handleResetDevData() {
    Alert.alert(
      'Clear test sessions?',
      'This deletes this account’s orders, chat messages, and active walks.',
      [
        { text: 'Keep data', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: async () => {
            setSeeding(true);
            try {
              await resetDevData();
              await load();
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              Alert.alert('Cleared', 'Test orders and walk sessions for this account were removed.');
            } catch (err: any) {
              Alert.alert('Reset failed', err.message || 'Could not clear test sessions.');
            } finally {
              setSeeding(false);
            }
          },
        },
      ]
    );
  }

  function handleSignOut() {
    Alert.alert('Sign out?', 'You’ll need to sign in again to place or accept campus orders.', [
      { text: 'Stay signed in', style: 'cancel' },
      {
        text: 'Sign out',
        style: 'destructive',
        onPress: confirmSignOut,
      },
    ]);
  }

  async function confirmSignOut() {
    setSigningOut(true);
    try {
      await signOut();
      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace('/(tabs)');
      }
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to sign out.');
      setSigningOut(false);
    }
  }

  const displayEmail = profile?.email || email || 'Campus account';
  const verified = profile?.is_verified === true;
  const failedHealthCount = healthReport
    ? Object.values(healthReport.checks).filter((check) => !check.ok).length
    : 0;
  const deliveryCount = completedDeliveries.length;
  const deliveryFeesCents = deliveryCount * BASE_EARNING_CENTS;
  const tipsEarnedCents = completedDeliveries.reduce(
    (sum, delivery) => sum + delivery.tipAmountCents,
    0
  );
  const totalEarnedCents = deliveryFeesCents + tipsEarnedCents;

  return (
    <>
      <Stack.Screen
        options={{
          title: 'Account',
          headerShown: true,
          headerShadowVisible: false,
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.text,
          headerTitleStyle: { fontWeight: '700' },
        }}
      />
      {loading ? (
        <View style={[styles.centered, { backgroundColor: colors.background }]}>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text style={[styles.loadingLabel, { color: colors.muted }]}>Loading account…</Text>
        </View>
      ) : (
        <ScrollView
          style={[styles.screen, { backgroundColor: colors.background }]}
          contentContainerStyle={[
            styles.content,
            { paddingBottom: insets.bottom + 28 },
          ]}
          showsVerticalScrollIndicator={false}
        >
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
            <View style={styles.identityRow}>
              <View style={[styles.avatar, { backgroundColor: colors.accentSoft }]}>
                <Text style={[styles.avatarText, { color: colors.accentText }]}>
                  {initialsFor(displayEmail, profile?.full_name)}
                </Text>
              </View>
              <View style={styles.identityCopy}>
                <Text style={[styles.email, { color: colors.text }]} numberOfLines={1}>
                  {displayEmail}
                </Text>
                <View
                  style={[
                    styles.badge,
                    { backgroundColor: verified ? colors.successSoft : colors.warningSoft },
                  ]}
                >
                  <Ionicons
                    name={verified ? 'shield-checkmark' : 'shield-outline'}
                    size={13}
                    color={verified ? colors.success : colors.warning}
                  />
                  <Text style={[styles.badgeText, { color: verified ? colors.success : colors.warning }]}>
                    {verified ? 'Purdue Student Verified' : 'Verification pending'}
                  </Text>
                </View>
                {!verified ? (
                  <TouchableOpacity
                    onPress={() => setVerificationVisible(true)}
                    activeOpacity={0.8}
                    style={styles.verifyLink}
                  >
                    <Text style={[styles.verifyLinkText, { color: colors.accent }]}>
                      Verify campus ID
                    </Text>
                  </TouchableOpacity>
                ) : profile?.campus_email ? (
                  <Text style={[styles.campusEmail, { color: colors.muted }]} numberOfLines={1}>
                    {profile.campus_email}
                  </Text>
                ) : null}
              </View>
            </View>
          </View>

          <View style={styles.earningsSection}>
            <EarningsSummary
              colors={colors}
              elevation={elevation}
              totalEarnedCents={totalEarnedCents}
              deliveryFeesCents={deliveryFeesCents}
              tipsEarnedCents={tipsEarnedCents}
              deliveryCount={deliveryCount}
            />
            {completedDeliveries.length === 0 ? (
              <EarningsEmptyState colors={colors} />
            ) : (
              completedDeliveries.map((delivery) => (
                <EarningsHistoryRow
                  key={delivery.id}
                  delivery={delivery}
                  colors={colors}
                  elevation={elevation}
                />
              ))
            )}
          </View>

          <Text style={[styles.sectionLabel, { color: colors.text }]}>Default dorm</Text>
          <Text style={[styles.sectionHint, { color: colors.muted }]}>
            Saved as your primary dropoff so new orders start here.
          </Text>
          <View style={styles.list}>
            {nodes.length === 0 ? (
              <View style={[styles.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Text style={[styles.emptyText, { color: colors.muted }]}>
                  No campus locations available right now.
                </Text>
              </View>
            ) : (
              nodes.map((node) => {
                const selected = profile?.default_dorm_id === node.id;
                return (
                  <TouchableOpacity
                    key={node.id}
                    onPress={() => handleSelectDorm(node.id)}
                    disabled={savingDorm}
                    activeOpacity={0.85}
                    style={[
                      styles.selectRow,
                      {
                        backgroundColor: selected ? colors.accentSoft : colors.card,
                        borderColor: selected ? colors.accent : colors.border,
                      },
                      elevation,
                    ]}
                  >
                    <View style={[styles.iconChip, { backgroundColor: selected ? colors.card : colors.inputBg }]}>
                      <Ionicons name="home-outline" size={18} color={selected ? colors.accent : colors.muted} />
                    </View>
                    <Text style={[styles.selectTitle, { color: colors.text }]}>{node.name}</Text>
                    <Ionicons
                      name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                      size={20}
                      color={selected ? colors.accent : colors.hint}
                    />
                  </TouchableOpacity>
                );
              })
            )}
          </View>

          <Text style={[styles.sectionLabel, { color: colors.text }]}>App preferences</Text>
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
            <Text style={[styles.prefLabel, { color: colors.muted }]}>Appearance</Text>
            <View style={styles.segment}>
              {APPEARANCE_OPTIONS.map((option) => {
                const selected = appearance === option.key;
                return (
                  <TouchableOpacity
                    key={option.key}
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      setAppearance(option.key);
                    }}
                    activeOpacity={0.85}
                    style={[
                      styles.segmentItem,
                      {
                        backgroundColor: selected ? colors.selectedBg : colors.inputBg,
                        borderColor: selected ? colors.selectedBg : colors.border,
                      },
                    ]}
                  >
                    <Text style={[styles.segmentText, { color: selected ? colors.selectedText : colors.text }]}>
                      {option.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={[styles.prefRow, { borderTopColor: colors.border }]}>
              <View style={styles.prefCopy}>
                <Text style={[styles.prefTitle, { color: colors.text }]}>Push notifications</Text>
                <Text style={[styles.sectionHint, { color: colors.muted, marginBottom: 0 }]}>
                  Match alerts and delivery updates.
                </Text>
              </View>
              <Switch
                value={pushNotificationsEnabled}
                onValueChange={(value) => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  setPushNotificationsEnabled(value);
                }}
                trackColor={{ false: colors.track, true: colors.accent }}
                thumbColor={colors.card}
              />
            </View>
          </View>

          {__DEV__ ? (
            <>
              <Text style={[styles.sectionLabel, { color: colors.text }]}>Developer Sandbox</Text>
              <Text style={[styles.sectionHint, { color: colors.muted }]}>
                Local-only helpers for seeding Purdue demo data, auditing runtime services, and clearing this account’s test sessions.
              </Text>
              <TouchableOpacity
                onPress={handleSeedDemo}
                disabled={seeding || checkingHealth}
                activeOpacity={0.85}
                style={[
                  styles.devButton,
                  { backgroundColor: colors.accentSoft, borderColor: colors.accent },
                  (seeding || checkingHealth) && styles.disabled,
                ]}
              >
                {seeding ? (
                  <ActivityIndicator color={colors.accent} />
                ) : (
                  <>
                    <Ionicons name="flask-outline" size={18} color={colors.accent} />
                    <Text style={[styles.devButtonText, { color: colors.accent }]}>
                      Seed Demo Scenario
                    </Text>
                  </>
                )}
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleHealthCheck}
                disabled={checkingHealth || seeding}
                activeOpacity={0.85}
                style={[
                  styles.devButton,
                  styles.devButtonSpaced,
                  { backgroundColor: colors.infoSoft, borderColor: colors.info },
                  (checkingHealth || seeding) && styles.disabled,
                ]}
              >
                {checkingHealth ? (
                  <ActivityIndicator color={colors.info} />
                ) : (
                  <>
                    <Ionicons name="pulse-outline" size={18} color={colors.info} />
                    <Text style={[styles.devButtonText, { color: colors.info }]}>
                      Run Pre-Flight Health Check
                    </Text>
                  </>
                )}
              </TouchableOpacity>
              {healthReport ? (
                <View
                  style={[
                    styles.healthCard,
                    { backgroundColor: colors.card, borderColor: colors.border },
                    elevation,
                  ]}
                >
                  <TouchableOpacity
                    onPress={() => setHealthExpanded((open) => !open)}
                    activeOpacity={0.8}
                    style={styles.healthHeader}
                  >
                    <View
                      style={[
                        styles.healthBanner,
                        {
                          backgroundColor: healthReport.passed
                            ? colors.successSoft
                            : colors.errorSoft,
                        },
                      ]}
                    >
                      <Ionicons
                        name={healthReport.passed ? 'checkmark-circle' : 'alert-circle'}
                        size={16}
                        color={healthReport.passed ? colors.success : colors.error}
                      />
                      <Text
                        style={[
                          styles.healthBannerText,
                          { color: healthReport.passed ? colors.success : colors.error },
                        ]}
                      >
                        {healthReport.passed
                          ? 'All services passed'
                          : `${failedHealthCount} check${failedHealthCount === 1 ? '' : 's'} failed`}
                      </Text>
                    </View>
                    <Ionicons
                      name={healthExpanded ? 'chevron-up' : 'chevron-down'}
                      size={18}
                      color={colors.muted}
                    />
                  </TouchableOpacity>
                  {healthExpanded
                    ? HEALTH_CHECK_ORDER.map(({ key, label }) => {
                        const check = healthReport.checks[key];
                        if (!check) return null;
                        return (
                          <View key={key} style={[styles.healthRow, { borderTopColor: colors.border }]}>
                            <View
                              style={[
                                styles.healthDot,
                                { backgroundColor: check.ok ? colors.success : colors.error },
                              ]}
                            />
                            <View style={styles.healthCopy}>
                              <Text style={[styles.healthLabel, { color: colors.text }]}>{label}</Text>
                              <Text style={[styles.healthMessage, { color: colors.muted }]}>
                                {check.message}
                              </Text>
                            </View>
                            <Ionicons
                              name={check.ok ? 'checkmark-circle' : 'close-circle'}
                              size={18}
                              color={check.ok ? colors.success : colors.error}
                            />
                          </View>
                        );
                      })
                    : null}
                </View>
              ) : null}
              <TouchableOpacity
                onPress={handleResetDevData}
                disabled={seeding || checkingHealth}
                activeOpacity={0.85}
                style={[
                  styles.devButton,
                  styles.devButtonSpaced,
                  styles.sandboxTail,
                  { backgroundColor: colors.inputBg, borderColor: colors.border },
                  (seeding || checkingHealth) && styles.disabled,
                ]}
              >
                <Ionicons name="trash-outline" size={18} color={colors.text} />
                <Text style={[styles.devButtonText, { color: colors.text }]}>Clear Test Sessions</Text>
              </TouchableOpacity>
            </>
          ) : null}

          <Text style={[styles.sectionLabel, { color: colors.text }]}>Account</Text>
          <TouchableOpacity
            onPress={handleSignOut}
            disabled={signingOut}
            activeOpacity={0.85}
            style={[
              styles.signOutButton,
              { backgroundColor: colors.errorSoft, borderColor: colors.error },
              signingOut && styles.disabled,
            ]}
          >
            {signingOut ? (
              <ActivityIndicator color={colors.error} />
            ) : (
              <>
                <Ionicons name="log-out-outline" size={18} color={colors.error} />
                <Text style={[styles.signOutText, { color: colors.error }]}>Sign out</Text>
              </>
            )}
          </TouchableOpacity>
        </ScrollView>
      )}
      <VerificationModal
        visible={verificationVisible}
        initialEmail={profile?.campus_email || profile?.email || email}
        onClose={() => setVerificationVisible(false)}
        onVerified={(next) => {
          setProfile(next);
          setVerificationVisible(false);
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingLabel: {
    fontSize: 14,
  },
  card: {
    padding: 18,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 20,
  },
  identityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  identityCopy: {
    flex: 1,
    gap: 8,
  },
  email: {
    fontSize: 17,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  badge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  verifyLink: {
    alignSelf: 'flex-start',
  },
  verifyLinkText: {
    fontSize: 13,
    fontWeight: '700',
  },
  campusEmail: {
    fontSize: 13,
  },
  earningsSection: {
    marginBottom: 24,
  },
  sectionLabel: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
    marginBottom: 6,
  },
  sectionHint: {
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 12,
  },
  list: {
    gap: 10,
    marginBottom: 24,
  },
  selectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  iconChip: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  emptyCard: {
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
  },
  emptyText: {
    fontSize: 14,
  },
  prefLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginBottom: 10,
  },
  segment: {
    flexDirection: 'row',
    gap: 8,
  },
  segmentItem: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '700',
  },
  prefRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 16,
    paddingTop: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  prefCopy: {
    flex: 1,
  },
  prefTitle: {
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 4,
  },
  devButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 50,
    borderRadius: 16,
    borderWidth: 1,
  },
  devButtonSpaced: {
    marginTop: 10,
  },
  healthCard: {
    marginTop: 10,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  healthHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  healthBanner: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 12,
  },
  healthBannerText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
  },
  healthRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  healthDot: {
    width: 10,
    height: 10,
    borderRadius: 999,
    marginTop: 5,
  },
  healthCopy: {
    flex: 1,
    gap: 3,
  },
  healthLabel: {
    fontSize: 15,
    fontWeight: '700',
  },
  healthMessage: {
    fontSize: 13,
    lineHeight: 18,
  },
  sandboxTail: {
    marginBottom: 24,
  },
  devButtonText: {
    fontSize: 15,
    fontWeight: '700',
  },
  signOutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 52,
    borderRadius: 16,
    borderWidth: 1,
  },
  signOutText: {
    fontSize: 16,
    fontWeight: '700',
  },
  disabled: {
    opacity: 0.5,
  },
});

import DormPicker from '@/components/DormPicker';
import {
  BASE_EARNING_CENTS,
  EarningsEmptyState,
  EarningsSummary,
  type EarningsDelivery,
} from '@/components/EarningsSummary';
import OrderHistoryModal from '@/components/OrderHistoryModal';
import { SettingsGroup, SettingsRow, SettingsToggleRow } from '@/components/SettingsRow';
import VerificationModal from '@/components/VerificationModal';
import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import {
  HEALTH_CHECK_ORDER,
  runDiagnostics,
  type DiagnosticReport,
} from '@/lib/healthCheck';
import { reportError } from '@/lib/logger';
import { edgeFunctionErrorMessage } from '@/lib/edgeFunctions';
import { resetDevData, seedDemoScenario } from '@/lib/seedTestData';
import { supabase } from '@/lib/supabase';
import { useAppStore } from '@/stores/app';
import { CampusNode, Order, Profile } from '@/types/database';
import { Ionicons } from '@expo/vector-icons';
import { Stack, router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { Text, TextInput } from '@/components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const SUPPORT_PHONE_DISPLAY = '513-331-4504';
const SUPPORT_SMS = 'sms:5133314504';

/** Display names cap at 80 chars, matching the order pickup name field. */
const DISPLAY_NAME_MAX_LENGTH = 80;

/**
 * Where Stripe sends the walker after onboarding. This is the same https
 * URL set as STRIPE_CONNECT_RETURN_URL / STRIPE_CONNECT_REFRESH_URL on the
 * server. The in-app sheet closes the moment Stripe redirects here, so the
 * walker never sees the page — it is a landing pad, not a website.
 */
const CONNECT_RETURN_URL = 'https://vtemiouwlmgrmnbbgmcf.supabase.co/';

function initialsFor(email: string | null, name?: string | null) {
  const fromName = name
    ?.split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('');
  if (fromName) return fromName.toUpperCase();
  if (email) return email.slice(0, 2).toUpperCase();
  return 'H';
}

function displayNameFor(profile: Profile | null, email: string) {
  const name = profile?.full_name?.trim();
  if (name) return name;
  const local = email.split('@')[0];
  if (!local) return 'Hopper user';
  return local.charAt(0).toUpperCase() + local.slice(1);
}

function formatCents(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

/** Five stars for a walker's average rating; filled up to the rounded average. */
function RatingStars({ value, color }: { value: number; color: string }) {
  const filled = Math.round(value);
  return (
    <View style={styles.ratingStars}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Ionicons
          key={star}
          name={star <= filled ? 'star' : 'star-outline'}
          size={16}
          color={color}
        />
      ))}
    </View>
  );
}

export default function ProfileScreen() {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();

  const email = useAppStore((state) => state.email);
  const pushNotificationsEnabled = useAppStore((state) => state.pushNotificationsEnabled);
  const setPushNotificationsEnabled = useAppStore((state) => state.setPushNotificationsEnabled);
  const setPendingReorder = useAppStore((state) => state.setPendingReorder);
  const signOut = useAppStore((state) => state.signOut);

  const [profile, setProfile] = useState<Profile | null>(null);
  const [nodes, setNodes] = useState<CampusNode[]>([]);
  const [completedDeliveries, setCompletedDeliveries] = useState<EarningsDelivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingDorm, setSavingDorm] = useState(false);
  const [savingName, setSavingName] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [verificationVisible, setVerificationVisible] = useState(false);
  const [historyVisible, setHistoryVisible] = useState(false);
  const [nameEditVisible, setNameEditVisible] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [personalOpen, setPersonalOpen] = useState(false);
  const [dormOpen, setDormOpen] = useState(false);
  const [earningsOpen, setEarningsOpen] = useState(false);
  const [devOpen, setDevOpen] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [healthReport, setHealthReport] = useState<DiagnosticReport | null>(null);
  const [healthExpanded, setHealthExpanded] = useState(true);
  const [connectingPayouts, setConnectingPayouts] = useState(false);
  /**
   * Payout confirmation shown only after the server confirms the real
   * Connect status — never just because the onboarding sheet closed.
   * 'connected' is the moment-of-completion banner; the persistent
   * at-a-glance state lives on the Payouts & Earnings row (checkmark).
   */
  const [payoutsBanner, setPayoutsBanner] = useState<'connected' | 'incomplete' | null>(null);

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

    setCompletedDeliveries(
      rows.map((row) => ({
        id: row.id,
        dropoffName: 'Campus dropoff',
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

      const nextProfile = (profileResult.data as Profile | null) ?? null;
      setProfile(nextProfile);
      setNodes(nodesResult.data ?? []);

      if (typeof nextProfile?.notifications_enabled === 'boolean') {
        await setPushNotificationsEnabled(nextProfile.notifications_enabled);
      }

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
  }, [loadCompletedDeliveries, setPushNotificationsEnabled]);

  useEffect(() => {
    load();
  }, [load]);

  /**
   * Calls create-connect-account and syncs the profile state. Returns the
   * onboarding URL (null when onboarding is already complete).
   */
  async function fetchConnectAccount(): Promise<{
    accountId: string;
    onboardingUrl: string | null;
    onboardingComplete: boolean;
  }> {
    const { data, error } = await supabase.functions.invoke('create-connect-account', {
      body: {},
    });
    if (error) throw new Error(error.message || 'Could not open payout setup.');
    const result = (data ?? {}) as {
      account_id?: string;
      onboarding_url?: string | null;
      onboarding_complete?: boolean;
    };
    const onboardingComplete = Boolean(result.onboarding_complete);
    const accountId = String(result.account_id ?? '');
    if (accountId) {
      setProfile((current) =>
        current
          ? {
              ...current,
              stripe_account_id: accountId,
              stripe_onboarding_complete: onboardingComplete,
            }
          : current
      );
    }
    return {
      accountId,
      onboardingUrl: result.onboarding_url ? String(result.onboarding_url) : null,
      onboardingComplete,
    };
  }

  /**
   * Stripe Connect onboarding for walker payouts. Opens Stripe's hosted
   * onboarding as a sheet INSIDE Hoppr (expo-web-browser), never Safari:
   * when Stripe redirects to the return URL the sheet closes itself and
   * the walker is back in the app. Tapping again when an account exists
   * refreshes the onboarding status.
   */
  async function handleSetupPayouts() {
    if (connectingPayouts) return;
    setConnectingPayouts(true);
    try {
      const first = await fetchConnectAccount();
      if (first.onboardingComplete) {
        // Already connected (e.g. tapped "Check payout status"): confirm it
        // in place instead of opening onboarding again.
        setPayoutsBanner('connected');
        return;
      }
      const onboardingUrl = first.onboardingUrl;
      if (!onboardingUrl) throw new Error('Could not open payout setup. Try again.');

      const authResult = await WebBrowser.openAuthSessionAsync(
        onboardingUrl,
        CONNECT_RETURN_URL
      );
      if (authResult.type !== 'success') {
        // Swiped down or cancelled before finishing: the sheet closing
        // alone proves nothing, so check nothing yet — show the retry card
        // and let the walker decide.
        setPayoutsBanner('incomplete');
        return;
      }

      // The sheet closed after Stripe redirected: ask the server whether
      // onboarding is now complete and show the fresh state. Only a
      // confirmed complete status earns the "You're all set" banner.
      const refreshed = await fetchConnectAccount();
      setPayoutsBanner(refreshed.onboardingComplete ? 'connected' : 'incomplete');
    } catch (err: any) {
      reportError(err, { message: 'handleSetupPayouts failed' });
      Alert.alert(
        'Payout setup isn’t available right now',
        'Please try again in a bit. If it keeps failing, contact support.'
      );
    } finally {
      setConnectingPayouts(false);
    }
  }

  async function persistFullName(nextRaw: string) {
    // The iOS Alert.prompt has no maxLength, so a pasted 1,000-char name
    // would otherwise save verbatim into profiles.full_name. Cap it here.
    const next = nextRaw.trim().slice(0, DISPLAY_NAME_MAX_LENGTH);
    if (!next) {
      Alert.alert('Name required', 'Enter a display name to continue.');
      return;
    }

    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) {
      Alert.alert('Authentication', 'Sign in is required to update your name.');
      return;
    }

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSavingName(true);
    const previous = profile;
    setProfile((current) => (current ? { ...current, full_name: next } : current));

    try {
      const { data, error } = await supabase
        .from('profiles')
        .update({ full_name: next })
        .eq('id', userData.user.id)
        .select('*')
        .maybeSingle();

      if (error) throw error;
      if (data) setProfile(data as Profile);
      setNameEditVisible(false);
    } catch (err: any) {
      setProfile(previous);
      Alert.alert('Error', err.message || 'Failed to save your name.');
    } finally {
      setSavingName(false);
    }
  }

  function handleEditName() {
    const current = profile?.full_name?.trim() || name;
    if (Platform.OS === 'ios') {
      Alert.prompt(
        'Edit name',
        'This is how other students see you on Hopper.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Save',
            onPress: (value?: string) => {
              if (value != null) void persistFullName(value);
            },
          },
        ],
        'plain-text',
        current
      );
      return;
    }

    setNameDraft(current);
    setNameEditVisible(true);
  }

  async function handleSelectDorm(nodeId: string | null) {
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
      if (nodeId) setDormOpen(false);
    } catch (err: any) {
      setProfile(previous);
      Alert.alert('Error', err.message || 'Failed to save your default dorm.');
    } finally {
      setSavingDorm(false);
    }
  }

  async function handleNotificationsChange(enabled: boolean) {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const previous = pushNotificationsEnabled;
    await setPushNotificationsEnabled(enabled);
    setProfile((current) =>
      current ? { ...current, notifications_enabled: enabled } : current
    );

    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) return;

    try {
      const { error } = await supabase
        .from('profiles')
        .update({ notifications_enabled: enabled })
        .eq('id', userData.user.id);

      if (error) throw error;
    } catch (err: any) {
      await setPushNotificationsEnabled(previous);
      setProfile((current) =>
        current ? { ...current, notifications_enabled: previous } : current
      );
      Alert.alert('Error', err.message || 'Failed to save notification preference.');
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
        'Added campus spots (if missing), a completed Ford → Wiley order with tip and photo, a live walk toward Earhart, and a walker chat message.'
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
      await supabase.auth.signOut();
      await signOut().catch(() => undefined);
      router.replace('/login');
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to sign out.');
      setSigningOut(false);
    }
  }

  function handleDeleteAccount() {
    Alert.alert(
      'Delete your account?',
      'This permanently deletes your profile, name and email, campus verification, and the chat messages you sent. Unpaid orders are cancelled. Paid orders are NOT refunded — cancel any active paid order first if you want a refund. Order records are kept for the other person without your name.',
      [
        { text: 'Keep my account', style: 'cancel' },
        {
          text: 'Delete account',
          style: 'destructive',
          onPress: () => void confirmDeleteAccount(),
        },
      ],
    );
  }

  async function confirmDeleteAccount() {
    if (deletingAccount) return;
    setDeletingAccount(true);
    try {
      const { error } = await supabase.functions.invoke('delete-account', { body: {} });
      if (error) {
        const message = await edgeFunctionErrorMessage(error);
        throw new Error(message || 'Could not delete your account.');
      }
      // The account is gone server-side; clear the local session no
      // matter what the server says about the (now deleted) session,
      // then land on the login screen.
      await supabase.auth.signOut().catch(() => undefined);
      await signOut().catch(() => undefined);
      router.replace('/login');
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to delete your account.');
      setDeletingAccount(false);
    }
  }

  function handleSafetyPress() {
    Linking.openURL('tel:911').catch(() => {
      Alert.alert('Unable to call', 'Could not open the phone dialer.');
    });
  }

  function handleSupportPress() {
    Alert.alert(
      'Help & Support',
      `For any questions or concerns, please reach out to ${SUPPORT_PHONE_DISPLAY}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Message',
          onPress: () => {
            Linking.openURL(SUPPORT_SMS).catch(() => {
              Alert.alert('Unable to message', 'Could not open Messages.');
            });
          },
        },
        { text: 'Close' },
      ]
    );
  }

  const displayEmail = profile?.email || email || 'Campus account';
  const name = displayNameFor(profile, displayEmail);
  const verified = profile?.is_verified === true;
  const defaultDorm =
    nodes.find((node) => node.id === profile?.default_dorm_id)?.name ?? 'Not set';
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
          headerBackTitle: 'Back',
          headerStyle: { backgroundColor: colors.card },
          headerTintColor: colors.text,
          headerTitleStyle: { fontWeight: '700' },
        }}
      />
      {loading ? (
        <View style={[styles.centered, { backgroundColor: colors.card }]}>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text style={[styles.loadingLabel, { color: colors.muted }]}>Loading account…</Text>
        </View>
      ) : (
        <ScrollView
          style={styles.screen}
          contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 28 }]}
          showsVerticalScrollIndicator={false}
        >
          <View
            style={[
              styles.headerCard,
              { borderColor: colors.border, shadowColor: colors.shadow },
            ]}
          >
            <View style={[styles.avatar, { backgroundColor: colors.accent }]}>
              <Text style={styles.avatarText}>{initialsFor(displayEmail, profile?.full_name)}</Text>
            </View>
            <View style={styles.headerCopy}>
              <Text style={[styles.displayName, { color: colors.text }]} numberOfLines={1}>
                {name}
              </Text>
              <Text style={[styles.subtitle, { color: colors.hint }]} numberOfLines={1}>
                {displayEmail}
              </Text>
              <View
                style={[
                  styles.badge,
                  { backgroundColor: verified ? colors.successSoft : colors.accentSoft },
                ]}
              >
                <Ionicons
                  name={verified ? 'checkmark-circle' : 'shield-outline'}
                  size={13}
                  color={verified ? colors.success : colors.accentText}
                />
                <Text
                  style={[
                    styles.badgeText,
                    { color: verified ? colors.success : colors.accentText },
                  ]}
                >
                  {verified ? 'Verified student' : 'Verify your campus email'}
                </Text>
              </View>
            </View>
          </View>

          {payoutsBanner === 'connected' ? (
            <View
              style={[
                styles.payoutsBanner,
                { backgroundColor: colors.successSoft, borderColor: colors.border },
              ]}
            >
              <Ionicons name="checkmark-circle" size={24} color={colors.success} />
              <View style={styles.payoutsBannerCopy}>
                <Text style={[styles.payoutsBannerTitle, { color: colors.text }]}>
                  You’re all set
                </Text>
                <Text style={[styles.payoutsBannerText, { color: colors.muted }]}>
                  Payouts are ready. You can start accepting orders — your earnings
                  will go to your bank after each delivery.
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => setPayoutsBanner(null)}
                hitSlop={10}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel="Dismiss"
              >
                <Ionicons name="close" size={18} color={colors.muted} />
              </TouchableOpacity>
            </View>
          ) : payoutsBanner === 'incomplete' ? (
            <View
              style={[
                styles.payoutsBanner,
                { backgroundColor: colors.warningSoft, borderColor: colors.border },
              ]}
            >
              <Ionicons name="alert-circle" size={24} color={colors.warning} />
              <View style={styles.payoutsBannerCopy}>
                <Text style={[styles.payoutsBannerTitle, { color: colors.text }]}>
                  Setup isn’t finished yet
                </Text>
                <Text style={[styles.payoutsBannerText, { color: colors.muted }]}>
                  Finish payout setup to receive your earnings.
                </Text>
                <TouchableOpacity
                  onPress={handleSetupPayouts}
                  disabled={connectingPayouts}
                  activeOpacity={0.7}
                  style={styles.payoutsBannerAction}
                >
                  <Text style={[styles.payoutsBannerActionText, { color: colors.accent }]}>
                    {connectingPayouts ? 'Opening…' : 'Continue setup'}
                  </Text>
                </TouchableOpacity>
              </View>
              <TouchableOpacity
                onPress={() => setPayoutsBanner(null)}
                hitSlop={10}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel="Dismiss"
              >
                <Ionicons name="close" size={18} color={colors.muted} />
              </TouchableOpacity>
            </View>
          ) : null}

          <Text style={[styles.sectionLabel, { color: colors.muted }]}>Account</Text>
          <SettingsGroup colors={colors}>
            <SettingsRow
              colors={colors}
              title="Personal Info"
              icon="person-outline"
              expanded={personalOpen}
              onPress={() => setPersonalOpen((open) => !open)}
              showDivider
            />
            {personalOpen ? (
              <View style={[styles.expandBlock, { borderTopColor: colors.border }]}>
                <Text style={[styles.expandLabel, { color: colors.muted }]}>Name</Text>
                <TouchableOpacity
                  onPress={handleEditName}
                  disabled={savingName}
                  activeOpacity={0.7}
                  style={styles.nameRow}
                >
                  <Text style={[styles.expandValue, { color: colors.text, marginBottom: 0, flex: 1 }]}>
                    {profile?.full_name?.trim() || name}
                  </Text>
                  <Text style={[styles.editHint, { color: colors.accent }]}>Edit</Text>
                </TouchableOpacity>
                <Text style={[styles.expandLabel, { color: colors.muted }]}>Campus email</Text>
                <Text style={[styles.expandValue, { color: colors.text }]}>
                  {profile?.campus_email?.trim() || 'Not verified yet'}
                </Text>
                {!verified ? (
                  <TouchableOpacity
                    onPress={() => setVerificationVisible(true)}
                    activeOpacity={0.7}
                    style={styles.inlineLink}
                  >
                    <Text style={[styles.inlineLinkText, { color: colors.accent }]}>
                      Verify campus ID
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            ) : null}
            <SettingsRow
              colors={colors}
              title="Default dropoff"
              icon="home-outline"
              value={defaultDorm}
              expanded={dormOpen}
              onPress={() => setDormOpen((open) => !open)}
              showDivider={false}
            />
            {dormOpen ? (
              <View style={[styles.expandBlock, { borderTopColor: colors.border }]}>
                <DormPicker
                  nodes={nodes}
                  selectedId={profile?.default_dorm_id ?? null}
                  onSelect={(nodeId) => {
                    if (!savingDorm) void handleSelectDorm(nodeId);
                  }}
                />
              </View>
            ) : null}
          </SettingsGroup>

          <Text style={[styles.sectionLabel, { color: colors.muted }]}>Earnings</Text>
          {/* Bento grid: earnings tiles + rating + verification in one
              modular grid instead of scattered rows. */}
          <View style={styles.bento}>
            <View style={styles.bentoRow}>
              <View
                style={[
                  styles.bentoTile,
                  styles.bentoTileWide,
                  {
                    backgroundColor: colors.tileDark,
                    borderColor: colors.tileDark,
                    shadowColor: colors.shadow,
                  },
                ]}
              >
                <Text style={[styles.bentoLabel, { color: 'rgba(255,255,255,0.7)' }]}>
                  Total earned
                </Text>
                <Text style={[styles.bentoValue, { color: '#FFFFFF' }]}>
                  {formatCents(totalEarnedCents)}
                </Text>
                <Text style={[styles.bentoSub, { color: 'rgba(255,255,255,0.7)' }]}>
                  Fees + tips
                </Text>
              </View>
              <View
                style={[
                  styles.bentoTile,
                  {
                    backgroundColor: colors.accent,
                    borderColor: colors.accent,
                    shadowColor: colors.shadowAccent,
                  },
                ]}
              >
                <Text style={[styles.bentoLabel, { color: 'rgba(255,255,255,0.85)' }]}>
                  Deliveries
                </Text>
                <Text style={[styles.bentoValue, { color: '#FFFFFF' }]}>{deliveryCount}</Text>
                <Text style={[styles.bentoSub, { color: 'rgba(255,255,255,0.85)' }]}>
                  Completed
                </Text>
              </View>
            </View>
            <View style={styles.bentoRow}>
              <View
                style={[
                  styles.bentoTile,
                  {
                    backgroundColor: colors.background,
                    borderColor: colors.border,
                    shadowColor: colors.shadow,
                  },
                ]}
              >
                <Text style={[styles.bentoLabel, { color: colors.muted }]}>Rating</Text>
                <Text style={[styles.bentoValue, { color: colors.text }]}>
                  {(profile?.rating_count ?? 0) > 0 &&
                  typeof profile?.rating_avg === 'number'
                    ? profile.rating_avg.toFixed(1)
                    : '–'}
                </Text>
                {(profile?.rating_count ?? 0) > 0 &&
                typeof profile?.rating_avg === 'number' ? (
                  <View style={styles.bentoStarsRow}>
                    <RatingStars value={profile.rating_avg} color={colors.warning} />
                    <Text style={[styles.bentoSub, { color: colors.muted }]}>
                      {profile.rating_count} rating{profile.rating_count === 1 ? '' : 's'}
                    </Text>
                  </View>
                ) : (
                  <Text style={[styles.bentoSub, { color: colors.muted }]}>No ratings yet</Text>
                )}
              </View>
              <TouchableOpacity
                onPress={() => {
                  if (!verified) setVerificationVisible(true);
                }}
                disabled={verified}
                activeOpacity={0.7}
                style={[
                  styles.bentoTile,
                  {
                    backgroundColor: colors.background,
                    borderColor: colors.border,
                    shadowColor: colors.shadow,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel={verified ? 'Campus email verified' : 'Verify your campus email'}
              >
                <Text style={[styles.bentoLabel, { color: colors.muted }]}>Verification</Text>
                <View style={styles.bentoCheckRow}>
                  <Ionicons
                    name={verified ? 'checkmark-circle' : 'shield-outline'}
                    size={22}
                    color={verified ? colors.success : colors.accent}
                  />
                  <Text style={[styles.bentoValueSmall, { color: colors.text }]}>
                    {verified ? 'Verified' : 'Pending'}
                  </Text>
                </View>
                <Text style={[styles.bentoSub, { color: colors.muted }]}>
                  {verified ? 'Campus email' : 'Tap to verify'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
          <SettingsGroup colors={colors}>
            <SettingsRow
              colors={colors}
              title="Payouts"
              icon="wallet-outline"
              value={formatCents(totalEarnedCents)}
              expanded={earningsOpen}
              onPress={() => setEarningsOpen((open) => !open)}
              showDivider={false}
              right={
                profile?.stripe_onboarding_complete ? (
                  <Ionicons name="checkmark-circle" size={20} color={colors.success} />
                ) : profile?.stripe_account_id ? (
                  <Ionicons name="alert-circle" size={20} color={colors.warning} />
                ) : undefined
              }
            />
            {earningsOpen ? (
              <View style={[styles.expandBlock, { borderTopColor: colors.border }]}>
                <EarningsSummary
                  colors={colors}
                  totalEarnedCents={totalEarnedCents}
                  deliveryFeesCents={deliveryFeesCents}
                  tipsEarnedCents={tipsEarnedCents}
                  deliveryCount={deliveryCount}
                  showMetrics={false}
                />
                {completedDeliveries.length === 0 ? (
                  <EarningsEmptyState colors={colors} />
                ) : null}
                <View style={{ marginTop: 12 }}>
                  <Text style={[styles.expandLabel, { color: colors.muted }]}>
                    Payout account
                  </Text>
                  <Text style={[styles.expandValue, { color: colors.text }]}>
                    {profile?.stripe_onboarding_complete
                      ? 'Connected — earnings go to your bank via Stripe.'
                      : profile?.stripe_account_id
                        ? 'Setup started — finish it on Stripe to receive payouts.'
                        : 'Not set up — connect a bank account to receive payouts.'}
                  </Text>
                  <TouchableOpacity
                    onPress={handleSetupPayouts}
                    disabled={connectingPayouts}
                    activeOpacity={0.7}
                    style={styles.inlineLink}
                  >
                    {connectingPayouts ? (
                      <ActivityIndicator color={colors.accent} />
                    ) : (
                      <Text style={[styles.inlineLinkText, { color: colors.accent }]}>
                        {profile?.stripe_onboarding_complete
                          ? 'Check payout status'
                          : profile?.stripe_account_id
                            ? 'Continue payout setup'
                            : 'Set up payouts'}
                      </Text>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}
          </SettingsGroup>

          <Text style={[styles.sectionLabel, { color: colors.muted }]}>Preferences</Text>
          <SettingsGroup colors={colors}>
            <SettingsToggleRow
              colors={colors}
              title="Notifications"
              icon="notifications-outline"
              value={pushNotificationsEnabled}
              onValueChange={handleNotificationsChange}
            />
            <SettingsRow
              colors={colors}
              title="Order History"
              icon="receipt-outline"
              onPress={() => setHistoryVisible(true)}
            />
            <SettingsRow
              colors={colors}
              title="Safety & emergency"
              icon="shield-outline"
              onPress={handleSafetyPress}
            />
            <SettingsRow
              colors={colors}
              title="Help & Support"
              icon="help-circle-outline"
              onPress={handleSupportPress}
              showDivider={false}
            />
          </SettingsGroup>

          <Text style={[styles.sectionLabel, { color: colors.muted }]}>Legal</Text>
          <SettingsGroup colors={colors}>
            <SettingsRow
              colors={colors}
              title="Terms"
              icon="document-text-outline"
              onPress={() => router.push('/terms')}
            />
            <SettingsRow
              colors={colors}
              title="Privacy Policy"
              icon="shield-outline"
              onPress={() => router.push('/privacy')}
              showDivider={false}
            />
          </SettingsGroup>

          <SettingsGroup colors={colors}>
            <SettingsRow
              colors={colors}
              title={signingOut ? 'Signing out…' : 'Sign Out'}
              icon="log-out-outline"
              destructive
              showChevron={false}
              disabled={signingOut || deletingAccount}
              onPress={handleSignOut}
            />
            <SettingsRow
              colors={colors}
              title={deletingAccount ? 'Deleting…' : 'Delete Account'}
              icon="trash-outline"
              destructive
              showChevron={false}
              showDivider={false}
              disabled={deletingAccount || signingOut}
              onPress={handleDeleteAccount}
            />
          </SettingsGroup>

          {__DEV__ ? (
            <>
              <Text style={[styles.sectionLabel, { color: colors.muted }]}>Developer</Text>
              <SettingsGroup colors={colors}>
                <SettingsRow
                  colors={colors}
                  title="Developer Sandbox"
                  icon="flask-outline"
                  expanded={devOpen}
                  onPress={() => setDevOpen((open) => !open)}
                  showDivider={false}
                />
                {devOpen ? (
                  <View style={[styles.expandBlock, { borderTopColor: colors.border }]}>
                    <TouchableOpacity
                      onPress={handleSeedDemo}
                      disabled={seeding || checkingHealth}
                      activeOpacity={0.7}
                      style={styles.devAction}
                    >
                      {seeding ? (
                        <ActivityIndicator color={colors.accent} />
                      ) : (
                        <Text style={[styles.inlineLinkText, { color: colors.accent }]}>
                          Seed Demo Scenario
                        </Text>
                      )}
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={handleHealthCheck}
                      disabled={checkingHealth || seeding}
                      activeOpacity={0.7}
                      style={styles.devAction}
                    >
                      {checkingHealth ? (
                        <ActivityIndicator color={colors.info} />
                      ) : (
                        <Text style={[styles.inlineLinkText, { color: colors.info }]}>
                          Run Pre-Flight Health Check
                        </Text>
                      )}
                    </TouchableOpacity>
                    {healthReport ? (
                      <TouchableOpacity
                        onPress={() => setHealthExpanded((open) => !open)}
                        activeOpacity={0.7}
                        style={styles.devAction}
                      >
                        <Text
                          style={[
                            styles.inlineLinkText,
                            { color: healthReport.passed ? colors.success : colors.error },
                          ]}
                        >
                          {healthReport.passed
                            ? 'All services passed'
                            : `${failedHealthCount} check${failedHealthCount === 1 ? '' : 's'} failed`}
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                    {healthReport && healthExpanded
                      ? HEALTH_CHECK_ORDER.map(({ key, label }) => {
                          const check = healthReport.checks[key];
                          if (!check) return null;
                          return (
                            <Text
                              key={key}
                              style={[styles.expandValue, { color: colors.muted, marginBottom: 6 }]}
                            >
                              {label}: {check.message}
                            </Text>
                          );
                        })
                      : null}
                    <TouchableOpacity
                      onPress={handleResetDevData}
                      disabled={seeding || checkingHealth}
                      activeOpacity={0.7}
                      style={styles.devAction}
                    >
                      <Text style={[styles.inlineLinkText, { color: '#EF4444' }]}>
                        Clear Test Sessions
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : null}
              </SettingsGroup>
            </>
          ) : null}

          <Text style={[styles.version, { color: colors.tabInactive }]}>Hopper v1.0.0</Text>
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
      <OrderHistoryModal
        visible={historyVisible}
        onClose={() => setHistoryVisible(false)}
        onReorder={(recent) => {
          setPendingReorder(recent);
          setHistoryVisible(false);
          router.push('/(tabs)/two');
        }}
      />

      <Modal
        visible={nameEditVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setNameEditVisible(false)}
      >
        <Pressable style={styles.nameModalOverlay} onPress={() => setNameEditVisible(false)}>
          <Pressable
            style={[styles.nameModalCard, { backgroundColor: colors.background, borderColor: colors.border }]}
            onPress={(event) => event.stopPropagation()}
          >
            <Text style={[styles.nameModalTitle, { color: colors.text }]}>Edit name</Text>
            <Text style={[styles.nameModalHint, { color: colors.muted }]}>
              This is how other students see you on Hopper.
            </Text>
            <TextInput
              value={nameDraft}
              onChangeText={setNameDraft}
              autoFocus
              editable={!savingName}
              placeholder="Full name"
              placeholderTextColor={colors.hint}
              style={[
                styles.nameInput,
                { color: colors.text, borderColor: colors.border, backgroundColor: colors.inputBg },
              ]}
              returnKeyType="done"
              onSubmitEditing={() => void persistFullName(nameDraft)}
            />
            <View style={styles.nameModalActions}>
              <TouchableOpacity
                onPress={() => setNameEditVisible(false)}
                disabled={savingName}
                activeOpacity={0.7}
                style={styles.nameModalBtn}
              >
                <Text style={{ color: colors.muted, fontWeight: '600', fontSize: 16 }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => void persistFullName(nameDraft)}
                disabled={savingName}
                activeOpacity={0.7}
                style={styles.nameModalBtn}
              >
                {savingName ? (
                  <ActivityIndicator color={colors.accent} />
                ) : (
                  <Text style={{ color: colors.accent, fontWeight: '700', fontSize: 16 }}>Save</Text>
                )}
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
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
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingLabel: {
    fontSize: 14,
  },
  headerCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    padding: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginBottom: 20,
    shadowOpacity: 0.05,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: 22,
    fontWeight: '700',
    color: '#FFFFFF',
    letterSpacing: 0.4,
  },
  headerCopy: {
    flex: 1,
  },
  displayName: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 14,
    marginTop: 3,
  },
  badge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '600',
  },
  payoutsBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    marginBottom: 20,
  },
  payoutsBannerCopy: {
    flex: 1,
    gap: 4,
  },
  payoutsBannerTitle: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  payoutsBannerText: {
    fontSize: 14,
    lineHeight: 20,
  },
  payoutsBannerAction: {
    marginTop: 6,
    alignSelf: 'flex-start',
  },
  payoutsBannerActionText: {
    fontSize: 15,
    fontWeight: '700',
  },
  // Bento grid (Reel 7): earnings tiles + rating + verification as one
  // modular grid. Tiles use the one card treatment (radius 16, border 1,
  // neutral shadow); the orange tile uses the orange-tinted shadow.
  bento: {
    marginBottom: 20,
    gap: 10,
  },
  bentoRow: {
    flexDirection: 'row',
    gap: 10,
  },
  bentoTile: {
    flex: 1,
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 4,
    minHeight: 104,
    justifyContent: 'center',
    shadowOpacity: 0.05,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  bentoTileWide: {
    flex: 1.5,
  },
  bentoLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  bentoValue: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.5,
    fontVariant: ['tabular-nums'],
  },
  bentoValueSmall: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  bentoSub: {
    fontSize: 12,
    fontWeight: '500',
  },
  bentoCheckRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  bentoStarsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  ratingStars: {
    flexDirection: 'row',
    gap: 1,
    alignItems: 'center',
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.2,
    textTransform: 'uppercase',
    marginBottom: 8,
    marginLeft: 4,
  },
  expandBlock: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
  },
  expandLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 2,
    marginTop: 8,
  },
  expandValue: {
    fontSize: 15,
    marginBottom: 4,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 36,
  },
  editHint: {
    fontSize: 15,
    fontWeight: '600',
  },
  inlineLink: {
    marginTop: 10,
    marginBottom: 4,
  },
  inlineLinkText: {
    fontSize: 15,
    fontWeight: '600',
  },
  dormRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    paddingVertical: 8,
  },
  devAction: {
    minHeight: 40,
    justifyContent: 'center',
    marginBottom: 4,
  },
  version: {
    textAlign: 'center',
    fontSize: 13,
    marginTop: 8,
    marginBottom: 12,
  },
  nameModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  nameModalCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 20,
  },
  nameModalTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 6,
  },
  nameModalHint: {
    fontSize: 14,
    marginBottom: 14,
  },
  nameInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    marginBottom: 16,
  },
  nameModalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 20,
  },
  nameModalBtn: {
    minHeight: 36,
    justifyContent: 'center',
  },
});

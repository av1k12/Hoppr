import CachedImage from '@/components/CachedImage';
import { ThemeColors } from '@/constants/Colors';
import { OrderStatus } from '@/types/database';
import { Ionicons } from '@expo/vector-icons';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export type CourierDeliveryPanelProps = {
  colors: ThemeColors;
  elevation?: ViewStyle;
  phase: 'matched' | 'on_the_way' | 'arrived';
  orderStatus: OrderStatus;
  pickupLocation: string;
  dropoffDestination: string;
  dropoffInstructions?: string | null;
  pickupName: string;
  statusCopy: string;
  pickupPhotoUri: string | null;
  photoError: string | null;
  pickupInput: string;
  codeError: string | null;
  updatingOrder: boolean;
  canConfirmPickup: boolean;
  canCompleteDelivery: boolean;
  isConnected: boolean;
  chatUnread?: boolean;
  onOpenChat: () => void;
  onOpenSafety: () => void;
  onReleaseOrder: () => void;
  onCapturePhoto: () => void;
  onConfirmPickup: () => void;
  onArriveAtDorm: () => void;
  onCompleteDelivery: () => void;
  onChangePickupInput: (value: string) => void;
};

export default function CourierDeliveryPanel({
  colors,
  elevation,
  phase,
  pickupLocation,
  dropoffDestination,
  dropoffInstructions = null,
  pickupName,
  statusCopy,
  pickupPhotoUri,
  photoError,
  pickupInput,
  codeError,
  updatingOrder,
  canConfirmPickup,
  canCompleteDelivery,
  isConnected,
  chatUnread = false,
  onOpenChat,
  onOpenSafety,
  onReleaseOrder,
  onCapturePhoto,
  onConfirmPickup,
  onArriveAtDorm,
  onCompleteDelivery,
  onChangePickupInput,
}: CourierDeliveryPanelProps) {
  const insets = useSafeAreaInsets();
  const title =
    phase === 'matched'
      ? `Pickup for ${pickupName}`
      : `Delivering to ${dropoffDestination}`;

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 24 },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.topBar}>
          <View style={styles.topCopy}>
            <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
            <Text style={[styles.status, { color: colors.muted }]}>{statusCopy}</Text>
          </View>
          <TouchableOpacity
            onPress={onOpenSafety}
            activeOpacity={0.85}
            style={[styles.safetyBtn, { backgroundColor: colors.errorSoft, borderColor: colors.error }]}
            hitSlop={8}
          >
            <Ionicons name="shield-checkmark" size={18} color={colors.error} />
          </TouchableOpacity>
        </View>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, elevation]}>
          <View style={styles.detailRow}>
            <Ionicons name="person-outline" size={18} color={colors.muted} />
            <View style={styles.detailCopy}>
              <Text style={[styles.detailValue, { color: colors.text }]}>
                Pick up for {pickupName}
              </Text>
            </View>
          </View>
          <View style={styles.detailRow}>
            <Ionicons name="restaurant-outline" size={18} color={colors.muted} />
            <View style={styles.detailCopy}>
              <Text style={[styles.detailValue, { color: colors.text }]}>{pickupLocation}</Text>
            </View>
          </View>
          <View style={styles.detailRow}>
            <Ionicons name="home-outline" size={18} color={colors.muted} />
            <View style={styles.detailCopy}>
              <Text style={[styles.detailValue, { color: colors.text }]}>{dropoffDestination}</Text>
            </View>
          </View>
          {dropoffInstructions?.trim() ? (
            <View
              style={[
                styles.instructionsCard,
                { backgroundColor: colors.infoSoft, borderColor: colors.border },
              ]}
            >
              <Text style={[styles.instructionsLabel, { color: colors.muted }]}>
                Drop-off instructions
              </Text>
              <Text style={[styles.instructionsText, { color: colors.text }]}>
                {dropoffInstructions.trim()}
              </Text>
            </View>
          ) : null}

          <TouchableOpacity
            onPress={onOpenChat}
            activeOpacity={0.85}
            style={[styles.secondaryBtn, { borderColor: colors.border, backgroundColor: colors.inputBg }]}
          >
            <Ionicons name="chatbubble-ellipses-outline" size={16} color={colors.text} />
            <Text style={[styles.secondaryBtnText, { color: colors.text }]}>Chat with Requester</Text>
            {chatUnread ? <View style={styles.unreadDot} /> : null}
          </TouchableOpacity>

          {phase === 'matched' ? (
            <>
              <Text style={[styles.sectionHint, { color: colors.muted }]}>
                Photograph the order so the receipt is clearly visible, then confirm pickup.
              </Text>
              {pickupPhotoUri ? (
                <CachedImage uri={pickupPhotoUri} style={styles.photoPreview} highPriority />
              ) : (
                <View
                  style={[
                    styles.photoPlaceholder,
                    { borderColor: colors.border, backgroundColor: colors.inputBg },
                  ]}
                >
                  <Ionicons name="camera-outline" size={28} color={colors.hint} />
                  <Text style={[styles.placeholderText, { color: colors.muted }]}>
                    No order photo yet
                  </Text>
                </View>
              )}
              <TouchableOpacity
                onPress={onCapturePhoto}
                disabled={updatingOrder}
                activeOpacity={0.85}
                style={[
                  styles.secondaryBtn,
                  { borderColor: colors.border, backgroundColor: colors.inputBg },
                  updatingOrder && styles.disabled,
                ]}
              >
                <Ionicons name="camera-outline" size={16} color={colors.text} />
                <Text style={[styles.secondaryBtnText, { color: colors.text }]}>
                  Capture Order Photo
                </Text>
              </TouchableOpacity>
              {photoError ? (
                <Text style={[styles.errorText, { color: colors.error }]}>{photoError}</Text>
              ) : null}
              {pickupPhotoUri ? (
                <TouchableOpacity
                  onPress={onConfirmPickup}
                  disabled={!canConfirmPickup && isConnected}
                  activeOpacity={0.85}
                  style={[
                    styles.primaryBtn,
                    { backgroundColor: colors.buttonBg },
                    !canConfirmPickup && styles.disabled,
                  ]}
                >
                  {updatingOrder ? (
                    <View style={styles.loadingRow}>
                      <ActivityIndicator color={colors.buttonText} />
                      <Text style={[styles.primaryBtnText, { color: colors.buttonText }]}>
                        Uploading photo…
                      </Text>
                    </View>
                  ) : (
                    <Text style={[styles.primaryBtnText, { color: colors.buttonText }]}>
                      Confirm Pickup
                    </Text>
                  )}
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                onPress={onReleaseOrder}
                disabled={updatingOrder}
                activeOpacity={0.8}
                style={styles.quietLink}
              >
                <Text style={[styles.quietLinkText, { color: colors.muted }]}>
                  Can’t pick this up? Release order
                </Text>
              </TouchableOpacity>
            </>
          ) : null}

          {phase === 'arrived' ? (
            <>
              <Text style={[styles.sectionHint, { color: colors.muted }]}>
                Ask the requester for their 4-digit PIN to complete the handoff.
              </Text>
              <TextInput
                value={pickupInput}
                onChangeText={onChangePickupInput}
                keyboardType="number-pad"
                maxLength={4}
                placeholder="0000"
                placeholderTextColor={colors.hint}
                editable={!updatingOrder}
                style={[
                  styles.codeInput,
                  {
                    color: colors.text,
                    backgroundColor: colors.inputBg,
                    borderColor: codeError ? colors.error : colors.border,
                  },
                ]}
              />
              {codeError ? (
                <Text style={[styles.errorText, { color: colors.error }]}>{codeError}</Text>
              ) : (
                <Text style={[styles.sectionHint, { color: colors.hint }]}>
                  Enter the code from the requester at the door.
                </Text>
              )}
              <TouchableOpacity
                onPress={onCompleteDelivery}
                disabled={!canCompleteDelivery && isConnected}
                activeOpacity={0.85}
                style={[
                  styles.primaryBtn,
                  { backgroundColor: colors.buttonBg },
                  !canCompleteDelivery && styles.disabled,
                ]}
              >
                {updatingOrder ? (
                  <ActivityIndicator color={colors.buttonText} />
                ) : (
                  <Text style={[styles.primaryBtnText, { color: colors.buttonText }]}>
                    Complete delivery
                  </Text>
                )}
              </TouchableOpacity>
            </>
          ) : null}
        </View>

        {phase === 'on_the_way' ? (
          <TouchableOpacity
            onPress={onArriveAtDorm}
            disabled={updatingOrder || !isConnected}
            activeOpacity={0.85}
            style={[
              styles.primaryBtn,
              styles.arriveBtn,
              { backgroundColor: colors.buttonBg },
              (updatingOrder || !isConnected) && styles.disabled,
            ]}
          >
            {updatingOrder ? (
              <ActivityIndicator color={colors.buttonText} />
            ) : (
              <Text style={[styles.primaryBtnText, { color: colors.buttonText }]}>
                I’ve Arrived at Dorm
              </Text>
            )}
          </TouchableOpacity>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    marginBottom: 18,
  },
  topCopy: {
    flex: 1,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  status: {
    fontSize: 15,
    lineHeight: 21,
    marginTop: 6,
  },
  safetyBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 14,
  },
  detailCopy: {
    flex: 1,
  },
  detailValue: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  instructionsCard: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 10,
    gap: 4,
  },
  instructionsLabel: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  instructionsText: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '500',
    letterSpacing: 0,
  },
  secondaryBtn: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 46,
    borderRadius: 999,
    borderWidth: 1,
    marginTop: 4,
    marginBottom: 8,
  },
  secondaryBtnText: {
    fontSize: 15,
    fontWeight: '600',
  },
  unreadDot: {
    position: 'absolute',
    top: 8,
    right: 12,
    width: 9,
    height: 9,
    borderRadius: 999,
    backgroundColor: '#EF4444',
  },
  sectionHint: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 8,
    marginBottom: 10,
  },
  photoPreview: {
    width: '100%',
    height: 180,
    borderRadius: 14,
    marginBottom: 10,
  },
  photoPlaceholder: {
    height: 140,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 10,
  },
  placeholderText: {
    fontSize: 14,
  },
  primaryBtn: {
    height: 56,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  primaryBtnText: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  arriveBtn: {
    marginTop: 32,
  },
  quietLink: {
    alignItems: 'center',
    marginTop: 14,
    minHeight: 36,
    justifyContent: 'center',
  },
  quietLinkText: {
    fontSize: 14,
    fontWeight: '500',
  },
  codeInput: {
    borderWidth: 1,
    borderRadius: 14,
    height: 56,
    paddingHorizontal: 16,
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: 10,
    textAlign: 'center',
    marginBottom: 8,
  },
  errorText: {
    fontSize: 13,
    marginBottom: 8,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  disabled: {
    opacity: 0.5,
  },
});

import CachedImage from '@/components/CachedImage';
import { ThemeColors } from '@/constants/Colors';
import { TAB_BAR_HEIGHT } from '@/constants/tabBar';
import { OrderStatus } from '@/types/database';
import BottomSheet, { BottomSheetScrollView, BottomSheetTextInput } from '@gorhom/bottom-sheet';
import { Ionicons } from '@expo/vector-icons';
import { type ReactNode, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Modal, ScrollView, StyleSheet, TouchableOpacity, View, type ViewStyle } from 'react-native';
import { Text, TextInput } from '@/components/AppText';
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
  receiptPhotoUrl?: string | null;
  pickupPhotoUri: string | null;
  photoError: string | null;
  pickupInput: string;
  codeError: string | null;
  /** "PIN locked until 9:41 PM" — shown to the walker at the door. */
  pinLockoutMessage?: string | null;
  updatingOrder: boolean;
  canConfirmPickup: boolean;
  canCompleteDelivery: boolean;
  isConnected: boolean;
  chatUnread?: boolean;
  onOpenChat: () => void;
  onReleaseOrder: () => void;
  /** Walker exit: 'restaurant_problem' (matched) or 'cant_complete' (picked_up/arrived). */
  onFailDelivery: (kind: 'cant_complete' | 'restaurant_problem') => void;
  /** Sweeper sent the "Are you still there?" check-in; show the banner. */
  checkinPending?: boolean;
  /** Walker taps "I'm here" on the check-in banner. */
  onAnswerCheckin?: () => void;
  onCapturePhoto: () => void;
  onConfirmPickup: () => void;
  onArriveAtDorm: () => void;
  onCompleteDelivery: () => void;
  onChangePickupInput: (value: string) => void;
  map?: ReactNode;
  /** `sheet` floats over the fullscreen courier map. `screen` is the standalone layout. */
  presentation?: 'screen' | 'sheet';
};

const DELIVERY_SNAP_POINTS: (string | number)[] = [280, '85%'];
const SHEET_HANDLE_HEIGHT = 24;

export default function CourierDeliveryPanel({
  colors,
  elevation,
  phase,
  pickupLocation,
  dropoffDestination,
  dropoffInstructions = null,
  pickupName,
  statusCopy,
  receiptPhotoUrl = null,
  pickupPhotoUri,
  photoError,
  pickupInput,
  codeError,
  pinLockoutMessage = null,
  updatingOrder,
  canConfirmPickup,
  canCompleteDelivery,
  isConnected,
  chatUnread = false,
  onOpenChat,
  onReleaseOrder,
  onFailDelivery,
  checkinPending = false,
  onAnswerCheckin,
  onCapturePhoto,
  onConfirmPickup,
  onArriveAtDorm,
  onCompleteDelivery,
  onChangePickupInput,
  map = null,
  presentation = 'screen',
}: CourierDeliveryPanelProps) {
  const insets = useSafeAreaInsets();
  const title =
    phase === 'matched'
      ? `Pickup for ${pickupName}`
      : `Delivering to ${dropoffDestination}`;
  const sheet = presentation === 'sheet';
  const PinInput = sheet ? BottomSheetTextInput : TextInput;
  const Scroll = sheet ? BottomSheetScrollView : ScrollView;
  const [summaryHeight, setSummaryHeight] = useState(0);
  const [isScreenshotVisible, setIsScreenshotVisible] = useState(false);
  const screenshotUrl = receiptPhotoUrl?.trim() || null;
  const showScreenshot = Boolean(screenshotUrl);
  const snapPoints = useMemo(
    () => (summaryHeight > 0 ? [summaryHeight + SHEET_HANDLE_HEIGHT, '85%'] : DELIVERY_SNAP_POINTS),
    [summaryHeight]
  );
  const body = (
    <>
        <View
          onLayout={
            sheet
              ? (event) => {
                  const next = Math.ceil(event.nativeEvent.layout.height);
                  setSummaryHeight((current) => (current === next ? current : next));
                }
              : undefined
          }
        >
        <View style={styles.topBar}>
          <View style={styles.topCopy}>
            <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
            <Text style={[styles.status, { color: colors.muted }]}>{statusCopy}</Text>
          </View>
        </View>

        {checkinPending && onAnswerCheckin ? (
          <View style={[styles.checkinBanner, { backgroundColor: colors.warningSoft, borderColor: colors.warning }]}>
            <Text style={[styles.checkinTitle, { color: colors.text }]}>Are you still there?</Text>
            <Text style={[styles.checkinText, { color: colors.muted }]}>
              Tap I&apos;m here within 5 minutes or this order goes back to the match pool.
            </Text>
            <TouchableOpacity
              onPress={onAnswerCheckin}
              disabled={updatingOrder || !isConnected}
              activeOpacity={0.85}
              style={[styles.checkinButton, { backgroundColor: colors.buttonBg }]}
            >
              <Text style={[styles.checkinButtonText, { color: colors.buttonText }]}>
                I&apos;m here — keep the order
              </Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {sheet ? null : map}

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
          <View style={[styles.detailRow, styles.detailRowLast]}>
            <Ionicons name="home-outline" size={18} color={colors.muted} />
            <View style={styles.detailCopy}>
              <Text style={[styles.detailValue, { color: colors.text }]}>{dropoffDestination}</Text>
            </View>
          </View>

          {showScreenshot ? (
            <TouchableOpacity
              onPress={() => setIsScreenshotVisible(true)}
              activeOpacity={0.85}
              style={[styles.secondaryBtn, styles.screenshotButton]}
            >
              <Ionicons name="image-outline" size={16} color="#FFFFFF" />
              <Text style={[styles.secondaryBtnText, styles.screenshotButtonText]}>
                View Order Screenshot
              </Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            onPress={onOpenChat}
            activeOpacity={0.85}
            style={[styles.secondaryBtn, { borderColor: colors.border, backgroundColor: colors.inputBg }]}
          >
            <Ionicons name="chatbubble-ellipses-outline" size={16} color={colors.text} />
            <Text style={[styles.secondaryBtnText, { color: colors.text }]}>Message the student</Text>
            {chatUnread ? <View style={styles.unreadDot} /> : null}
          </TouchableOpacity>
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
              <TouchableOpacity
                onPress={() => onFailDelivery('restaurant_problem')}
                disabled={updatingOrder}
                activeOpacity={0.8}
                style={styles.quietLink}
              >
                <Text style={[styles.quietLinkText, { color: colors.muted }]}>
                  Problem at the restaurant? Cancel &amp; refund
                </Text>
              </TouchableOpacity>
            </>
          ) : null}

          {phase === 'arrived' ? (
            <>
              <Text style={[styles.sectionHint, { color: colors.muted }]}>
                Ask the requester for their 4-digit PIN to complete the handoff.
              </Text>
              <PinInput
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
              ) : pinLockoutMessage ? (
                <Text style={[styles.sectionHint, { color: colors.muted }]}>
                  {pinLockoutMessage} — ask the requester to reset the PIN.
                </Text>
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
              <TouchableOpacity
                onPress={() => onFailDelivery('cant_complete')}
                disabled={updatingOrder}
                activeOpacity={0.8}
                style={styles.quietLink}
              >
                <Text style={[styles.quietLinkText, { color: colors.muted }]}>
                  I can’t complete this delivery
                </Text>
              </TouchableOpacity>
            </>
          ) : null}

        {phase === 'on_the_way' ? (
          <>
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
            <TouchableOpacity
              onPress={() => onFailDelivery('cant_complete')}
              disabled={updatingOrder}
              activeOpacity={0.8}
              style={styles.quietLink}
            >
              <Text style={[styles.quietLinkText, { color: colors.muted }]}>
                I can’t complete this delivery
              </Text>
            </TouchableOpacity>
          </>
        ) : null}
    </>
  );

  const screenshotModal = screenshotUrl ? (
    <Modal
      visible={isScreenshotVisible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => setIsScreenshotVisible(false)}
    >
      <View style={styles.screenshotRoot}>
        <Image source={{ uri: screenshotUrl }} style={styles.screenshotImage} resizeMode="contain" />
        <TouchableOpacity
          onPress={() => setIsScreenshotVisible(false)}
          hitSlop={12}
          style={styles.screenshotClose}
          accessibilityRole="button"
          accessibilityLabel="Close order screenshot"
        >
          <Ionicons name="close" size={28} color="#FFFFFF" />
        </TouchableOpacity>
      </View>
    </Modal>
  ) : null;

  if (sheet) {
    return (
      <View style={styles.sheetHost} pointerEvents="box-none">
        <BottomSheet
          index={0}
          snapPoints={snapPoints}
          bottomInset={TAB_BAR_HEIGHT + insets.bottom}
          enablePanDownToClose={false}
          enableContentPanningGesture
          keyboardBehavior="interactive"
          backgroundStyle={styles.sheetBackground}
          handleIndicatorStyle={styles.sheetHandle}
          style={styles.sheetShadow}
        >
          <Scroll
            contentContainerStyle={styles.sheetContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {body}
          </Scroll>
        </BottomSheet>
        {screenshotModal}
      </View>
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <Scroll
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          { paddingTop: insets.top + 16, paddingBottom: insets.bottom + TAB_BAR_HEIGHT + 24 },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {body}
      </Scroll>
      {screenshotModal}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  sheetHost: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 12,
  },
  sheetBackground: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  sheetHandle: {
    backgroundColor: '#E5E7EB',
    width: 40,
  },
  sheetShadow: {
    shadowColor: '#0F172A',
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: -4 },
    elevation: 12,
  },
  sheetContent: {
    paddingHorizontal: 20,
    paddingBottom: 24,
  },
  screenshotRoot: {
    flex: 1,
    backgroundColor: '#000',
  },
  screenshotImage: {
    flex: 1,
  },
  screenshotClose: {
    position: 'absolute',
    top: 50,
    right: 20,
    zIndex: 10,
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
  checkinBanner: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    gap: 6,
    marginBottom: 14,
  },
  checkinTitle: {
    fontSize: 17,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  checkinText: {
    fontSize: 14,
    lineHeight: 20,
  },
  checkinButton: {
    marginTop: 6,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  checkinButtonText: {
    fontSize: 15,
    fontWeight: '800',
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
  detailRowLast: {
    marginBottom: 4,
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
    marginTop: 14,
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
  screenshotButton: {
    marginTop: 10,
    backgroundColor: '#FF5A1F',
    borderColor: '#FF5A1F',
  },
  screenshotButtonText: {
    color: '#FFFFFF',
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

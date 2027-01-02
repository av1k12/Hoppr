import EnterFade from '@/components/EnterFade';
import { supabase } from '@/lib/supabase';
import { formatRelativeDate } from '@/lib/formatDate';
import { removeRealtimeChannel } from '@/lib/realtime';
import {
  filterVisibleMessages,
  isUserBlocked,
  otherPartyIdForOrder,
} from '@/lib/chatBlocks';
import { OrderMessage } from '@/types/database';
import { useColorScheme } from '@/components/useColorScheme';
import { theme } from '@/constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { Text, TextInput } from '@/components/AppText';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type OrderChatModalProps = {
  orderId: string | null;
  visible: boolean;
  onClose: () => void;
};

function formatMessageTime(iso: string) {
  return formatRelativeDate(iso);
}

/** One-tap messages for the common dropoff-access cases (no typing). */
const QUICK_REPLIES = [
  "I'm at the gate",
  "I'm outside the dorm entrance",
  'The gate code is in the order notes',
] as const;

export default function OrderChatModal({ orderId, visible, onClose }: OrderChatModalProps) {
  const colorScheme = useColorScheme() ?? 'light';
  const colors = theme[colorScheme];
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<OrderMessage>>(null);
  const userIdRef = useRef<string | null>(null);

  const [userId, setUserId] = useState<string | null>(null);
  const [messages, setMessages] = useState<OrderMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  /** Ids I have blocked (RLS: only my own rows are readable). */
  const [blockedIds, setBlockedIds] = useState<string[]>([]);
  /** The other party in this order's chat, or null when there is none yet. */
  const [otherPartyId, setOtherPartyId] = useState<string | null>(null);
  const [blockBusy, setBlockBusy] = useState(false);

  /** Messages I can see: the blocked user's lines are hidden from me. */
  const visibleMessages = filterVisibleMessages(messages, blockedIds, userId);
  /** Messaging is disabled while I have the other party blocked. */
  const isBlocked = isUserBlocked(blockedIds, otherPartyId);

  const handleIncomingMessage = useCallback((payload: { new: OrderMessage }) => {
    const next = payload.new;
    setMessages((current) => {
      if (current.some((message) => message.id === next.id)) return current;
      if (next.sender_id !== userIdRef.current) {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
      return [...current, next];
    });
  }, []);

  useEffect(() => {
    if (!visible || !orderId) return;

    let cancelled = false;

    async function load() {
      setLoading(true);
      const { data: userData } = await supabase.auth.getUser();
      const nextUserId = userData.user?.id ?? null;
      if (!cancelled) {
        userIdRef.current = nextUserId;
        setUserId(nextUserId);
      }

      // Who am I chatting with, and have I blocked them? Blocking needs
      // the other party's id, which lives on the order, not the messages.
      if (nextUserId) {
        const { data: orderData } = await supabase
          .from('orders')
          .select('requester_id, walker_id')
          .eq('id', orderId)
          .maybeSingle();
        if (!cancelled) {
          setOtherPartyId(
            otherPartyIdForOrder(
              orderData as { requester_id: string; walker_id?: string | null } | null,
              nextUserId,
            ),
          );
        }
        const { data: blockData } = await supabase
          .from('blocked_users')
          .select('blocked_id');
        if (!cancelled) {
          setBlockedIds(
            ((blockData as { blocked_id: string }[] | null) ?? []).map((row) => row.blocked_id),
          );
        }
      }

      const { data, error } = await supabase
        .from('order_messages')
        .select('id, order_id, sender_id, body, created_at')
        .eq('order_id', orderId)
        .order('created_at', { ascending: true });

      if (cancelled) return;

      if (error) {
        Alert.alert('Chat', 'Failed to load messages: ' + error.message);
        setMessages([]);
      } else {
        setMessages((data as OrderMessage[]) ?? []);
      }
      setLoading(false);
    }

    load();

    const channel = supabase
      .channel(`order-chat-${orderId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'order_messages',
          filter: `order_id=eq.${orderId}`,
        },
        handleIncomingMessage
      )
      .subscribe();

    return () => {
      cancelled = true;
      removeRealtimeChannel(channel);
    };
  }, [visible, orderId, handleIncomingMessage]);

  useEffect(() => {
    if (!visible || visibleMessages.length === 0) return;
    const timer = setTimeout(() => {
      listRef.current?.scrollToEnd({ animated: true });
    }, 50);
    return () => clearTimeout(timer);
  }, [visibleMessages, visible]);

  async function handleSend(presetBody?: string) {
    const body = (presetBody ?? draft).trim();
    if (!body || !orderId || sending) return;
    if (isBlocked) {
      Alert.alert('Blocked', 'You blocked this user. Unblock them to message again.');
      return;
    }

    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) {
      Alert.alert('Authentication', 'Sign in is required to send a message.');
      return;
    }

    setSending(true);
    setDraft('');
    try {
      const { data, error } = await supabase
        .from('order_messages')
        .insert({
          order_id: orderId,
          sender_id: userData.user.id,
          body,
          content: body,
        })
        .select('id, order_id, sender_id, body, created_at')
        .single();

      if (error) throw error;

      if (data) {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        setMessages((current) => {
          if (current.some((message) => message.id === data.id)) return current;
          return [...current, data as OrderMessage];
        });
      }
    } catch (err: any) {
      setDraft(body);
      // The server-side block check rejects the insert with a generic RLS
      // error (the other party blocked me, which I cannot see client-side).
      const message = String(err?.message ?? '');
      Alert.alert(
        'Chat',
        message.includes('row-level security')
          ? 'This conversation is blocked.'
          : message || 'Failed to send message.',
      );
    } finally {
      setSending(false);
    }
  }

  function handleToggleBlock() {
    if (!otherPartyId || blockBusy || !userId) return;
    const blocked = isBlocked;
    Alert.alert(
      blocked ? 'Unblock this user?' : 'Block this user?',
      blocked
        ? 'You will see their messages again and be able to message each other.'
        : 'You will no longer see their messages, and you will not be able to message each other.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: blocked ? 'Unblock' : 'Block',
          style: blocked ? 'default' : 'destructive',
          onPress: () => void confirmToggleBlock(blocked),
        },
      ],
    );
  }

  async function confirmToggleBlock(currentlyBlocked: boolean) {
    if (!otherPartyId || !userId) return;
    setBlockBusy(true);
    try {
      if (currentlyBlocked) {
        const { error } = await supabase
          .from('blocked_users')
          .delete()
          .eq('blocker_id', userId)
          .eq('blocked_id', otherPartyId);
        if (error) throw error;
        setBlockedIds((ids) => ids.filter((id) => id !== otherPartyId));
      } else {
        const { error } = await supabase
          .from('blocked_users')
          .insert({ blocker_id: userId, blocked_id: otherPartyId });
        if (error) throw error;
        setBlockedIds((ids) => [...ids, otherPartyId]);
      }
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch (err: any) {
      Alert.alert('Chat', err.message || 'Could not update block.');
    } finally {
      setBlockBusy(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <EnterFade>
        <KeyboardAvoidingView
          style={[styles.root, { backgroundColor: colors.background }]}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
        <View
          style={[
            styles.header,
            {
              borderBottomColor: colors.border,
              paddingTop: insets.top + 8,
              backgroundColor: colors.card,
            },
          ]}
        >
          <View style={styles.headerCopy}>
            <Text style={[styles.headerEyebrow, { color: colors.accent }]}>DELIVERY CHAT</Text>
            <Text style={[styles.headerTitle, { color: colors.text }]}>Messages</Text>
          </View>
          {otherPartyId ? (
            <TouchableOpacity
              onPress={handleToggleBlock}
              disabled={blockBusy}
              hitSlop={12}
              activeOpacity={0.7}
              style={[styles.blockBtn, { backgroundColor: colors.inputBg }]}
              accessibilityRole="button"
              accessibilityLabel={isBlocked ? 'Unblock this user' : 'Block this user'}
            >
              {blockBusy ? (
                <ActivityIndicator color={colors.text} />
              ) : (
                <Ionicons
                  name="ban-outline"
                  size={20}
                  color={isBlocked ? '#EF4444' : colors.text}
                />
              )}
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            onPress={onClose}
            hitSlop={12}
            activeOpacity={0.7}
            style={[styles.closeBtn, { backgroundColor: colors.inputBg }]}
          >
            <Ionicons name="close" size={20} color={colors.text} />
          </TouchableOpacity>
        </View>

        {loading ? (
          <View style={styles.centered}>
            <ActivityIndicator size="large" color={colors.accent} />
          </View>
        ) : (
          <FlatList
            ref={listRef}
            data={visibleMessages}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.list}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={
              <Text style={[styles.empty, { color: colors.muted }]}>
                No messages yet. Say hi and share pickup details.
              </Text>
            }
            renderItem={({ item }) => {
              const mine = item.sender_id === userId;
              return (
                <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
                  <View
                    style={[
                      styles.bubble,
                      mine
                        ? { backgroundColor: colors.accent, borderBottomRightRadius: 6 }
                        : { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderBottomLeftRadius: 6 },
                    ]}
                  >
                    <Text style={[styles.bubbleText, { color: mine ? '#FFFFFF' : colors.text }]}>
                      {item.body}
                    </Text>
                    <Text style={[styles.bubbleTime, { color: mine ? 'rgba(255,255,255,0.75)' : colors.hint }]}>
                      {formatMessageTime(item.created_at)}
                    </Text>
                  </View>
                </View>
              );
            }}
          />
        )}

        {isBlocked ? (
          <View style={[styles.blockedBanner, { backgroundColor: colors.card, borderTopColor: colors.border }]}>
            <Text style={[styles.blockedBannerText, { color: colors.muted }]}>
              You blocked this user. Their messages are hidden.
            </Text>
            <TouchableOpacity onPress={handleToggleBlock} disabled={blockBusy} activeOpacity={0.7}>
              <Text style={[styles.blockedBannerAction, { color: colors.accent }]}>Unblock</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        <View style={[styles.quickReplies, { backgroundColor: colors.card, borderTopColor: colors.border }]}>
          {QUICK_REPLIES.map((reply) => (
            <TouchableOpacity
              key={reply}
              onPress={() => void handleSend(reply)}
              disabled={sending || isBlocked}
              activeOpacity={0.85}
              style={[styles.quickChip, { borderColor: colors.border, backgroundColor: colors.inputBg }]}
            >
              <Text style={[styles.quickChipText, { color: colors.text }]}>{reply}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <View
          style={[
            styles.composer,
            {
              borderTopColor: colors.border,
              backgroundColor: colors.card,
              paddingBottom: Math.max(insets.bottom, 12),
            },
          ]}
        >
          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder={isBlocked ? 'Unblock to message again' : 'Message…'}
            placeholderTextColor={colors.hint}
            multiline
            maxLength={500}
            editable={!sending && !isBlocked}
            style={[
              styles.input,
              {
                color: colors.text,
                backgroundColor: colors.inputBg,
                borderColor: colors.border,
              },
            ]}
          />
          <TouchableOpacity
            onPress={() => void handleSend()}
            disabled={sending || isBlocked || draft.trim().length === 0}
            activeOpacity={0.85}
            style={[
              styles.sendBtn,
              { backgroundColor: colors.buttonBg },
              (sending || isBlocked || draft.trim().length === 0) && styles.sendDisabled,
            ]}
          >
            {sending ? (
              <ActivityIndicator color={colors.buttonText} />
            ) : (
              <Ionicons name="send" size={18} color={colors.buttonText} />
            )}
          </TouchableOpacity>
        </View>
        </KeyboardAvoidingView>
      </EnterFade>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerCopy: {
    flex: 1,
  },
  headerEyebrow: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.2,
    marginBottom: 4,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  blockBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  blockedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  blockedBannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  blockedBannerAction: {
    fontSize: 14,
    fontWeight: '700',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  list: {
    paddingHorizontal: 16,
    paddingVertical: 18,
    flexGrow: 1,
  },
  empty: {
    textAlign: 'center',
    marginTop: 48,
    fontSize: 14,
    lineHeight: 20,
  },
  row: {
    marginBottom: 10,
    maxWidth: '82%',
  },
  rowMine: {
    alignSelf: 'flex-end',
  },
  rowTheirs: {
    alignSelf: 'flex-start',
  },
  bubble: {
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 8,
  },
  bubbleText: {
    fontSize: 16,
    lineHeight: 22,
  },
  bubbleTime: {
    fontSize: 12,
    marginTop: 4,
    alignSelf: 'flex-end',
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 120,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    fontSize: 16,
    letterSpacing: 0,
  },
  sendBtn: {
    width: 44,
    height: 44,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendDisabled: {
    opacity: 0.4,
  },
  quickReplies: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  quickChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  quickChipText: {
    fontSize: 13,
    fontWeight: '600',
  },
});

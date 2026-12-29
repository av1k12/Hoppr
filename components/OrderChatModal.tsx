import { supabase } from '@/lib/supabase';
import { removeRealtimeChannel } from '@/lib/realtime';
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
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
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
      if (!cancelled) {
        const nextUserId = userData.user?.id ?? null;
        userIdRef.current = nextUserId;
        setUserId(nextUserId);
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
    if (!visible || messages.length === 0) return;
    const timer = setTimeout(() => {
      listRef.current?.scrollToEnd({ animated: true });
    }, 50);
    return () => clearTimeout(timer);
  }, [messages, visible]);

  async function handleSend(presetBody?: string) {
    const body = (presetBody ?? draft).trim();
    if (!body || !orderId || sending) return;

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
      Alert.alert('Chat', err.message || 'Failed to send message.');
    } finally {
      setSending(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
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
          <TouchableOpacity onPress={onClose} hitSlop={12} style={[styles.closeBtn, { backgroundColor: colors.inputBg }]}>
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
            data={messages}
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

        <View style={[styles.quickReplies, { backgroundColor: colors.card, borderTopColor: colors.border }]}>
          {QUICK_REPLIES.map((reply) => (
            <TouchableOpacity
              key={reply}
              onPress={() => void handleSend(reply)}
              disabled={sending}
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
            placeholder="Message…"
            placeholderTextColor={colors.hint}
            multiline
            maxLength={500}
            editable={!sending}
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
            disabled={sending || draft.trim().length === 0}
            activeOpacity={0.85}
            style={[
              styles.sendBtn,
              { backgroundColor: colors.buttonBg },
              (sending || draft.trim().length === 0) && styles.sendDisabled,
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
    fontSize: 11,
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

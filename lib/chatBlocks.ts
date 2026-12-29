/**
 * Chat blocking (Apple Guideline 1.2).
 *
 * Pure helpers for OrderChatModal: which messages the blocker sees, who
 * the other party in an order chat is, and whether messaging is disabled.
 * Blocking never deletes anything — it only filters at read time, so
 * unblocking brings the messages back on the next load. A restrictive
 * RLS policy on order_messages INSERT backs this up server-side, because
 * the client cannot see the other party's blocks.
 */

export type BlockableMessage = {
  sender_id: string;
};

export type ChatOrderParties = {
  requester_id: string;
  walker_id?: string | null;
};

/**
 * The other party in a two-party order chat, or null when there is none
 * yet (no walker matched) or the caller is not a party to the order.
 */
export function otherPartyIdForOrder(
  order: ChatOrderParties | null | undefined,
  myId: string | null,
): string | null {
  if (!order || !myId) return null;
  if (order.requester_id === myId) return order.walker_id ?? null;
  if (order.walker_id === myId) return order.requester_id;
  return null;
}

/** True when `otherId` is in my blocked set. */
export function isUserBlocked(blockedIds: readonly string[], otherId: string | null): boolean {
  if (!otherId) return false;
  return blockedIds.includes(otherId);
}

/**
 * Messages visible to me: everything except messages sent by someone I
 * blocked. My own messages always stay (blocking yourself is forbidden
 * by the blocked_users CHECK constraint).
 */
export function filterVisibleMessages<T extends BlockableMessage>(
  messages: T[],
  blockedIds: readonly string[],
  myId: string | null,
): T[] {
  if (blockedIds.length === 0) return messages;
  const blocked = new Set(blockedIds);
  return messages.filter((message) => message.sender_id === myId || !blocked.has(message.sender_id));
}

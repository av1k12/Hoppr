/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizeOrderTransition,
  type TransitionActorInput,
} from '../lib/orderTransitionActors.ts';
import type { OrderStatus, PaymentStatus } from '../types/database.ts';

const REQUESTER = 'requester-1';
const WALKER = 'walker-1';
const OTHER_WALKER = 'walker-2';
const STRANGER = 'stranger-1';

function base(overrides: Partial<TransitionActorInput> = {}): TransitionActorInput {
  return {
    oldStatus: 'pending_match',
    newStatus: 'matched',
    requesterId: REQUESTER,
    oldWalkerId: null,
    newWalkerId: WALKER,
    paymentStatus: 'paid',
    callerId: WALKER,
    isServiceRole: false,
    ...overrides,
  };
}

function assertDenied(input: TransitionActorInput, reasonPart: string) {
  const result = authorizeOrderTransition(input);
  assert.equal(result.allowed, false, JSON.stringify(input));
  if (!result.allowed) assert.match(result.reason, new RegExp(reasonPart));
}

describe('order transition actor rules (mirror of the DB trigger)', () => {
  it('rejects illegal edges no matter who calls, including the service role', () => {
    const illegal: [OrderStatus, OrderStatus][] = [
      ['pending_match', 'picked_up'],
      ['picked_up', 'delivered'],
      ['delivered', 'pending_match'],
      ['cancelled', 'pending_match'],
      ['awaiting_payment', 'delivered'],
    ];
    for (const [oldStatus, newStatus] of illegal) {
      assertDenied(base({ oldStatus, newStatus, isServiceRole: true }), 'illegal');
      assertDenied(base({ oldStatus, newStatus }), 'illegal');
    }
  });

  it('lets a non-status update pass through for any caller', () => {
    for (const status of ['matched', 'arrived', 'delivered', 'cancelled'] as OrderStatus[]) {
      assert.equal(
        authorizeOrderTransition(base({ oldStatus: status, newStatus: status, callerId: STRANGER }))
          .allowed,
        true,
        status
      );
    }
  });

  describe('delivered is service-role only', () => {
    it('rejects arrived -> delivered from the walker, the requester, and a stranger', () => {
      for (const callerId of [WALKER, REQUESTER, STRANGER]) {
        assertDenied(
          base({ oldStatus: 'arrived', newStatus: 'delivered', oldWalkerId: WALKER, callerId }),
          'complete-delivery'
        );
      }
    });

    it('rejects arrived -> delivered with no authenticated caller', () => {
      assertDenied(
        base({ oldStatus: 'arrived', newStatus: 'delivered', oldWalkerId: WALKER, callerId: null }),
        'complete-delivery'
      );
    });

    it('allows arrived -> delivered for the service role (complete-delivery)', () => {
      assert.equal(
        authorizeOrderTransition(
          base({ oldStatus: 'arrived', newStatus: 'delivered', isServiceRole: true })
        ).allowed,
        true
      );
    });
  });

  describe('cancellation is requester-only', () => {
    const from: OrderStatus[] = ['awaiting_payment', 'pending_match', 'matched', 'picked_up', 'arrived'];
    it('allows the requester to cancel from every cancellable status', () => {
      for (const oldStatus of from) {
        assert.equal(
          authorizeOrderTransition(
            base({ oldStatus, newStatus: 'cancelled', oldWalkerId: WALKER, callerId: REQUESTER })
          ).allowed,
          true,
          oldStatus
        );
      }
    });

    it('rejects cancellation by the walker, another walker, and a stranger', () => {
      for (const oldStatus of from) {
        for (const callerId of [WALKER, OTHER_WALKER, STRANGER]) {
          assertDenied(
            base({ oldStatus, newStatus: 'cancelled', oldWalkerId: WALKER, callerId }),
            'only the requester may cancel'
          );
        }
      }
    });

    it('allows the service role to cancel (refund-order path)', () => {
      assert.equal(
        authorizeOrderTransition(
          base({ oldStatus: 'matched', newStatus: 'cancelled', isServiceRole: true })
        ).allowed,
        true
      );
    });
  });

  describe('awaiting_payment -> pending_match needs a paid order and the requester', () => {
    const move = { oldStatus: 'awaiting_payment' as OrderStatus, newStatus: 'pending_match' as OrderStatus };

    it('allows the requester when Stripe has marked the order paid', () => {
      assert.equal(
        authorizeOrderTransition(base({ ...move, callerId: REQUESTER, paymentStatus: 'paid' })).allowed,
        true
      );
    });

    it('rejects the requester when the order is unpaid, in every unpaid state', () => {
      const unpaid: (PaymentStatus | null | undefined)[] = [
        'unpaid',
        'requires_payment',
        'failed',
        'refunded',
        'partially_refunded',
        null,
        undefined,
      ];
      for (const paymentStatus of unpaid) {
        assertDenied(base({ ...move, callerId: REQUESTER, paymentStatus }), 'only a paid order');
      }
    });

    it('rejects a paid order flipped by anyone but the requester', () => {
      for (const callerId of [WALKER, OTHER_WALKER, STRANGER]) {
        assertDenied(base({ ...move, callerId, paymentStatus: 'paid' }), 'only a paid order');
      }
    });

    it('allows the service role (webhook / confirm-order-payment) even before paid is visible', () => {
      assert.equal(
        authorizeOrderTransition(base({ ...move, isServiceRole: true, paymentStatus: 'unpaid' }))
          .allowed,
        true
      );
    });
  });

  describe('pending_match -> matched needs the accepting walker', () => {
    it('allows the walker who is being assigned', () => {
      assert.equal(
        authorizeOrderTransition(base({ newWalkerId: WALKER, callerId: WALKER })).allowed,
        true
      );
    });

    it('rejects a caller assigning the order to someone else', () => {
      assertDenied(base({ newWalkerId: OTHER_WALKER, callerId: WALKER }), 'accepting walker');
      assertDenied(base({ newWalkerId: WALKER, callerId: OTHER_WALKER }), 'accepting walker');
    });

    it('rejects the requester matching their own order to a walker', () => {
      assertDenied(base({ newWalkerId: WALKER, callerId: REQUESTER }), 'accepting walker');
    });

    it('rejects a match that sets no walker at all', () => {
      assertDenied(base({ newWalkerId: null, callerId: WALKER }), 'accepting walker');
    });
  });

  describe('matched -> pending_match (walker release) needs the matched walker and a cleared walker_id', () => {
    const move = {
      oldStatus: 'matched' as OrderStatus,
      newStatus: 'pending_match' as OrderStatus,
      oldWalkerId: WALKER,
    };

    it('allows the matched walker releasing with walker_id cleared', () => {
      assert.equal(
        authorizeOrderTransition(base({ ...move, newWalkerId: null, callerId: WALKER })).allowed,
        true
      );
    });

    it('rejects a release by anyone but the matched walker', () => {
      for (const callerId of [REQUESTER, OTHER_WALKER, STRANGER]) {
        assertDenied(base({ ...move, newWalkerId: null, callerId }), 'matched walker may release');
      }
    });

    it('rejects a release that keeps a walker assigned (including re-assigning to the same walker)', () => {
      assertDenied(base({ ...move, newWalkerId: WALKER, callerId: WALKER }), 'matched walker may release');
      assertDenied(
        base({ ...move, newWalkerId: OTHER_WALKER, callerId: WALKER }),
        'matched walker may release'
      );
    });

    it('rejects a release when the update does not touch walker_id at all', () => {
      assertDenied(
        base({ ...move, newWalkerId: undefined, callerId: WALKER }),
        'matched walker may release'
      );
    });
  });

  describe('picked_up / arrived advances need the matched walker', () => {
    it('allows the matched walker to advance matched -> picked_up -> arrived', () => {
      assert.equal(
        authorizeOrderTransition(
          base({ oldStatus: 'matched', newStatus: 'picked_up', oldWalkerId: WALKER, callerId: WALKER })
        ).allowed,
        true
      );
      assert.equal(
        authorizeOrderTransition(
          base({ oldStatus: 'picked_up', newStatus: 'arrived', oldWalkerId: WALKER, callerId: WALKER })
        ).allowed,
        true
      );
    });

    it('rejects advances by the requester, another walker, and a stranger', () => {
      for (const callerId of [REQUESTER, OTHER_WALKER, STRANGER]) {
        assertDenied(
          base({ oldStatus: 'matched', newStatus: 'picked_up', oldWalkerId: WALKER, callerId }),
          'matched walker may advance'
        );
        assertDenied(
          base({ oldStatus: 'picked_up', newStatus: 'arrived', oldWalkerId: WALKER, callerId }),
          'matched walker may advance'
        );
      }
    });
  });

  it('service role still needs a legal edge, but no actor check, for every legal edge', () => {
    const legal: [OrderStatus, OrderStatus][] = [
      ['awaiting_payment', 'pending_match'],
      ['awaiting_payment', 'cancelled'],
      ['pending_match', 'matched'],
      ['pending_match', 'cancelled'],
      ['matched', 'picked_up'],
      ['matched', 'pending_match'],
      ['matched', 'cancelled'],
      ['picked_up', 'arrived'],
      ['picked_up', 'cancelled'],
      ['arrived', 'delivered'],
      ['arrived', 'cancelled'],
    ];
    for (const [oldStatus, newStatus] of legal) {
      assert.equal(
        authorizeOrderTransition(
          base({ oldStatus, newStatus, isServiceRole: true, callerId: null })
        ).allowed,
        true,
        `${oldStatus} -> ${newStatus}`
      );
    }
  });
});

/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWalkerRatingInsert,
  computeRatingAverage,
  formatRatingSummary,
  isDuplicateRatingError,
  isValidStars,
  MAX_RATING_STARS,
  MIN_RATING_STARS,
  shouldShowRatingPrompt,
} from '../lib/walkerRatings.ts';

/**
 * Walker ratings: the pure rules behind the "Rate your Hopper" prompt.
 * The database is the live enforcement point (walker_ratings RLS +
 * UNIQUE(order_id) + stars CHECK + the profile-aggregate trigger); these
 * tests pin the UI-side mirror of those rules so a refactor cannot
 * silently widen what the prompt accepts or shows.
 */
describe('star validation', () => {
  it('accepts whole stars from 1 to 5', () => {
    for (let stars = MIN_RATING_STARS; stars <= MAX_RATING_STARS; stars += 1) {
      assert.equal(isValidStars(stars), true);
    }
  });

  it('rejects 0, 6, fractions, and non-numbers', () => {
    assert.equal(isValidStars(0), false);
    assert.equal(isValidStars(6), false);
    assert.equal(isValidStars(4.5), false);
    assert.equal(isValidStars(NaN), false);
    assert.equal(isValidStars('5'), false);
    assert.equal(isValidStars(null), false);
    assert.equal(isValidStars(undefined), false);
  });
});

describe('rating average', () => {
  it('is null with no ratings (a walker with no ratings has no average)', () => {
    assert.equal(computeRatingAverage([]), null);
  });

  it('averages stars and rounds to one decimal, like the trigger', () => {
    assert.equal(computeRatingAverage([5, 4]), 4.5);
    assert.equal(computeRatingAverage([5, 5, 4]), 4.7);
    assert.equal(computeRatingAverage([3]), 3);
  });

  it('ignores invalid entries instead of letting them skew the average', () => {
    assert.equal(computeRatingAverage([5, 0, 6]), 5);
    assert.equal(computeRatingAverage([0, 6]), null);
  });
});

describe('rating summary text', () => {
  it('says "No ratings yet" until the first rating lands', () => {
    assert.equal(formatRatingSummary(5.0, 0), 'No ratings yet');
    assert.equal(formatRatingSummary(null, null), 'No ratings yet');
    assert.equal(formatRatingSummary(undefined, undefined), 'No ratings yet');
  });

  it('shows the average to one decimal with a singular/plural count', () => {
    assert.equal(formatRatingSummary(4.5, 12), '4.5 · 12 ratings');
    assert.equal(formatRatingSummary(5, 1), '5.0 · 1 rating');
  });
});

describe('rating prompt visibility', () => {
  const base = { orderStatus: 'delivered' as const, hasRated: false, isRequester: true };

  it('shows only for a delivered order the requester has not rated yet', () => {
    assert.equal(shouldShowRatingPrompt(base), true);
  });

  it('hides once rated, before delivery, or for someone else’s order', () => {
    assert.equal(shouldShowRatingPrompt({ ...base, hasRated: true }), false);
    assert.equal(shouldShowRatingPrompt({ ...base, orderStatus: 'arrived' }), false);
    assert.equal(shouldShowRatingPrompt({ ...base, orderStatus: 'picked_up' }), false);
    assert.equal(shouldShowRatingPrompt({ ...base, orderStatus: 'cancelled' }), false);
    assert.equal(shouldShowRatingPrompt({ ...base, isRequester: false }), false);
  });
});

describe('rating insert payload', () => {
  const base = {
    orderId: 'order-1',
    requesterId: 'requester-1',
    walkerId: 'walker-1',
    stars: 5,
    comment: '  Fast drop, thanks!  ',
  };

  it('builds the row the RLS policy guards, trimming the comment', () => {
    assert.deepEqual(buildWalkerRatingInsert(base), {
      order_id: 'order-1',
      requester_id: 'requester-1',
      walker_id: 'walker-1',
      stars: 5,
      comment: 'Fast drop, thanks!',
    });
  });

  it('stores a blank comment as null and caps a long comment at 280 chars', () => {
    assert.equal(buildWalkerRatingInsert({ ...base, comment: '   ' })?.comment, null);
    const long = buildWalkerRatingInsert({ ...base, comment: 'x'.repeat(300) });
    assert.equal(long?.comment?.length, 280);
  });

  it('refuses a rating with no walker, no order, or stars outside 1–5', () => {
    assert.equal(buildWalkerRatingInsert({ ...base, walkerId: null }), null);
    assert.equal(buildWalkerRatingInsert({ ...base, walkerId: '  ' }), null);
    assert.equal(buildWalkerRatingInsert({ ...base, orderId: '' }), null);
    assert.equal(buildWalkerRatingInsert({ ...base, stars: 0 }), null);
    assert.equal(buildWalkerRatingInsert({ ...base, stars: 6 }), null);
  });
});

describe('duplicate rating errors', () => {
  it('recognises the Postgres unique-violation code and nothing else', () => {
    assert.equal(isDuplicateRatingError({ code: '23505' }), true);
    assert.equal(isDuplicateRatingError({ code: '42501' }), false);
    assert.equal(isDuplicateRatingError({}), false);
    assert.equal(isDuplicateRatingError(null), false);
  });
});

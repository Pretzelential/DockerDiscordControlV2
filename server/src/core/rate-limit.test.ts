import { describe, expect, it } from 'vitest';

import { SlidingWindowLimiter } from './rate-limit.js';

describe('SlidingWindowLimiter', () => {
  it('allows up to the limit then refuses', () => {
    const limiter = new SlidingWindowLimiter(60_000);
    const now = 1_000_000;

    expect(limiter.check('u1', 3, now).allowed).toBe(true);
    expect(limiter.check('u1', 3, now).allowed).toBe(true);
    expect(limiter.check('u1', 3, now).allowed).toBe(true);

    const refused = limiter.check('u1', 3, now);
    expect(refused.allowed).toBe(false);
    expect(refused.remaining).toBe(0);
  });

  it('reports how long until the oldest hit ages out', () => {
    const limiter = new SlidingWindowLimiter(60_000);
    limiter.check('u1', 1, 1_000_000);

    const refused = limiter.check('u1', 1, 1_010_000);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterMs).toBe(50_000);
  });

  it('lets requests through again once the window slides past', () => {
    const limiter = new SlidingWindowLimiter(60_000);
    limiter.check('u1', 1, 1_000_000);

    expect(limiter.check('u1', 1, 1_060_001).allowed).toBe(true);
  });

  it('tracks users independently', () => {
    const limiter = new SlidingWindowLimiter(60_000);
    const now = 1_000_000;

    limiter.check('u1', 1, now);
    expect(limiter.check('u1', 1, now).allowed).toBe(false);
    expect(limiter.check('u2', 1, now).allowed).toBe(true);
  });

  it('peeks without consuming a slot', () => {
    const limiter = new SlidingWindowLimiter(60_000);
    const now = 1_000_000;

    expect(limiter.peek('u1', 5, now)).toBe(5);
    expect(limiter.peek('u1', 5, now)).toBe(5);
    expect(limiter.check('u1', 5, now).remaining).toBe(4);
  });

  it('forgets keys whose hits have all expired', () => {
    const limiter = new SlidingWindowLimiter(60_000);
    limiter.check('u1', 5, 1_000_000);

    limiter.prune(2_000_000);
    expect(limiter.peek('u1', 5, 2_000_000)).toBe(5);
  });

  it('resets a single key without touching others', () => {
    const limiter = new SlidingWindowLimiter(60_000);
    const now = 1_000_000;

    limiter.check('u1', 1, now);
    limiter.check('u2', 1, now);
    limiter.reset('u1');

    expect(limiter.check('u1', 1, now).allowed).toBe(true);
    expect(limiter.check('u2', 1, now).allowed).toBe(false);
  });
});

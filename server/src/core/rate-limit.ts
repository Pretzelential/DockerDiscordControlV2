export interface RateLimitVerdict {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

/**
 * Per-user sliding window, used for container actions from both Discord and the
 * web. In-memory on purpose: the limit exists to stop a runaway refresh loop or
 * an impatient operator, not to survive restarts.
 */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly windowMs = 60_000,
    private readonly maxKeys = 10_000,
  ) {}

  /** Records an attempt and reports whether it is allowed. */
  check(key: string, limit: number, now = Date.now()): RateLimitVerdict {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);

    if (recent.length >= limit) {
      this.hits.set(key, recent);
      const oldest = recent[0]!;
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs: Math.max(0, oldest + this.windowMs - now),
      };
    }

    recent.push(now);
    this.hits.set(key, recent);

    if (this.hits.size > this.maxKeys) this.prune(now);

    return { allowed: true, remaining: Math.max(0, limit - recent.length), retryAfterMs: 0 };
  }

  /** Inspect without consuming a slot. */
  peek(key: string, limit: number, now = Date.now()): number {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    return Math.max(0, limit - recent.length);
  }

  reset(key?: string): void {
    if (key === undefined) this.hits.clear();
    else this.hits.delete(key);
  }

  prune(now = Date.now()): void {
    const cutoff = now - this.windowMs;
    for (const [key, timestamps] of this.hits) {
      const recent = timestamps.filter((ts) => ts > cutoff);
      if (recent.length === 0) this.hits.delete(key);
      else this.hits.set(key, recent);
    }
  }
}

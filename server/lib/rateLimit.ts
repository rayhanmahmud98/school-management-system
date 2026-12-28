import { AppError } from './errors.ts';

interface Bucket {
  count: number;
  resetAt: number;
}

export interface RateLimitPolicy {
  windowMs: number;
  maxAttempts: number;
  message: string;
}

/**
 * In-memory sliding-window bucket limiter with bounded memory cleanup.
 * Production note: For horizontally scaled multi-instance deployments, replace
 * this backing store with Redis or a shared PostgreSQL rate-limit table.
 */
export class AuthRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly maxEntries: number;

  constructor(maxEntries = 10_000) {
    this.maxEntries = maxEntries;
  }

  private pruneExpired(now: number): void {
    if (this.buckets.size < this.maxEntries) {
      return;
    }
    for (const [key, entry] of this.buckets) {
      if (entry.resetAt <= now) {
        this.buckets.delete(key);
      }
    }
    // If still full under flood, evict oldest entries to cap heap growth.
    if (this.buckets.size >= this.maxEntries) {
      const overflow = this.buckets.size - Math.floor(this.maxEntries * 0.8);
      let removed = 0;
      for (const key of this.buckets.keys()) {
        this.buckets.delete(key);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  }

  consume(key: string, policy: RateLimitPolicy, now = Date.now()): void {
    this.pruneExpired(now);
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + policy.windowMs });
      return;
    }
    existing.count += 1;
    if (existing.count > policy.maxAttempts) {
      throw new AppError(429, 'RATE_LIMITED', policy.message);
    }
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  size(): number {
    return this.buckets.size;
  }
}

export const LOGIN_IP_POLICY: RateLimitPolicy = {
  windowMs: 15 * 60 * 1000,
  maxAttempts: 40, // Mitigates IP-based password spraying across many accounts.
  message: 'Too many sign-in attempts from this network. Please wait and try again.',
};

export const LOGIN_IP_ACCOUNT_POLICY: RateLimitPolicy = {
  windowMs: 15 * 60 * 1000,
  maxAttempts: 10, // Stops brute-force from a single IP against one account without locking out other IPs.
  message: 'Too many sign-in attempts for this account from your network. Please wait and try again.',
};

export const LOGIN_ACCOUNT_SOFT_POLICY: RateLimitPolicy = {
  windowMs: 15 * 60 * 1000,
  maxAttempts: 60, // High ceiling slows distributed brute-force without enabling trivial DoS lockout.
  message: 'This account has received too many recent sign-in attempts. Please wait and try again.',
};

export const PASSWORD_CHANGE_POLICY: RateLimitPolicy = {
  windowMs: 15 * 60 * 1000,
  maxAttempts: 10,
  message: 'Too many password-change attempts. Please wait and try again.',
};

export const BOOTSTRAP_IP_POLICY: RateLimitPolicy = {
  windowMs: 15 * 60 * 1000,
  maxAttempts: 10,
  message: 'Too many setup attempts. Please wait and try again.',
};

export function normalizeAccountKey(email: string): string {
  return email.trim().toLowerCase().slice(0, 254);
}

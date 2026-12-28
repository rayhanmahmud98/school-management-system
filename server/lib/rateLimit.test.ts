import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthRateLimiter, normalizeAccountKey } from './rateLimit.ts';

test('AuthRateLimiter isolates IP+account buckets, resets on success, and prunes bounded heap (SEC-08)', () => {
  const limiter = new AuthRateLimiter(10);
  const policy = { windowMs: 1000, maxAttempts: 2, message: 'Too many attempts.' };

  limiter.consume('ip:1.1.1.1|acct:a@school.test', policy, 100);
  limiter.consume('ip:1.1.1.1|acct:a@school.test', policy, 200);
  assert.throws(
    () => limiter.consume('ip:1.1.1.1|acct:a@school.test', policy, 300),
    (err: unknown) => (err as { statusCode?: number }).statusCode === 429,
  );

  // Another IP for the same account is not trivially locked out by IP+account bucket.
  assert.doesNotThrow(() => limiter.consume('ip:2.2.2.2|acct:a@school.test', policy, 300));

  // Reset restores access immediately after valid sign-in.
  limiter.reset('ip:1.1.1.1|acct:a@school.test');
  assert.doesNotThrow(() => limiter.consume('ip:1.1.1.1|acct:a@school.test', policy, 400));

  // Window expiry clears the block automatically.
  limiter.consume('ip:1.1.1.1|acct:a@school.test', policy, 450);
  assert.doesNotThrow(() => limiter.consume('ip:1.1.1.1|acct:a@school.test', policy, 1500));

  // Bounded eviction prevents unbounded memory growth.
  for (let i = 0; i < 25; i += 1) {
    limiter.consume(`flood:${i}`, policy, 2000 + i);
  }
  assert.ok(limiter.size() <= 10);
});

test('normalizeAccountKey trims and lowercases email keys', () => {
  assert.equal(normalizeAccountKey('  Admin@School.EDU '), 'admin@school.edu');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { mapPgError } from './errors.ts';

test('mapPgError maps serialization failure and deadlock to 409 RETRYABLE_CONFLICT (DB-16)', () => {
  const ser = mapPgError({ code: '40001', message: 'could not serialize access' });
  assert.equal(ser?.statusCode, 409);
  assert.equal(ser?.code, 'RETRYABLE_CONFLICT');

  const deadlock = mapPgError({ code: '40P01', message: 'deadlock detected' });
  assert.equal(deadlock?.statusCode, 409);
  assert.equal(deadlock?.code, 'RETRYABLE_CONFLICT');
});

test('mapPgError preserves existing unique/fk/check mappings and handles 23P01/55000', () => {
  assert.equal(mapPgError({ code: '23505' })?.statusCode, 409);
  assert.equal(mapPgError({ code: '23503' })?.statusCode, 400);
  assert.equal(mapPgError({ code: '23514' })?.statusCode, 400);
  assert.equal(mapPgError({ code: '23P01' })?.code, 'RANGE_CONFLICT');
  assert.equal(mapPgError({ code: '55000', message: 'immutable' })?.code, 'STATE_CONFLICT');
  assert.equal(mapPgError(new Error('non-pg')), null);
});

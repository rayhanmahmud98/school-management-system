import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addMoney,
  compareMoney,
  fromMinorUnits,
  maxZeroMoney,
  minorUnitsToNumber,
  subtractMoney,
  sumMoney,
  toMinorUnits,
} from './money.ts';

test('money helpers avoid IEEE-754 floating-point drift (DB-07)', () => {
  assert.equal(addMoney('0.10', '0.20'), '0.30');
  assert.equal(addMoney(0.1, 0.2), '0.30');
  assert.equal(subtractMoney('100.00', '99.90'), '0.10');
  assert.equal(sumMoney(['19.99', '0.01', '100.00', '33.33', '66.67']), '220.00');
  assert.equal(compareMoney('10.00', '10'), 0);
  assert.equal(compareMoney('9.99', '10.00'), -1);
  assert.equal(compareMoney('10.01', '10.00'), 1);
  assert.equal(fromMinorUnits(maxZeroMoney(-5n)), '0.00');
  assert.equal(minorUnitsToNumber(toMinorUnits('1234.56')), 1234.56);
});

test('toMinorUnits rejects invalid or over-precision inputs', () => {
  assert.throws(() => toMinorUnits(''));
  assert.throws(() => toMinorUnits('12.345'));
  assert.throws(() => toMinorUnits(Number.NaN));
  assert.throws(() => toMinorUnits(Number.POSITIVE_INFINITY));
});

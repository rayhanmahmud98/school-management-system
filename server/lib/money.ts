/**
 * Exact fixed-point monetary arithmetic using BigInt minor units (2 decimal places).
 * Prevents JavaScript IEEE-754 floating-point drift on PostgreSQL NUMERIC(12, 2) values.
 */

const MONEY_SCALE = 100n;
const MONEY_RE = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;

/**
 * Parses a numeric value or PostgreSQL NUMERIC string into integer minor units (e.g. "12.34" -> 1234n).
 * Rejects NaN, Infinity, non-numeric strings, or inputs with more than 2 fractional digits.
 */
export function toMinorUnits(value: number | string): bigint {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new RangeError(`Invalid monetary amount: ${value}`);
    }
    const normalized = value.toFixed(2);
    return parseMoneyString(normalized);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new RangeError('Monetary amount cannot be empty.');
  }
  return parseMoneyString(trimmed);
}

function parseMoneyString(raw: string): bigint {
  const match = MONEY_RE.exec(raw);
  if (!match) {
    throw new RangeError(`Invalid monetary format: "${raw}". Expected up to 2 decimal places.`);
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = BigInt(match[2]!);
  const fracRaw = (match[3] ?? '').padEnd(2, '0');
  const frac = BigInt(fracRaw);
  return sign * (whole * MONEY_SCALE + frac);
}

/**
 * Converts integer minor units back to a canonical PostgreSQL NUMERIC(12,2) string (e.g. 1234n -> "12.34").
 */
export function fromMinorUnits(minor: bigint): string {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const whole = abs / MONEY_SCALE;
  const frac = (abs % MONEY_SCALE).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

/**
 * Converts integer minor units to a safe JS number rounded strictly to 2 decimals for JSON API contracts.
 */
export function minorUnitsToNumber(minor: bigint): number {
  return Number(fromMinorUnits(minor));
}

export function addMoney(a: number | string, b: number | string): string {
  return fromMinorUnits(toMinorUnits(a) + toMinorUnits(b));
}

export function subtractMoney(a: number | string, b: number | string): string {
  return fromMinorUnits(toMinorUnits(a) - toMinorUnits(b));
}

export function sumMoney(values: ReadonlyArray<number | string>): string {
  let total = 0n;
  for (const val of values) {
    total += toMinorUnits(val);
  }
  return fromMinorUnits(total);
}

export function compareMoney(a: number | string, b: number | string): -1 | 0 | 1 {
  const ma = toMinorUnits(a);
  const mb = toMinorUnits(b);
  if (ma < mb) return -1;
  if (ma > mb) return 1;
  return 0;
}

export function maxZeroMoney(value: bigint): bigint {
  return value < 0n ? 0n : value;
}

export function formatPgNumeric(value: number | string): string {
  return fromMinorUnits(toMinorUnits(value));
}

export interface SchoolLocaleSettings {
  currencyCode?: string;
  currencySymbol?: string;
  timezone?: string;
  dateFormat?: string;
}

/**
 * Formats a monetary value using the school's configured currency symbol.
 * Falls back cleanly to a plain two-decimal representation when no symbol is set.
 */
export function formatCurrency(val: number | string, symbol = ''): string {
  const num = typeof val === 'string' ? Number(val) : val;
  if (!Number.isFinite(num)) {
    return symbol ? `${symbol}0.00` : '0.00';
  }
  const formatted = num.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return symbol ? `${symbol}${formatted}` : formatted;
}

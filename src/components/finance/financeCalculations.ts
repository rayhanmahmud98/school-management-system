/**
 * Pure BigInt minor-unit preview calculations for Stage 6C Finance UI.
 * Previews are strictly informational — backend validation & SQL calculations remain authoritative.
 */

export function parseMoneyToMinor(raw: string | number | null | undefined): bigint | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).trim();
  if (!cleaned) return null;
  const negative = cleaned.startsWith('-');
  const unsigned = negative ? cleaned.slice(1) : cleaned;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(unsigned);
  if (!match) return null;
  const whole = BigInt(match[1] ?? '0');
  const frac = BigInt((match[2] ?? '').padEnd(2, '0'));
  const minor = whole * 100n + frac;
  return negative ? -minor : minor;
}

export function formatMinorToDecimal(minor: bigint): string {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const whole = abs / 100n;
  const frac = String(abs % 100n).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

export interface AllocationPreviewInput {
  paymentAmount: string;
  invoiceAllocations: ReadonlyArray<{
    invoiceId: string;
    amount: string;
    invoiceBalanceAmount: string;
    itemAmounts: ReadonlyArray<{ invoiceItemId: string; amount: string; remainingItemAmount: string }>;
  }>;
  creditExcessToWallet: boolean;
}

export interface AllocationPreviewResult {
  paymentAmount: string;
  totalAllocated: string;
  unallocatedAmount: string;
  walletCreditAmount: string;
  overAllocated: boolean;
  exceedsInvoiceBalance: boolean;
  exceedsItemBalance: boolean;
  invalidAmount: boolean;
  validationMessage: string | null;
}

export function computeCollectionPreview(input: AllocationPreviewInput): AllocationPreviewResult {
  const payMinor = parseMoneyToMinor(input.paymentAmount);
  if (payMinor === null || payMinor <= 0n) {
    return {
      paymentAmount: '0.00',
      totalAllocated: '0.00',
      unallocatedAmount: '0.00',
      walletCreditAmount: '0.00',
      overAllocated: false,
      exceedsInvoiceBalance: false,
      exceedsItemBalance: false,
      invalidAmount: input.paymentAmount.trim().length > 0,
      validationMessage:
        input.paymentAmount.trim().length > 0 ? 'Enter a valid payment amount greater than zero.' : null,
    };
  }

  let totalAllocMinor = 0n;
  let exceedsInvoiceBalance = false;
  let exceedsItemBalance = false;
  let invalidAmount = false;
  let itemSumMismatch = false;

  for (const inv of input.invoiceAllocations) {
    const invAllocMinor = parseMoneyToMinor(inv.amount);
    const invBalMinor = parseMoneyToMinor(inv.invoiceBalanceAmount) ?? 0n;
    if (invAllocMinor === null || invAllocMinor < 0n) {
      invalidAmount = true;
      continue;
    }
    if (invAllocMinor > invBalMinor) {
      exceedsInvoiceBalance = true;
    }
    totalAllocMinor += invAllocMinor;

    if (inv.itemAmounts.length > 0) {
      let itemSumMinor = 0n;
      for (const item of inv.itemAmounts) {
        const im = parseMoneyToMinor(item.amount);
        const rem = parseMoneyToMinor(item.remainingItemAmount) ?? 0n;
        if (im === null || im < 0n) {
          invalidAmount = true;
          continue;
        }
        if (im > rem) {
          exceedsItemBalance = true;
        }
        itemSumMinor += im;
      }
      if (itemSumMinor > 0n && itemSumMinor !== invAllocMinor) {
        itemSumMismatch = true;
      }
    }
  }

  const overAllocated = totalAllocMinor > payMinor;
  const remainderMinor = payMinor > totalAllocMinor ? payMinor - totalAllocMinor : 0n;
  const walletCreditMinor = input.creditExcessToWallet ? remainderMinor : 0n;
  const unallocatedMinor = input.creditExcessToWallet ? 0n : remainderMinor;

  let validationMessage: string | null = null;
  if (invalidAmount) {
    validationMessage = 'One or more allocation amounts are invalid (use up to 2 decimals).';
  } else if (overAllocated) {
    validationMessage = `Total allocated (${formatMinorToDecimal(totalAllocMinor)}) exceeds payment amount (${formatMinorToDecimal(payMinor)}).`;
  } else if (exceedsInvoiceBalance) {
    validationMessage = 'One or more invoice allocations exceed the remaining invoice balance.';
  } else if (exceedsItemBalance) {
    validationMessage = 'One or more category/item allocations exceed the item remaining balance.';
  } else if (itemSumMismatch) {
    validationMessage = 'Category/item allocations must sum exactly to the selected invoice allocation amount.';
  }

  return {
    paymentAmount: formatMinorToDecimal(payMinor),
    totalAllocated: formatMinorToDecimal(totalAllocMinor),
    unallocatedAmount: formatMinorToDecimal(unallocatedMinor),
    walletCreditAmount: formatMinorToDecimal(walletCreditMinor),
    overAllocated,
    exceedsInvoiceBalance,
    exceedsItemBalance,
    invalidAmount,
    validationMessage,
  };
}

export function computeWalletApplicationPreview(params: {
  walletBalance: string;
  invoiceBalance: string;
  applyAmount: string;
}): {
  remainingWalletBalance: string;
  remainingInvoiceBalance: string;
  isValid: boolean;
  errorMessage: string | null;
} {
  const walletMinor = parseMoneyToMinor(params.walletBalance) ?? 0n;
  const invMinor = parseMoneyToMinor(params.invoiceBalance) ?? 0n;
  const applyMinor = parseMoneyToMinor(params.applyAmount);

  if (applyMinor === null || applyMinor <= 0n) {
    return {
      remainingWalletBalance: formatMinorToDecimal(walletMinor),
      remainingInvoiceBalance: formatMinorToDecimal(invMinor),
      isValid: false,
      errorMessage: params.applyAmount.trim().length > 0 ? 'Enter a valid positive amount.' : null,
    };
  }
  if (applyMinor > walletMinor) {
    return {
      remainingWalletBalance: formatMinorToDecimal(walletMinor - applyMinor),
      remainingInvoiceBalance: formatMinorToDecimal(invMinor - applyMinor),
      isValid: false,
      errorMessage: 'Amount exceeds available wallet balance.',
    };
  }
  if (applyMinor > invMinor) {
    return {
      remainingWalletBalance: formatMinorToDecimal(walletMinor - applyMinor),
      remainingInvoiceBalance: formatMinorToDecimal(invMinor - applyMinor),
      isValid: false,
      errorMessage: 'Amount exceeds remaining invoice balance.',
    };
  }
  return {
    remainingWalletBalance: formatMinorToDecimal(walletMinor - applyMinor),
    remainingInvoiceBalance: formatMinorToDecimal(invMinor - applyMinor),
    isValid: true,
    errorMessage: null,
  };
}

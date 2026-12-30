import type { AccountType, JournalSourceType } from '../../shared/schemas/finance.ts';
import { query } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import {
  aggregateReceivablesAging,
  computeBalanceSheetStatement,
  computeGeneralLedgerRunningLines,
  computeIncomeExpenditureStatement,
  computeNaturalBalanceMinor,
  summarizeDiagnosticFindings,
  type DiagnosticFinding,
  type NaturalBalanceSide,
} from '../lib/financeReports.ts';
import { fromMinorUnits, toMinorUnits } from '../lib/money.ts';

function dateStr(v: Date | string | null | undefined): string {
  if (!v) return '';
  if (typeof v === 'string') return v.slice(0, 10);
  return v.toISOString().slice(0, 10);
}

function isoTs(v: Date | string | null | undefined): string {
  if (!v) return '';
  if (typeof v === 'string') return v;
  return v.toISOString();
}

async function resolvePeriodBounds(periodId?: string, from?: string, to?: string) {
  let effectiveFrom = from ?? null;
  let effectiveTo = to ?? null;
  let periodCode: string | null = null;
  let periodName: string | null = null;

  if (periodId) {
    const pRes = await query<{
      code: string;
      name: string;
      start_date: Date | string;
      end_date: Date | string;
    }>(`SELECT code, name, start_date, end_date FROM fiscal_periods WHERE id = $1`, [periodId]);
    const period = pRes.rows[0];
    if (!period) {
      throw new AppError(404, 'FISCAL_PERIOD_NOT_FOUND', 'Fiscal period not found.');
    }
    periodCode = period.code;
    periodName = period.name;
    effectiveFrom = effectiveFrom ?? dateStr(period.start_date);
    effectiveTo = effectiveTo ?? dateStr(period.end_date);
  }

  return { effectiveFrom, effectiveTo, periodCode, periodName };
}

// =============================================================================
// 1. GENERAL LEDGER REPORT (Per Ledger Account, Posted Only, BigInt Running)
// =============================================================================

export async function getGeneralLedgerReport(filters: {
  ledgerAccountId: string;
  from?: string;
  to?: string;
  periodId?: string;
  page: number;
  pageSize: number;
}) {
  const { effectiveFrom, effectiveTo, periodCode, periodName } = await resolvePeriodBounds(
    filters.periodId,
    filters.from,
    filters.to,
  );

  const accRes = await query<{
    id: string;
    code: string;
    name: string;
    account_type: AccountType;
    normal_balance: NaturalBalanceSide;
  }>(
    `SELECT id, code, name, account_type, normal_balance
     FROM ledger_accounts
     WHERE id = $1`,
    [filters.ledgerAccountId],
  );
  const acc = accRes.rows[0];
  if (!acc) {
    throw new AppError(404, 'LEDGER_ACCOUNT_NOT_FOUND', 'Ledger account not found.');
  }

  const openingParams: unknown[] = [filters.ledgerAccountId];
  let openingWhereSql = `jl.ledger_account_id = $1 AND je.status = 'posted'`;
  if (effectiveFrom) {
    openingParams.push(effectiveFrom);
    openingWhereSql += ` AND je.entry_date < $2::date`;
  } else {
    openingWhereSql += ` AND FALSE`;
  }

  const filterClauses: string[] = [`jl.ledger_account_id = $1`, `je.status = 'posted'`];
  const filterParams: unknown[] = [filters.ledgerAccountId];
  if (effectiveFrom) {
    filterParams.push(effectiveFrom);
    filterClauses.push(`je.entry_date >= $${filterParams.length}::date`);
  }
  if (effectiveTo) {
    filterParams.push(effectiveTo);
    filterClauses.push(`je.entry_date <= $${filterParams.length}::date`);
  }
  const whereSql = `WHERE ${filterClauses.join(' AND ')}`;

  const [openingRes, countRes, linesRes] = await Promise.all([
    query<{ debit: string; credit: string }>(
      `SELECT COALESCE(SUM(jl.debit_amount), 0)::NUMERIC(14,2)::text AS debit,
              COALESCE(SUM(jl.credit_amount), 0)::NUMERIC(14,2)::text AS credit
       FROM journal_entry_lines jl
       INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
       WHERE ${openingWhereSql}`,
      openingParams,
    ),
    query<{ total: number; total_debit: string; total_credit: string }>(
      `SELECT COUNT(*)::int AS total,
              COALESCE(SUM(jl.debit_amount), 0)::NUMERIC(14,2)::text AS total_debit,
              COALESCE(SUM(jl.credit_amount), 0)::NUMERIC(14,2)::text AS total_credit
       FROM journal_entry_lines jl
       INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
       ${whereSql}`,
      filterParams,
    ),
    // Fetch chronological page plus cumulative debit/credit before offset for exact running balance.
    query<{
      id: string;
      journal_entry_id: string;
      entry_number: string;
      entry_date: Date | string;
      source_type: string;
      source_id: string;
      line_number: number;
      description: string;
      memo: string | null;
      debit_amount: string;
      credit_amount: string;
      created_at: Date;
    }>(
      `SELECT jl.id, jl.journal_entry_id, je.entry_number, je.entry_date,
              je.source_type, je.source_id, jl.line_number,
              je.description, jl.memo,
              jl.debit_amount::NUMERIC(14,2)::text AS debit_amount,
              jl.credit_amount::NUMERIC(14,2)::text AS credit_amount,
              je.created_at
       FROM journal_entry_lines jl
       INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
       ${whereSql}
       ORDER BY je.entry_date ASC, je.created_at ASC, je.id ASC, jl.line_number ASC, jl.id ASC
       LIMIT $${filterParams.length + 1} OFFSET $${filterParams.length + 2}`,
      [...filterParams, filters.pageSize, (filters.page - 1) * filters.pageSize],
    ),
  ]);

  const offset = (filters.page - 1) * filters.pageSize;
  let priorPageDrMinor = 0n;
  let priorPageCrMinor = 0n;
  if (offset > 0) {
    const priorRes = await query<{ debit: string; credit: string }>(
      `SELECT COALESCE(SUM(sub.debit_amount), 0)::NUMERIC(14,2)::text AS debit,
              COALESCE(SUM(sub.credit_amount), 0)::NUMERIC(14,2)::text AS credit
       FROM (
         SELECT jl.debit_amount, jl.credit_amount
         FROM journal_entry_lines jl
         INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
         ${whereSql}
         ORDER BY je.entry_date ASC, je.created_at ASC, je.id ASC, jl.line_number ASC, jl.id ASC
         LIMIT $${filterParams.length + 1}
       ) sub`,
      [...filterParams, offset],
    );
    priorPageDrMinor = toMinorUnits(priorRes.rows[0]?.debit ?? '0.00');
    priorPageCrMinor = toMinorUnits(priorRes.rows[0]?.credit ?? '0.00');
  }

  const openingMinor = computeNaturalBalanceMinor(
    acc.normal_balance,
    toMinorUnits(openingRes.rows[0]?.debit ?? '0.00'),
    toMinorUnits(openingRes.rows[0]?.credit ?? '0.00'),
  );
  const pageStartMinor =
    openingMinor +
    computeNaturalBalanceMinor(acc.normal_balance, priorPageDrMinor, priorPageCrMinor);

  const running = computeGeneralLedgerRunningLines(
    pageStartMinor,
    acc.normal_balance,
    linesRes.rows.map((r) => ({
      id: r.id,
      journalEntryId: r.journal_entry_id,
      entryNumber: r.entry_number,
      entryDate: dateStr(r.entry_date),
      sourceType: r.source_type,
      sourceId: r.source_id,
      lineNumber: r.line_number,
      description: r.description,
      memo: r.memo,
      debitAmount: r.debit_amount,
      creditAmount: r.credit_amount,
      createdAt: isoTs(r.created_at),
    })),
  );

  const totalDrMinor = toMinorUnits(countRes.rows[0]?.total_debit ?? '0.00');
  const totalCrMinor = toMinorUnits(countRes.rows[0]?.total_credit ?? '0.00');
  const fullClosingMinor =
    openingMinor + computeNaturalBalanceMinor(acc.normal_balance, totalDrMinor, totalCrMinor);

  return {
    accountingBasis: 'posted_gl' as const,
    account: {
      id: acc.id,
      code: acc.code,
      name: acc.name,
      accountType: acc.account_type,
      normalBalance: acc.normal_balance,
    },
    period: {
      from: effectiveFrom,
      to: effectiveTo,
      periodId: filters.periodId ?? null,
      periodCode,
      periodName,
    },
    openingBalance: fromMinorUnits(openingMinor),
    periodDebitTotal: fromMinorUnits(totalDrMinor),
    periodCreditTotal: fromMinorUnits(totalCrMinor),
    closingBalance: fromMinorUnits(fullClosingMinor),
    total: countRes.rows[0]?.total ?? 0,
    page: filters.page,
    pageSize: filters.pageSize,
    items: running.items,
  };
}

// =============================================================================
// 2. ENHANCED JOURNAL REGISTER (Search + Posted-by + Date/Source Filters)
// =============================================================================

export async function getJournalRegisterReport(filters: {
  from?: string;
  to?: string;
  sourceType?: JournalSourceType;
  search?: string;
  page: number;
  pageSize: number;
}) {
  const clauses: string[] = [`je.status = 'posted'`];
  const params: unknown[] = [];

  if (filters.from) {
    params.push(filters.from);
    clauses.push(`je.entry_date >= $${params.length}::date`);
  }
  if (filters.to) {
    params.push(filters.to);
    clauses.push(`je.entry_date <= $${params.length}::date`);
  }
  if (filters.sourceType) {
    params.push(filters.sourceType);
    clauses.push(`je.source_type = $${params.length}`);
  }
  if (filters.search?.trim()) {
    params.push(`%${filters.search.trim()}%`);
    clauses.push(
      `(je.entry_number ILIKE $${params.length} OR je.description ILIKE $${params.length})`,
    );
  }

  const whereSql = `WHERE ${clauses.join(' AND ')}`;
  const [countRes, rowsRes] = await Promise.all([
    query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM journal_entries je ${whereSql}`,
      params,
    ),
    query<{
      id: string;
      entry_number: string;
      entry_date: Date | string;
      fiscal_period_code: string;
      source_type: string;
      source_id: string;
      description: string;
      status: string;
      reversal_of_entry_id: string | null;
      reversed_by_entry_id: string | null;
      total_debit: string;
      total_credit: string;
      line_count: number;
      created_by_name: string | null;
      approved_by_name: string | null;
      created_at: Date;
    }>(
      `SELECT je.id, je.entry_number, je.entry_date, fp.code AS fiscal_period_code,
              je.source_type, je.source_id, je.description, je.status,
              je.reversal_of_entry_id,
              rev.id AS reversed_by_entry_id,
              COALESCE(SUM(jl.debit_amount), 0)::NUMERIC(14,2)::text AS total_debit,
              COALESCE(SUM(jl.credit_amount), 0)::NUMERIC(14,2)::text AS total_credit,
              COUNT(jl.id)::int AS line_count,
              uc.full_name AS created_by_name,
              ua.full_name AS approved_by_name,
              je.created_at
       FROM journal_entries je
       INNER JOIN fiscal_periods fp ON fp.id = je.fiscal_period_id
       LEFT JOIN journal_entries rev ON rev.reversal_of_entry_id = je.id
       LEFT JOIN journal_entry_lines jl ON jl.journal_entry_id = je.id
       LEFT JOIN users uc ON uc.id = je.created_by
       LEFT JOIN users ua ON ua.id = je.approved_by
       ${whereSql}
       GROUP BY je.id, fp.code, rev.id, uc.full_name, ua.full_name
       ORDER BY je.entry_date DESC, je.created_at DESC, je.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
    ),
  ]);

  return {
    accountingBasis: 'posted_gl' as const,
    total: countRes.rows[0]?.total ?? 0,
    page: filters.page,
    pageSize: filters.pageSize,
    items: rowsRes.rows.map((r) => ({
      id: r.id,
      entryNumber: r.entry_number,
      entryDate: dateStr(r.entry_date),
      fiscalPeriodCode: r.fiscal_period_code,
      sourceType: r.source_type,
      sourceId: r.source_id,
      description: r.description,
      status: r.status,
      reversalOfEntryId: r.reversal_of_entry_id,
      reversedByEntryId: r.reversed_by_entry_id,
      totalDebit: r.total_debit,
      totalCredit: r.total_credit,
      lineCount: r.line_count,
      createdByName: r.created_by_name,
      postedByName: r.approved_by_name ?? r.created_by_name,
      createdAt: isoTs(r.created_at),
    })),
  };
}

// =============================================================================
// 3. INCOME & EXPENDITURE STATEMENT (Accrual-Basis Posted GL Only)
// =============================================================================

export async function getIncomeExpenditureReport(filters: {
  from?: string;
  to?: string;
  periodId?: string;
}) {
  const { effectiveFrom, effectiveTo, periodCode, periodName } = await resolvePeriodBounds(
    filters.periodId,
    filters.from,
    filters.to,
  );

  const clauses: string[] = [`je.status = 'posted'`, `la.account_type IN ('revenue', 'expense')`];
  const params: unknown[] = [];
  if (effectiveFrom) {
    params.push(effectiveFrom);
    clauses.push(`je.entry_date >= $${params.length}::date`);
  }
  if (effectiveTo) {
    params.push(effectiveTo);
    clauses.push(`je.entry_date <= $${params.length}::date`);
  }

  const rowsRes = await query<{
    id: string;
    code: string;
    name: string;
    account_type: AccountType;
    normal_balance: NaturalBalanceSide;
    total_debit: string;
    total_credit: string;
  }>(
    `SELECT la.id, la.code, la.name, la.account_type, la.normal_balance,
            COALESCE(SUM(jl.debit_amount), 0)::NUMERIC(14,2)::text AS total_debit,
            COALESCE(SUM(jl.credit_amount), 0)::NUMERIC(14,2)::text AS total_credit
     FROM journal_entry_lines jl
     INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
     INNER JOIN ledger_accounts la ON la.id = jl.ledger_account_id
     WHERE ${clauses.join(' AND ')}
     GROUP BY la.id, la.code, la.name, la.account_type, la.normal_balance
     ORDER BY la.code ASC`,
    params,
  );

  const statement = computeIncomeExpenditureStatement(
    rowsRes.rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      accountType: r.account_type,
      normalBalance: r.normal_balance,
      totalDebit: r.total_debit,
      totalCredit: r.total_credit,
    })),
  );

  return {
    accountingBasis: 'accrual_posted_gl' as const,
    period: {
      from: effectiveFrom,
      to: effectiveTo,
      periodId: filters.periodId ?? null,
      periodCode,
      periodName,
    },
    basisNote:
      'Prepared strictly from posted accrual-basis general ledger revenue and expense lines. Legacy unposted invoices and cash movements are excluded.',
    ...statement,
  };
}

// =============================================================================
// 4. BALANCE SHEET (Posted GL Cumulative as of Date — No Fabricated Equity)
// =============================================================================

export async function getBalanceSheetReport(filters: { asOf?: string; periodId?: string }) {
  const { effectiveTo, periodCode, periodName } = await resolvePeriodBounds(
    filters.periodId,
    undefined,
    filters.asOf,
  );

  const clauses: string[] = [`je.status = 'posted'`];
  const params: unknown[] = [];
  if (effectiveTo) {
    params.push(effectiveTo);
    clauses.push(`je.entry_date <= $${params.length}::date`);
  }

  const rowsRes = await query<{
    id: string;
    code: string;
    name: string;
    account_type: AccountType;
    normal_balance: NaturalBalanceSide;
    total_debit: string;
    total_credit: string;
  }>(
    `SELECT la.id, la.code, la.name, la.account_type, la.normal_balance,
            COALESCE(SUM(jl.debit_amount), 0)::NUMERIC(14,2)::text AS total_debit,
            COALESCE(SUM(jl.credit_amount), 0)::NUMERIC(14,2)::text AS total_credit
     FROM journal_entry_lines jl
     INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
     INNER JOIN ledger_accounts la ON la.id = jl.ledger_account_id
     WHERE ${clauses.join(' AND ')}
     GROUP BY la.id, la.code, la.name, la.account_type, la.normal_balance
     ORDER BY la.code ASC`,
    params,
  );

  const legacyCountRes = await query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM student_fee_invoices WHERE accounting_status = 'legacy_unposted' AND status <> 'cancelled'`,
  );

  const bs = computeBalanceSheetStatement(
    rowsRes.rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      accountType: r.account_type,
      normalBalance: r.normal_balance,
      totalDebit: r.total_debit,
      totalCredit: r.total_credit,
    })),
  );

  const legacyUnpostedCount = legacyCountRes.rows[0]?.count ?? 0;

  return {
    accountingBasis: 'posted_gl' as const,
    asOf: effectiveTo,
    periodId: filters.periodId ?? null,
    periodCode,
    periodName,
    historicalLimitationNote:
      legacyUnpostedCount > 0
        ? `${legacyUnpostedCount} legacy_unposted invoice(s) exist outside the GL and are excluded. No opening equity or bridge journals have been fabricated.`
        : 'All balances derive strictly from posted journal entries without fabricated opening equity.',
    ...bs,
  };
}

// =============================================================================
// 5. FEE REVENUE REPORT (GL by Category & Account + Separate Legacy Totals)
// =============================================================================

export async function getFeeRevenueReport(filters: {
  from?: string;
  to?: string;
  periodId?: string;
}) {
  const { effectiveFrom, effectiveTo, periodCode, periodName } = await resolvePeriodBounds(
    filters.periodId,
    filters.from,
    filters.to,
  );

  const glClauses: string[] = [`je.status = 'posted'`, `la.account_type = 'revenue'`];
  const glParams: unknown[] = [];
  if (effectiveFrom) {
    glParams.push(effectiveFrom);
    glClauses.push(`je.entry_date >= $${glParams.length}::date`);
  }
  if (effectiveTo) {
    glParams.push(effectiveTo);
    glClauses.push(`je.entry_date <= $${glParams.length}::date`);
  }

  const legClauses: string[] = [`i.status <> 'cancelled'`, `i.accounting_status = 'legacy_unposted'`];
  const legParams: unknown[] = [];
  if (effectiveFrom) {
    legParams.push(effectiveFrom);
    legClauses.push(`i.issue_date >= $${legParams.length}::date`);
  }
  if (effectiveTo) {
    legParams.push(effectiveTo);
    legClauses.push(`i.issue_date <= $${legParams.length}::date`);
  }

  const [byAccountRes, byCategoryRes, legacyRes] = await Promise.all([
    query<{ code: string; name: string; debit: string; credit: string }>(
      `SELECT la.code, la.name,
              COALESCE(SUM(jl.debit_amount), 0)::NUMERIC(14,2)::text AS debit,
              COALESCE(SUM(jl.credit_amount), 0)::NUMERIC(14,2)::text AS credit
       FROM journal_entry_lines jl
       INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
       INNER JOIN ledger_accounts la ON la.id = jl.ledger_account_id
       WHERE ${glClauses.join(' AND ')}
       GROUP BY la.id, la.code, la.name
       ORDER BY la.code ASC`,
      glParams,
    ),
    query<{ category_name: string; ledger_code: string; debit: string; credit: string }>(
      `SELECT COALESCE(fc.name, 'Unassigned / General') AS category_name,
              la.code AS ledger_code,
              COALESCE(SUM(jl.debit_amount), 0)::NUMERIC(14,2)::text AS debit,
              COALESCE(SUM(jl.credit_amount), 0)::NUMERIC(14,2)::text AS credit
       FROM journal_entry_lines jl
       INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
       INNER JOIN ledger_accounts la ON la.id = jl.ledger_account_id
       LEFT JOIN fee_categories fc ON fc.id = jl.fee_category_id
       WHERE ${glClauses.join(' AND ')}
       GROUP BY fc.name, la.code
       ORDER BY category_name ASC, la.code ASC`,
      glParams,
    ),
    query<{ invoice_count: number; net_billed: string; collected: string; outstanding: string }>(
      `SELECT COUNT(*)::int AS invoice_count,
              COALESCE(SUM(i.net_amount), 0)::NUMERIC(14,2)::text AS net_billed,
              COALESCE(SUM(i.paid_amount), 0)::NUMERIC(14,2)::text AS collected,
              COALESCE(SUM(i.balance_amount), 0)::NUMERIC(14,2)::text AS outstanding
       FROM student_fee_invoices i
       WHERE ${legClauses.join(' AND ')}`,
      legParams,
    ),
  ]);

  let glTotalMinor = 0n;
  const byLedgerAccount = byAccountRes.rows.map((r) => {
    const net = toMinorUnits(r.credit) - toMinorUnits(r.debit);
    glTotalMinor += net;
    return {
      code: r.code,
      name: r.name,
      debit: r.debit,
      credit: r.credit,
      netRevenue: fromMinorUnits(net),
    };
  });

  const byCategory = byCategoryRes.rows.map((r) => ({
    categoryName: r.category_name,
    ledgerCode: r.ledger_code,
    debit: r.debit,
    credit: r.credit,
    netRevenue: fromMinorUnits(toMinorUnits(r.credit) - toMinorUnits(r.debit)),
  }));

  const leg = legacyRes.rows[0]!;
  return {
    accountingBasis: 'accrual_posted_gl_with_separate_legacy' as const,
    period: { from: effectiveFrom, to: effectiveTo, periodId: filters.periodId ?? null, periodCode, periodName },
    glTotalRevenue: fromMinorUnits(glTotalMinor),
    byLedgerAccount,
    byCategory,
    legacyUnpostedSeparate: {
      accountingBasis: 'legacy_unposted' as const,
      invoiceCount: leg.invoice_count,
      netBilled: leg.net_billed,
      collected: leg.collected,
      outstanding: leg.outstanding,
      note: 'Historical unposted operational invoices — do NOT add to Posted GL Fee Revenue.',
    },
  };
}

// =============================================================================
// 6. EXPENSE REPORT (Posted GL vs Approved Unpaid vs Pending Approval)
// =============================================================================

export async function getExpenseReport(filters: {
  from?: string;
  to?: string;
  periodId?: string;
  financialAccountId?: string;
  categoryId?: string;
}) {
  const { effectiveFrom, effectiveTo, periodCode, periodName } = await resolvePeriodBounds(
    filters.periodId,
    filters.from,
    filters.to,
  );

  const glClauses: string[] = [`je.status = 'posted'`, `la.account_type = 'expense'`];
  const glParams: unknown[] = [];
  if (effectiveFrom) {
    glParams.push(effectiveFrom);
    glClauses.push(`je.entry_date >= $${glParams.length}::date`);
  }
  if (effectiveTo) {
    glParams.push(effectiveTo);
    glClauses.push(`je.entry_date <= $${glParams.length}::date`);
  }
  if (filters.categoryId) {
    glParams.push(filters.categoryId);
    glClauses.push(`jl.expense_category_id = $${glParams.length}`);
  }
  if (filters.financialAccountId) {
    glParams.push(filters.financialAccountId);
    glClauses.push(
      `EXISTS (SELECT 1 FROM financial_account_transactions ft WHERE ft.journal_entry_id = je.id AND ft.financial_account_id = $${glParams.length})`,
    );
  }

  const vClauses: string[] = ['TRUE'];
  const vParams: unknown[] = [];
  if (effectiveFrom) {
    vParams.push(effectiveFrom);
    vClauses.push(`ev.expense_date >= $${vParams.length}::date`);
  }
  if (effectiveTo) {
    vParams.push(effectiveTo);
    vClauses.push(`ev.expense_date <= $${vParams.length}::date`);
  }
  if (filters.categoryId) {
    vParams.push(filters.categoryId);
    vClauses.push(`ev.category_id = $${vParams.length}`);
  }
  if (filters.financialAccountId) {
    vParams.push(filters.financialAccountId);
    vClauses.push(`ev.financial_account_id = $${vParams.length}`);
  }

  const faClauses: string[] = [
    `ft.source_type IN ('expense_payment', 'expense_reversal', 'reconciliation_adj')`,
    `EXISTS (
       SELECT 1 FROM journal_entry_lines jl
       INNER JOIN ledger_accounts la ON la.id = jl.ledger_account_id
       WHERE jl.journal_entry_id = ft.journal_entry_id AND la.account_type = 'expense'
     )`,
  ];
  const faParams: unknown[] = [];
  if (effectiveFrom) {
    faParams.push(effectiveFrom);
    faClauses.push(`ft.transaction_date >= $${faParams.length}::date`);
  }
  if (effectiveTo) {
    faParams.push(effectiveTo);
    faClauses.push(`ft.transaction_date <= $${faParams.length}::date`);
  }
  if (filters.financialAccountId) {
    faParams.push(filters.financialAccountId);
    faClauses.push(`ft.financial_account_id = $${faParams.length}::uuid`);
  }

  const [byLedgerRes, byCategoryRes, byFinAccountRes, voucherPipelineRes] = await Promise.all([
    query<{ code: string; name: string; debit: string; credit: string }>(
      `SELECT la.code, la.name,
              COALESCE(SUM(jl.debit_amount), 0)::NUMERIC(14,2)::text AS debit,
              COALESCE(SUM(jl.credit_amount), 0)::NUMERIC(14,2)::text AS credit
       FROM journal_entry_lines jl
       INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
       INNER JOIN ledger_accounts la ON la.id = jl.ledger_account_id
       WHERE ${glClauses.join(' AND ')}
       GROUP BY la.id, la.code, la.name
       ORDER BY la.code ASC`,
      glParams,
    ),
    query<{ category_name: string; ledger_code: string; debit: string; credit: string }>(
      `SELECT COALESCE(ec.name, 'Unassigned / Non-Voucher') AS category_name,
              la.code AS ledger_code,
              COALESCE(SUM(jl.debit_amount), 0)::NUMERIC(14,2)::text AS debit,
              COALESCE(SUM(jl.credit_amount), 0)::NUMERIC(14,2)::text AS credit
       FROM journal_entry_lines jl
       INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
       INNER JOIN ledger_accounts la ON la.id = jl.ledger_account_id
       LEFT JOIN expense_categories ec ON ec.id = jl.expense_category_id
       WHERE ${glClauses.join(' AND ')}
       GROUP BY ec.name, la.code
       ORDER BY category_name ASC, la.code ASC`,
      glParams,
    ),
    query<{ account_code: string; account_name: string; total_outflow: string; tx_count: number }>(
      `SELECT fa.code AS account_code, fa.name AS account_name,
              COALESCE(SUM(-ft.amount), 0)::NUMERIC(14,2)::text AS total_outflow,
              COUNT(*)::int AS tx_count
       FROM financial_account_transactions ft
       INNER JOIN financial_accounts fa ON fa.id = ft.financial_account_id
       WHERE ${faClauses.join(' AND ')}
       GROUP BY fa.id, fa.code, fa.name
       ORDER BY fa.code ASC`,
      faParams,
    ),
    query<{ status: string; voucher_count: number; total_amount: string }>(
      `SELECT ev.status, COUNT(*)::int AS voucher_count,
              COALESCE(SUM(ev.amount), 0)::NUMERIC(14,2)::text AS total_amount
       FROM expense_vouchers ev
       WHERE ${vClauses.join(' AND ')}
       GROUP BY ev.status`,
      vParams,
    ),
  ]);

  let glTotalMinor = 0n;
  const byLedgerAccount = byLedgerRes.rows.map((r) => {
    const net = toMinorUnits(r.debit) - toMinorUnits(r.credit);
    glTotalMinor += net;
    return {
      code: r.code,
      name: r.name,
      debit: r.debit,
      credit: r.credit,
      netExpense: fromMinorUnits(net),
    };
  });

  const pipeline = {
    pendingApprovalCount: 0,
    pendingApprovalAmount: '0.00',
    approvedUnpaidCount: 0,
    approvedUnpaidAmount: '0.00',
    paidCount: 0,
    paidAmount: '0.00',
    reversedCount: 0,
    reversedAmount: '0.00',
  };
  for (const r of voucherPipelineRes.rows) {
    if (r.status === 'pending_approval') {
      pipeline.pendingApprovalCount = r.voucher_count;
      pipeline.pendingApprovalAmount = r.total_amount;
    } else if (r.status === 'approved') {
      pipeline.approvedUnpaidCount = r.voucher_count;
      pipeline.approvedUnpaidAmount = r.total_amount;
    } else if (r.status === 'paid') {
      pipeline.paidCount = r.voucher_count;
      pipeline.paidAmount = r.total_amount;
    } else if (r.status === 'reversed') {
      pipeline.reversedCount = r.voucher_count;
      pipeline.reversedAmount = r.total_amount;
    }
  }

  return {
    accountingBasis: 'posted_gl_with_separate_pipeline' as const,
    period: { from: effectiveFrom, to: effectiveTo, periodId: filters.periodId ?? null, periodCode, periodName },
    glTotalPostedExpense: fromMinorUnits(glTotalMinor),
    byLedgerAccount,
    byCategory: byCategoryRes.rows.map((r) => ({
      categoryName: r.category_name,
      ledgerCode: r.ledger_code,
      debit: r.debit,
      credit: r.credit,
      netExpense: fromMinorUnits(toMinorUnits(r.debit) - toMinorUnits(r.credit)),
    })),
    byFinancialAccount: byFinAccountRes.rows.map((r) => ({
      accountCode: r.account_code,
      accountName: r.account_name,
      netPostedExpenseOutflow: r.total_outflow,
      transactionCount: r.tx_count,
    })),
    operationalVoucherPipeline: {
      ...pipeline,
      note: 'Approved unpaid vouchers and pending approval requests are NOT posted GL expenditure.',
    },
  };
}

// =============================================================================
// 7. RECEIVABLES & LIABILITIES (GL 1100/2100/2200/2300/5800 vs Sub-Ledger)
// =============================================================================

export async function getReceivablesAndLiabilitiesReport(filters: { asOf?: string }) {
  const asOf = filters.asOf ?? new Date().toISOString().slice(0, 10);

  const [glRes, glInvRes, legacyInvRes, unallocOpRes, walletOpRes, refundOpRes] = await Promise.all([
    query<{
      code: string;
      name: string;
      account_type: AccountType;
      normal_balance: NaturalBalanceSide;
      debit: string;
      credit: string;
    }>(
      `SELECT la.code, la.name, la.account_type, la.normal_balance,
              COALESCE(SUM(jl.debit_amount) FILTER (WHERE je.status = 'posted' AND je.entry_date <= $1::date), 0)::NUMERIC(14,2)::text AS debit,
              COALESCE(SUM(jl.credit_amount) FILTER (WHERE je.status = 'posted' AND je.entry_date <= $1::date), 0)::NUMERIC(14,2)::text AS credit
       FROM ledger_accounts la
       LEFT JOIN journal_entry_lines jl ON jl.ledger_account_id = la.id
       LEFT JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
       WHERE la.code IN ('1100', '2100', '2200', '2300', '5800')
       GROUP BY la.id, la.code, la.name, la.account_type, la.normal_balance`,
      [asOf],
    ),
    query<{ due_date: Date | string; balance_amount: string }>(
      `SELECT due_date, balance_amount::text
       FROM student_fee_invoices
       WHERE status <> 'cancelled'
         AND accounting_status = 'gl_posted'
         AND balance_amount > 0
         AND issue_date <= $1::date`,
      [asOf],
    ),
    query<{ due_date: Date | string; balance_amount: string }>(
      `SELECT due_date, balance_amount::text
       FROM student_fee_invoices
       WHERE status <> 'cancelled'
         AND accounting_status = 'legacy_unposted'
         AND balance_amount > 0
         AND issue_date <= $1::date`,
      [asOf],
    ),
    query<{ amount: string }>(
      `SELECT COALESCE(SUM(unallocated_amount) FILTER (WHERE status IN ('completed', 'partially_refunded')), 0)::NUMERIC(14,2)::text AS amount
       FROM fee_payments
       WHERE accounting_status = 'gl_posted'`,
    ),
    query<{ amount: string }>(
      `SELECT COALESCE(SUM(amount), 0)::NUMERIC(14,2)::text AS amount FROM credit_wallet_transactions`,
    ),
    query<{ pending_approval_amount: string; approved_amount: string }>(
      `SELECT
         COALESCE(SUM(refund_amount) FILTER (WHERE refund_status = 'pending_approval'), 0)::NUMERIC(14,2)::text AS pending_approval_amount,
         COALESCE(SUM(refund_amount) FILTER (WHERE refund_status = 'approved'), 0)::NUMERIC(14,2)::text AS approved_amount
       FROM finance_refunds`,
    ),
  ]);

  const glByCode = new Map<string, bigint>();
  for (const r of glRes.rows) {
    glByCode.set(
      r.code,
      computeNaturalBalanceMinor(r.normal_balance, toMinorUnits(r.debit), toMinorUnits(r.credit)),
    );
  }

  const glAging = aggregateReceivablesAging(
    glInvRes.rows.map((r) => ({ dueDate: dateStr(r.due_date), balanceAmount: r.balance_amount })),
    asOf,
  );
  const legacyAging = aggregateReceivablesAging(
    legacyInvRes.rows.map((r) => ({ dueDate: dateStr(r.due_date), balanceAmount: r.balance_amount })),
    asOf,
  );

  const gl1100 = glByCode.get('1100') ?? 0n;
  const gl2100 = glByCode.get('2100') ?? 0n;
  const gl2200 = glByCode.get('2200') ?? 0n;
  const gl2300 = glByCode.get('2300') ?? 0n;
  const gl5800 = glByCode.get('5800') ?? 0n;

  const opUnalloc = toMinorUnits(unallocOpRes.rows[0]?.amount ?? '0.00');
  const opWallet = toMinorUnits(walletOpRes.rows[0]?.amount ?? '0.00');
  const opRefundApproved = toMinorUnits(refundOpRes.rows[0]?.approved_amount ?? '0.00');
  const opRefundPending = toMinorUnits(refundOpRes.rows[0]?.pending_approval_amount ?? '0.00');

  return {
    asOf,
    glBalances: {
      source: 'journal_entry_lines' as const,
      accountsReceivable1100: fromMinorUnits(gl1100),
      unallocatedReceipts2100: fromMinorUnits(gl2100),
      studentCreditWallet2200: fromMinorUnits(gl2200),
      refundsPayable2300: fromMinorUnits(gl2300),
      reconciliationVariance5800: fromMinorUnits(gl5800),
    },
    receivablesAging: {
      glPostedInvoices: glAging,
      legacyUnpostedInvoices: legacyAging,
      note: 'Legacy unposted receivables are shown strictly separately and are NOT added to GL 1100.',
    },
    operationalComparisons: {
      source: 'operational_sub_ledger' as const,
      arGlPostedSubLedgerTotal: glAging.total,
      arVarianceVsGl1100: fromMinorUnits(toMinorUnits(glAging.total) - gl1100),
      unallocatedReceiptsSubLedger: fromMinorUnits(opUnalloc),
      unallocatedVarianceVsGl2100: fromMinorUnits(opUnalloc - gl2100),
      walletTransactionsSubLedger: fromMinorUnits(opWallet),
      walletVarianceVsGl2200: fromMinorUnits(opWallet - gl2200),
      refundsApprovedSubLedger: fromMinorUnits(opRefundApproved),
      refundsPendingApprovalNotPosted: fromMinorUnits(opRefundPending),
      refundsApprovedVarianceVsGl2300: fromMinorUnits(opRefundApproved - gl2300),
    },
  };
}

// =============================================================================
// 8. READ-ONLY FINANCIAL INTEGRITY DIAGNOSTICS (Zero Auto-Repair)
// =============================================================================

export async function runFinancialIntegrityDiagnostics() {
  const findings: DiagnosticFinding[] = [];

  const [
    unbalancedJournalsRes,
    missingInvoiceJeRes,
    missingPaymentJeRes,
    walletVsGlRes,
    refundMissingJeRes,
    reconAdjLinkRes,
    acctGlDriftRes,
    badFeeMappingRes,
    legacyCountRes,
  ] = await Promise.all([
    // 1. Posted journals with debit/credit imbalance
    query<{ id: string; entry_number: string; dr: string; cr: string }>(
      `SELECT je.id, je.entry_number,
              COALESCE(SUM(jl.debit_amount), 0)::NUMERIC(14,2)::text AS dr,
              COALESCE(SUM(jl.credit_amount), 0)::NUMERIC(14,2)::text AS cr
       FROM journal_entries je
       LEFT JOIN journal_entry_lines jl ON jl.journal_entry_id = je.id
       WHERE je.status = 'posted'
       GROUP BY je.id, je.entry_number
       HAVING COALESCE(SUM(jl.debit_amount), 0) <> COALESCE(SUM(jl.credit_amount), 0)
       LIMIT 100`,
    ),
    // 2. GL-posted invoices missing recognition journal link
    query<{ id: string; invoice_number: string }>(
      `SELECT i.id, i.invoice_number
       FROM student_fee_invoices i
       LEFT JOIN journal_entries je ON je.id = i.recognition_journal_entry_id
       WHERE i.accounting_status = 'gl_posted'
         AND (i.recognition_journal_entry_id IS NULL OR je.id IS NULL)
       LIMIT 100`,
    ),
    // 3. GL-posted payments missing journal or financial account transaction link
    query<{ id: string; receipt_number: string }>(
      `SELECT p.id, p.receipt_number
       FROM fee_payments p
       LEFT JOIN journal_entries je ON je.id = p.journal_entry_id
       LEFT JOIN financial_account_transactions ft
         ON ft.journal_entry_id = p.journal_entry_id AND ft.financial_account_id = p.financial_account_id
       WHERE p.accounting_status = 'gl_posted'
         AND (p.journal_entry_id IS NULL OR je.id IS NULL OR ft.id IS NULL)
       LIMIT 100`,
    ),
    // 4. Credit wallet sub-ledger total vs GL 2200 balance
    query<{ wallet_total: string; gl_2200: string }>(
      `SELECT
         (SELECT COALESCE(SUM(amount), 0)::NUMERIC(14,2)::text FROM credit_wallet_transactions) AS wallet_total,
         (SELECT COALESCE(SUM(jl.credit_amount - jl.debit_amount), 0)::NUMERIC(14,2)::text
          FROM journal_entry_lines jl
          INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
          INNER JOIN ledger_accounts la ON la.id = jl.ledger_account_id
          WHERE la.code = '2200') AS gl_2200`,
    ),
    // 5. Approved/paid refunds missing accrual or payout journals
    query<{ id: string; refund_number: string; refund_status: string }>(
      `SELECT id, refund_number, refund_status
       FROM finance_refunds
       WHERE (refund_status IN ('approved', 'paid') AND journal_entry_id IS NULL)
          OR (refund_status = 'paid' AND payout_journal_entry_id IS NULL)
       LIMIT 100`,
    ),
    // 6. Posted reconciliation adjustments with missing or mismatched journal/account tx links
    query<{ id: string; session_id: string }>(
      `SELECT ra.id, ra.session_id
       FROM reconciliation_adjustments ra
       LEFT JOIN journal_entries je ON je.id = ra.journal_entry_id
       LEFT JOIN financial_account_transactions ft ON ft.id = ra.account_transaction_id
       WHERE ra.status = 'posted'
         AND (ra.journal_entry_id IS NULL OR je.id IS NULL OR ra.account_transaction_id IS NULL OR ft.id IS NULL
              OR ft.journal_entry_id <> ra.journal_entry_id)
       LIMIT 100`,
    ),
    // 7. Financial account transaction sub-ledger vs linked GL account line sum (10xx)
    query<{ id: string; code: string; name: string; tx_sum: string; gl_sum: string }>(
      `SELECT fa.id, fa.code, fa.name,
              COALESCE((SELECT SUM(ft.amount) FROM financial_account_transactions ft WHERE ft.financial_account_id = fa.id), 0)::NUMERIC(14,2)::text AS tx_sum,
              COALESCE((SELECT SUM(jl.debit_amount - jl.credit_amount)
                        FROM journal_entry_lines jl
                        INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
                        WHERE jl.financial_account_id = fa.id AND jl.ledger_account_id = fa.ledger_account_id), 0)::NUMERIC(14,2)::text AS gl_sum
       FROM financial_accounts fa`,
    ),
    // 8. Active fee categories mapped to inactive or non-revenue ledger accounts
    query<{ id: string; name: string; code: string; account_type: string; is_active: boolean }>(
      `SELECT fc.id, fc.name, la.code, la.account_type, la.is_active
       FROM fee_categories fc
       INNER JOIN ledger_accounts la ON la.id = fc.ledger_account_id
       WHERE fc.status = 'active'
         AND (la.is_active = FALSE OR la.account_type <> 'revenue')`,
    ),
    // 9. Expected historical legacy_unposted counts (info only, NOT critical defects)
    query<{ inv_count: number; pay_count: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM student_fee_invoices WHERE accounting_status = 'legacy_unposted' AND status <> 'cancelled') AS inv_count,
         (SELECT COUNT(*)::int FROM fee_payments WHERE accounting_status = 'legacy_unposted') AS pay_count`,
    ),
  ]);

  for (const j of unbalancedJournalsRes.rows) {
    findings.push({
      id: `unbal-${j.id}`,
      code: 'JOURNAL_IMBALANCED',
      severity: 'critical',
      isLegacyExpected: false,
      targetType: 'journal_entry',
      targetReference: j.entry_number,
      explanation: `Posted journal ${j.entry_number} has debits ${j.dr} != credits ${j.cr}.`,
      recommendedInvestigation: 'Inspect journal_entry_lines and deferred balance constraint trigger immediately.',
    });
  }

  for (const inv of missingInvoiceJeRes.rows) {
    findings.push({
      id: `inv-je-${inv.id}`,
      code: 'GL_INVOICE_MISSING_JOURNAL',
      severity: 'critical',
      isLegacyExpected: false,
      targetType: 'student_fee_invoice',
      targetReference: inv.invoice_number,
      explanation: `GL-posted invoice ${inv.invoice_number} is missing a valid recognition journal entry.`,
      recommendedInvestigation: 'Verify recognition_journal_entry_id linkage and invoice creation logs.',
    });
  }

  for (const pay of missingPaymentJeRes.rows) {
    findings.push({
      id: `pay-je-${pay.id}`,
      code: 'GL_PAYMENT_MISSING_LINK',
      severity: 'critical',
      isLegacyExpected: false,
      targetType: 'fee_payment',
      targetReference: pay.receipt_number,
      explanation: `GL-posted payment ${pay.receipt_number} is missing a journal entry or matching financial account transaction.`,
      recommendedInvestigation: 'Verify fee_payments.journal_entry_id and financial_account_transactions linkage.',
    });
  }

  const wRow = walletVsGlRes.rows[0];
  if (wRow && toMinorUnits(wRow.wallet_total) !== toMinorUnits(wRow.gl_2200)) {
    findings.push({
      id: 'wallet-gl-drift',
      code: 'WALLET_GL_MISMATCH',
      severity: 'critical',
      isLegacyExpected: false,
      targetType: 'ledger_account',
      targetReference: '2200',
      explanation: `Operational wallet transaction sum (${wRow.wallet_total}) differs from posted GL 2200 balance (${wRow.gl_2200}).`,
      recommendedInvestigation: 'Compare credit_wallet_transactions against journal_entry_lines for account 2200.',
    });
  }

  for (const rf of refundMissingJeRes.rows) {
    findings.push({
      id: `refund-je-${rf.id}`,
      code: 'REFUND_MISSING_JOURNAL',
      severity: 'critical',
      isLegacyExpected: false,
      targetType: 'finance_refund',
      targetReference: rf.refund_number,
      explanation: `Refund ${rf.refund_number} in status '${rf.refund_status}' is missing its expected accrual or payout journal.`,
      recommendedInvestigation: 'Review approval execution logs for this refund record.',
    });
  }

  for (const adj of reconAdjLinkRes.rows) {
    findings.push({
      id: `recon-adj-${adj.id}`,
      code: 'RECON_ADJ_INCONSISTENT_LINK',
      severity: 'critical',
      isLegacyExpected: false,
      targetType: 'reconciliation_adjustment',
      targetReference: adj.id.slice(0, 8),
      explanation: `Posted reconciliation adjustment ${adj.id.slice(0, 8)} has missing or mismatched journal/account transaction links.`,
      recommendedInvestigation: `Inspect reconciliation session ${adj.session_id} and linked journal entry.`,
    });
  }

  for (const fa of acctGlDriftRes.rows) {
    if (toMinorUnits(fa.tx_sum) !== toMinorUnits(fa.gl_sum)) {
      findings.push({
        id: `fa-drift-${fa.id}`,
        code: 'FINANCIAL_ACCOUNT_GL_MISMATCH',
        severity: 'warning',
        isLegacyExpected: false,
        targetType: 'financial_account',
        targetReference: `${fa.code} (${fa.name})`,
        explanation: `Signed account transaction sum (${fa.tx_sum}) differs from tagged GL lines (${fa.gl_sum}).`,
        recommendedInvestigation: 'Check whether any manual journal posted to this account ledger omitted financial_account_id.',
      });
    }
  }

  for (const fm of badFeeMappingRes.rows) {
    findings.push({
      id: `fee-map-${fm.id}`,
      code: 'INVALID_FEE_LEDGER_MAPPING',
      severity: 'warning',
      isLegacyExpected: false,
      targetType: 'fee_category',
      targetReference: fm.name,
      explanation: `Active fee category '${fm.name}' is mapped to ${fm.code} (type=${fm.account_type}, active=${fm.is_active}).`,
      recommendedInvestigation: 'Update the fee category mapping to an active revenue ledger account.',
    });
  }

  const leg = legacyCountRes.rows[0];
  if (leg && (leg.inv_count > 0 || leg.pay_count > 0)) {
    findings.push({
      id: 'legacy-unposted-info',
      code: 'LEGACY_UNPOSTED_ISOLATED',
      severity: 'info',
      isLegacyExpected: true,
      targetType: 'cutover_scope',
      targetReference: 'legacy_unposted',
      explanation: `${leg.inv_count} historical invoice(s) and ${leg.pay_count} payment(s) remain isolated as legacy_unposted and are excluded from posted GL statements.`,
      recommendedInvestigation: 'Expected historical state. No repair performed; address only via an approved future cutover/bridge plan.',
    });
  }

  return {
    checkedAt: new Date().toISOString(),
    readOnly: true as const,
    autoRepairPerformed: false as const,
    summary: summarizeDiagnosticFindings(findings),
    findings,
  };
}

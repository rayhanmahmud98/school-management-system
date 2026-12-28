import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { minorUnitsToNumber, subtractMoney, toMinorUnits } from '../lib/money.ts';
import { createInvoiceTx } from './financeRepository.ts';
import { writeAuditLog } from './userRepository.ts';

export interface LibraryMeta {
  actorUserId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

function money(n: number | string): number {
  return minorUnitsToNumber(toMinorUnits(n));
}

function dateStr(v: Date | string | null): string {
  if (!v) return '';
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(laterIso: string, earlierIso: string): number {
  const a = Date.parse(`${laterIso}T00:00:00Z`);
  const b = Date.parse(`${earlierIso}T00:00:00Z`);
  return Math.max(0, Math.floor((a - b) / 86_400_000));
}

export function buildLibraryOwnershipClause(role: string, paramIdx: number, loanAlias = 'l'): string | null {
  if (role === 'student') {
    return `EXISTS (SELECT 1 FROM students st WHERE st.id = ${loanAlias}.student_id AND st.user_id = $${paramIdx})`;
  }
  if (role === 'parent') {
    return `EXISTS (
      SELECT 1 FROM student_guardians sg
      INNER JOIN guardians g ON g.id = sg.guardian_id
      WHERE sg.student_id = ${loanAlias}.student_id AND g.user_id = $${paramIdx}
    )`;
  }
  return null;
}

export async function getLibrarySettings() {
  const res = await query(`SELECT * FROM library_settings WHERE id = 1`);
  const r = res.rows[0] as Record<string, unknown> | undefined;
  if (!r) throw new AppError(503, 'SCHEMA_NOT_READY', 'Library settings not initialized.');
  return {
    libraryName: String(r.library_name),
    openingHours: (r.opening_hours as string | null) ?? null,
    contactEmail: (r.contact_email as string | null) ?? null,
    contactPhone: (r.contact_phone as string | null) ?? null,
    studentMaxBooks: Number(r.student_max_books),
    staffMaxBooks: Number(r.staff_max_books),
    studentLoanDays: Number(r.student_loan_days),
    staffLoanDays: Number(r.staff_loan_days),
    maxRenewals: Number(r.max_renewals),
    gracePeriodDays: Number(r.grace_period_days),
    dailyLateFee: Number(r.daily_late_fee),
    maxLateFee: Number(r.max_late_fee),
    defaultLostCharge: Number(r.default_lost_charge),
    defaultDamageCharge: Number(r.default_damage_charge),
    blockOnOverdue: Boolean(r.block_on_overdue),
    reservationHoldDays: Number(r.reservation_hold_days),
  };
}

export async function updateLibrarySettings(
  input: Awaited<ReturnType<typeof getLibrarySettings>>,
  meta: LibraryMeta,
) {
  return withTransaction(async (client) => {
    await client.query(
      `UPDATE library_settings SET
         library_name = $1, opening_hours = $2, contact_email = $3, contact_phone = $4,
         student_max_books = $5, staff_max_books = $6, student_loan_days = $7, staff_loan_days = $8,
         max_renewals = $9, grace_period_days = $10, daily_late_fee = $11, max_late_fee = $12,
         default_lost_charge = $13, default_damage_charge = $14, block_on_overdue = $15,
         reservation_hold_days = $16, updated_by = $17, updated_at = NOW()
       WHERE id = 1`,
      [
        input.libraryName,
        input.openingHours,
        input.contactEmail,
        input.contactPhone,
        input.studentMaxBooks,
        input.staffMaxBooks,
        input.studentLoanDays,
        input.staffLoanDays,
        input.maxRenewals,
        input.gracePeriodDays,
        money(input.dailyLateFee),
        money(input.maxLateFee),
        money(input.defaultLostCharge),
        money(input.defaultDamageCharge),
        input.blockOnOverdue,
        input.reservationHoldDays,
        meta.actorUserId,
      ],
    );
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'library_settings_updated',
      targetType: 'library_settings',
      targetId: '1',
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { dailyLateFee: input.dailyLateFee, studentMaxBooks: input.studentMaxBooks },
    });
  });
}

export async function listLibraryRefs() {
  const [categories, authors, publishers, languages, locations] = await Promise.all([
    query(`SELECT id, name, code, description FROM library_categories WHERE status = 'active' ORDER BY LOWER(name) ASC`),
    query(`SELECT id, full_name, biography FROM library_authors WHERE status = 'active' ORDER BY LOWER(full_name) ASC`),
    query(`SELECT id, name, website FROM library_publishers WHERE status = 'active' ORDER BY LOWER(name) ASC`),
    query(`SELECT id, name, code FROM library_languages WHERE status = 'active' ORDER BY LOWER(name) ASC`),
    query(`SELECT id, name, shelf_code, floor_label, description FROM library_locations WHERE status = 'active' ORDER BY LOWER(shelf_code) ASC`),
  ]);
  return {
    categories: categories.rows,
    authors: authors.rows,
    publishers: publishers.rows,
    languages: languages.rows,
    locations: locations.rows,
  };
}

export async function listBooks(filters: {
  search?: string;
  categoryId?: string;
  authorId?: string;
  languageId?: string;
  includeArchived: boolean;
  sortBy: 'title' | 'publication_year' | 'created_at';
  sortDir: 'asc' | 'desc';
  page: number;
  pageSize: number;
}) {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (!filters.includeArchived) clauses.push(`b.status = 'active'`);
  if (filters.categoryId) {
    params.push(filters.categoryId);
    clauses.push(`b.category_id = $${params.length}`);
  }
  if (filters.authorId) {
    params.push(filters.authorId);
    clauses.push(`b.author_id = $${params.length}`);
  }
  if (filters.languageId) {
    params.push(filters.languageId);
    clauses.push(`b.language_id = $${params.length}`);
  }
  if (filters.search) {
    params.push(`%${filters.search}%`);
    clauses.push(
      `(b.title ILIKE $${params.length} OR COALESCE(b.isbn, '') ILIKE $${params.length} OR COALESCE(a.full_name, '') ILIKE $${params.length})`,
    );
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const sortCol =
    filters.sortBy === 'publication_year'
      ? 'b.publication_year'
      : filters.sortBy === 'created_at'
        ? 'b.created_at'
        : 'LOWER(b.title)';
  const sortDir = filters.sortDir === 'desc' ? 'DESC' : 'ASC';

  const countRes = await query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM library_books b
     LEFT JOIN library_authors a ON a.id = b.author_id
     ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;
  const rows = await query<{
    id: string;
    title: string;
    isbn: string | null;
    edition: string | null;
    publication_year: number | null;
    status: string;
    author_name: string | null;
    publisher_name: string | null;
    category_name: string | null;
    language_name: string | null;
    shelf_code: string | null;
    total_copies: number;
    available_copies: number;
  }>(
    `SELECT b.id, b.title, b.isbn, b.edition, b.publication_year, b.status,
            a.full_name AS author_name, p.name AS publisher_name,
            c.name AS category_name, lg.name AS language_name, loc.shelf_code,
            (SELECT COUNT(*)::int FROM library_book_copies cp WHERE cp.book_id = b.id) AS total_copies,
            (SELECT COUNT(*)::int FROM library_book_copies cp WHERE cp.book_id = b.id AND cp.status = 'available') AS available_copies
     FROM library_books b
     LEFT JOIN library_authors a ON a.id = b.author_id
     LEFT JOIN library_publishers p ON p.id = b.publisher_id
     LEFT JOIN library_categories c ON c.id = b.category_id
     LEFT JOIN library_languages lg ON lg.id = b.language_id
     LEFT JOIN library_locations loc ON loc.id = b.default_location_id
     ${whereSql}
     ORDER BY ${sortCol} ${sortDir} NULLS LAST
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
  );

  return {
    total,
    page: filters.page,
    pageSize: filters.pageSize,
    items: rows.rows.map((r) => ({
      id: r.id,
      title: r.title,
      isbn: r.isbn,
      edition: r.edition,
      publicationYear: r.publication_year,
      status: r.status,
      authorName: r.author_name,
      publisherName: r.publisher_name,
      categoryName: r.category_name,
      languageName: r.language_name,
      shelfCode: r.shelf_code,
      totalCopies: r.total_copies,
      availableCopies: r.available_copies,
    })),
  };
}

export async function getBookDetail(bookId: string) {
  const bookRes = await query(
    `SELECT b.*, a.full_name AS author_name, p.name AS publisher_name,
            c.name AS category_name, lg.name AS language_name, loc.shelf_code, loc.name AS location_name
     FROM library_books b
     LEFT JOIN library_authors a ON a.id = b.author_id
     LEFT JOIN library_publishers p ON p.id = b.publisher_id
     LEFT JOIN library_categories c ON c.id = b.category_id
     LEFT JOIN library_languages lg ON lg.id = b.language_id
     LEFT JOIN library_locations loc ON loc.id = b.default_location_id
     WHERE b.id = $1`,
    [bookId],
  );
  if (!bookRes.rows[0]) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found.');

  const copiesRes = await query(
    `SELECT cp.id, cp.accession_number, cp.status, cp.purchase_date::text, cp.purchase_price,
            cp.condition_notes, loc.id AS location_id, loc.shelf_code, loc.name AS location_name
     FROM library_book_copies cp
     LEFT JOIN library_locations loc ON loc.id = cp.location_id
     WHERE cp.book_id = $1
     ORDER BY LOWER(cp.accession_number) ASC`,
    [bookId],
  );

  return { book: bookRes.rows[0], copies: copiesRes.rows };
}

export async function registerBookCopy(
  input: {
    bookId: string;
    accessionNumber: string;
    locationId: string | null;
    purchaseDate: string | null;
    purchasePrice: number | null | undefined;
    conditionNotes: string | null;
  },
  meta: LibraryMeta,
) {
  return withTransaction(async (client) => {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO library_book_copies (
         book_id, accession_number, location_id, purchase_date, purchase_price, condition_notes, status, created_by
       ) VALUES ($1, $2, $3, $4::date, $5, $6, 'available', $7) RETURNING id`,
      [
        input.bookId,
        input.accessionNumber,
        input.locationId,
        input.purchaseDate,
        input.purchasePrice ?? null,
        input.conditionNotes,
        meta.actorUserId,
      ],
    );
    const copyId = ins.rows[0]!.id;
    await client.query(
      `INSERT INTO library_inventory_adjustments (
         copy_id, action_type, new_status, new_location_id, reason, acted_by
       ) VALUES ($1, 'registration', 'available', $2, 'Initial copy registration', $3)`,
      [copyId, input.locationId, meta.actorUserId],
    );
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'library_copy_registered',
      targetType: 'library_book_copy',
      targetId: copyId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { bookId: input.bookId, accessionNumber: input.accessionNumber },
    });
    return copyId;
  });
}

export async function adjustBookCopy(
  copyId: string,
  input: {
    actionType: 'status_change' | 'shelf_transfer';
    newStatus?: string;
    newLocationId: string | null;
    reason: string;
  },
  meta: LibraryMeta,
) {
  return withTransaction(async (client) => {
    const curRes = await client.query<{ status: string; location_id: string | null }>(
      `SELECT status, location_id FROM library_book_copies WHERE id = $1 FOR UPDATE`,
      [copyId],
    );
    const cur = curRes.rows[0];
    if (!cur) throw new AppError(404, 'COPY_NOT_FOUND', 'Book copy not found.');
    if (input.actionType === 'status_change') {
      if (!input.newStatus) throw new AppError(400, 'STATUS_REQUIRED', 'Specify a new copy status.');
      if (cur.status === 'issued' && input.newStatus === 'available') {
        throw new AppError(409, 'COPY_CURRENTLY_ISSUED', 'Return the active loan instead of manually marking issued copy available.');
      }
      await client.query(
        `UPDATE library_book_copies SET status = $2, updated_at = NOW() WHERE id = $1`,
        [copyId, input.newStatus],
      );
      await client.query(
        `INSERT INTO library_inventory_adjustments (
           copy_id, action_type, previous_status, new_status, reason, acted_by
         ) VALUES ($1, 'status_change', $2, $3, $4, $5)`,
        [copyId, cur.status, input.newStatus, input.reason, meta.actorUserId],
      );
    } else {
      await client.query(
        `UPDATE library_book_copies SET location_id = $2, updated_at = NOW() WHERE id = $1`,
        [copyId, input.newLocationId],
      );
      await client.query(
        `INSERT INTO library_inventory_adjustments (
           copy_id, action_type, previous_location_id, new_location_id, reason, acted_by
         ) VALUES ($1, 'shelf_transfer', $2, $3, $4, $5)`,
        [copyId, cur.location_id, input.newLocationId, input.reason, meta.actorUserId],
      );
    }
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: `library_copy_${input.actionType}`,
      targetType: 'library_book_copy',
      targetId: copyId,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { reason: input.reason, newStatus: input.newStatus ?? null },
    });
  });
}

export async function issueBookCopy(
  input: {
    copyId: string;
    borrowerType: 'student' | 'staff';
    studentId: string | null;
    staffId: string | null;
    issueDate: string;
    dueDate?: string;
    notes: string | null;
  },
  meta: LibraryMeta,
) {
  return withTransaction(async (client) => {
    const settingsRes = await client.query(`SELECT * FROM library_settings WHERE id = 1`);
    const st = settingsRes.rows[0] as Record<string, unknown>;
    const maxBooks = Number(input.borrowerType === 'student' ? st.student_max_books : st.staff_max_books);
    const defaultLoanDays = Number(input.borrowerType === 'student' ? st.student_loan_days : st.staff_loan_days);
    const blockOnOverdue = Boolean(st.block_on_overdue);

    // Concurrency-safe row lock on physical copy.
    const copyRes = await client.query<{ id: string; book_id: string; status: string; accession_number: string }>(
      `SELECT id, book_id, status, accession_number FROM library_book_copies WHERE id = $1 FOR UPDATE`,
      [input.copyId],
    );
    const copy = copyRes.rows[0];
    if (!copy) throw new AppError(404, 'COPY_NOT_FOUND', 'Book copy not found.');
    if (copy.status !== 'available' && copy.status !== 'reserved') {
      throw new AppError(
        409,
        'COPY_UNAVAILABLE',
        `Copy ${copy.accession_number} cannot be issued because its status is "${copy.status}".`,
      );
    }

    // Advisory lock per borrower to serialize borrowing limit checks.
    const borrowerKey = input.borrowerType === 'student' ? `student:${input.studentId}` : `staff:${input.staffId}`;
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`lib_borrow:${borrowerKey}`]);

    const borrowerCol = input.borrowerType === 'student' ? 'student_id' : 'staff_id';
    const borrowerId = input.borrowerType === 'student' ? input.studentId : input.staffId;

    const activeCountRes = await client.query<{ cnt: number; overdue_cnt: number }>(
      `SELECT
         COUNT(*)::int AS cnt,
         COUNT(*) FILTER (WHERE due_date < CURRENT_DATE)::int AS overdue_cnt
       FROM library_loans
       WHERE status = 'issued' AND ${borrowerCol} = $1`,
      [borrowerId],
    );
    const active = activeCountRes.rows[0]!;
    if (active.cnt >= maxBooks) {
      throw new AppError(
        409,
        'BORROW_LIMIT_EXCEEDED',
        `Borrower has reached the maximum borrowing limit of ${maxBooks} book(s).`,
      );
    }
    if (blockOnOverdue && active.overdue_cnt > 0) {
      throw new AppError(
        409,
        'BORROWER_HAS_OVERDUE',
        'Borrower has overdue books and cannot borrow until returned.',
      );
    }

    // Check if copy is reserved specifically for someone else.
    if (copy.status === 'reserved') {
      const rsv = await client.query<{ id: string; student_id: string | null; staff_id: string | null }>(
        `SELECT id, student_id, staff_id FROM library_reservations
         WHERE assigned_copy_id = $1 AND status = 'ready' LIMIT 1`,
        [copy.id],
      );
      if (rsv.rows[0]) {
        const matches =
          (input.borrowerType === 'student' && rsv.rows[0].student_id === input.studentId) ||
          (input.borrowerType === 'staff' && rsv.rows[0].staff_id === input.staffId);
        if (!matches) {
          throw new AppError(409, 'COPY_RESERVED', 'This copy is reserved for another borrower.');
        }
        await client.query(
          `UPDATE library_reservations SET status = 'fulfilled', fulfilled_at = NOW() WHERE id = $1`,
          [rsv.rows[0].id],
        );
      }
    }

    const dueDate = input.dueDate && input.dueDate >= input.issueDate
      ? input.dueDate
      : addDays(input.issueDate, defaultLoanDays);

    const loanIns = await client.query<{ id: string }>(
      `INSERT INTO library_loans (
         copy_id, book_id, borrower_type, student_id, staff_id, issue_date, due_date, status, issued_by, notes
       ) VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, 'issued', $8, $9) RETURNING id`,
      [
        copy.id,
        copy.book_id,
        input.borrowerType,
        input.studentId,
        input.staffId,
        input.issueDate,
        dueDate,
        meta.actorUserId,
        input.notes,
      ],
    );

    await client.query(`UPDATE library_book_copies SET status = 'issued', updated_at = NOW() WHERE id = $1`, [
      copy.id,
    ]);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'library_book_issued',
      targetType: 'library_loan',
      targetId: loanIns.rows[0]!.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { accessionNumber: copy.accession_number, borrowerType: input.borrowerType, borrowerId, dueDate },
    });

    return { loanId: loanIns.rows[0]!.id, dueDate };
  });
}

export async function returnBookLoan(
  loanId: string,
  input: {
    returnDate: string;
    outcome: 'returned' | 'lost' | 'damaged';
    returnCondition: string | null;
    damageCharge?: number;
    remarks: string | null;
  },
  meta: LibraryMeta,
) {
  return withTransaction(async (client) => {
    const loanRes = await client.query<{
      id: string;
      copy_id: string;
      book_id: string;
      borrower_type: 'student' | 'staff';
      student_id: string | null;
      staff_id: string | null;
      due_date: Date | string;
      status: string;
    }>(
      `SELECT id, copy_id, book_id, borrower_type, student_id, staff_id, due_date, status
       FROM library_loans WHERE id = $1 FOR UPDATE`,
      [loanId],
    );
    const loan = loanRes.rows[0];
    if (!loan) throw new AppError(404, 'LOAN_NOT_FOUND', 'Loan record not found.');
    if (loan.status !== 'issued') {
      throw new AppError(409, 'LOAN_ALREADY_CLOSED', 'This loan has already been returned or closed.');
    }

    const stRes = await client.query(`SELECT * FROM library_settings WHERE id = 1`);
    const st = stRes.rows[0] as Record<string, unknown>;
    const graceDays = Number(st.grace_period_days);
    const dailyFee = Number(st.daily_late_fee);
    const maxLateFee = Number(st.max_late_fee);
    const defaultLost = Number(st.default_lost_charge);
    const defaultDamage = Number(st.default_damage_charge);
    const holdDays = Number(st.reservation_hold_days);

    const lateRaw = daysBetween(input.returnDate, dateStr(loan.due_date));
    const chargeableLateDays = Math.max(0, lateRaw - graceDays);
    const lateFeeAmount =
      chargeableLateDays > 0 && dailyFee > 0
        ? money(Math.min(maxLateFee, chargeableLateDays * dailyFee))
        : 0;

    await client.query(
      `UPDATE library_loans
       SET status = $2, return_date = $3::date, received_by = $4,
           return_condition = $5, late_days = $6, return_remarks = $7, updated_at = NOW()
       WHERE id = $1`,
      [
        loan.id,
        input.outcome,
        input.returnDate,
        meta.actorUserId,
        input.returnCondition,
        lateRaw,
        input.remarks,
      ],
    );

    let assessedFineTotal = 0;
    if (lateFeeAmount > 0) {
      await client.query(
        `INSERT INTO library_fines (loan_id, borrower_type, student_id, staff_id, fine_type, amount, reason, assessed_by)
         VALUES ($1, $2, $3, $4, 'late_return', $5, $6, $7)`,
        [
          loan.id,
          loan.borrower_type,
          loan.student_id,
          loan.staff_id,
          lateFeeAmount,
          `Late return (${lateRaw} days late, ${chargeableLateDays} chargeable after grace)`,
          meta.actorUserId,
        ],
      );
      assessedFineTotal += lateFeeAmount;
    }

    if (input.outcome === 'lost' || input.outcome === 'damaged') {
      const charge =
        input.damageCharge !== undefined && input.damageCharge > 0
          ? money(input.damageCharge)
          : input.outcome === 'lost'
            ? money(defaultLost)
            : money(defaultDamage);
      if (charge > 0) {
        await client.query(
          `INSERT INTO library_fines (loan_id, borrower_type, student_id, staff_id, fine_type, amount, reason, assessed_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            loan.id,
            loan.borrower_type,
            loan.student_id,
            loan.staff_id,
            input.outcome === 'lost' ? 'lost_book' : 'damage',
            charge,
            input.remarks ?? `Book marked ${input.outcome} on return`,
            meta.actorUserId,
          ],
        );
        assessedFineTotal += charge;
      }
    }

    // Update physical copy status & promote next queued reservation if returned cleanly.
    let nextCopyStatus: string = input.outcome === 'lost' ? 'lost' : input.outcome === 'damaged' ? 'damaged' : 'available';
    if (nextCopyStatus === 'available') {
      const nextRsv = await client.query<{ id: string }>(
        `SELECT id FROM library_reservations
         WHERE book_id = $1 AND status = 'queued'
         ORDER BY reserved_at ASC LIMIT 1 FOR UPDATE`,
        [loan.book_id],
      );
      if (nextRsv.rows[0]) {
        nextCopyStatus = 'reserved';
        await client.query(
          `UPDATE library_reservations
           SET status = 'ready', assigned_copy_id = $2, expires_at = NOW() + ($3::text || ' days')::interval
           WHERE id = $1`,
          [nextRsv.rows[0].id, loan.copy_id, holdDays],
        );
      }
    }

    await client.query(`UPDATE library_book_copies SET status = $2, updated_at = NOW() WHERE id = $1`, [
      loan.copy_id,
      nextCopyStatus,
    ]);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: `library_book_${input.outcome}`,
      targetType: 'library_loan',
      targetId: loan.id,
      severity: input.outcome === 'returned' ? 'info' : 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { lateDays: lateRaw, assessedFineTotal, nextCopyStatus },
    });

    return { lateDays: lateRaw, assessedFineTotal: money(assessedFineTotal), nextCopyStatus };
  });
}

export async function renewBookLoan(loanId: string, reason: string | null, meta: LibraryMeta) {
  return withTransaction(async (client) => {
    const loanRes = await client.query<{
      id: string;
      book_id: string;
      borrower_type: 'student' | 'staff';
      due_date: Date | string;
      renewal_count: number;
      status: string;
    }>(`SELECT id, book_id, borrower_type, due_date, renewal_count, status FROM library_loans WHERE id = $1 FOR UPDATE`, [
      loanId,
    ]);
    const loan = loanRes.rows[0];
    if (!loan) throw new AppError(404, 'LOAN_NOT_FOUND', 'Loan record not found.');
    if (loan.status !== 'issued') {
      throw new AppError(409, 'LOAN_NOT_ACTIVE', 'Only currently issued books can be renewed.');
    }

    const stRes = await client.query(`SELECT * FROM library_settings WHERE id = 1`);
    const st = stRes.rows[0] as Record<string, unknown>;
    const maxRenewals = Number(st.max_renewals);
    const loanDays = Number(loan.borrower_type === 'student' ? st.student_loan_days : st.staff_loan_days);

    if (loan.renewal_count >= maxRenewals) {
      throw new AppError(409, 'RENEWAL_LIMIT_REACHED', `Maximum renewal limit (${maxRenewals}) reached.`);
    }

    const qRes = await client.query(
      `SELECT id FROM library_reservations WHERE book_id = $1 AND status = 'queued' LIMIT 1`,
      [loan.book_id],
    );
    if (qRes.rows[0]) {
      throw new AppError(409, 'BOOK_RESERVED_BY_OTHER', 'Cannot renew while another borrower is waiting in the reservation queue.');
    }

    const prevDue = dateStr(loan.due_date);
    const newDue = addDays(prevDue, loanDays);

    await client.query(
      `UPDATE library_loans SET due_date = $2::date, renewal_count = renewal_count + 1, updated_at = NOW() WHERE id = $1`,
      [loan.id, newDue],
    );
    await client.query(
      `INSERT INTO library_loan_renewals (loan_id, previous_due_date, new_due_date, reason, renewed_by)
       VALUES ($1, $2::date, $3::date, $4, $5)`,
      [loan.id, prevDue, newDue, reason, meta.actorUserId],
    );
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'library_loan_renewed',
      targetType: 'library_loan',
      targetId: loan.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { previousDueDate: prevDue, newDueDate: newDue },
    });
    return { newDueDate: newDue };
  });
}

export async function forwardFineToFinance(fineId: string, dueDate: string, meta: LibraryMeta) {
  return withTransaction(async (client) => {
    const fRes = await client.query<{
      id: string;
      borrower_type: string;
      student_id: string | null;
      fine_type: string;
      amount: string;
      waived_amount: string;
      status: string;
      reason: string;
    }>(`SELECT * FROM library_fines WHERE id = $1 FOR UPDATE`, [fineId]);
    const fine = fRes.rows[0];
    if (!fine) throw new AppError(404, 'FINE_NOT_FOUND', 'Library fine not found.');
    if (fine.borrower_type !== 'student' || !fine.student_id) {
      throw new AppError(400, 'FINANCE_STUDENT_ONLY', 'Only student fines can be invoiced through student fee invoicing.');
    }
    if (fine.status !== 'assessed') {
      throw new AppError(409, 'FINE_NOT_INVOICEABLE', `Fine is already "${fine.status}".`);
    }
    const netStr = subtractMoney(fine.amount, fine.waived_amount);
    const netMinor = toMinorUnits(netStr);
    if (netMinor <= 0n) {
      throw new AppError(400, 'ZERO_FINE_AMOUNT', 'Waived fine has zero remaining balance.');
    }
    const netAmount = minorUnitsToNumber(netMinor);

    const enrollRes = await client.query<{ academic_year_id: string; class_id: string }>(
      `SELECT sec.academic_year_id, sec.class_id
       FROM student_enrollments e
       INNER JOIN class_sections sec ON sec.id = e.section_id
       WHERE e.student_id = $1 AND e.is_current = TRUE LIMIT 1`,
      [fine.student_id],
    );
    if (!enrollRes.rows[0]) {
      throw new AppError(400, 'STUDENT_NOT_PLACED', 'Student has no active placement for invoicing.');
    }

    const today = new Date().toISOString().slice(0, 10);
    const inv = await createInvoiceTx(
      client,
      {
        studentId: fine.student_id,
        academicYearId: enrollRes.rows[0].academic_year_id,
        classId: enrollRes.rows[0].class_id,
        billingPeriod: `LIB-FINE-${fine.id.slice(0, 8)}`,
        issueDate: today,
        dueDate: dueDate >= today ? dueDate : today,
        notes: `Library fine assessment: ${fine.reason}`,
        items: [{ categoryId: null, description: `Library Fine (${fine.fine_type.replace(/_/g, ' ')})`, amount: netAmount }],
      },
      meta,
    );

    await client.query(
      `UPDATE library_fines SET status = 'invoiced', finance_invoice_id = $2, updated_at = NOW() WHERE id = $1`,
      [fineId, inv.id],
    );
    return { invoiceId: inv.id, invoiceNumber: inv.invoiceNumber };
  });
}

export async function getLibraryReports() {
  const [countsRes, categoryRes, popularRes, todayRes] = await Promise.all([
    query<{
      total_titles: number;
      total_copies: number;
      available_copies: number;
      issued_copies: number;
      lost_damaged_copies: number;
      overdue_loans: number;
      total_fines_assessed: string;
      total_fines_waived: string;
    }>(
      `SELECT
         (SELECT COUNT(*)::int FROM library_books WHERE status = 'active') AS total_titles,
         (SELECT COUNT(*)::int FROM library_book_copies) AS total_copies,
         (SELECT COUNT(*)::int FROM library_book_copies WHERE status = 'available') AS available_copies,
         (SELECT COUNT(*)::int FROM library_book_copies WHERE status = 'issued') AS issued_copies,
         (SELECT COUNT(*)::int FROM library_book_copies WHERE status IN ('lost', 'damaged')) AS lost_damaged_copies,
         (SELECT COUNT(*)::int FROM library_loans WHERE status = 'issued' AND due_date < CURRENT_DATE) AS overdue_loans,
         (SELECT COALESCE(SUM(amount), 0)::text FROM library_fines) AS total_fines_assessed,
         (SELECT COALESCE(SUM(waived_amount), 0)::text FROM library_fines) AS total_fines_waived`,
    ),
    query<{ category_name: string; book_count: number; copy_count: number }>(
      `SELECT COALESCE(c.name, 'Uncategorized') AS category_name,
              COUNT(DISTINCT b.id)::int AS book_count,
              COUNT(cp.id)::int AS copy_count
       FROM library_books b
       LEFT JOIN library_categories c ON c.id = b.category_id
       LEFT JOIN library_book_copies cp ON cp.book_id = b.id
       WHERE b.status = 'active'
       GROUP BY COALESCE(c.name, 'Uncategorized')
       ORDER BY copy_count DESC`,
    ),
    query<{ title: string; loan_count: number }>(
      `SELECT b.title, COUNT(l.id)::int AS loan_count
       FROM library_loans l
       INNER JOIN library_books b ON b.id = l.book_id
       GROUP BY b.id, b.title
       ORDER BY loan_count DESC
       LIMIT 10`,
    ),
    query<{ issued_today: number; returned_today: number }>(
      `SELECT
         COUNT(*) FILTER (WHERE issue_date = CURRENT_DATE)::int AS issued_today,
         COUNT(*) FILTER (WHERE return_date = CURRENT_DATE)::int AS returned_today
       FROM library_loans`,
    ),
  ]);

  const c = countsRes.rows[0]!;
  return {
    summary: {
      totalTitles: c.total_titles,
      totalCopies: c.total_copies,
      availableCopies: c.available_copies,
      issuedCopies: c.issued_copies,
      lostDamagedCopies: c.lost_damaged_copies,
      overdueLoans: c.overdue_loans,
      totalFinesAssessed: Number(c.total_fines_assessed),
      totalFinesWaived: Number(c.total_fines_waived),
      issuedToday: todayRes.rows[0]?.issued_today ?? 0,
      returnedToday: todayRes.rows[0]?.returned_today ?? 0,
    },
    byCategory: categoryRes.rows,
    popularBooks: popularRes.rows,
  };
}

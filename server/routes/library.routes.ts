import { Router, type Request } from 'express';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  adjustCopySchema,
  bulkImportBooksSchema,
  createBookSchema,
  createCopySchema,
  createLibraryAuthorSchema,
  createLibraryCategorySchema,
  createLibraryLanguageSchema,
  createLibraryLocationSchema,
  createLibraryPublisherSchema,
  createReservationSchema,
  invoiceFineSchema,
  issueBookSchema,
  listBooksQuerySchema,
  renewLoanSchema,
  returnBookSchema,
  updateLibrarySettingsSchema,
  waiveFineSchema,
} from '../../shared/schemas/library.ts';
import { query, withTransaction } from '../db/pool.ts';
import { canViewLibraryPurchasePrice } from '../lib/accessControl.ts';
import { AppError } from '../lib/errors.ts';
import { addMoney, minorUnitsToNumber, subtractMoney, toMinorUnits } from '../lib/money.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import {
  adjustBookCopy,
  buildLibraryOwnershipClause,
  forwardFineToFinance,
  getBookDetail,
  getLibraryReports,
  getLibrarySettings,
  issueBookCopy,
  listBooks,
  listLibraryRefs,
  registerBookCopy,
  renewBookLoan,
  returnBookLoan,
  updateLibrarySettings,
} from '../repositories/libraryRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';

export const libraryRouter = Router();

libraryRouter.use(requireAuth);

function getMeta(req: Request) {
  return {
    actorUserId: req.auth!.user.id,
    ipAddress: typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim().slice(0, 128) : null,
    userAgent:
      typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent'].trim().slice(0, 512)
        : null,
  };
}

// Settings & reference catalogs
libraryRouter.get('/settings', requirePermission('library.read'), async (_req, res) => {
  res.status(200).json(await getLibrarySettings());
});

libraryRouter.put(
  '/settings',
  requirePermission('library.config.manage'),
  validate({ body: updateLibrarySettingsSchema }),
  async (req, res) => {
    await updateLibrarySettings(req.body, getMeta(req));
    res.status(200).json({ success: true });
  },
);

libraryRouter.get('/refs', requirePermission('library.read'), async (_req, res) => {
  res.status(200).json(await listLibraryRefs());
});

libraryRouter.post('/categories', requirePermission('library.config.manage'), validate({ body: createLibraryCategorySchema }), async (req, res) => {
  const ins = await query<{ id: string }>(
    `INSERT INTO library_categories (name, code, description) VALUES ($1, $2, $3) RETURNING id`,
    [req.body.name, req.body.code, req.body.description],
  );
  res.status(201).json({ id: ins.rows[0]!.id });
});

libraryRouter.post('/authors', requirePermission('library.config.manage'), validate({ body: createLibraryAuthorSchema }), async (req, res) => {
  const ins = await query<{ id: string }>(
    `INSERT INTO library_authors (full_name, biography) VALUES ($1, $2) RETURNING id`,
    [req.body.fullName, req.body.biography],
  );
  res.status(201).json({ id: ins.rows[0]!.id });
});

libraryRouter.post('/publishers', requirePermission('library.config.manage'), validate({ body: createLibraryPublisherSchema }), async (req, res) => {
  const ins = await query<{ id: string }>(
    `INSERT INTO library_publishers (name, website) VALUES ($1, $2) RETURNING id`,
    [req.body.name, req.body.website],
  );
  res.status(201).json({ id: ins.rows[0]!.id });
});

libraryRouter.post('/languages', requirePermission('library.config.manage'), validate({ body: createLibraryLanguageSchema }), async (req, res) => {
  const ins = await query<{ id: string }>(
    `INSERT INTO library_languages (name, code) VALUES ($1, $2) RETURNING id`,
    [req.body.name, req.body.code],
  );
  res.status(201).json({ id: ins.rows[0]!.id });
});

libraryRouter.post('/locations', requirePermission('library.config.manage'), validate({ body: createLibraryLocationSchema }), async (req, res) => {
  const ins = await query<{ id: string }>(
    `INSERT INTO library_locations (name, shelf_code, floor_label, description) VALUES ($1, $2, $3, $4) RETURNING id`,
    [req.body.name, req.body.shelfCode, req.body.floorLabel, req.body.description],
  );
  res.status(201).json({ id: ins.rows[0]!.id });
});

// Books catalog
libraryRouter.get('/books', requirePermission('library.read'), async (req, res) => {
  const filters = parseWithZod(listBooksQuerySchema, req.query);
  res.status(200).json(await listBooks(filters));
});

libraryRouter.post('/books', requirePermission('library.catalog.manage'), validate({ body: createBookSchema }), async (req, res) => {
  const meta = getMeta(req);
  const id = await withTransaction(async (client) => {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO library_books (
         title, isbn, author_id, publisher_id, category_id, language_id,
         edition, publication_year, description, cover_image_url, default_location_id, created_by, updated_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12) RETURNING id`,
      [
        req.body.title,
        req.body.isbn,
        req.body.authorId,
        req.body.publisherId,
        req.body.categoryId,
        req.body.languageId,
        req.body.edition,
        req.body.publicationYear,
        req.body.description,
        req.body.coverImageUrl,
        req.body.defaultLocationId,
        meta.actorUserId,
      ],
    );
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'library_book_created',
      targetType: 'library_book',
      targetId: ins.rows[0]!.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { title: req.body.title, isbn: req.body.isbn },
    });
    return ins.rows[0]!.id;
  });
  res.status(201).json({ id });
});

libraryRouter.post('/books/bulk', requirePermission('library.catalog.manage'), validate({ body: bulkImportBooksSchema }), async (req, res) => {
  const meta = getMeta(req);
  const result = await withTransaction(async (client) => {
    let created = 0;
    for (const b of req.body.books) {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO library_books (title, isbn, edition, publication_year, description, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
        [b.title, b.isbn ?? null, b.edition ?? null, b.publicationYear ?? null, b.description ?? null, meta.actorUserId],
      );
      if (b.accessionNumber) {
        await client.query(
          `INSERT INTO library_book_copies (book_id, accession_number, status, created_by)
           VALUES ($1, $2, 'available', $3)`,
          [ins.rows[0]!.id, b.accessionNumber, meta.actorUserId],
        );
      }
      created += 1;
    }
    return { createdCount: created };
  });
  res.status(201).json(result);
});

libraryRouter.get('/books/:id', requirePermission('library.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  res.status(200).json(await getBookDetail(id));
});

libraryRouter.post('/books/:id/archive', requirePermission('library.catalog.manage'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const upd = await query(`UPDATE library_books SET status = 'archived', updated_at = NOW() WHERE id = $1`, [id]);
  if ((upd.rowCount ?? 0) === 0) throw new AppError(404, 'BOOK_NOT_FOUND', 'Book not found.');
  res.status(200).json({ success: true });
});

// Inventory copies
libraryRouter.get('/copies', requirePermission('library.read'), async (req, res) => {
  const includePrice = canViewLibraryPurchasePrice(req.auth!.user.role, req.auth!.user.permissions);
  const status = typeof req.query.status === 'string' && req.query.status.length > 0 ? req.query.status : undefined;
  const params: unknown[] = [];
  const where = status ? ((params.push(status)), `WHERE cp.status = $1`) : '';
  const priceCol = includePrice ? 'cp.purchase_price' : 'NULL::numeric AS purchase_price';
  const rows = await query(
    `SELECT cp.id, cp.book_id, b.title, b.isbn, cp.accession_number, cp.status,
            loc.shelf_code, loc.name AS location_name, cp.purchase_date::text, ${priceCol}
     FROM library_book_copies cp
     INNER JOIN library_books b ON b.id = cp.book_id
     LEFT JOIN library_locations loc ON loc.id = cp.location_id
     ${where}
     ORDER BY LOWER(b.title) ASC, LOWER(cp.accession_number) ASC
     LIMIT 200`,
    params,
  );
  res.status(200).json({ items: rows.rows });
});

libraryRouter.post('/copies', requirePermission('library.inventory.manage'), validate({ body: createCopySchema }), async (req, res) => {
  const id = await registerBookCopy(req.body, getMeta(req));
  res.status(201).json({ id });
});

libraryRouter.post('/copies/:id/adjust', requirePermission('library.inventory.manage'), validate({ body: adjustCopySchema }), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  await adjustBookCopy(id, req.body, getMeta(req));
  res.status(200).json({ success: true });
});

// Circulation (loans strictly scoped for student/parent privacy)
libraryRouter.get('/loans', requirePermission('library.read'), async (req, res) => {
  const role = req.auth!.user.role;
  const clauses: string[] = [];
  const params: unknown[] = [];

  const ownership = buildLibraryOwnershipClause(role, params.length + 1, 'l');
  if (ownership) {
    params.push(req.auth!.user.id);
    clauses.push(ownership);
  }
  const status = typeof req.query.status === 'string' && req.query.status.length > 0 ? req.query.status : undefined;
  if (status === 'overdue') {
    clauses.push(`l.status = 'issued' AND l.due_date < CURRENT_DATE`);
  } else if (status) {
    params.push(status);
    clauses.push(`l.status = $${params.length}`);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await query(
    `SELECT l.id, l.copy_id, cp.accession_number, b.title, l.borrower_type,
            l.student_id, st.full_name AS student_name, st.student_code,
            l.staff_id, sf.full_name AS staff_name, sf.employee_code,
            l.issue_date::text, l.due_date::text, l.return_date::text,
            l.status, l.renewal_count, l.late_days
     FROM library_loans l
     INNER JOIN library_book_copies cp ON cp.id = l.copy_id
     INNER JOIN library_books b ON b.id = l.book_id
     LEFT JOIN students st ON st.id = l.student_id
     LEFT JOIN staff_members sf ON sf.id = l.staff_id
     ${whereSql}
     ORDER BY l.issue_date DESC, l.created_at DESC
     LIMIT 200`,
    params,
  );
  res.status(200).json({ items: rows.rows });
});

libraryRouter.post('/loans/issue', requirePermission('library.circulation.issue'), validate({ body: issueBookSchema }), async (req, res) => {
  const result = await issueBookCopy(req.body, getMeta(req));
  res.status(201).json(result);
});

libraryRouter.post('/loans/:id/return', requirePermission('library.circulation.return'), validate({ body: returnBookSchema }), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const result = await returnBookLoan(id, req.body, getMeta(req));
  res.status(200).json(result);
});

libraryRouter.post('/loans/:id/renew', requirePermission('library.circulation.renew'), validate({ body: renewLoanSchema }), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const result = await renewBookLoan(id, req.body.reason ?? null, getMeta(req));
  res.status(200).json(result);
});

// Reservations
libraryRouter.get('/reservations', requirePermission('library.read'), async (req, res) => {
  const role = req.auth!.user.role;
  const params: unknown[] = [];
  const ownership = buildLibraryOwnershipClause(role, 1, 'r');
  let whereSql = '';
  if (ownership) {
    params.push(req.auth!.user.id);
    whereSql = `WHERE ${ownership}`;
  }
  const rows = await query(
    `SELECT r.id, r.book_id, b.title, r.borrower_type,
            st.full_name AS student_name, sf.full_name AS staff_name,
            r.status, r.reserved_at, r.expires_at, cp.accession_number
     FROM library_reservations r
     INNER JOIN library_books b ON b.id = r.book_id
     LEFT JOIN students st ON st.id = r.student_id
     LEFT JOIN staff_members sf ON sf.id = r.staff_id
     LEFT JOIN library_book_copies cp ON cp.id = r.assigned_copy_id
     ${whereSql}
     ORDER BY r.reserved_at DESC LIMIT 200`,
    params,
  );
  res.status(200).json({ items: rows.rows });
});

libraryRouter.post('/reservations', requirePermission('library.reservations.manage'), validate({ body: createReservationSchema }), async (req, res) => {
  const ins = await query<{ id: string }>(
    `INSERT INTO library_reservations (book_id, borrower_type, student_id, staff_id, notes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [req.body.bookId, req.body.borrowerType, req.body.studentId, req.body.staffId, req.body.notes, req.auth!.user.id],
  );
  res.status(201).json({ id: ins.rows[0]!.id });
});

libraryRouter.post('/reservations/:id/cancel', requirePermission('library.reservations.manage'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const upd = await query(
    `UPDATE library_reservations SET status = 'cancelled' WHERE id = $1 AND status IN ('queued', 'ready')`,
    [id],
  );
  if ((upd.rowCount ?? 0) === 0) throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Active reservation not found.');
  res.status(200).json({ success: true });
});

// Fine assessments (scoped for student/parent privacy)
libraryRouter.get('/fines', requirePermission('library.read'), async (req, res) => {
  const role = req.auth!.user.role;
  const params: unknown[] = [];
  const ownership = buildLibraryOwnershipClause(role, 1, 'f');
  let whereSql = '';
  if (ownership) {
    params.push(req.auth!.user.id);
    whereSql = `WHERE ${ownership}`;
  }
  const rows = await query(
    `SELECT f.id, f.loan_id, f.borrower_type, st.full_name AS student_name, sf.full_name AS staff_name,
            b.title, cp.accession_number, f.fine_type, f.amount, f.waived_amount,
            f.status, f.finance_invoice_id, inv.invoice_number, f.reason, f.waiver_reason, f.assessed_at
     FROM library_fines f
     INNER JOIN library_loans l ON l.id = f.loan_id
     INNER JOIN library_books b ON b.id = l.book_id
     INNER JOIN library_book_copies cp ON cp.id = l.copy_id
     LEFT JOIN students st ON st.id = f.student_id
     LEFT JOIN staff_members sf ON sf.id = f.staff_id
     LEFT JOIN student_fee_invoices inv ON inv.id = f.finance_invoice_id
     ${whereSql}
     ORDER BY f.assessed_at DESC LIMIT 200`,
    params,
  );
  res.status(200).json({ items: rows.rows });
});

libraryRouter.post('/fines/:id/waive', requirePermission('library.fines.manage'), validate({ body: waiveFineSchema }), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  await withTransaction(async (client) => {
    const fRes = await client.query<{ amount: string; waived_amount: string; status: string }>(
      `SELECT amount, waived_amount, status FROM library_fines WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const fine = fRes.rows[0];
    if (!fine) throw new AppError(404, 'FINE_NOT_FOUND', 'Fine not found.');
    if (fine.status !== 'assessed') {
      throw new AppError(409, 'FINE_LOCKED', 'Only assessed fines can be waived here.');
    }
    const totalMinor = toMinorUnits(fine.amount);
    const waiverMinor = toMinorUnits(req.body.amount);
    const remainingStr = subtractMoney(fine.amount, fine.waived_amount);
    const remainingMinor = toMinorUnits(remainingStr);
    if (waiverMinor > remainingMinor) {
      throw new AppError(400, 'WAIVER_EXCEEDS_FINE', `Waiver cannot exceed remaining fine (${remainingStr}).`);
    }
    const nextWaivedStr = addMoney(fine.waived_amount, req.body.amount);
    const nextStatus = toMinorUnits(nextWaivedStr) >= totalMinor ? 'waived' : 'assessed';
    await client.query(
      `UPDATE library_fines SET waived_amount = $2, status = $3, waiver_reason = $4, waived_by = $5, updated_at = NOW() WHERE id = $1`,
      [id, minorUnitsToNumber(toMinorUnits(nextWaivedStr)), nextStatus, req.body.reason, req.auth!.user.id],
    );
  });
  res.status(200).json({ success: true });
});

libraryRouter.post('/fines/:id/invoice', requirePermission('library.fines.manage'), validate({ body: invoiceFineSchema }), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const result = await forwardFineToFinance(id, req.body.dueDate, getMeta(req));
  res.status(201).json(result);
});

// Reports
libraryRouter.get('/reports/summary', requirePermission('library.reports.read'), async (_req, res) => {
  res.status(200).json(await getLibraryReports());
});

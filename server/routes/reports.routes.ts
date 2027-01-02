import { Router } from 'express';
import { exportDatasetParamsSchema, type ExportDataset } from '../../shared/schemas/settings.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { hasPermission, requireAuth, requirePermission } from '../middleware/auth.ts';
import { EXPORT_DATASET_PERMISSIONS } from '../lib/accessControl.ts';
import { buildCsv } from '../lib/csvExport.ts';
import { parseWithZod } from '../middleware/validate.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';
import { getDashboardData } from '../services/dashboardService.ts';

export const reportsRouter = Router();

reportsRouter.use(requireAuth);

reportsRouter.get('/dashboard', async (req, res) => {
  const payload = await getDashboardData({
    userId: req.auth!.user.id,
    role: req.auth!.role,
    permissions: req.auth!.user.permissions,
  });
  res.status(200).json(payload);
});

reportsRouter.get('/overview', requirePermission('reports.read'), async (_req, res) => {
  const [
    studentsRes,
    staffRes,
    academicsRes,
    attendanceTodayRes,
    examsRes,
    financeRes,
    financeGlRes,
    libraryRes,
    transportRes,
    commsRes,
  ] = await Promise.all([
    query<{ total: number; active: number }>(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'active')::int AS active
       FROM students`,
    ),
    query<{ total: number; active: number; teachers: number }>(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE employment_status = 'active')::int AS active,
              COUNT(*) FILTER (WHERE employment_status = 'active' AND staff_type = 'teacher')::int AS teachers
       FROM staff_members`,
    ),
    query<{ active_classes: number; active_sections: number; current_year: string | null }>(
      `SELECT
         (SELECT COUNT(*)::int FROM school_classes WHERE status = 'active') AS active_classes,
         (SELECT COUNT(*)::int FROM class_sections WHERE status = 'active') AS active_sections,
         (SELECT name FROM academic_years WHERE is_active = TRUE ORDER BY start_date DESC LIMIT 1) AS current_year`,
    ),
    query<{ total_marked: number; present_count: number; absent_count: number; late_count: number }>(
      `SELECT COUNT(r.id)::int AS total_marked,
              COUNT(r.id) FILTER (WHERE r.status = 'present')::int AS present_count,
              COUNT(r.id) FILTER (WHERE r.status = 'absent')::int AS absent_count,
              COUNT(r.id) FILTER (WHERE r.status = 'late')::int AS late_count
       FROM student_attendance_sessions s
       INNER JOIN student_attendance_records r ON r.session_id = s.id
       WHERE s.attendance_date = CURRENT_DATE`,
    ),
    query<{ total: number; published: number }>(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'published')::int AS published
       FROM examinations WHERE status <> 'archived'`,
    ),
    // Strictly legacy_unposted operational invoices — never double-counts GL-posted invoices.
    query<{ net_billed: string; total_collected: string; total_outstanding: string; invoice_count: number }>(
      `SELECT COALESCE(SUM(net_amount), 0)::text AS net_billed,
              COALESCE(SUM(paid_amount), 0)::text AS total_collected,
              COALESCE(SUM(balance_amount), 0)::text AS total_outstanding,
              COUNT(*)::int AS invoice_count
       FROM student_fee_invoices
       WHERE status <> 'cancelled'
         AND accounting_status = 'legacy_unposted'`,
    ),
    // Separate GL-posted invoice operational summary.
    query<{ net_billed: string; total_collected: string; total_outstanding: string; invoice_count: number }>(
      `SELECT COALESCE(SUM(net_amount), 0)::text AS net_billed,
              COALESCE(SUM(paid_amount), 0)::text AS total_collected,
              COALESCE(SUM(balance_amount), 0)::text AS total_outstanding,
              COUNT(*)::int AS invoice_count
       FROM student_fee_invoices
       WHERE status <> 'cancelled'
         AND accounting_status = 'gl_posted'`,
    ),
    query<{ total_titles: number; total_copies: number; active_loans: number; overdue_loans: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM library_books WHERE status = 'active') AS total_titles,
         (SELECT COUNT(*)::int FROM library_book_copies) AS total_copies,
         (SELECT COUNT(*)::int FROM library_loans WHERE status = 'issued') AS active_loans,
         (SELECT COUNT(*)::int FROM library_loans WHERE status = 'issued' AND due_date < CURRENT_DATE) AS overdue_loans`,
    ),
    query<{ active_vehicles: number; active_routes: number; active_passengers: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM transport_vehicles WHERE status = 'active') AS active_vehicles,
         (SELECT COUNT(*)::int FROM transport_routes WHERE status = 'active') AS active_routes,
         (SELECT COUNT(*)::int FROM transport_assignments WHERE status = 'active') AS active_passengers`,
    ),
    query<{ published_announcements: number; active_events: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM announcements WHERE status = 'published') AS published_announcements,
         (SELECT COUNT(*)::int FROM academic_calendar_events WHERE status = 'active') AS active_events`,
    ),
  ]);

  res.status(200).json({
    generatedAt: new Date().toISOString(),
    students: studentsRes.rows[0],
    staff: staffRes.rows[0],
    academics: academicsRes.rows[0],
    attendanceToday: attendanceTodayRes.rows[0],
    exams: examsRes.rows[0],
    financeAccountingBasis: 'legacy_unposted',
    finance: financeRes.rows[0],
    financeGlPosted: financeGlRes.rows[0],
    library: libraryRes.rows[0],
    transport: transportRes.rows[0],
    communications: commsRes.rows[0],
  });
});

reportsRouter.get('/exports/history', requirePermission('reports.export'), async (_req, res) => {
  const rows = await query(
    `SELECT e.id, e.dataset, e.row_count, e.created_at, u.full_name AS exported_by_name
     FROM export_audit_logs e
     LEFT JOIN users u ON u.id = e.actor_user_id
     ORDER BY e.created_at DESC
     LIMIT 50`,
  );
  res.status(200).json({ items: rows.rows });
});

async function fetchDatasetRows(dataset: ExportDataset): Promise<{
  headers: string[];
  keys: string[];
  rows: Array<Record<string, unknown>>;
}> {
  switch (dataset) {
    case 'students': {
      const result = await query(
        `SELECT student_code, admission_number, full_name, date_of_birth::text AS date_of_birth,
                gender, blood_group, nationality, admission_date::text AS admission_date, status
         FROM students ORDER BY admission_date DESC, student_code ASC LIMIT 5000`,
      );
      return {
        headers: ['Student Code', 'Admission Number', 'Full Name', 'Date of Birth', 'Gender', 'Blood Group', 'Nationality', 'Admission Date', 'Status'],
        keys: ['student_code', 'admission_number', 'full_name', 'date_of_birth', 'gender', 'blood_group', 'nationality', 'admission_date', 'status'],
        rows: result.rows,
      };
    }
    case 'staff': {
      const result = await query(
        `SELECT employee_code, full_name, staff_type, department, designation, email, phone,
                joining_date::text AS joining_date, employment_type, employment_status
         FROM staff_members ORDER BY employee_code ASC LIMIT 5000`,
      );
      return {
        headers: ['Employee Code', 'Full Name', 'Staff Type', 'Department', 'Designation', 'Email', 'Phone', 'Joining Date', 'Employment Type', 'Status'],
        keys: ['employee_code', 'full_name', 'staff_type', 'department', 'designation', 'email', 'phone', 'joining_date', 'employment_type', 'employment_status'],
        rows: result.rows,
      };
    }
    case 'invoices': {
      const result = await query(
        `SELECT i.invoice_number, s.student_code, s.full_name AS student_name, i.billing_period,
                i.issue_date::text AS issue_date, i.due_date::text AS due_date,
                i.subtotal_amount::text, i.discount_amount::text, i.net_amount::text,
                i.paid_amount::text, i.balance_amount::text, i.status
         FROM student_fee_invoices i
         INNER JOIN students s ON s.id = i.student_id
         ORDER BY i.issue_date DESC, i.invoice_number DESC LIMIT 5000`,
      );
      return {
        headers: ['Invoice Number', 'Student Code', 'Student Name', 'Billing Period', 'Issue Date', 'Due Date', 'Subtotal', 'Discount', 'Net', 'Paid', 'Balance', 'Status'],
        keys: ['invoice_number', 'student_code', 'student_name', 'billing_period', 'issue_date', 'due_date', 'subtotal_amount', 'discount_amount', 'net_amount', 'paid_amount', 'balance_amount', 'status'],
        rows: result.rows,
      };
    }
    case 'payments': {
      const result = await query(
        `SELECT p.receipt_number, i.invoice_number, s.student_code, s.full_name AS student_name,
                p.amount::text, p.payment_method, p.reference_number,
                p.payment_date::text AS payment_date, p.status
         FROM fee_payments p
         LEFT JOIN student_fee_invoices i ON i.id = p.invoice_id
         INNER JOIN students s ON s.id = p.student_id
         ORDER BY p.payment_date DESC, p.receipt_number DESC LIMIT 5000`,
      );
      return {
        headers: ['Receipt Number', 'Invoice Number', 'Student Code', 'Student Name', 'Amount', 'Method', 'Reference', 'Payment Date', 'Status'],
        keys: ['receipt_number', 'invoice_number', 'student_code', 'student_name', 'amount', 'payment_method', 'reference_number', 'payment_date', 'status'],
        rows: result.rows,
      };
    }
    case 'library-books': {
      const result = await query(
        `SELECT b.title, b.isbn, b.edition, b.publication_year, b.status,
                COUNT(c.id)::int AS total_copies,
                COUNT(c.id) FILTER (WHERE c.status = 'available')::int AS available_copies
         FROM library_books b
         LEFT JOIN library_book_copies c ON c.book_id = b.id
         GROUP BY b.id
         ORDER BY b.title ASC LIMIT 5000`,
      );
      return {
        headers: ['Title', 'ISBN', 'Edition', 'Publication Year', 'Status', 'Total Copies', 'Available Copies'],
        keys: ['title', 'isbn', 'edition', 'publication_year', 'status', 'total_copies', 'available_copies'],
        rows: result.rows,
      };
    }
    case 'attendance': {
      const result = await query(
        `SELECT ses.attendance_date::text AS attendance_date, sc.name AS class_name, sec.name AS section_name,
                st.student_code, st.full_name AS student_name, r.status, r.remarks
         FROM student_attendance_records r
         INNER JOIN student_attendance_sessions ses ON ses.id = r.session_id
         INNER JOIN class_sections sec ON sec.id = ses.section_id
         INNER JOIN school_classes sc ON sc.id = sec.class_id
         INNER JOIN students st ON st.id = r.student_id
         ORDER BY ses.attendance_date DESC, st.student_code ASC LIMIT 5000`,
      );
      return {
        headers: ['Date', 'Class', 'Section', 'Student Code', 'Student Name', 'Status', 'Remarks'],
        keys: ['attendance_date', 'class_name', 'section_name', 'student_code', 'student_name', 'status', 'remarks'],
        rows: result.rows,
      };
    }
    case 'audit-logs': {
      const result = await query(
        `SELECT a.created_at, u.email AS actor_email, a.event_type, a.severity,
                a.target_type, a.target_id, a.ip_address
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_user_id
         ORDER BY a.created_at DESC LIMIT 5000`,
      );
      return {
        headers: ['Timestamp', 'Actor Email', 'Event Type', 'Severity', 'Target Type', 'Target ID', 'IP Address'],
        keys: ['created_at', 'actor_email', 'event_type', 'severity', 'target_type', 'target_id', 'ip_address'],
        rows: result.rows,
      };
    }
    default:
      throw new AppError(400, 'INVALID_DATASET', 'Unsupported export dataset.');
  }
}

reportsRouter.get('/export/:dataset', requirePermission('reports.export'), async (req, res) => {
  const { dataset } = parseWithZod(exportDatasetParamsSchema, req.params);
  const requiredDatasetPermission = EXPORT_DATASET_PERMISSIONS[dataset];
  if (!hasPermission(req.auth!.user.permissions, req.auth!.role, requiredDatasetPermission)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      `Exporting ${dataset} requires ${requiredDatasetPermission} permission.`,
    );
  }

  const { headers, keys, rows } = await fetchDatasetRows(dataset);
  const ipAddress = typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim().slice(0, 128) : null;
  const userAgent =
    typeof req.headers['user-agent'] === 'string'
      ? req.headers['user-agent'].trim().slice(0, 512)
      : null;

  await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO export_audit_logs (dataset, row_count, actor_user_id, ip_address)
       VALUES ($1, $2, $3, $4)`,
      [dataset, rows.length, req.auth!.user.id, ipAddress],
    );
    await writeAuditLog(client, {
      actorUserId: req.auth!.user.id,
      eventType: 'report_csv_exported',
      targetType: 'export',
      targetId: dataset,
      severity: 'info',
      ipAddress,
      userAgent,
      metadata: { dataset, rowCount: rows.length },
    });
  });

  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = `school-monitor-${dataset}-${dateStamp}.csv`;
  const csv = buildCsv(headers, rows, keys);

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(200).send(csv);
});

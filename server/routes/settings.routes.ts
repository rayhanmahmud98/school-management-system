import { Router } from 'express';
import { updateSchoolSettingsSchema } from '../../shared/schemas/settings.ts';
import { query, withTransaction } from '../db/pool.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';

export const settingsRouter = Router();

settingsRouter.use(requireAuth);

settingsRouter.get('/', async (req, res) => {
  const result = await query<{
    school_name: string;
    school_code: string | null;
    tagline: string | null;
    address: string | null;
    phone: string | null;
    email: string | null;
    website: string | null;
    logo_url: string | null;
    timezone: string;
    currency_code: string;
    currency_symbol: string;
    date_format: string;
    allow_multiple_active_academic_years: boolean;
    report_footer_text: string | null;
    updated_at: string;
  }>(
    `SELECT school_name, school_code, tagline, address, phone, email, website, logo_url,
            timezone, currency_code, currency_symbol, date_format,
            allow_multiple_active_academic_years, report_footer_text, updated_at
     FROM school_settings WHERE id = 1`,
  );

  const row = result.rows[0];
  const canInspectFull =
    req.auth!.user.permissions.includes('settings.manage') ||
    req.auth!.user.permissions.includes('reports.read');

  if (!row) {
    res.status(200).json({
      schoolName: 'School Monitor',
      schoolCode: null,
      tagline: null,
      address: null,
      phone: null,
      email: null,
      website: null,
      logoUrl: null,
      timezone: 'UTC',
      currencyCode: 'USD',
      currencySymbol: '$',
      dateFormat: 'YYYY-MM-DD',
      allowMultipleActiveAcademicYears: false,
      reportFooterText: null,
      updatedAt: null,
    });
    return;
  }

  res.status(200).json({
    schoolName: row.school_name,
    schoolCode: row.school_code,
    tagline: row.tagline,
    address: canInspectFull ? row.address : null,
    phone: canInspectFull ? row.phone : null,
    email: canInspectFull ? row.email : null,
    website: row.website,
    logoUrl: row.logo_url,
    timezone: row.timezone,
    currencyCode: row.currency_code,
    currencySymbol: row.currency_symbol,
    dateFormat: row.date_format,
    allowMultipleActiveAcademicYears: row.allow_multiple_active_academic_years,
    reportFooterText: row.report_footer_text,
    updatedAt: row.updated_at,
  });
});

settingsRouter.put(
  '/',
  requirePermission('settings.manage'),
  validate({ body: updateSchoolSettingsSchema }),
  async (req, res) => {
    const ipAddress = typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim().slice(0, 128) : null;
    const userAgent =
      typeof req.headers['user-agent'] === 'string'
        ? req.headers['user-agent'].trim().slice(0, 512)
        : null;

    await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO school_settings (
           id, school_name, school_code, tagline, address, phone, email, website, logo_url,
           timezone, currency_code, currency_symbol, date_format,
           allow_multiple_active_academic_years, report_footer_text, updated_by, updated_at
         ) VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW())
         ON CONFLICT (id) DO UPDATE SET
           school_name = EXCLUDED.school_name,
           school_code = EXCLUDED.school_code,
           tagline = EXCLUDED.tagline,
           address = EXCLUDED.address,
           phone = EXCLUDED.phone,
           email = EXCLUDED.email,
           website = EXCLUDED.website,
           logo_url = EXCLUDED.logo_url,
           timezone = EXCLUDED.timezone,
           currency_code = EXCLUDED.currency_code,
           currency_symbol = EXCLUDED.currency_symbol,
           date_format = EXCLUDED.date_format,
           allow_multiple_active_academic_years = EXCLUDED.allow_multiple_active_academic_years,
           report_footer_text = EXCLUDED.report_footer_text,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()`,
        [
          req.body.schoolName,
          req.body.schoolCode,
          req.body.tagline,
          req.body.address,
          req.body.phone,
          req.body.email,
          req.body.website,
          req.body.logoUrl,
          req.body.timezone,
          req.body.currencyCode,
          req.body.currencySymbol,
          req.body.dateFormat,
          req.body.allowMultipleActiveAcademicYears,
          req.body.reportFooterText,
          req.auth!.user.id,
        ],
      );

      await writeAuditLog(client, {
        actorUserId: req.auth!.user.id,
        eventType: 'school_settings_updated',
        targetType: 'settings',
        targetId: 'school_settings:1',
        severity: 'warning',
        ipAddress,
        userAgent,
        metadata: { schoolName: req.body.schoolName, currencyCode: req.body.currencyCode },
      });
    });

    res.status(200).json({ success: true });
  },
);

import { Router } from 'express';
import { listAuditLogsQuerySchema } from '../../../shared/schemas/admin.ts';
import { requireAuth, requirePermission } from '../../middleware/auth.ts';
import { parseWithZod } from '../../middleware/validate.ts';
import { listAuditEventTypes, listAuditLogs } from '../../repositories/auditRepository.ts';

export const adminAuditRouter = Router();

adminAuditRouter.use(requireAuth);

adminAuditRouter.get('/event-types', requirePermission('audit.read'), async (_req, res) => {
  const eventTypes = await listAuditEventTypes();
  res.status(200).json({ eventTypes });
});

adminAuditRouter.get('/', requirePermission('audit.read'), async (req, res) => {
  const filters = parseWithZod(listAuditLogsQuerySchema, req.query);
  const result = await listAuditLogs(filters);
  res.status(200).json(result);
});

import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  cancelReconciliationSessionSchema,
  completeReconciliationSessionSchema,
  createManualStatementItemSchema,
  createReconciliationAdjustmentSchema,
  createReconciliationMatchSchema,
  createReconciliationSessionSchema,
  importStatementCsvSchema,
  listReconciliationSessionsQuerySchema,
  previewStatementCsvSchema,
  reconDecisionReasonSchema,
  reconRejectReasonSchema,
  reconciliationCandidatesQuerySchema,
  requestReconciliationReopenSchema,
  submitReconciliationSessionSchema,
  unmatchReconciliationSchema,
  updateReconciliationSessionSchema,
  uploadReconciliationAttachmentSchema,
} from '../../shared/schemas/finance.ts';
import { AppError } from '../lib/errors.ts';
import { hasStage6ePermission, type Stage6ePermission } from '../lib/financeReconciliation.ts';
import { sanitizeDownloadFilename } from '../lib/uploadValidation.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import {
  decideApprovalRequest,
  type ActorAuthContext,
} from '../repositories/accountingRepository.ts';
import {
  addManualStatementItem,
  archiveReconciliationAttachment,
  cancelReconciliationSession,
  completeReconciliationSession,
  createReconciliationSession,
  downloadReconciliationAttachment,
  getReconciliationAdjustmentSessionId,
  getReconciliationSessionDetail,
  getReconciliationSummary,
  importStatementCsv,
  listReconciliationApprovalHistory,
  listReconciliationCandidates,
  listReconciliationMatchHistory,
  listReconciliationSessions,
  matchStatementItemToBookTx,
  previewStatementCsv,
  requestReconciliationAdjustment,
  requestReconciliationReopen,
  submitReconciliationSession,
  unmatchReconciliationMatch,
  updateReconciliationSession,
  uploadReconciliationAttachment,
} from '../services/financeReconciliationService.ts';

export const financeReconciliationRouter = Router();

// Route-scoped 12 MB JSON parser solely for base64-encoded statement attachments (8 MB raw ≈ 10.67 MB base64).
const reconAttachmentJsonParser = express.json({ limit: '12mb' });

const sessionAttachmentParamsSchema = z.object({
  id: z.string().uuid('Invalid reconciliation session ID.'),
  attachmentId: z.string().uuid('Invalid attachment ID.'),
});

const sessionMatchParamsSchema = z.object({
  id: z.string().uuid('Invalid reconciliation session ID.'),
  matchId: z.string().uuid('Invalid match ID.'),
});

const sessionAdjustmentParamsSchema = z.object({
  id: z.string().uuid('Invalid reconciliation session ID.'),
  adjustmentId: z.string().uuid('Invalid adjustment ID.'),
});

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

function getActor(req: Request): ActorAuthContext {
  return {
    userId: req.auth!.user.id,
    role: req.auth!.user.role,
    permissions: req.auth!.user.permissions,
  };
}

function requireStage6ePermission(permission: Stage6ePermission) {
  return (req: Request, _res: unknown, next: (err?: unknown) => void) => {
    if (!req.auth) {
      next(new AppError(401, 'UNAUTHENTICATED', 'Sign in is required to access this resource.'));
      return;
    }
    const { role, permissions } = req.auth.user;
    if (!hasStage6ePermission(role, permissions, permission)) {
      next(
        new AppError(
          403,
          'FORBIDDEN',
          'You do not have permission to perform this reconciliation action.',
        ),
      );
      return;
    }
    next();
  };
}

// Block student and parent access unconditionally across all internal reconciliation endpoints.
financeReconciliationRouter.use('/reconciliation', (req, _res, next) => {
  if (!req.auth) {
    next(new AppError(401, 'UNAUTHENTICATED', 'Sign in is required to access this resource.'));
    return;
  }
  if (req.auth.user.role === 'student' || req.auth.user.role === 'parent') {
    next(
      new AppError(
        403,
        'FORBIDDEN',
        'Financial reconciliation endpoints are not accessible to student or parent accounts.',
      ),
    );
    return;
  }
  next();
});

// =============================================================================
// 1. SESSIONS
// =============================================================================

financeReconciliationRouter.get(
  '/reconciliation/sessions',
  requireStage6ePermission('finance.reconciliation.read'),
  async (req, res) => {
    const filters = parseWithZod(listReconciliationSessionsQuerySchema, req.query);
    const result = await listReconciliationSessions(filters);
    res.status(200).json(result);
  },
);

financeReconciliationRouter.post(
  '/reconciliation/sessions',
  requireStage6ePermission('finance.reconciliation.create'),
  validate({ body: createReconciliationSessionSchema }),
  async (req, res) => {
    const result = await createReconciliationSession(req.body, getMeta(req));
    res.status(201).json(result);
  },
);

financeReconciliationRouter.get(
  '/reconciliation/sessions/:id',
  requireStage6ePermission('finance.reconciliation.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const detail = await getReconciliationSessionDetail(id);
    res.status(200).json(detail);
  },
);

financeReconciliationRouter.patch(
  '/reconciliation/sessions/:id',
  requireStage6ePermission('finance.reconciliation.create'),
  validate({ body: updateReconciliationSessionSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await updateReconciliationSession(id, req.body, getMeta(req));
    res.status(200).json(result);
  },
);

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/cancel',
  requireStage6ePermission('finance.reconciliation.create'),
  validate({ body: cancelReconciliationSessionSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    await cancelReconciliationSession(id, req.body.reason, getMeta(req));
    res.status(200).json({ success: true });
  },
);

financeReconciliationRouter.get(
  '/reconciliation/sessions/:id/summary',
  requireStage6ePermission('finance.reconciliation.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await getReconciliationSummary(id);
    res.status(200).json(result);
  },
);

financeReconciliationRouter.get(
  '/reconciliation/sessions/:id/approvals',
  requireStage6ePermission('finance.reconciliation.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await listReconciliationApprovalHistory(id);
    res.status(200).json(result);
  },
);

// =============================================================================
// 2. STATEMENT ATTACHMENTS (RBAC enforced BEFORE route-scoped 12 MB parser)
// =============================================================================

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/attachments',
  requireStage6ePermission('finance.reconciliation.import'),
  reconAttachmentJsonParser,
  validate({ body: uploadReconciliationAttachmentSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await uploadReconciliationAttachment(id, req.body, getMeta(req));
    res.status(201).json(result);
  },
);

financeReconciliationRouter.get(
  '/reconciliation/sessions/:id/attachments/:attachmentId',
  requireStage6ePermission('finance.reconciliation.read'),
  async (req, res) => {
    const { id, attachmentId } = parseWithZod(sessionAttachmentParamsSchema, req.params);
    const att = await downloadReconciliationAttachment(id, attachmentId, getMeta(req));
    const safeName = sanitizeDownloadFilename(att.originalFilename);
    res.setHeader('Content-Type', att.mimeType);
    res.setHeader('Content-Length', String(att.fileSizeBytes));
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).send(att.contentBytes);
  },
);

financeReconciliationRouter.delete(
  '/reconciliation/sessions/:id/attachments/:attachmentId',
  requireStage6ePermission('finance.reconciliation.import'),
  async (req, res) => {
    const { id, attachmentId } = parseWithZod(sessionAttachmentParamsSchema, req.params);
    await archiveReconciliationAttachment(id, attachmentId, getMeta(req));
    res.status(200).json({ success: true });
  },
);

// =============================================================================
// 3. STATEMENT ITEMS (MANUAL & CSV PREVIEW / IMPORT)
// =============================================================================

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/items',
  requireStage6ePermission('finance.reconciliation.import'),
  validate({ body: createManualStatementItemSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await addManualStatementItem(id, req.body, getMeta(req));
    res.status(201).json(result);
  },
);

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/items/csv-preview',
  requireStage6ePermission('finance.reconciliation.import'),
  validate({ body: previewStatementCsvSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await previewStatementCsv(id, req.body);
    res.status(200).json(result);
  },
);

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/items/csv-import',
  requireStage6ePermission('finance.reconciliation.import'),
  validate({ body: importStatementCsvSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await importStatementCsv(id, req.body, getMeta(req));
    res.status(201).json(result);
  },
);

// =============================================================================
// 4. CANDIDATE LOOKUP, MATCH & UNMATCH
// =============================================================================

financeReconciliationRouter.get(
  '/reconciliation/sessions/:id/candidates',
  requireStage6ePermission('finance.reconciliation.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const filters = parseWithZod(reconciliationCandidatesQuerySchema, req.query);
    const result = await listReconciliationCandidates(id, filters);
    res.status(200).json(result);
  },
);

financeReconciliationRouter.get(
  '/reconciliation/sessions/:id/matches',
  requireStage6ePermission('finance.reconciliation.read'),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await listReconciliationMatchHistory(id);
    res.status(200).json(result);
  },
);

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/matches',
  requireStage6ePermission('finance.reconciliation.match'),
  validate({ body: createReconciliationMatchSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await matchStatementItemToBookTx(id, req.body, getMeta(req));
    res.status(201).json(result);
  },
);

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/matches/:matchId/unmatch',
  requireStage6ePermission('finance.reconciliation.match'),
  validate({ body: unmatchReconciliationSchema }),
  async (req, res) => {
    const { id, matchId } = parseWithZod(sessionMatchParamsSchema, req.params);
    const result = await unmatchReconciliationMatch(id, matchId, req.body.reason, getMeta(req));
    res.status(200).json(result);
  },
);

// =============================================================================
// 5. ADJUSTMENTS (MAKER REQUEST + CHECKER APPROVAL DISPATCH)
// =============================================================================

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/adjustments',
  requireStage6ePermission('finance.reconciliation.adjust'),
  validate({ body: createReconciliationAdjustmentSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await requestReconciliationAdjustment(id, req.body, getMeta(req));
    res.status(result.alreadyExisted ? 200 : 202).json(result);
  },
);

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/adjustments/:adjustmentId/approve',
  requireStage6ePermission('finance.reconciliation.approve'),
  validate({ body: reconDecisionReasonSchema }),
  async (req, res) => {
    const { id, adjustmentId } = parseWithZod(sessionAdjustmentParamsSchema, req.params);
    const adj = await getReconciliationAdjustmentSessionId(adjustmentId);
    if (adj.sessionId !== id) {
      throw new AppError(404, 'RECON_ADJUSTMENT_NOT_FOUND', 'Adjustment does not belong to this session.');
    }
    const result = await decideApprovalRequest(
      adj.approvalRequestId,
      { action: 'approve', reason: req.body.reason ?? null },
      getActor(req),
      getMeta(req),
    );
    res.status(200).json(result);
  },
);

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/adjustments/:adjustmentId/reject',
  requireStage6ePermission('finance.reconciliation.approve'),
  validate({ body: reconRejectReasonSchema }),
  async (req, res) => {
    const { id, adjustmentId } = parseWithZod(sessionAdjustmentParamsSchema, req.params);
    const adj = await getReconciliationAdjustmentSessionId(adjustmentId);
    if (adj.sessionId !== id) {
      throw new AppError(404, 'RECON_ADJUSTMENT_NOT_FOUND', 'Adjustment does not belong to this session.');
    }
    const result = await decideApprovalRequest(
      adj.approvalRequestId,
      { action: 'reject', reason: req.body.reason },
      getActor(req),
      getMeta(req),
    );
    res.status(200).json(result);
  },
);

// =============================================================================
// 6. SUBMIT, APPROVE/REJECT, COMPLETE & CONTROLLED REOPEN
// =============================================================================

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/submit',
  requireStage6ePermission('finance.reconciliation.submit'),
  validate({ body: submitReconciliationSessionSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await submitReconciliationSession(id, req.body, getMeta(req));
    res.status(202).json(result);
  },
);

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/approve',
  requireStage6ePermission('finance.reconciliation.approve'),
  validate({ body: reconDecisionReasonSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const detail = await getReconciliationSessionDetail(id);
    if (!detail.session.approvalRequestId) {
      throw new AppError(
        409,
        'RECON_NO_APPROVAL_REQUEST',
        'This reconciliation session has not been submitted for approval.',
      );
    }
    const result = await decideApprovalRequest(
      detail.session.approvalRequestId,
      { action: 'approve', reason: req.body.reason ?? null },
      getActor(req),
      getMeta(req),
    );
    res.status(200).json(result);
  },
);

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/reject',
  requireStage6ePermission('finance.reconciliation.approve'),
  validate({ body: reconRejectReasonSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const detail = await getReconciliationSessionDetail(id);
    if (!detail.session.approvalRequestId) {
      throw new AppError(
        409,
        'RECON_NO_APPROVAL_REQUEST',
        'This reconciliation session has not been submitted for approval.',
      );
    }
    const result = await decideApprovalRequest(
      detail.session.approvalRequestId,
      { action: 'reject', reason: req.body.reason },
      getActor(req),
      getMeta(req),
    );
    res.status(200).json(result);
  },
);

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/complete',
  requireStage6ePermission('finance.reconciliation.complete'),
  validate({ body: completeReconciliationSessionSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await completeReconciliationSession(id, req.body.notes ?? null, getMeta(req));
    res.status(200).json(result);
  },
);

financeReconciliationRouter.post(
  '/reconciliation/sessions/:id/reopen-request',
  (req, _res, next) => {
    if (!req.auth) {
      next(new AppError(401, 'UNAUTHENTICATED', 'Sign in is required to access this resource.'));
      return;
    }
    const { role, permissions } = req.auth.user;
    // Allow either a maker (submit) or checker (reopen) to submit a documented reopen request;
    // approval strictly requires finance.reconciliation.reopen by a distinct user.
    const canRequest =
      hasStage6ePermission(role, permissions, 'finance.reconciliation.submit') ||
      hasStage6ePermission(role, permissions, 'finance.reconciliation.reopen');
    if (!canRequest) {
      next(
        new AppError(
          403,
          'FORBIDDEN',
          'You do not have permission to request reopening a reconciliation session.',
        ),
      );
      return;
    }
    next();
  },
  validate({ body: requestReconciliationReopenSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const result = await requestReconciliationReopen(id, req.body.reason, getMeta(req));
    res.status(202).json(result);
  },
);

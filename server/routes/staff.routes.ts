import express, { Router, type Request } from 'express';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  createStaffQualificationSchema,
  createStaffSchema,
  listStaffQuerySchema,
  staffAssignmentChangeSchema,
  staffChildParamsSchema,
  staffStatusChangeSchema,
  updateStaffSchema,
  uploadStaffDocumentSchema,
  uploadStaffPhotoSchema,
} from '../../shared/schemas/staff.ts';
import { withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import {
  archiveStaffDocument,
  archiveStaffQualification,
  getStaffDetailById,
  getStaffDocumentFile,
  getStaffFilterOptions,
  getStaffPhotoBytes,
  insertStaffDocument,
  insertStaffQualification,
  listLinkableUsers,
  listStaff,
  updateStaffPhotoBytes,
} from '../repositories/staffRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';
import {
  changeStaffStatus,
  editStaffProfile,
  getStaffDetailProfile,
  recordStaffAssignmentChange,
  registerStaffMember,
} from '../services/staffService.ts';

export const staffRouter = Router();

staffRouter.use(requireAuth);

const largeJsonParser = express.json({ limit: '8mb' });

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

function sanitizeDownloadFilename(name: string): string {
  const cleaned = name.replace(/[^\w.\- ]+/g, '_').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 160) : 'document';
}

function decodeBase64Strict(input: string): Buffer {
  const cleaned = input.includes(',') ? input.split(',').slice(-1)[0] ?? '' : input;
  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.length === 0) {
    throw new AppError(400, 'INVALID_FILE', 'Uploaded file content is empty or invalid.');
  }
  return buffer;
}

// Directory, filters, and linkable login accounts
staffRouter.get('/', requirePermission('staff.read'), async (req, res) => {
  const filters = parseWithZod(listStaffQuerySchema, req.query);
  const result = await listStaff(filters);
  res.status(200).json(result);
});

staffRouter.get('/filters', requirePermission('staff.read'), async (_req, res) => {
  const options = await getStaffFilterOptions();
  res.status(200).json(options);
});

staffRouter.get('/linkable-users', requirePermission('staff.update'), async (req, res) => {
  const currentUserId =
    typeof req.query.currentUserId === 'string' && req.query.currentUserId.length > 0
      ? req.query.currentUserId
      : null;
  const users = await listLinkableUsers(currentUserId);
  res.status(200).json({ users });
});

// Registration
staffRouter.post(
  '/',
  requirePermission('staff.create'),
  validate({ body: createStaffSchema }),
  async (req, res) => {
    const staff = await registerStaffMember(req.body, getMeta(req));
    res.status(201).json({ staff });
  },
);

// Detail profile & updates
staffRouter.get('/:id', requirePermission('staff.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const profile = await getStaffDetailProfile(id);
  res.status(200).json(profile);
});

staffRouter.patch(
  '/:id',
  requirePermission('staff.update'),
  validate({ body: updateStaffSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const staff = await editStaffProfile(id, req.body, getMeta(req));
    res.status(200).json({ staff });
  },
);

staffRouter.post(
  '/:id/assignments',
  requirePermission('staff.assignments.manage'),
  validate({ body: staffAssignmentChangeSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const staff = await recordStaffAssignmentChange(id, req.body, getMeta(req));
    res.status(200).json({ staff });
  },
);

staffRouter.patch(
  '/:id/status',
  requirePermission('staff.archive'),
  validate({ body: staffStatusChangeSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const staff = await changeStaffStatus(id, req.body, getMeta(req));
    res.status(200).json({ staff });
  },
);

// Qualifications
staffRouter.post(
  '/:id/qualifications',
  requirePermission('staff.update'),
  validate({ body: createStaffQualificationSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const meta = getMeta(req);
    const qualification = await withTransaction(async (client) => {
      const existing = await getStaffDetailById(id, client);
      if (!existing) {
        throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff record not found.');
      }
      const created = await insertStaffQualification(client, {
        staffId: id,
        qualificationType: req.body.qualificationType,
        title: req.body.title,
        institution: req.body.institution,
        fieldOfStudy: req.body.fieldOfStudy ?? null,
        yearCompleted: req.body.yearCompleted ?? null,
        gradeOrScore: req.body.gradeOrScore ?? null,
        notes: req.body.notes ?? null,
        actorUserId: meta.actorUserId,
      });
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'staff_qualification_added',
        targetType: 'staff',
        targetId: id,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { qualificationId: created.id, title: created.title },
      });
      return created;
    });
    res.status(201).json({ qualification });
  },
);

staffRouter.delete(
  '/:id/qualifications/:itemId',
  requirePermission('staff.update'),
  async (req, res) => {
    const { id, itemId } = parseWithZod(staffChildParamsSchema, req.params);
    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const archived = await archiveStaffQualification(client, id, itemId);
      if (!archived) {
        throw new AppError(404, 'QUALIFICATION_NOT_FOUND', 'Qualification record not found.');
      }
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'staff_qualification_archived',
        targetType: 'staff',
        targetId: id,
        severity: 'warning',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { qualificationId: itemId },
      });
    });
    res.status(200).json({ success: true });
  },
);

// Photographs
staffRouter.put(
  '/:id/photo',
  requirePermission('staff.update'),
  largeJsonParser,
  validate({ body: uploadStaffPhotoSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const { mimeType, contentBase64 } = req.body as { mimeType: string; contentBase64: string };
    const bytes = decodeBase64Strict(contentBase64);
    if (bytes.length > 2 * 1024 * 1024) {
      throw new AppError(400, 'FILE_TOO_LARGE', 'Staff photo must be 2 MB or smaller.');
    }

    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const updated = await updateStaffPhotoBytes(client, id, mimeType, bytes, meta.actorUserId);
      if (!updated) {
        throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff record not found.');
      }
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'staff_photo_updated',
        targetType: 'staff',
        targetId: id,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { mimeType, bytes: bytes.length },
      });
    });

    res.status(200).json({ success: true });
  },
);

staffRouter.get('/:id/photo', requirePermission('staff.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const photo = await getStaffPhotoBytes(id);
  if (!photo) {
    throw new AppError(404, 'PHOTO_NOT_FOUND', 'No uploaded photograph for this staff member.');
  }
  res.setHeader('Content-Type', photo.mimeType);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(200).send(photo.bytes);
});

// Protected documents
staffRouter.post(
  '/:id/documents',
  requirePermission('staff.documents.manage'),
  largeJsonParser,
  validate({ body: uploadStaffDocumentSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const bytes = decodeBase64Strict(req.body.contentBase64);
    if (bytes.length > 5 * 1024 * 1024) {
      throw new AppError(400, 'FILE_TOO_LARGE', 'Documents must be 5 MB or smaller.');
    }

    const meta = getMeta(req);
    const document = await withTransaction(async (client) => {
      const existing = await getStaffDetailById(id, client);
      if (!existing) {
        throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff record not found.');
      }
      const created = await insertStaffDocument(client, {
        staffId: id,
        documentType: req.body.documentType,
        title: req.body.title,
        originalFilename: sanitizeDownloadFilename(req.body.originalFilename),
        mimeType: req.body.mimeType,
        fileSizeBytes: bytes.length,
        contentBytes: bytes,
        notes: req.body.notes ?? null,
        uploadedBy: meta.actorUserId,
      });
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'staff_document_uploaded',
        targetType: 'staff',
        targetId: id,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { documentId: created.id, documentType: created.documentType, title: created.title },
      });
      return created;
    });

    res.status(201).json({ document });
  },
);

staffRouter.get(
  '/:id/documents/:itemId/download',
  requirePermission('staff.documents.read'),
  async (req, res) => {
    const { id, itemId } = parseWithZod(staffChildParamsSchema, req.params);
    const file = await getStaffDocumentFile(id, itemId);
    if (!file) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Staff document not found.');
    }
    const safeName = sanitizeDownloadFilename(file.filename);
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).send(file.bytes);
  },
);

staffRouter.delete(
  '/:id/documents/:itemId',
  requirePermission('staff.documents.manage'),
  async (req, res) => {
    const { id, itemId } = parseWithZod(staffChildParamsSchema, req.params);
    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const archived = await archiveStaffDocument(client, id, itemId);
      if (!archived) {
        throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Staff document not found.');
      }
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'staff_document_archived',
        targetType: 'staff',
        targetId: id,
        severity: 'warning',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { documentId: itemId },
      });
    });
    res.status(200).json({ success: true });
  },
);

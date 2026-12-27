import express, { Router, type Request } from 'express';
import { uuidParamsSchema } from '../../shared/schemas/admin.ts';
import {
  bulkImportStudentsSchema,
  linkGuardianSchema,
  listStudentsQuerySchema,
  placementActionSchema,
  studentDocumentParamsSchema,
  studentGuardianParamsSchema,
  studentRegistrationSchema,
  studentStatusChangeSchema,
  updateGuardianLinkSchema,
  updateStudentSchema,
  uploadStudentDocumentSchema,
  uploadStudentPhotoSchema,
  withdrawalOrGraduationSchema,
} from '../../shared/schemas/students.ts';
import { withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { requireAuth, requirePermission } from '../middleware/auth.ts';
import { parseWithZod, validate } from '../middleware/validate.ts';
import {
  createGuardian,
  linkGuardianToStudent,
  unlinkGuardianFromStudent,
  updateStudentGuardianLink,
} from '../repositories/guardianRepository.ts';
import {
  archiveStudentDocument,
  getStudentDetailById,
  getStudentDocumentFile,
  getStudentFilterOptions,
  getStudentPhotoBytes,
  insertStudentDocument,
  listStudents,
  updateStudentPhotoBytes,
} from '../repositories/studentRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';
import {
  applyPlacementTransition,
  bulkImportStudents,
  changeStudentStatus,
  editStudentProfile,
  getStudent360Profile,
  registerStudent,
  withdrawOrGraduateStudent,
} from '../services/studentService.ts';

export const studentsRouter = Router();

studentsRouter.use(requireAuth);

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

// Directory & filter options
studentsRouter.get('/', requirePermission('students.read'), async (req, res) => {
  const filters = parseWithZod(listStudentsQuerySchema, req.query);
  const result = await listStudents(filters);
  res.status(200).json(result);
});

studentsRouter.get('/filters', requirePermission('students.read'), async (_req, res) => {
  const options = await getStudentFilterOptions();
  res.status(200).json(options);
});

// Registration & Bulk Import
studentsRouter.post(
  '/',
  requirePermission('students.create'),
  validate({ body: studentRegistrationSchema }),
  async (req, res) => {
    const student = await registerStudent(req.body, getMeta(req));
    res.status(201).json({ student });
  },
);

studentsRouter.post(
  '/import',
  requirePermission('students.import'),
  validate({ body: bulkImportStudentsSchema }),
  async (req, res) => {
    const { dryRun, rows } = req.body as {
      dryRun: boolean;
      rows: Array<Record<string, unknown>>;
    };
    const report = await bulkImportStudents(rows, dryRun, getMeta(req));
    res.status(dryRun ? 200 : 201).json(report);
  },
);

// Student 360 profile & profile updates
studentsRouter.get('/:id', requirePermission('students.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const profile = await getStudent360Profile(id);
  res.status(200).json(profile);
});

studentsRouter.patch(
  '/:id',
  requirePermission('students.update'),
  validate({ body: updateStudentSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const student = await editStudentProfile(id, req.body, getMeta(req));
    res.status(200).json({ student });
  },
);

studentsRouter.patch(
  '/:id/status',
  requirePermission('students.archive'),
  validate({ body: studentStatusChangeSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const student = await changeStudentStatus(id, req.body, getMeta(req));
    res.status(200).json({ student });
  },
);

// Photographs
studentsRouter.put(
  '/:id/photo',
  requirePermission('students.update'),
  largeJsonParser,
  validate({ body: uploadStudentPhotoSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const { mimeType, contentBase64 } = req.body as { mimeType: string; contentBase64: string };
    const bytes = decodeBase64Strict(contentBase64);
    if (bytes.length > 2 * 1024 * 1024) {
      throw new AppError(400, 'FILE_TOO_LARGE', 'Student photo must be 2 MB or smaller.');
    }

    const meta = getMeta(req);
    await withTransaction(async (client) => {
      const updated = await updateStudentPhotoBytes(client, id, mimeType, bytes, meta.actorUserId);
      if (!updated) {
        throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student record not found.');
      }
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'student_photo_updated',
        targetType: 'student',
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

studentsRouter.get('/:id/photo', requirePermission('students.read'), async (req, res) => {
  const { id } = parseWithZod(uuidParamsSchema, req.params);
  const photo = await getStudentPhotoBytes(id);
  if (!photo) {
    throw new AppError(404, 'PHOTO_NOT_FOUND', 'No uploaded photograph for this student.');
  }
  res.setHeader('Content-Type', photo.mimeType);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(200).send(photo.bytes);
});

// Lifecycle endpoints (all transactional, preserving historical placements)
studentsRouter.post(
  '/:id/assign',
  requirePermission('students.transfer'),
  validate({ body: placementActionSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const student = await applyPlacementTransition(id, 'assignment', req.body, getMeta(req));
    res.status(200).json({ student });
  },
);

studentsRouter.post(
  '/:id/promote',
  requirePermission('students.promote'),
  validate({ body: placementActionSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const student = await applyPlacementTransition(id, 'promotion', req.body, getMeta(req));
    res.status(200).json({ student });
  },
);

studentsRouter.post(
  '/:id/transfer',
  requirePermission('students.transfer'),
  validate({ body: placementActionSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const student = await applyPlacementTransition(id, 'transfer', req.body, getMeta(req));
    res.status(200).json({ student });
  },
);

studentsRouter.post(
  '/:id/year-transition',
  requirePermission('students.promote'),
  validate({ body: placementActionSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const student = await applyPlacementTransition(id, 'year_transition', req.body, getMeta(req));
    res.status(200).json({ student });
  },
);

studentsRouter.post(
  '/:id/readmit',
  requirePermission('students.withdraw'),
  validate({ body: placementActionSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const student = await applyPlacementTransition(id, 'readmission', req.body, getMeta(req));
    res.status(200).json({ student });
  },
);

studentsRouter.post(
  '/:id/withdraw',
  requirePermission('students.withdraw'),
  validate({ body: withdrawalOrGraduationSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const student = await withdrawOrGraduateStudent(id, 'withdrawal', req.body, getMeta(req));
    res.status(200).json({ student });
  },
);

studentsRouter.post(
  '/:id/graduate',
  requirePermission('students.withdraw'),
  validate({ body: withdrawalOrGraduationSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const student = await withdrawOrGraduateStudent(id, 'graduation', req.body, getMeta(req));
    res.status(200).json({ student });
  },
);

// Student-guardian linking
studentsRouter.post(
  '/:id/guardians',
  requirePermission('students.manage_guardians'),
  validate({ body: linkGuardianSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const input = req.body as {
      guardianId?: string;
      guardian?: {
        fullName: string;
        phone: string;
        email?: string | null;
        occupation?: string | null;
        address: string;
      };
      relationship: 'father' | 'mother' | 'legal_guardian' | 'grandparent' | 'sibling' | 'uncle_aunt' | 'other';
      isEmergencyContact: boolean;
      isPrimary: boolean;
      authorizedPickup: boolean;
    };

    const meta = getMeta(req);
    const linkId = await withTransaction(async (client) => {
      const student = await getStudentDetailById(id, client);
      if (!student) {
        throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student record not found.');
      }

      let guardianId = input.guardianId;
      if (!guardianId && input.guardian) {
        const createdGuardian = await createGuardian(
          client,
          {
            fullName: input.guardian.fullName,
            phone: input.guardian.phone,
            email: input.guardian.email ?? null,
            occupation: input.guardian.occupation ?? null,
            address: input.guardian.address,
          },
          meta.actorUserId,
        );
        guardianId = createdGuardian.id;
      }

      if (!guardianId) {
        throw new AppError(400, 'GUARDIAN_REQUIRED', 'Select or provide guardian details.');
      }

      const createdLinkId = await linkGuardianToStudent(client, {
        studentId: id,
        guardianId,
        relationship: input.relationship,
        isEmergencyContact: input.isEmergencyContact,
        isPrimary: input.isPrimary,
        authorizedPickup: input.authorizedPickup,
        actorUserId: meta.actorUserId,
      });

      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'student_guardian_linked',
        targetType: 'student',
        targetId: id,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { guardianId, relationship: input.relationship, isPrimary: input.isPrimary },
      });

      return createdLinkId;
    });

    res.status(201).json({ linkId });
  },
);

studentsRouter.patch(
  '/:id/guardians/:linkId',
  requirePermission('students.manage_guardians'),
  validate({ body: updateGuardianLinkSchema }),
  async (req, res) => {
    const { id, linkId } = parseWithZod(studentGuardianParamsSchema, req.params);
    const meta = getMeta(req);

    await withTransaction(async (client) => {
      const updated = await updateStudentGuardianLink(client, {
        studentId: id,
        linkId,
        ...(req.body as Record<string, unknown>),
      });
      if (!updated) {
        throw new AppError(404, 'GUARDIAN_LINK_NOT_FOUND', 'Guardian link not found.');
      }
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'student_guardian_updated',
        targetType: 'student',
        targetId: id,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { linkId, updatedFields: Object.keys(req.body as object) },
      });
    });

    res.status(200).json({ success: true });
  },
);

studentsRouter.delete(
  '/:id/guardians/:linkId',
  requirePermission('students.manage_guardians'),
  async (req, res) => {
    const { id, linkId } = parseWithZod(studentGuardianParamsSchema, req.params);
    const meta = getMeta(req);

    await withTransaction(async (client) => {
      const result = await unlinkGuardianFromStudent(client, id, linkId);
      if (!result.deleted) {
        throw new AppError(404, 'GUARDIAN_LINK_NOT_FOUND', 'Guardian link not found.');
      }
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'student_guardian_unlinked',
        targetType: 'student',
        targetId: id,
        severity: 'warning',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { guardianId: result.guardianId },
      });
    });

    res.status(200).json({ success: true });
  },
);

// Protected Documents
studentsRouter.post(
  '/:id/documents',
  requirePermission('students.documents.manage'),
  largeJsonParser,
  validate({ body: uploadStudentDocumentSchema }),
  async (req, res) => {
    const { id } = parseWithZod(uuidParamsSchema, req.params);
    const input = req.body as {
      documentType:
        | 'birth_certificate'
        | 'transfer_certificate'
        | 'photograph'
        | 'identity_proof'
        | 'medical_record'
        | 'academic_transcript'
        | 'other';
      title: string;
      originalFilename: string;
      mimeType: string;
      contentBase64: string;
      notes: string | null;
    };

    const bytes = decodeBase64Strict(input.contentBase64);
    if (bytes.length > 5 * 1024 * 1024) {
      throw new AppError(400, 'FILE_TOO_LARGE', 'Documents must be 5 MB or smaller.');
    }

    const meta = getMeta(req);
    const document = await withTransaction(async (client) => {
      const student = await getStudentDetailById(id, client);
      if (!student) {
        throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student record not found.');
      }

      const created = await insertStudentDocument(client, {
        studentId: id,
        documentType: input.documentType,
        title: input.title,
        originalFilename: sanitizeDownloadFilename(input.originalFilename),
        mimeType: input.mimeType,
        fileSizeBytes: bytes.length,
        contentBytes: bytes,
        notes: input.notes ?? null,
        uploadedBy: meta.actorUserId,
      });

      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'student_document_uploaded',
        targetType: 'student',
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

studentsRouter.get(
  '/:id/documents/:documentId/download',
  requirePermission('students.documents.read'),
  async (req, res) => {
    const { id, documentId } = parseWithZod(studentDocumentParamsSchema, req.params);
    const file = await getStudentDocumentFile(id, documentId);
    if (!file) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Student document not found.');
    }

    const safeName = sanitizeDownloadFilename(file.filename);
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).send(file.bytes);
  },
);

studentsRouter.delete(
  '/:id/documents/:documentId',
  requirePermission('students.documents.manage'),
  async (req, res) => {
    const { id, documentId } = parseWithZod(studentDocumentParamsSchema, req.params);
    const meta = getMeta(req);

    await withTransaction(async (client) => {
      const archived = await archiveStudentDocument(client, id, documentId);
      if (!archived) {
        throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Student document not found.');
      }
      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'student_document_archived',
        targetType: 'student',
        targetId: id,
        severity: 'warning',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { documentId },
      });
    });

    res.status(200).json({ success: true });
  },
);

import { AppError } from './errors.ts';

export const ALLOWED_PHOTO_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const ALLOWED_DOCUMENT_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

const MIME_EXTENSIONS: Record<string, readonly string[]> = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'application/pdf': ['.pdf'],
};

// Flat linear-time base64 character check (avoids V8 stack overflow from grouped quantifiers on multi-MB strings).
const STRICT_BASE64_CHARS_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Strictly decodes base64 content (optionally stripping a leading data URI prefix).
 * Rejects whitespace pollution, non-base64 characters, malformed padding, or empty payloads.
 */
export function decodeBase64Strict(input: string): Buffer {
  if (typeof input !== 'string' || input.trim().length === 0) {
    throw new AppError(400, 'INVALID_FILE', 'Uploaded file content is empty or invalid.');
  }

  let payload = input.trim();
  const commaIdx = payload.indexOf(',');
  if (payload.startsWith('data:') && commaIdx !== -1) {
    payload = payload.slice(commaIdx + 1);
  }
  payload = payload.replace(/\s+/g, '');

  if (payload.length === 0 || payload.length % 4 !== 0 || !STRICT_BASE64_CHARS_RE.test(payload)) {
    throw new AppError(400, 'INVALID_FILE', 'Uploaded file content is not valid base64 data.');
  }

  const buffer = Buffer.from(payload, 'base64');
  if (buffer.length === 0) {
    throw new AppError(400, 'INVALID_FILE', 'Uploaded file content is empty or invalid.');
  }
  return buffer;
}

/**
 * Detects file MIME type strictly from binary magic-byte signatures.
 * Returns null if the signature does not match an allowed format.
 */
export function detectMimeFromMagicBytes(bytes: Buffer): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  return null;
}

export function sanitizeDownloadFilename(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? 'document';
  const cleaned = base.replace(/[^\w.\- ]+/g, '_').replace(/\.{2,}/g, '.').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 160) : 'document';
}

export function hasMatchingExtension(filename: string, mimeType: string): boolean {
  const allowed = MIME_EXTENSIONS[mimeType];
  if (!allowed) return false;
  const lower = filename.toLowerCase();
  return allowed.some((ext) => lower.endsWith(ext));
}

export function validateUploadedFile(options: {
  contentBase64: string;
  declaredMimeType: string;
  maxBytes: number;
  allowedMimes: ReadonlySet<string>;
  originalFilename?: string;
  label: string;
}): { bytes: Buffer; mimeType: string; safeFilename?: string } {
  const { contentBase64, declaredMimeType, maxBytes, allowedMimes, originalFilename, label } = options;

  if (!allowedMimes.has(declaredMimeType)) {
    throw new AppError(400, 'UNSUPPORTED_FILE_TYPE', `Unsupported file type for ${label}.`);
  }

  const bytes = decodeBase64Strict(contentBase64);
  if (bytes.length > maxBytes) {
    const mb = Math.floor(maxBytes / (1024 * 1024));
    throw new AppError(400, 'FILE_TOO_LARGE', `${label} must be ${mb} MB or smaller.`);
  }

  const detectedMime = detectMimeFromMagicBytes(bytes);
  if (!detectedMime || !allowedMimes.has(detectedMime)) {
    throw new AppError(
      400,
      'INVALID_FILE_SIGNATURE',
      `${label} content does not match a permitted file format.`,
    );
  }
  if (detectedMime !== declaredMimeType) {
    throw new AppError(
      400,
      'FILE_TYPE_MISMATCH',
      `${label} content signature (${detectedMime}) does not match declared MIME type (${declaredMimeType}).`,
    );
  }

  if (originalFilename !== undefined) {
    const safeFilename = sanitizeDownloadFilename(originalFilename);
    if (!hasMatchingExtension(safeFilename, detectedMime)) {
      throw new AppError(
        400,
        'INVALID_FILE_EXTENSION',
        `${label} filename extension does not match its detected type (${detectedMime}).`,
      );
    }
    return { bytes, mimeType: detectedMime, safeFilename };
  }

  return { bytes, mimeType: detectedMime };
}

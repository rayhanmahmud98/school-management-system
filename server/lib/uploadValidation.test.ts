import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALLOWED_DOCUMENT_MIMES,
  ALLOWED_PHOTO_MIMES,
  decodeBase64Strict,
  detectMimeFromMagicBytes,
  hasMatchingExtension,
  sanitizeDownloadFilename,
  validateUploadedFile,
} from './uploadValidation.ts';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = Buffer.from('RIFF\x24\x00\x00\x00WEBP', 'binary');
const PDF_BYTES = Buffer.from('%PDF-1.7\n1 0 obj\n', 'ascii');
const HTML_BYTES = Buffer.from('<!doctype html><script>alert(1)</script>', 'ascii');

test('detectMimeFromMagicBytes identifies permitted binary headers and rejects HTML/unknown', () => {
  assert.equal(detectMimeFromMagicBytes(PNG_BYTES), 'image/png');
  assert.equal(detectMimeFromMagicBytes(JPEG_BYTES), 'image/jpeg');
  assert.equal(detectMimeFromMagicBytes(WEBP_BYTES), 'image/webp');
  assert.equal(detectMimeFromMagicBytes(PDF_BYTES), 'application/pdf');
  assert.equal(detectMimeFromMagicBytes(HTML_BYTES), null);
});

test('decodeBase64Strict accepts valid base64/data URI and rejects malformed data (SEC-07)', () => {
  const b64 = PNG_BYTES.toString('base64');
  assert.deepEqual(decodeBase64Strict(b64), PNG_BYTES);
  assert.deepEqual(decodeBase64Strict(`data:image/png;base64,${b64}`), PNG_BYTES);
  assert.throws(() => decodeBase64Strict('not!valid@base64'));
  assert.throws(() => decodeBase64Strict('abc'));
  assert.throws(() => decodeBase64Strict(''));
});

test('validateUploadedFile rejects spoofed MIME types, HTML payloads, and bad extensions (SEC-07, SEC-18)', () => {
  const ok = validateUploadedFile({
    contentBase64: PDF_BYTES.toString('base64'),
    declaredMimeType: 'application/pdf',
    maxBytes: 1024,
    allowedMimes: ALLOWED_DOCUMENT_MIMES,
    originalFilename: 'transcript.pdf',
    label: 'Document',
  });
  assert.equal(ok.mimeType, 'application/pdf');
  assert.equal(ok.safeFilename, 'transcript.pdf');

  // HTML disguised as PNG
  assert.throws(() =>
    validateUploadedFile({
      contentBase64: HTML_BYTES.toString('base64'),
      declaredMimeType: 'image/png',
      maxBytes: 1024,
      allowedMimes: ALLOWED_PHOTO_MIMES,
      label: 'Photo',
    }),
  );

  // Valid JPEG bytes declared as image/png
  assert.throws(() =>
    validateUploadedFile({
      contentBase64: JPEG_BYTES.toString('base64'),
      declaredMimeType: 'image/png',
      maxBytes: 1024,
      allowedMimes: ALLOWED_PHOTO_MIMES,
      label: 'Photo',
    }),
  );

  // Valid PDF bytes with mismatched filename extension
  assert.throws(() =>
    validateUploadedFile({
      contentBase64: PDF_BYTES.toString('base64'),
      declaredMimeType: 'application/pdf',
      maxBytes: 1024,
      allowedMimes: ALLOWED_DOCUMENT_MIMES,
      originalFilename: 'invoice.png',
      label: 'Document',
    }),
  );
});

test('sanitizeDownloadFilename strips directory traversal and control chars (SEC-18)', () => {
  assert.equal(sanitizeDownloadFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeDownloadFilename('report\r\nX-Injected:1.pdf'), 'report_X-Injected_1.pdf');
  assert.equal(hasMatchingExtension('photo.jpeg', 'image/jpeg'), true);
  assert.equal(hasMatchingExtension('photo.exe', 'image/jpeg'), false);
});

import { InvalidDocumentPathError } from './errors.js';

const WINDOWS_RESERVED = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

const FORBIDDEN_CHARS = /[\\<>:"|?*\x00-\x1f\x7f]/;

/**
 * Validates and normalizes a portable relative Markdown path for Git storage.
 * Rejects path traversal, `.git` segments, control chars, Windows reserved names,
 * and non-NFC Unicode sequences so clones work cleanly across macOS/Linux/Windows.
 */
export function validateDocumentPath(rawPath: string): string {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new InvalidDocumentPathError(String(rawPath), 'Path must be a non-empty string');
  }
  const byteLength = Buffer.byteLength(rawPath, 'utf8');
  if (byteLength === 0 || byteLength > 240) {
    throw new InvalidDocumentPathError(rawPath, 'Path must be 1..240 UTF-8 bytes');
  }
  if (!rawPath.endsWith('.md')) {
    throw new InvalidDocumentPathError(rawPath, 'Document path must end with .md');
  }
  if (rawPath.normalize('NFC') !== rawPath) {
    throw new InvalidDocumentPathError(rawPath, 'Document path must be Unicode NFC normalized');
  }
  if (rawPath.startsWith('/') || rawPath.endsWith('/')) {
    throw new InvalidDocumentPathError(rawPath, 'Document path must be relative');
  }

  const segments = rawPath.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new InvalidDocumentPathError(rawPath, 'Path traversal or empty segment is forbidden');
    }
    if (segment.toLowerCase().startsWith('.git')) {
      throw new InvalidDocumentPathError(rawPath, '.git path segments are forbidden');
    }
    if (segment !== segment.trim() || segment.endsWith('.')) {
      throw new InvalidDocumentPathError(rawPath, 'Segments cannot have leading/trailing spaces or trailing dots');
    }
    if (FORBIDDEN_CHARS.test(segment)) {
      throw new InvalidDocumentPathError(rawPath, 'Path contains forbidden characters');
    }
    const stem = (segment.split('.')[0] ?? '').toUpperCase();
    if (WINDOWS_RESERVED.has(stem)) {
      throw new InvalidDocumentPathError(rawPath, 'Path uses a reserved OS filename');
    }
  }

  return rawPath;
}

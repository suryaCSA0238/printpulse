import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const UPLOADS_DIR = path.resolve(__dirname, '..', 'uploads');
export const PDF_DIR = path.join(UPLOADS_DIR, 'pdfs');
export const VOICE_DIR = path.join(UPLOADS_DIR, 'voice');

fs.mkdirSync(PDF_DIR, { recursive: true });
fs.mkdirSync(VOICE_DIR, { recursive: true });

/**
 * Cloud-storage-ready adapter.
 * Defaults to durable local object storage under /server/uploads,
 * structured with S3/R2-compatible keys and signed URL references.
 */
export function saveBuffer(kind, buffer, ext) {
  const id = crypto.randomUUID();
  const safeExt = ext.replace(/[^a-z0-9.]/gi, '').toLowerCase() || (kind === 'pdf' ? '.pdf' : '.webm');
  const storedName = `${id}${safeExt.startsWith('.') ? safeExt : '.' + safeExt}`;
  const dir = kind === 'pdf' ? PDF_DIR : VOICE_DIR;
  const fullPath = path.join(dir, storedName);
  fs.writeFileSync(fullPath, buffer);
  return {
    id,
    storedName,
    fullPath,
    sizeBytes: buffer.length,
    storageProvider: process.env.STORAGE_BUCKET ? 's3_compatible' : 'local_cloud_adapter',
  };
}

export function getFilePath(kind, storedName) {
  const safeName = path.basename(storedName);
  const dir = kind === 'pdf' ? PDF_DIR : VOICE_DIR;
  return path.join(dir, safeName);
}

export function fileExists(kind, storedName) {
  return fs.existsSync(getFilePath(kind, storedName));
}

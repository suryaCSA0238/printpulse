import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const UPLOADS_DIR = path.resolve(__dirname, '..', 'uploads');
export const PDF_DIR = path.join(UPLOADS_DIR, 'pdfs');
export const VOICE_DIR = path.join(UPLOADS_DIR, 'voice');

fs.mkdirSync(PDF_DIR, { recursive: true });
fs.mkdirSync(VOICE_DIR, { recursive: true });

const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim();
const SUPABASE_SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

const supabase =
  SUPABASE_URL && SUPABASE_SERVICE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;

function bucketFor(kind) {
  return kind === 'pdf' ? 'printpulse-pdfs' : 'printpulse-voice';
}

export function getStorageMode() {
  return supabase ? 'supabase_storage' : 'local_disk';
}

/**
 * Dual-mode storage adapter:
 * - Uses private Supabase Storage buckets when SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY are set.
 * - Falls back seamlessly to local durable disk storage when running locally without Supabase keys.
 */
export async function saveBuffer(kind, buffer, ext, mimeType) {
  const id = crypto.randomUUID();
  const safeExt = ext.replace(/[^a-z0-9.]/gi, '').toLowerCase() || (kind === 'pdf' ? '.pdf' : '.webm');
  const storedName = `${id}${safeExt.startsWith('.') ? safeExt : '.' + safeExt}`;

  if (supabase) {
    const bucket = bucketFor(kind);
    const { error } = await supabase.storage.from(bucket).upload(storedName, buffer, {
      contentType: mimeType || (kind === 'pdf' ? 'application/pdf' : 'audio/webm'),
      upsert: false,
    });
    if (error) throw new Error(`Supabase Storage upload failed: ${error.message}`);
    return {
      id,
      storedName,
      sizeBytes: buffer.length,
      storageProvider: 'supabase_storage',
    };
  }

  const dir = kind === 'pdf' ? PDF_DIR : VOICE_DIR;
  const fullPath = path.join(dir, storedName);
  fs.writeFileSync(fullPath, buffer);
  return {
    id,
    storedName,
    fullPath,
    sizeBytes: buffer.length,
    storageProvider: 'local_disk',
  };
}

export async function readBuffer(kind, storedName, storageProvider) {
  if (supabase && storageProvider === 'supabase_storage') {
    const { data, error } = await supabase.storage.from(bucketFor(kind)).download(path.basename(storedName));
    if (error || !data) return null;
    const arrBuf = await data.arrayBuffer();
    return Buffer.from(arrBuf);
  }
  const fullPath = getFilePath(kind, storedName);
  if (!fs.existsSync(fullPath)) return null;
  return fs.readFileSync(fullPath);
}

export function getFilePath(kind, storedName) {
  const safeName = path.basename(storedName);
  const dir = kind === 'pdf' ? PDF_DIR : VOICE_DIR;
  return path.join(dir, safeName);
}

export function fileExists(kind, storedName) {
  return fs.existsSync(getFilePath(kind, storedName));
}

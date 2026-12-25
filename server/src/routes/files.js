import { Router } from 'express';
import fs from 'node:fs';
import { db } from '../db.js';
import { requireAuth } from '../auth.js';
import { getFilePath } from '../storage.js';

const router = Router();

router.get('/:id', requireAuth, (req, res) => {
  const file = db.prepare('SELECT * FROM files WHERE id = ?').get(req.params.id);
  if (!file) return res.status(404).json({ error: 'File not found' });

  // Authorize: owner, admin, or provider assigned to an order referencing this file
  let allowed = req.user.role === 'admin' || file.owner_id === req.user.id;
  if (!allowed && ['print_shop', 'printer_owner'].includes(req.user.role)) {
    const order = db
      .prepare('SELECT id FROM orders WHERE provider_id = ? AND (pdf_file_id = ? OR voice_file_id = ?) LIMIT 1')
      .get(req.user.id, file.id, file.id);
    allowed = Boolean(order);
  }
  if (!allowed) return res.status(403).json({ error: 'Not authorized to access this file' });

  const fullPath = getFilePath(file.kind, file.stored_name);
  if (!fs.existsSync(fullPath)) return res.status(404).json({ error: 'Stored file missing on disk' });

  res.setHeader('Content-Type', file.mime_type);
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(file.original_name)}"`);
  res.setHeader('Accept-Ranges', 'bytes');
  fs.createReadStream(fullPath).pipe(res);
});

export default router;

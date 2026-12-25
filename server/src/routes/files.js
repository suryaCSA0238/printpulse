import { Router } from 'express';
import fs from 'node:fs';
import { db } from '../db.js';
import { requireAuth } from '../auth.js';
import { getFilePath, readBuffer } from '../storage.js';

const router = Router();

router.get('/:id', requireAuth, async (req, res) => {
  try {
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

    res.setHeader('Content-Type', file.mime_type);
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(file.original_name)}"`);
    res.setHeader('Accept-Ranges', 'bytes');

    if (file.storage_provider === 'supabase_storage') {
      const buf = await readBuffer(file.kind, file.stored_name, 'supabase_storage');
      if (!buf) return res.status(404).json({ error: 'Stored file missing in Supabase Storage' });
      res.setHeader('Content-Length', buf.length);
      return res.send(buf);
    }

    const fullPath = getFilePath(file.kind, file.stored_name);
    if (!fs.existsSync(fullPath)) return res.status(404).json({ error: 'Stored file missing on disk' });
    fs.createReadStream(fullPath).pipe(res);
  } catch (err) {
    res.status(500).json({ error: err.message || 'File download error' });
  }
});

export default router;

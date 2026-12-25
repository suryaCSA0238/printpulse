import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { hashPassword, verifyPassword, signToken, sanitizeUser, requireAuth } from '../auth.js';
import { validateProviderPrice, BASIC_PRINT_KEYS, SHOP_ONLY_KEYS } from '../pricing.js';
import { broadcastAll, broadcastToRoles } from '../ws.js';

const router = Router();

const signupSchema = z.object({
  role: z.enum(['customer', 'print_shop', 'printer_owner']),
  name: z.string().trim().min(2).max(80),
  phone: z.string().trim().regex(/^[0-9+\-\s]{8,15}$/, 'Enter a valid phone number'),
  password: z.string().min(6).max(64),
  address: z.string().trim().max(240).optional().default(''),
  college_name: z.string().trim().max(120).optional().default(''),
  lat: z.number().finite().min(-90).max(90).optional().nullable(),
  lng: z.number().finite().min(-180).max(180).optional().nullable(),
  upi_id: z.string().trim().max(100).optional().default(''),
});

const loginSchema = z.object({
  phone: z.string().trim().min(3).max(40),
  password: z.string().min(1).max(64),
  expectedRole: z.enum(['customer', 'provider', 'admin']).optional(),
});

function normalizePhone(phone) {
  return phone.replace(/[\s\-]/g, '');
}

// First-run Admin bootstrap check
router.get('/setup-status', (_req, res) => {
  const count = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get().cnt;
  res.json({ needsAdminSetup: count === 0 });
});

// Create the very first Admin account (permanently locked once an Admin exists)
router.post('/setup-admin', (req, res) => {
  const existingAdmins = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get().cnt;
  if (existingAdmins > 0) {
    return res.status(403).json({ error: 'Admin account is already configured. Please sign in.' });
  }
  const schema = z.object({
    name: z.string().trim().min(2).max(80),
    phone: z.string().trim().regex(/^[0-9+\-\s]{8,15}$/, 'Enter a valid phone number'),
    password: z.string().min(6).max(64),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid admin details' });
  }
  const phone = normalizePhone(parsed.data.phone);
  const dup = db.prepare('SELECT id FROM users WHERE phone = ?').get(phone);
  if (dup) {
    return res.status(409).json({ error: 'This phone number is already registered.' });
  }
  const info = db.prepare(`
    INSERT INTO users (role, name, phone, password_hash, address, is_online, rating)
    VALUES ('admin', ?, ?, ?, 'PrintPulse Admin', 1, 5.0)
  `).run(parsed.data.name, phone, hashPassword(parsed.data.password));
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(info.lastInsertRowid));
  const token = signToken(user);
  return res.status(201).json({ token, user: sanitizeUser(user) });
});

router.post('/signup', (req, res) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid signup data' });
  }
  const data = parsed.data;
  const phone = normalizePhone(data.phone);

  const existing = db.prepare('SELECT id FROM users WHERE phone = ?').get(phone);
  if (existing) {
    return res.status(409).json({ error: 'An account with this phone number already exists.' });
  }

  if ((data.role === 'print_shop' || data.role === 'printer_owner') && data.address.length < 4) {
    return res.status(400).json({ error: 'Providers must enter a pickup address.' });
  }

  const lat = data.lat ?? 13.0285;
  const lng = data.lng ?? 80.0159;

  const info = db.prepare(`
    INSERT INTO users (role, name, phone, password_hash, address, college_name, lat, lng, is_online, upi_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    data.role,
    data.name,
    phone,
    hashPassword(data.password),
    data.address,
    data.college_name,
    lat,
    lng,
    data.upi_id || `${phone.slice(-10)}@upi`
  );

  const userId = Number(info.lastInsertRowid);

  // Initialize default compliant prices for new providers
  if (data.role === 'print_shop' || data.role === 'printer_owner') {
    const limits = db.prepare('SELECT * FROM price_limits').all();
    const limitMap = Object.fromEntries(limits.map((l) => [l.key, l]));
    const insertPrice = db.prepare(`
      INSERT INTO provider_prices (provider_id, service_key, enabled, price_paise)
      VALUES (?, ?, ?, ?)
    `);

    const defaults = {
      bw_single: 200,
      bw_double: 300,
      color_single: 800,
      color_double: 1200,
      spiral_binding: 3500,
      soft_binding: 6000,
      lamination: 2500,
    };

    for (const key of BASIC_PRINT_KEYS) {
      const rule = limitMap[key];
      const price = rule
        ? Math.min(Math.max(defaults[key], rule.min_price_paise), rule.max_price_paise)
        : defaults[key];
      if (validateProviderPrice(data.role, key, price).ok) {
        insertPrice.run(userId, key, 1, price);
      }
    }

    if (data.role === 'print_shop') {
      for (const key of SHOP_ONLY_KEYS) {
        const rule = limitMap[key];
        const price = rule
          ? Math.min(Math.max(defaults[key], rule.min_price_paise), rule.max_price_paise)
          : defaults[key];
        insertPrice.run(userId, key, 1, price);
      }
    }
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  const token = signToken(user);

  broadcastToRoles(['admin'], 'account:updated', { user: sanitizeUser(user), action: 'created' });
  if (data.role !== 'customer') {
    broadcastAll('provider:status_changed', { providerId: userId, isOnline: true, action: 'registered' });
  }

  return res.status(201).json({ token, user: sanitizeUser(user) });
});

router.post('/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credentials' });
  }

  const phone = normalizePhone(parsed.data.phone);
  const user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
  if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid phone number or password.' });
  }

  if (parsed.data.expectedRole === 'customer' && user.role !== 'customer') {
    return res.status(403).json({ error: 'Please use the Provider App or Admin Dashboard for this account.' });
  }
  if (parsed.data.expectedRole === 'provider' && !['print_shop', 'printer_owner'].includes(user.role)) {
    return res.status(403).json({ error: 'This login is restricted to Print Shops and Printer Owners.' });
  }
  if (parsed.data.expectedRole === 'admin' && user.role !== 'admin') {
    return res.status(403).json({ error: 'Administrator privileges are required.' });
  }

  if (user.is_suspended) {
    return res.status(403).json({
      error: user.suspension_reason
        ? `Account suspended: ${user.suspension_reason}`
        : 'Your account has been suspended by an administrator.',
    });
  }

  const token = signToken(user);
  return res.json({ token, user: sanitizeUser(user) });
});

router.get('/me', requireAuth, (req, res) => {
  return res.json({ user: sanitizeUser(req.user) });
});

router.patch('/profile', requireAuth, (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(80).optional(),
    address: z.string().trim().max(240).optional(),
    college_name: z.string().trim().max(120).optional(),
    lat: z.number().finite().min(-90).max(90).optional(),
    lng: z.number().finite().min(-180).max(180).optional(),
    upi_id: z.string().trim().max(100).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile update' });
  }
  const d = parsed.data;
  db.prepare(`
    UPDATE users SET
      name = COALESCE(?, name),
      address = COALESCE(?, address),
      college_name = COALESCE(?, college_name),
      lat = COALESCE(?, lat),
      lng = COALESCE(?, lng),
      upi_id = COALESCE(?, upi_id),
      updated_at = datetime('now')
    WHERE id = ?
  `).run(
    d.name ?? null,
    d.address ?? null,
    d.college_name ?? null,
    d.lat ?? null,
    d.lng ?? null,
    d.upi_id ?? null,
    req.user.id
  );
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  return res.json({ user: sanitizeUser(updated) });
});

export default router;

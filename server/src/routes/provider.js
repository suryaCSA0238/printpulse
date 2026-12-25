import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth, requireRoles, sanitizeUser } from '../auth.js';
import {
  getAllPriceLimits,
  validateProviderPrice,
  validateCustomServicePrice,
  BASIC_PRINT_KEYS,
  SHOP_ONLY_KEYS,
} from '../pricing.js';
import { broadcastAll, broadcastToUser, broadcastToRoles, emitActivity } from '../ws.js';

const router = Router();

router.use(requireAuth, requireRoles('print_shop', 'printer_owner'));

function formatOrderForProvider(row) {
  const customer = db
    .prepare('SELECT id, name, phone, college_name FROM users WHERE id = ?')
    .get(row.customer_id);
  const events = db
    .prepare('SELECT status, title, actor_role, created_at FROM order_events WHERE order_id = ? ORDER BY id ASC')
    .all(row.id);

  // Never expose raw OTP to provider! They must verify what the customer shows them.
  const { pickup_otp, ...safeRow } = row;
  return {
    ...safeRow,
    lamination: Boolean(safeRow.lamination),
    alarm_acknowledged: Boolean(safeRow.alarm_acknowledged),
    has_pickup_otp: Boolean(pickup_otp),
    custom_services: JSON.parse(safeRow.custom_services_snapshot_json || '[]'),
    customer: customer || null,
    events,
  };
}

// Provider full dashboard snapshot
router.get('/dashboard', (req, res) => {
  const providerId = req.user.id;
  const orders = db
    .prepare("SELECT * FROM orders WHERE provider_id = ? AND status != 'AWAITING_PAYMENT' ORDER BY id DESC LIMIT 100")
    .all(providerId);

  const statsRow = db.prepare(`
    SELECT
      COUNT(CASE WHEN payment_status = 'paid' THEN 1 END) AS paid_orders,
      COUNT(CASE WHEN status = 'SENT' THEN 1 END) AS received_count,
      COUNT(CASE WHEN status = 'ON_PROCESS' THEN 1 END) AS on_process_count,
      COUNT(CASE WHEN status = 'READY' THEN 1 END) AS ready_count,
      COUNT(CASE WHEN status = 'PICKED_UP' THEN 1 END) AS completed_count,
      COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_pages ELSE 0 END), 0) AS total_pages,
      COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_amount_paise ELSE 0 END), 0) AS gross_revenue_paise,
      COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN commission_paise ELSE 0 END), 0) AS commission_deducted_paise,
      COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN provider_payout_paise ELSE 0 END), 0) AS net_earnings_paise
    FROM orders
    WHERE provider_id = ?
  `).get(providerId);

  const unackCount = db
    .prepare("SELECT COUNT(*) AS cnt FROM orders WHERE provider_id = ? AND status = 'SENT' AND alarm_acknowledged = 0")
    .get(providerId).cnt;

  const payouts = db
    .prepare('SELECT * FROM payouts WHERE provider_id = ? ORDER BY id DESC LIMIT 20')
    .all(providerId);

  res.json({
    provider: sanitizeUser(req.user),
    stats: {
      ...statsRow,
      unacknowledged_alarms: unackCount,
    },
    orders: orders.map(formatOrderForProvider),
    payouts,
  });
});

// Toggle online/offline state with real-time broadcast
router.patch('/status', (req, res) => {
  const isOnline = Boolean(req.body?.is_online);
  db.prepare("UPDATE users SET is_online = ?, updated_at = datetime('now') WHERE id = ?").run(
    isOnline ? 1 : 0,
    req.user.id
  );
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  broadcastAll('provider:status_changed', {
    providerId: req.user.id,
    name: req.user.name,
    role: req.user.role,
    isOnline,
  });
  emitActivity({
    category: 'provider',
    severity: isOnline ? 'success' : 'warn',
    title: `${req.user.name} went ${isOnline ? 'ONLINE' : 'OFFLINE'}`,
    detail: req.user.role === 'print_shop' ? 'Print Shop' : 'Printer Owner',
    actor_role: req.user.role,
  });
  res.json({ provider: sanitizeUser(updated) });
});

// Get services, prices & admin-enforced price limits
router.get('/services', (req, res) => {
  const isShop = req.user.role === 'print_shop';
  const allowedKeys = isShop ? [...BASIC_PRINT_KEYS, ...SHOP_ONLY_KEYS] : BASIC_PRINT_KEYS;
  const limits = getAllPriceLimits().filter((l) => allowedKeys.includes(l.key));
  const currentPrices = db
    .prepare('SELECT service_key, enabled, price_paise FROM provider_prices WHERE provider_id = ?')
    .all(req.user.id);
  const priceMap = Object.fromEntries(currentPrices.map((p) => [p.service_key, p]));

  const items = limits.map((limit) => ({
    key: limit.key,
    label: limit.label,
    category: limit.category,
    unit: limit.unit,
    description: limit.description,
    min_price_paise: limit.min_price_paise,
    max_price_paise: limit.max_price_paise,
    enabled: Boolean(priceMap[limit.key]?.enabled ?? (limit.category === 'print')),
    price_paise: priceMap[limit.key]?.price_paise ?? limit.min_price_paise,
  }));

  const customServices = isShop
    ? db.prepare('SELECT * FROM custom_services WHERE provider_id = ? ORDER BY id DESC').all(req.user.id)
    : [];
  const customLimit = getAllPriceLimits().find((l) => l.key === 'custom_service');

  res.json({
    role: req.user.role,
    can_manage_addons: isShop,
    services: items,
    custom_services: customServices.map((c) => ({ ...c, enabled: Boolean(c.enabled) })),
    custom_price_limit: customLimit || { min_price_paise: 500, max_price_paise: 200000 },
  });
});

// Update pricing & basic service toggles — strictly validated against Admin min/max caps
router.put('/services', (req, res) => {
  const schema = z.object({
    items: z.array(
      z.object({
        key: z.string(),
        enabled: z.boolean(),
        price_paise: z.number().int().min(0),
      })
    ),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid price payload' });
  }

  // Validate ALL items before mutating
  for (const item of parsed.data.items) {
    const check = validateProviderPrice(req.user.role, item.key, item.price_paise);
    if (!check.ok) {
      return res.status(400).json({ error: check.error, serviceKey: item.key });
    }
  }

  const upsert = db.prepare(`
    INSERT INTO provider_prices (provider_id, service_key, enabled, price_paise, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(provider_id, service_key) DO UPDATE SET
      enabled = excluded.enabled,
      price_paise = excluded.price_paise,
      updated_at = datetime('now')
  `);
  for (const item of parsed.data.items) {
    upsert.run(req.user.id, item.key, item.enabled ? 1 : 0, item.price_paise);
  }

  broadcastAll('pricing:updated', { providerId: req.user.id });
  res.json({ ok: true, message: 'Prices saved and verified within admin limits.' });
});

// Add custom service (STRICTLY Print Shop only — Printer Owner returns 403!)
router.post('/custom-services', (req, res) => {
  if (req.user.role !== 'print_shop') {
    return res.status(403).json({
      error: 'Printer Owners are strictly print-only and cannot add custom services.',
    });
  }
  const schema = z.object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(240).optional().default(''),
    unit: z.string().trim().min(1).max(30).optional().default('per job'),
    price_paise: z.number().int().positive(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid custom service' });
  }
  const priceCheck = validateCustomServicePrice(parsed.data.price_paise);
  if (!priceCheck.ok) {
    return res.status(400).json({ error: priceCheck.error });
  }

  const info = db.prepare(`
    INSERT INTO custom_services (provider_id, name, description, unit, price_paise, status, enabled)
    VALUES (?, ?, ?, ?, ?, 'pending', 1)
  `).run(req.user.id, parsed.data.name, parsed.data.description, parsed.data.unit, parsed.data.price_paise);

  const svc = db.prepare('SELECT * FROM custom_services WHERE id = ?').get(Number(info.lastInsertRowid));
  broadcastToRoles(['admin'], 'service:updated', { action: 'submitted', service: svc });
  res.status(201).json({ service: { ...svc, enabled: Boolean(svc.enabled) } });
});

router.patch('/custom-services/:id', (req, res) => {
  if (req.user.role !== 'print_shop') {
    return res.status(403).json({ error: 'Printer Owners are strictly print-only.' });
  }
  const svc = db.prepare('SELECT * FROM custom_services WHERE id = ? AND provider_id = ?').get(Number(req.params.id), req.user.id);
  if (!svc) return res.status(404).json({ error: 'Custom service not found' });

  const newPrice = req.body.price_paise != null ? Number(req.body.price_paise) : svc.price_paise;
  const priceCheck = validateCustomServicePrice(newPrice);
  if (!priceCheck.ok) return res.status(400).json({ error: priceCheck.error });

  const newEnabled = req.body.enabled != null ? (req.body.enabled ? 1 : 0) : svc.enabled;
  db.prepare("UPDATE custom_services SET price_paise = ?, enabled = ?, updated_at = datetime('now') WHERE id = ?").run(
    newPrice,
    newEnabled,
    svc.id
  );
  const updated = db.prepare('SELECT * FROM custom_services WHERE id = ?').get(svc.id);
  broadcastAll('service:updated', { action: 'toggled', providerId: req.user.id });
  res.json({ service: { ...updated, enabled: Boolean(updated.enabled) } });
});

router.delete('/custom-services/:id', (req, res) => {
  if (req.user.role !== 'print_shop') {
    return res.status(403).json({ error: 'Printer Owners are strictly print-only.' });
  }
  db.prepare('DELETE FROM custom_services WHERE id = ? AND provider_id = ?').run(Number(req.params.id), req.user.id);
  broadcastAll('service:updated', { action: 'deleted', providerId: req.user.id });
  res.json({ ok: true });
});

// Acknowledge incoming new order alarm
router.post('/orders/:id/ack', (req, res) => {
  const orderId = Number(req.params.id);
  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND provider_id = ?').get(orderId, req.user.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  db.prepare("UPDATE orders SET alarm_acknowledged = 1, updated_at = datetime('now') WHERE id = ?").run(orderId);
  res.json({ ok: true });
});

// Update order status: SENT (Received) -> ON_PROCESS -> READY (auto-generates Pickup OTP!)
router.patch('/orders/:id/status', (req, res) => {
  const orderId = Number(req.params.id);
  const nextStatus = req.body?.status;
  if (!['ON_PROCESS', 'READY'].includes(nextStatus)) {
    return res.status(400).json({ error: 'Allowed transitions: ON_PROCESS or READY.' });
  }

  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND provider_id = ?').get(orderId, req.user.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.payment_status !== 'paid') {
    return res.status(400).json({ error: 'Order has not been paid yet.' });
  }

  let generatedOtp = null;
  if (nextStatus === 'ON_PROCESS') {
    if (!['SENT', 'ON_PROCESS'].includes(order.status)) {
      return res.status(400).json({ error: `Cannot move order from ${order.status} to ON_PROCESS.` });
    }
    db.prepare(`
      UPDATE orders SET status = 'ON_PROCESS', alarm_acknowledged = 1, updated_at = datetime('now')
      WHERE id = ?
    `).run(orderId);
    db.prepare(`
      INSERT INTO order_events (order_id, status, title, actor_role)
      VALUES (?, 'ON_PROCESS', 'Provider started printing your document', ?)
    `).run(orderId, req.user.role);
  } else if (nextStatus === 'READY') {
    if (!['SENT', 'ON_PROCESS'].includes(order.status)) {
      return res.status(400).json({ error: `Cannot move order from ${order.status} to READY.` });
    }
    generatedOtp = String(crypto.randomInt(1000, 9999));
    db.prepare(`
      UPDATE orders SET
        status = 'READY', alarm_acknowledged = 1,
        pickup_otp = ?, otp_generated_at = datetime('now'), otp_failed_attempts = 0,
        updated_at = datetime('now')
      WHERE id = ?
    `).run(generatedOtp, orderId);
    db.prepare(`
      INSERT INTO order_events (order_id, status, title, actor_role)
      VALUES (?, 'READY', 'Order ready to pick up — secure 4-digit OTP generated', ?)
    `).run(orderId, req.user.role);
    db.prepare(`
      INSERT INTO otp_logs (order_id, order_code, event_type, actor_id, actor_role, actor_name, otp_masked, ip_address, note)
      VALUES (?, ?, 'GENERATED', ?, ?, ?, ?, ?, 'Auto-generated upon marking order Ready')
    `).run(
      orderId,
      order.order_code,
      req.user.id,
      req.user.role,
      req.user.name,
      `••${generatedOtp.slice(-2)}`,
      req.ip || ''
    );
    broadcastToUser(order.customer_id, 'otp:generated', { orderId, orderCode: order.order_code, status: 'READY' });
    broadcastToRoles(['admin'], 'otp:logged', { orderId, orderCode: order.order_code, eventType: 'GENERATED' });
    emitActivity({
      category: 'otp',
      severity: 'info',
      title: `Pickup OTP generated for ${order.order_code}`,
      detail: `Marked READY by ${req.user.name}`,
      actor_role: req.user.role,
    });
  }

  const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  broadcastToUser(order.customer_id, 'order:updated', { orderId, orderCode: order.order_code, status: updated.status });
  broadcastToRoles(['admin'], 'order:updated', { orderId, orderCode: order.order_code, status: updated.status });

  res.json({ order: formatOrderForProvider(updated) });
});

// Verify Customer Pickup OTP (completes order & increments provider completed count)
router.post('/orders/:id/verify-otp', (req, res) => {
  const orderId = Number(req.params.id);
  const enteredOtp = String(req.body?.otp || '').trim();
  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND provider_id = ?').get(orderId, req.user.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.status !== 'READY') {
    return res.status(400).json({ error: 'OTP verification is only available for orders in READY status.' });
  }
  if (order.otp_failed_attempts >= 5) {
    return res.status(429).json({ error: 'OTP locked after 5 failed attempts. Contact Admin to reset.' });
  }
  if (!/^\d{4}$/.test(enteredOtp)) {
    return res.status(400).json({ error: 'Please enter the 4-digit Pickup OTP shown on the customer app.' });
  }

  if (enteredOtp !== order.pickup_otp) {
    const fails = order.otp_failed_attempts + 1;
    const isLocked = fails >= 5;
    db.prepare("UPDATE orders SET otp_failed_attempts = ?, updated_at = datetime('now') WHERE id = ?").run(fails, orderId);
    db.prepare(`
      INSERT INTO otp_logs (order_id, order_code, event_type, actor_id, actor_role, actor_name, entered_otp, otp_masked, ip_address, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orderId, order.order_code, isLocked ? 'LOCKED' : 'FAILED_ATTEMPT',
      req.user.id, req.user.role, req.user.name, enteredOtp,
      `••${order.pickup_otp.slice(-2)}`, req.ip || '',
      isLocked ? 'OTP locked after 5 incorrect attempts' : `Invalid OTP attempt #${fails}`
    );
    broadcastToRoles(['admin'], 'otp:logged', { orderId, orderCode: order.order_code, eventType: isLocked ? 'LOCKED' : 'FAILED_ATTEMPT' });
    return res.status(400).json({
      error: isLocked
        ? 'OTP locked after 5 failed attempts. Please contact Admin.'
        : `Incorrect Pickup OTP. ${5 - fails} attempt(s) remaining.`,
      attemptsRemaining: Math.max(0, 5 - fails),
    });
  }

  db.prepare(`
    UPDATE orders SET status = 'PICKED_UP', otp_verified_at = datetime('now'), updated_at = datetime('now')
    WHERE id = ?
  `).run(orderId);
  db.prepare('UPDATE users SET completed_orders = completed_orders + 1 WHERE id = ?').run(req.user.id);
  db.prepare(`
    INSERT INTO order_events (order_id, status, title, actor_role)
    VALUES (?, 'PICKED_UP', 'Pickup OTP verified — order handed over to customer', ?)
  `).run(orderId, req.user.role);
  db.prepare(`
    INSERT INTO otp_logs (order_id, order_code, event_type, actor_id, actor_role, actor_name, entered_otp, otp_masked, ip_address, note)
    VALUES (?, ?, 'VERIFIED', ?, ?, ?, ?, ?, ?, 'Pickup OTP matched — order completed')
  `).run(orderId, order.order_code, req.user.id, req.user.role, req.user.name, '••••', `••${order.pickup_otp.slice(-2)}`, req.ip || '');

  const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  broadcastToUser(order.customer_id, 'order:updated', { orderId, orderCode: order.order_code, status: 'PICKED_UP' });
  broadcastToRoles(['admin'], 'order:updated', { orderId, orderCode: order.order_code, status: 'PICKED_UP' });
  broadcastToRoles(['admin'], 'otp:logged', { orderId, orderCode: order.order_code, eventType: 'VERIFIED' });
  emitActivity({
    category: 'otp',
    severity: 'success',
    title: `Pickup OTP verified for ${order.order_code}`,
    detail: `Completed by ${req.user.name}`,
    actor_role: req.user.role,
  });

  res.json({ ok: true, order: formatOrderForProvider(updated) });
});

export default router;

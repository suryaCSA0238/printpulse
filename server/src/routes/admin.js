import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { db, getCommissionPaisePerPage, setSetting, DB_PATH } from '../db.js';
import { requireAuth, requireRoles, sanitizeUser } from '../auth.js';
import { getGatewayInfo, saveGatewayConfig, generateRefundId } from '../razorpay.js';
import { broadcastAll, broadcastToUser, getConnectedStats, emitActivity } from '../ws.js';
import fs from 'node:fs';

const router = Router();
router.use(requireAuth, requireRoles('admin'));

// Real-time KPI overview + analytics charts
router.get('/overview', (req, res) => {
  const userCounts = db.prepare(`
    SELECT
      COUNT(CASE WHEN role = 'customer' THEN 1 END) AS customers,
      COUNT(CASE WHEN role = 'print_shop' THEN 1 END) AS print_shops,
      COUNT(CASE WHEN role = 'print_shop' AND is_online = 1 AND is_suspended = 0 THEN 1 END) AS online_shops,
      COUNT(CASE WHEN role = 'printer_owner' THEN 1 END) AS printer_owners,
      COUNT(CASE WHEN role = 'printer_owner' AND is_online = 1 AND is_suspended = 0 THEN 1 END) AS online_owners,
      COUNT(CASE WHEN is_suspended = 1 THEN 1 END) AS suspended_accounts
    FROM users
  `).get();

  const orderKpis = db.prepare(`
    SELECT
      COUNT(*) AS total_orders,
      COUNT(CASE WHEN status = 'SENT' THEN 1 END) AS sent_orders,
      COUNT(CASE WHEN status = 'ON_PROCESS' THEN 1 END) AS on_process_orders,
      COUNT(CASE WHEN status = 'READY' THEN 1 END) AS ready_orders,
      COUNT(CASE WHEN status = 'PICKED_UP' THEN 1 END) AS completed_orders,
      COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_pages ELSE 0 END), 0) AS total_pages_printed,
      COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_amount_paise ELSE 0 END), 0) AS gross_revenue_paise,
      COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN commission_paise ELSE 0 END), 0) AS total_commission_paise,
      COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN provider_payout_paise ELSE 0 END), 0) AS net_provider_liability_paise
    FROM orders
  `).get();

  const paymentStats = db.prepare(`
    SELECT
      COUNT(CASE WHEN status = 'captured' THEN 1 END) AS captured_count,
      COUNT(CASE WHEN status = 'failed' THEN 1 END) AS failed_count,
      COUNT(CASE WHEN status = 'refunded' THEN 1 END) AS refunded_count,
      COALESCE(SUM(CASE WHEN status = 'refunded' THEN amount_paise ELSE 0 END), 0) AS refunded_paise
    FROM payments
  `).get();

  const pendingServices = db
    .prepare("SELECT COUNT(*) AS cnt FROM custom_services WHERE status = 'pending'")
    .get().cnt;

  const activeBanners = db
    .prepare('SELECT COUNT(*) AS cnt FROM ad_banners WHERE is_active = 1')
    .get().cnt;

  const revenueByDay = db.prepare(`
    SELECT
      substr(created_at, 1, 10) AS day,
      COUNT(*) AS orders,
      COALESCE(SUM(total_amount_paise), 0) AS revenue_paise,
      COALESCE(SUM(commission_paise), 0) AS commission_paise,
      COALESCE(SUM(total_pages), 0) AS pages
    FROM orders
    WHERE payment_status = 'paid'
    GROUP BY substr(created_at, 1, 10)
    ORDER BY day ASC
    LIMIT 14
  `).all();

  const topProviders = db.prepare(`
    SELECT
      u.id, u.name, u.role, u.is_online,
      COUNT(o.id) AS orders_count,
      COALESCE(SUM(o.total_pages), 0) AS total_pages,
      COALESCE(SUM(o.total_amount_paise), 0) AS gross_paise,
      COALESCE(SUM(o.commission_paise), 0) AS commission_paise
    FROM users u
    LEFT JOIN orders o ON o.provider_id = u.id AND o.payment_status = 'paid'
    WHERE u.role IN ('print_shop', 'printer_owner')
    GROUP BY u.id
    ORDER BY gross_paise DESC
    LIMIT 6
  `).all();

  const dbSizeBytes = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;

  res.json({
    users: userCounts,
    orders: orderKpis,
    payments: paymentStats,
    pending_custom_services: pendingServices,
    active_banners: activeBanners,
    commission_per_page_paise: getCommissionPaisePerPage(),
    revenue_by_day: revenueByDay,
    top_providers: topProviders.map((p) => ({ ...p, is_online: Boolean(p.is_online) })),
    system: {
      gateway: getGatewayInfo(),
      sockets: getConnectedStats(),
      db_size_bytes: dbSizeBytes,
      uptime_seconds: Math.round(process.uptime()),
      node_version: process.version,
    },
  });
});

// Price Limits CRUD
router.get('/price-limits', (req, res) => {
  const limits = db.prepare('SELECT * FROM price_limits ORDER BY category, key').all();
  res.json({ limits, commission_per_page_paise: getCommissionPaisePerPage() });
});

router.put('/price-limits/:key', (req, res) => {
  const schema = z.object({
    min_price_paise: z.number().int().min(0),
    max_price_paise: z.number().int().min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid price limits' });
  if (parsed.data.min_price_paise > parsed.data.max_price_paise) {
    return res.status(400).json({ error: 'Minimum price cannot exceed maximum price.' });
  }
  const existing = db.prepare('SELECT * FROM price_limits WHERE key = ?').get(req.params.key);
  if (!existing) return res.status(404).json({ error: 'Price limit rule not found' });

  db.prepare(`
    UPDATE price_limits
    SET min_price_paise = ?, max_price_paise = ?, updated_at = datetime('now')
    WHERE key = ?
  `).run(parsed.data.min_price_paise, parsed.data.max_price_paise, req.params.key);

  broadcastAll('pricing:updated', { key: req.params.key });
  res.json({ limit: db.prepare('SELECT * FROM price_limits WHERE key = ?').get(req.params.key) });
});

router.put('/commission', (req, res) => {
  const val = Number(req.body?.commission_per_page_paise);
  if (!Number.isInteger(val) || val < 0 || val > 500) {
    return res.status(400).json({ error: 'Commission must be between ₹0.00 and ₹5.00 per page.' });
  }
  setSetting('commission_per_page_paise', String(val));
  broadcastAll('pricing:updated', { commission_per_page_paise: val });
  res.json({ commission_per_page_paise: val });
});

// Custom Services Review & Approval Queue
router.get('/custom-services', (req, res) => {
  const rows = db.prepare(`
    SELECT cs.*, u.name AS provider_name, u.phone AS provider_phone, u.role AS provider_role
    FROM custom_services cs
    JOIN users u ON u.id = cs.provider_id
    ORDER BY
      CASE cs.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
      cs.id DESC
  `).all();
  res.json({ services: rows.map((r) => ({ ...r, enabled: Boolean(r.enabled) })) });
});

router.patch('/custom-services/:id', (req, res) => {
  const schema = z.object({
    status: z.enum(['approved', 'rejected', 'pending']),
    admin_note: z.string().max(240).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid status update' });

  const svc = db.prepare('SELECT * FROM custom_services WHERE id = ?').get(Number(req.params.id));
  if (!svc) return res.status(404).json({ error: 'Custom service not found' });

  db.prepare(`
    UPDATE custom_services SET status = ?, admin_note = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(parsed.data.status, parsed.data.admin_note, svc.id);

  const updated = db.prepare('SELECT * FROM custom_services WHERE id = ?').get(svc.id);
  broadcastToUser(svc.provider_id, 'service:updated', { service: updated });
  broadcastAll('service:updated', { action: parsed.data.status, serviceId: svc.id });
  res.json({ service: { ...updated, enabled: Boolean(updated.enabled) } });
});

// Razorpay Payments & Refunds
router.get('/payments', (req, res) => {
  const payments = db.prepare(`
    SELECT
      p.*,
      o.order_code, o.total_pages, o.pdf_name, o.status AS order_status,
      c.name AS customer_name, c.phone AS customer_phone,
      pr.name AS provider_name, pr.role AS provider_role
    FROM payments p
    JOIN orders o ON o.id = p.order_id
    JOIN users c ON c.id = p.customer_id
    JOIN users pr ON pr.id = p.provider_id
    ORDER BY p.id DESC
    LIMIT 200
  `).all();
  res.json({ payments, gateway: getGatewayInfo() });
});

router.post('/payments/:id/refund', (req, res) => {
  const payment = db.prepare('SELECT * FROM payments WHERE id = ?').get(Number(req.params.id));
  if (!payment) return res.status(404).json({ error: 'Payment not found' });
  if (payment.status !== 'captured') {
    return res.status(400).json({ error: 'Only captured payments can be refunded.' });
  }
  const refundId = generateRefundId();
  const reason = String(req.body?.reason || 'Admin-initiated refund');

  db.prepare(`
    UPDATE payments SET status = 'refunded', refund_id = ?, failure_reason = ?, refunded_at = datetime('now'), updated_at = datetime('now')
    WHERE id = ?
  `).run(refundId, reason, payment.id);
  db.prepare("UPDATE orders SET payment_status = 'refunded', status = 'CANCELLED', updated_at = datetime('now') WHERE id = ?").run(payment.order_id);
  db.prepare(`
    INSERT INTO order_events (order_id, status, title, actor_role)
    VALUES (?, 'REFUNDED', ?, 'admin')
  `).run(payment.order_id, `Payment refunded (${refundId}): ${reason}`);

  broadcastToUser(payment.customer_id, 'order:updated', { orderId: payment.order_id, status: 'CANCELLED' });
  broadcastToUser(payment.provider_id, 'order:updated', { orderId: payment.order_id, status: 'CANCELLED' });
  broadcastAll('payment:updated', { paymentId: payment.id, status: 'refunded' });
  res.json({ ok: true, refund_id: refundId });
});

// Provider Payouts (gross - ₹0.25/page commission = net payout)
router.get('/payouts', (req, res) => {
  const payouts = db.prepare(`
    SELECT py.*, u.name AS provider_name, u.role AS provider_role, u.upi_id
    FROM payouts py
    JOIN users u ON u.id = py.provider_id
    ORDER BY py.id DESC
    LIMIT 100
  `).all();

  const summary = db.prepare(`
    SELECT
      u.id AS provider_id, u.name AS provider_name, u.role AS provider_role, u.upi_id,
      COUNT(o.id) AS paid_orders,
      COALESCE(SUM(o.total_pages), 0) AS total_pages,
      COALESCE(SUM(o.total_amount_paise), 0) AS gross_amount_paise,
      COALESCE(SUM(o.commission_paise), 0) AS commission_deducted_paise,
      COALESCE(SUM(o.provider_payout_paise), 0) AS net_earned_paise,
      COALESCE((SELECT SUM(net_payout_paise) FROM payouts py WHERE py.provider_id = u.id AND py.status = 'settled'), 0) AS already_settled_paise
    FROM users u
    LEFT JOIN orders o ON o.provider_id = u.id AND o.payment_status = 'paid'
    WHERE u.role IN ('print_shop', 'printer_owner')
    GROUP BY u.id
    ORDER BY net_earned_paise DESC
  `).all();

  res.json({ payouts, summary });
});

router.post('/payouts/settle', (req, res) => {
  const providerId = Number(req.body?.provider_id);
  const provider = db.prepare("SELECT * FROM users WHERE id = ? AND role IN ('print_shop', 'printer_owner')").get(providerId);
  if (!provider) return res.status(404).json({ error: 'Provider not found' });

  const totals = db.prepare(`
    SELECT
      COUNT(id) AS orders_count,
      COALESCE(SUM(total_pages), 0) AS total_pages,
      COALESCE(SUM(total_amount_paise), 0) AS gross_amount_paise,
      COALESCE(SUM(commission_paise), 0) AS commission_deducted_paise,
      COALESCE(SUM(provider_payout_paise), 0) AS net_earned_paise
    FROM orders WHERE provider_id = ? AND payment_status = 'paid'
  `).get(providerId);

  const alreadySettled = db
    .prepare("SELECT COALESCE(SUM(net_payout_paise), 0) AS s FROM payouts WHERE provider_id = ? AND status = 'settled'")
    .get(providerId).s;

  const due = totals.net_earned_paise - alreadySettled;
  if (due <= 0) {
    return res.status(400).json({ error: 'No pending net balance due for this provider.' });
  }

  const utr = `UTR${Date.now().toString().slice(-8)}${crypto.randomInt(100, 999)}`;
  const periodLabel = new Date().toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) + ' Settlement';

  db.prepare(`
    INSERT INTO payouts (provider_id, period_label, orders_count, total_pages, gross_amount_paise, commission_deducted_paise, net_payout_paise, status, utr_reference, settled_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'settled', ?, datetime('now'))
  `).run(providerId, periodLabel, totals.orders_count, totals.total_pages, totals.gross_amount_paise, totals.commission_deducted_paise, due, utr);

  broadcastToUser(providerId, 'payout:settled', { amountPaise: due, utr });
  res.status(201).json({ ok: true, utr, net_payout_paise: due });
});

// Ad Banners Management
router.get('/banners', (req, res) => {
  const banners = db.prepare('SELECT * FROM ad_banners ORDER BY sort_order ASC, id DESC').all();
  res.json({ banners: banners.map((b) => ({ ...b, is_active: Boolean(b.is_active) })) });
});

router.post('/banners', (req, res) => {
  const schema = z.object({
    title: z.string().trim().min(2).max(90),
    subtitle: z.string().trim().min(2).max(180),
    cta_label: z.string().trim().max(30).optional().default('Explore'),
    badge_text: z.string().trim().max(30).optional().default(''),
    theme: z.enum(['indigo', 'emerald', 'amber', 'slate', 'rose']).optional().default('indigo'),
    target_url: z.string().trim().max(240).optional().default(''),
    is_active: z.boolean().optional().default(true),
    sort_order: z.number().int().optional().default(0),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid banner' });
  const d = parsed.data;
  const info = db.prepare(`
    INSERT INTO ad_banners (title, subtitle, cta_label, badge_text, theme, target_url, is_active, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(d.title, d.subtitle, d.cta_label, d.badge_text, d.theme, d.target_url, d.is_active ? 1 : 0, d.sort_order);

  const banner = db.prepare('SELECT * FROM ad_banners WHERE id = ?').get(Number(info.lastInsertRowid));
  broadcastAll('banner:updated', { action: 'created' });
  res.status(201).json({ banner: { ...banner, is_active: Boolean(banner.is_active) } });
});

router.patch('/banners/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM ad_banners WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Banner not found' });

  db.prepare(`
    UPDATE ad_banners SET
      title = COALESCE(?, title),
      subtitle = COALESCE(?, subtitle),
      cta_label = COALESCE(?, cta_label),
      badge_text = COALESCE(?, badge_text),
      theme = COALESCE(?, theme),
      is_active = COALESCE(?, is_active),
      sort_order = COALESCE(?, sort_order),
      updated_at = datetime('now')
    WHERE id = ?
  `).run(
    req.body.title ?? null,
    req.body.subtitle ?? null,
    req.body.cta_label ?? null,
    req.body.badge_text ?? null,
    req.body.theme ?? null,
    req.body.is_active != null ? (req.body.is_active ? 1 : 0) : null,
    req.body.sort_order ?? null,
    id
  );
  broadcastAll('banner:updated', { action: 'updated', id });
  const updated = db.prepare('SELECT * FROM ad_banners WHERE id = ?').get(id);
  res.json({ banner: { ...updated, is_active: Boolean(updated.is_active) } });
});

router.delete('/banners/:id', (req, res) => {
  db.prepare('DELETE FROM ad_banners WHERE id = ?').run(Number(req.params.id));
  broadcastAll('banner:updated', { action: 'deleted' });
  res.json({ ok: true });
});

// Accounts Management & Suspension
router.get('/users', (req, res) => {
  const role = req.query.role;
  let query = 'SELECT * FROM users';
  const params = [];
  if (role && ['customer', 'print_shop', 'printer_owner', 'admin'].includes(role)) {
    query += ' WHERE role = ?';
    params.push(role);
  }
  query += ' ORDER BY id DESC';
  const users = db.prepare(query).all(...params).map(sanitizeUser);
  res.json({ users });
});

router.patch('/users/:id/suspend', (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: 'You cannot suspend your own admin account.' });
  const isSuspended = Boolean(req.body?.is_suspended);
  const reason = String(req.body?.reason || '').trim();

  db.prepare(`
    UPDATE users SET is_suspended = ?, suspension_reason = ?, is_online = CASE WHEN ? = 1 THEN 0 ELSE is_online END, updated_at = datetime('now')
    WHERE id = ?
  `).run(isSuspended ? 1 : 0, isSuspended ? reason : '', isSuspended ? 1 : 0, id);

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  broadcastAll('provider:status_changed', { providerId: id, isOnline: Boolean(user.is_online), suspended: isSuspended });
  broadcastToUser(id, 'account:suspended', { suspended: isSuspended, reason });
  res.json({ user: sanitizeUser(user) });
});

// Inspect All Orders
router.get('/orders', (req, res) => {
  const rows = db.prepare(`
    SELECT
      o.*,
      c.name AS customer_name, c.phone AS customer_phone,
      p.name AS provider_name, p.role AS provider_role, p.phone AS provider_phone
    FROM orders o
    JOIN users c ON c.id = o.customer_id
    JOIN users p ON p.id = o.provider_id
    ORDER BY o.id DESC
    LIMIT 200
  `).all();
  res.json({
    orders: rows.map((r) => ({
      ...r,
      lamination: Boolean(r.lamination),
      custom_services: JSON.parse(r.custom_services_snapshot_json || '[]'),
    })),
  });
});

// Reset locked OTP (Admin override)
router.post('/orders/:id/reset-otp', (req, res) => {
  const orderId = Number(req.params.id);
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.status !== 'READY') return res.status(400).json({ error: 'Order must be in READY state to reset OTP.' });

  const newOtp = String(crypto.randomInt(1000, 9999));
  db.prepare(`
    UPDATE orders SET pickup_otp = ?, otp_generated_at = datetime('now'), otp_failed_attempts = 0, updated_at = datetime('now')
    WHERE id = ?
  `).run(newOtp, orderId);
  db.prepare(`
    INSERT INTO otp_logs (order_id, order_code, event_type, actor_id, actor_role, actor_name, otp_masked, ip_address, note)
    VALUES (?, ?, 'GENERATED', ?, 'admin', ?, ?, ?, 'Admin regenerated Pickup OTP')
  `).run(orderId, order.order_code, req.user.id, req.user.name, `••${newOtp.slice(-2)}`, req.ip || '');

  broadcastToUser(order.customer_id, 'otp:generated', { orderId, orderCode: order.order_code, status: 'READY' });
  res.json({ ok: true, otp_masked: `••${newOtp.slice(-2)}` });
});

// OTP Audit Logs
router.get('/otp-logs', (req, res) => {
  const logs = db.prepare('SELECT * FROM otp_logs ORDER BY id DESC LIMIT 200').all();
  res.json({ logs });
});

// Live Activity Feed
router.get('/activity', (req, res) => {
  const logs = db.prepare('SELECT * FROM activity_logs ORDER BY id DESC LIMIT 60').all();
  res.json({ logs });
});

// Live Razorpay Gateway & Webhook Config (hot-reloads without server restart!)
router.get('/gateway', (req, res) => {
  res.json({ gateway: getGatewayInfo() });
});

router.put('/gateway', (req, res) => {
  const { keyId = '', keySecret = '__UNCHANGED__', webhookSecret = '__UNCHANGED__' } = req.body || {};
  const info = saveGatewayConfig({ keyId, keySecret, webhookSecret });
  emitActivity({
    category: 'system',
    severity: 'info',
    title: `Payment gateway updated to ${info.mode}`,
    detail: info.isLiveConfigured ? `Key: ${info.keyId}` : 'Switched to Free Local Sandbox',
    actor_role: 'admin',
  });
  broadcastAll('gateway:updated', { mode: info.mode });
  res.json({ gateway: info });
});

// CSV Exports for real operations & accounting
function toCsv(rows) {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
}

router.get('/export/:type', (req, res) => {
  const type = req.params.type;
  let rows = [];
  let filename = `printpulse-${type}.csv`;
  if (type === 'orders') {
    rows = db.prepare(`
      SELECT o.order_code, c.name AS customer, p.name AS provider, o.pdf_name, o.total_pages,
        o.print_type, ROUND(o.total_amount_paise/100.0, 2) AS total_inr,
        ROUND(o.commission_paise/100.0, 2) AS commission_inr,
        ROUND(o.provider_payout_paise/100.0, 2) AS payout_inr,
        o.payment_status, o.status, o.created_at
      FROM orders o JOIN users c ON c.id = o.customer_id JOIN users p ON p.id = o.provider_id
      ORDER BY o.id DESC
    `).all();
  } else if (type === 'payments') {
    rows = db.prepare(`
      SELECT o.order_code, p.razorpay_order_id, p.razorpay_payment_id, p.upi_vpa,
        ROUND(p.amount_paise/100.0, 2) AS amount_inr,
        ROUND(p.commission_paise/100.0, 2) AS commission_inr,
        p.status, p.refund_id, p.failure_reason, p.created_at
      FROM payments p JOIN orders o ON o.id = p.order_id
      ORDER BY p.id DESC
    `).all();
  } else if (type === 'payouts') {
    rows = db.prepare(`
      SELECT u.name AS provider, u.role, u.upi_id, py.period_label, py.orders_count, py.total_pages,
        ROUND(py.gross_amount_paise/100.0, 2) AS gross_inr,
        ROUND(py.commission_deducted_paise/100.0, 2) AS commission_inr,
        ROUND(py.net_payout_paise/100.0, 2) AS net_payout_inr,
        py.status, py.utr_reference, py.settled_at
      FROM payouts py JOIN users u ON u.id = py.provider_id
      ORDER BY py.id DESC
    `).all();
  } else {
    return res.status(400).json({ error: 'Invalid export type' });
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(toCsv(rows));
});

export default router;

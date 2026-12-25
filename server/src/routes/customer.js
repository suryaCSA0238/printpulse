import { Router } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth, requireRoles } from '../auth.js';
import { haversineDistanceKm, estimateMinutes } from '../geo.js';
import { calculateOrderQuote, getAllPriceLimits } from '../pricing.js';
import { saveBuffer } from '../storage.js';
import {
  createRazorpayOrder,
  generatePaymentId,
  generateSandboxSignature,
  verifyRazorpaySignature,
  getGatewayInfo,
} from '../razorpay.js';
import { broadcastToUser, broadcastToRoles, emitActivity } from '../ws.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 },
});

function formatOrderForCustomer(row) {
  const provider = db
    .prepare('SELECT id, name, role, phone, address, college_name, lat, lng, is_online, rating FROM users WHERE id = ?')
    .get(row.provider_id);
  const payment = db
    .prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1')
    .get(row.id);
  const events = db
    .prepare('SELECT status, title, actor_role, created_at FROM order_events WHERE order_id = ? ORDER BY id ASC')
    .all(row.id);

  // Only reveal pickup_otp when status is READY (strict security rule)
  const visibleOtp = row.status === 'READY' ? row.pickup_otp : null;

  return {
    ...row,
    lamination: Boolean(row.lamination),
    alarm_acknowledged: Boolean(row.alarm_acknowledged),
    custom_services: JSON.parse(row.custom_services_snapshot_json || '[]'),
    pickup_otp: visibleOtp,
    provider: provider ? { ...provider, is_online: Boolean(provider.is_online) } : null,
    payment: payment || null,
    events,
  };
}

// Public-friendly banners + gateway info for customer app home
router.get('/banners', requireAuth, (req, res) => {
  const banners = db
    .prepare('SELECT * FROM ad_banners WHERE is_active = 1 ORDER BY sort_order ASC, id DESC')
    .all();
  // Increment impressions lightly
  if (banners.length > 0) {
    const stmt = db.prepare('UPDATE ad_banners SET impressions = impressions + 1 WHERE id = ?');
    for (const b of banners) stmt.run(b.id);
  }
  res.json({ banners, gateway: getGatewayInfo() });
});

router.post('/banners/:id/click', requireAuth, (req, res) => {
  db.prepare('UPDATE ad_banners SET clicks = clicks + 1 WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// Nearby providers sorted by GPS distance (online first, optionally include offline)
router.get('/providers', requireAuth, (req, res) => {
  const lat = req.query.lat != null ? Number(req.query.lat) : req.user.lat ?? 13.0285;
  const lng = req.query.lng != null ? Number(req.query.lng) : req.user.lng ?? 80.0159;
  const includeOffline = req.query.includeOffline === 'true';
  const typeFilter = req.query.type; // 'all' | 'print_shop' | 'printer_owner'

  let query = `
    SELECT id, role, name, phone, address, college_name, lat, lng, is_online, rating, completed_orders
    FROM users
    WHERE role IN ('print_shop', 'printer_owner') AND is_suspended = 0
  `;
  const params = [];
  if (!includeOffline) query += ' AND is_online = 1';
  if (typeFilter === 'print_shop' || typeFilter === 'printer_owner') {
    query += ' AND role = ?';
    params.push(typeFilter);
  }

  const providers = db.prepare(query).all(...params);
  const priceLimitMap = Object.fromEntries(getAllPriceLimits().map((r) => [r.key, r]));

  const enriched = providers.map((p) => {
    const distanceKm = haversineDistanceKm(lat, lng, p.lat, p.lng);
    const prices = db
      .prepare('SELECT service_key, enabled, price_paise FROM provider_prices WHERE provider_id = ?')
      .all(p.id)
      .filter((pr) => Boolean(pr.enabled))
      .map((pr) => ({
        ...pr,
        enabled: true,
        label: priceLimitMap[pr.service_key]?.label || pr.service_key,
        category: priceLimitMap[pr.service_key]?.category || 'print',
        unit: priceLimitMap[pr.service_key]?.unit || 'per page',
      }));

    const customServices =
      p.role === 'print_shop'
        ? db
            .prepare(
              "SELECT id, name, description, unit, price_paise FROM custom_services WHERE provider_id = ? AND status = 'approved' AND enabled = 1 ORDER BY id DESC"
            )
            .all(p.id)
        : [];

    const bwSingle = prices.find((x) => x.service_key === 'bw_single');
    return {
      ...p,
      is_online: Boolean(p.is_online),
      distance_km: distanceKm,
      eta_minutes: estimateMinutes(distanceKm, 10),
      starting_price_paise: bwSingle ? bwSingle.price_paise : null,
      prices,
      custom_services: customServices,
    };
  });

  enriched.sort((a, b) => {
    if (a.is_online !== b.is_online) return a.is_online ? -1 : 1;
    return (a.distance_km ?? 9999) - (b.distance_km ?? 9999);
  });

  res.json({ providers: enriched, origin: { lat, lng } });
});

// Upload PDF with real server-side page count via pdf-lib
router.post('/upload/pdf', requireAuth, requireRoles('customer'), upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Please select a PDF file.' });
    const isPdf =
      req.file.mimetype === 'application/pdf' ||
      req.file.originalname.toLowerCase().endsWith('.pdf');
    if (!isPdf) return res.status(400).json({ error: 'Only PDF documents are supported.' });

    let pageCount = 0;
    try {
      const doc = await PDFDocument.load(req.file.buffer, { ignoreEncryption: true });
      pageCount = doc.getPageCount();
    } catch {
      return res.status(400).json({ error: 'Could not read PDF file. Ensure it is a valid, uncorrupted PDF.' });
    }
    if (pageCount < 1) return res.status(400).json({ error: 'PDF must contain at least 1 page.' });

    const saved = await saveBuffer('pdf', req.file.buffer, '.pdf', 'application/pdf');
    db.prepare(`
      INSERT INTO files (id, owner_id, kind, original_name, stored_name, mime_type, size_bytes, page_count, storage_provider)
      VALUES (?, ?, 'pdf', ?, ?, 'application/pdf', ?, ?, ?)
    `).run(saved.id, req.user.id, req.file.originalname, saved.storedName, saved.sizeBytes, pageCount, saved.storageProvider);

    res.status(201).json({
      file: {
        id: saved.id,
        original_name: req.file.originalname,
        size_bytes: saved.sizeBytes,
        page_count: pageCount,
        storage_provider: saved.storageProvider,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'PDF upload failed' });
  }
});

// Upload Voice Message (audio/webm, audio/ogg, audio/mp4, audio/wav, etc.)
router.post('/upload/voice', requireAuth, requireRoles('customer'), upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No audio recording provided.' });
    const okMime = req.file.mimetype.startsWith('audio/') || req.file.mimetype === 'video/webm';
    if (!okMime) return res.status(400).json({ error: 'Only audio recordings are supported.' });

    const extMatch = req.file.originalname.match(/\.(webm|ogg|mp3|m4a|wav)$/i);
    const ext = extMatch ? extMatch[0].toLowerCase() : '.webm';
    const durationSec = Number(req.body.duration_sec || 0) || null;
    const mimeType = req.file.mimetype.startsWith('audio/') ? req.file.mimetype : 'audio/webm';
    const saved = await saveBuffer('voice', req.file.buffer, ext, mimeType);

    db.prepare(`
      INSERT INTO files (id, owner_id, kind, original_name, stored_name, mime_type, size_bytes, duration_sec, storage_provider)
      VALUES (?, ?, 'voice', ?, ?, ?, ?, ?, ?)
    `).run(
      saved.id,
      req.user.id,
      req.file.originalname || `voice-note${ext}`,
      saved.storedName,
      mimeType,
      saved.sizeBytes,
      durationSec,
      saved.storageProvider
    );

    res.status(201).json({
      file: {
        id: saved.id,
        duration_sec: durationSec,
        size_bytes: saved.sizeBytes,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Voice upload failed' });
  }
});

// Server-side authoritative quote calculation
router.post('/quote', requireAuth, requireRoles('customer'), (req, res) => {
  try {
    const { provider_id, pdf_file_id, copies = 1, print_type = 'bw_single', binding_type = 'none', lamination = false, custom_service_ids = [] } = req.body;
    const provider = db.prepare("SELECT * FROM users WHERE id = ? AND role IN ('print_shop', 'printer_owner')").get(Number(provider_id));
    if (!provider) return res.status(404).json({ error: 'Provider not found' });

    const file = db.prepare("SELECT * FROM files WHERE id = ? AND owner_id = ? AND kind = 'pdf'").get(pdf_file_id, req.user.id);
    if (!file) return res.status(404).json({ error: 'Uploaded PDF not found' });

    const quote = calculateOrderQuote({
      provider,
      pageCount: file.page_count,
      copies: Number(copies),
      printType: print_type,
      bindingType: binding_type,
      lamination: Boolean(lamination),
      customServiceIds: Array.isArray(custom_service_ids) ? custom_service_ids : [],
    });

    res.json({ quote, page_count: file.page_count });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Create order + Razorpay UPI payment order
const createOrderSchema = z.object({
  provider_id: z.number().int().positive(),
  pdf_file_id: z.string().min(1),
  copies: z.number().int().min(1).max(200),
  print_type: z.enum(['bw_single', 'bw_double', 'color_single', 'color_double']),
  paper_size: z.enum(['A4', 'A3', 'Letter', 'Legal']).optional().default('A4'),
  orientation: z.enum(['portrait', 'landscape']).optional().default('portrait'),
  page_range: z.string().max(40).optional().default('All'),
  binding_type: z.enum(['none', 'spiral', 'soft']).optional().default('none'),
  lamination: z.boolean().optional().default(false),
  custom_service_ids: z.array(z.number().int().positive()).optional().default([]),
  notes: z.string().max(500).optional().default(''),
  voice_file_id: z.string().nullable().optional(),
  lat: z.number().finite().optional().nullable(),
  lng: z.number().finite().optional().nullable(),
});

router.post('/orders', requireAuth, requireRoles('customer'), async (req, res) => {
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid order details' });
  }
  const d = parsed.data;

  try {
    const provider = db
      .prepare("SELECT * FROM users WHERE id = ? AND role IN ('print_shop', 'printer_owner')")
      .get(d.provider_id);
    if (!provider) return res.status(404).json({ error: 'Selected provider not found' });
    if (provider.is_suspended) return res.status(400).json({ error: 'This provider is currently suspended.' });
    if (!provider.is_online) return res.status(400).json({ error: 'This provider just went offline. Please choose another nearby provider.' });

    const pdf = db
      .prepare("SELECT * FROM files WHERE id = ? AND owner_id = ? AND kind = 'pdf'")
      .get(d.pdf_file_id, req.user.id);
    if (!pdf) return res.status(404).json({ error: 'Uploaded PDF not found.' });

    let voiceFile = null;
    if (d.voice_file_id) {
      voiceFile = db
        .prepare("SELECT * FROM files WHERE id = ? AND owner_id = ? AND kind = 'voice'")
        .get(d.voice_file_id, req.user.id);
      if (!voiceFile) return res.status(400).json({ error: 'Voice note file not found.' });
    }

    const quote = calculateOrderQuote({
      provider,
      pageCount: pdf.page_count,
      copies: d.copies,
      printType: d.print_type,
      bindingType: d.binding_type,
      lamination: d.lamination,
      customServiceIds: d.custom_service_ids,
    });

    const distanceKm = haversineDistanceKm(d.lat ?? req.user.lat, d.lng ?? req.user.lng, provider.lat, provider.lng);
    const eta = estimateMinutes(distanceKm, quote.totalPages);
    const orderCode = `PP-${new Date().getFullYear().toString().slice(-2)}${crypto.randomInt(100000, 999999)}`;

    const info = db.prepare(`
      INSERT INTO orders (
        order_code, customer_id, provider_id, pdf_file_id, pdf_name,
        page_count, copies, total_pages, print_type, paper_size, orientation, page_range,
        binding_type, lamination, custom_service_ids_json, custom_services_snapshot_json,
        notes, voice_file_id, voice_duration_sec,
        print_subtotal_paise, services_subtotal_paise, total_amount_paise,
        commission_per_page_paise, commission_paise, provider_payout_paise,
        payment_status, status, distance_km, estimated_minutes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'AWAITING_PAYMENT', ?, ?)
    `).run(
      orderCode, req.user.id, provider.id, pdf.id, pdf.original_name,
      pdf.page_count, d.copies, quote.totalPages, d.print_type, d.paper_size, d.orientation, d.page_range,
      quote.bindingType, quote.lamination ? 1 : 0, JSON.stringify(d.custom_service_ids), JSON.stringify(quote.customSnapshots),
      d.notes, voiceFile ? voiceFile.id : null, voiceFile ? voiceFile.duration_sec : null,
      quote.printSubtotalPaise, quote.servicesSubtotalPaise, quote.totalAmountPaise,
      quote.commissionPerPagePaise, quote.commissionPaise, quote.providerPayoutPaise,
      distanceKm, eta
    );

    const orderId = Number(info.lastInsertRowid);
    db.prepare(`
      INSERT INTO order_events (order_id, status, title, actor_role)
      VALUES (?, 'AWAITING_PAYMENT', 'Order created — awaiting UPI payment', 'customer')
    `).run(orderId);

    const rzpOrder = await createRazorpayOrder({
      amountPaise: quote.totalAmountPaise,
      receipt: orderCode,
      notes: { orderId: String(orderId), providerId: String(provider.id) },
    });

    db.prepare(`
      INSERT INTO payments (
        order_id, customer_id, provider_id, gateway, razorpay_order_id,
        amount_paise, commission_paise, net_provider_paise, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'created')
    `).run(
      orderId, req.user.id, provider.id,
      rzpOrder.sandbox ? 'razorpay_upi_sandbox' : 'razorpay_live',
      rzpOrder.id,
      quote.totalAmountPaise, quote.commissionPaise, quote.providerPayoutPaise
    );

    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    res.status(201).json({
      order: formatOrderForCustomer(order),
      razorpay: {
        ...rzpOrder,
        gateway: getGatewayInfo(),
      },
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Verify / Confirm UPI payment (Success or Simulated Failure)
router.post('/orders/:id/pay', requireAuth, requireRoles('customer'), (req, res) => {
  const orderId = Number(req.params.id);
  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND customer_id = ?').get(orderId, req.user.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  const payment = db.prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(orderId);
  if (!payment) return res.status(404).json({ error: 'Payment record not found' });

  if (order.payment_status === 'paid') {
    return res.json({ order: formatOrderForCustomer(order), alreadyPaid: true });
  }

  const { simulate = 'success', upi_vpa = 'customer@okaxis', razorpay_payment_id, razorpay_signature } = req.body || {};

  if (simulate === 'fail') {
    db.prepare(`
      UPDATE payments SET status = 'failed', upi_vpa = ?, failure_reason = 'UPI collect request declined by bank/user', updated_at = datetime('now')
      WHERE id = ?
    `).run(upi_vpa, payment.id);
    db.prepare("UPDATE orders SET payment_status = 'failed', updated_at = datetime('now') WHERE id = ?").run(orderId);
    db.prepare(`
      INSERT INTO order_events (order_id, status, title, actor_role)
      VALUES (?, 'FAILED', 'UPI payment failed — retry payment to send to provider', 'customer')
    `).run(orderId);

    const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    broadcastToRoles(['admin'], 'payment:updated', { orderId, status: 'failed' });
    return res.status(402).json({
      error: 'UPI payment failed (declined). You can retry payment anytime.',
      order: formatOrderForCustomer(updated),
    });
  }

  const payId = razorpay_payment_id || generatePaymentId();
  const sig = razorpay_signature || generateSandboxSignature(payment.razorpay_order_id, payId);
  const valid = verifyRazorpaySignature(payment.razorpay_order_id, payId, sig);
  if (!valid) {
    return res.status(400).json({ error: 'Invalid Razorpay signature verification.' });
  }

  db.prepare(`
    UPDATE payments SET
      razorpay_payment_id = ?, razorpay_signature = ?, upi_vpa = ?,
      status = 'captured', failure_reason = '', updated_at = datetime('now')
    WHERE id = ?
  `).run(payId, sig, upi_vpa, payment.id);

  db.prepare(`
    UPDATE orders SET
      payment_status = 'paid', status = 'SENT', alarm_acknowledged = 0, updated_at = datetime('now')
    WHERE id = ?
  `).run(orderId);

  db.prepare(`
    INSERT INTO order_events (order_id, status, title, actor_role)
    VALUES (?, 'SENT', 'UPI payment captured — order sent to provider', 'customer')
  `).run(orderId);

  const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  const formatted = formatOrderForCustomer(updated);

  // Trigger real-time looping alarm in Provider App & update Admin Dashboard!
  broadcastToUser(order.provider_id, 'order:created', {
    orderId: updated.id,
    orderCode: updated.order_code,
    customerName: req.user.name,
    pdfName: updated.pdf_name,
    totalPages: updated.total_pages,
    totalAmountPaise: updated.total_amount_paise,
    hasVoiceNote: Boolean(updated.voice_file_id),
  });
  broadcastToRoles(['admin'], 'order:created', { orderId: updated.id, orderCode: updated.order_code });
  broadcastToRoles(['admin'], 'payment:updated', { orderId: updated.id, status: 'captured' });
  emitActivity({
    category: 'order',
    severity: 'success',
    title: `New paid order ${updated.order_code} sent`,
    detail: `${req.user.name} • ${updated.total_pages} pg • ₹${(updated.total_amount_paise / 100).toFixed(2)} (fee ₹${(updated.commission_paise / 100).toFixed(2)})`,
    actor_role: 'customer',
  });

  res.json({ order: formatted, paymentId: payId });
});

router.get('/orders', requireAuth, requireRoles('customer'), (req, res) => {
  const rows = db
    .prepare('SELECT * FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 100')
    .all(req.user.id);
  res.json({ orders: rows.map(formatOrderForCustomer) });
});

router.get('/orders/:id', requireAuth, requireRoles('customer'), (req, res) => {
  const row = db.prepare('SELECT * FROM orders WHERE id = ? AND customer_id = ?').get(Number(req.params.id), req.user.id);
  if (!row) return res.status(404).json({ error: 'Order not found' });
  res.json({ order: formatOrderForCustomer(row) });
});

export default router;

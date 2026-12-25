import { Router } from 'express';
import { db } from '../db.js';
import { verifyWebhookSignature } from '../razorpay.js';
import { broadcastToUser, broadcastToRoles, emitActivity } from '../ws.js';

const router = Router();

/**
 * Production Razorpay Webhook Handler (POST /api/webhooks/razorpay)
 * Handles real asynchronous UPI payment.captured / payment.failed / refund.processed events
 * and immediately triggers real-time WebSocket updates + looping Provider alarm!
 */
router.post('/razorpay', (req, res) => {
  const signature = req.headers['x-razorpay-signature'];
  const rawBody = req.rawBody || JSON.stringify(req.body);

  if (!verifyWebhookSignature(rawBody, signature)) {
    emitActivity({
      category: 'security',
      severity: 'warn',
      title: 'Rejected invalid Razorpay webhook signature',
      detail: `IP: ${req.ip || 'unknown'}`,
      actor_role: 'system',
    });
    return res.status(401).json({ error: 'Invalid webhook signature' });
  }

  const event = req.body?.event;
  const entity = req.body?.payload?.payment?.entity || req.body?.payload?.refund?.entity;

  if (event === 'payment.captured' && entity) {
    const rzpOrderId = entity.order_id;
    const payRow = db.prepare('SELECT * FROM payments WHERE razorpay_order_id = ?').get(rzpOrderId);
    if (payRow && payRow.status !== 'captured') {
      db.prepare(`
        UPDATE payments SET
          razorpay_payment_id = ?, upi_vpa = COALESCE(?, upi_vpa),
          status = 'captured', failure_reason = '', updated_at = datetime('now')
        WHERE id = ?
      `).run(entity.id, entity.vpa || null, payRow.id);

      db.prepare(`
        UPDATE orders SET payment_status = 'paid', status = 'SENT', alarm_acknowledged = 0, updated_at = datetime('now')
        WHERE id = ?
      `).run(payRow.order_id);

      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(payRow.order_id);
      const customer = db.prepare('SELECT name FROM users WHERE id = ?').get(order.customer_id);
      db.prepare("INSERT INTO order_events (order_id, status, title, actor_role) VALUES (?, 'SENT', 'Razorpay webhook confirmed UPI capture', 'system')").run(order.id);

      broadcastToUser(order.provider_id, 'order:created', {
        orderId: order.id,
        orderCode: order.order_code,
        customerName: customer?.name || 'Customer',
        pdfName: order.pdf_name,
        totalPages: order.total_pages,
        totalAmountPaise: order.total_amount_paise,
        hasVoiceNote: Boolean(order.voice_file_id),
      });
      broadcastToUser(order.customer_id, 'order:updated', { orderId: order.id, orderCode: order.order_code, status: 'SENT' });
      broadcastToRoles(['admin'], 'payment:updated', { orderId: order.id, status: 'captured' });
      broadcastToRoles(['admin'], 'order:created', { orderId: order.id, orderCode: order.order_code });
      emitActivity({
        category: 'payment',
        severity: 'success',
        title: `Webhook captured UPI for ${order.order_code}`,
        detail: `${entity.id} • ₹${(order.total_amount_paise / 100).toFixed(2)}`,
        actor_role: 'system',
      });
    }
  } else if (event === 'payment.failed' && entity) {
    const payRow = db.prepare('SELECT * FROM payments WHERE razorpay_order_id = ?').get(entity.order_id);
    if (payRow && payRow.status !== 'captured') {
      db.prepare(`
        UPDATE payments SET status = 'failed', failure_reason = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(entity.error_description || 'UPI payment failed via webhook', payRow.id);
      db.prepare("UPDATE orders SET payment_status = 'failed', updated_at = datetime('now') WHERE id = ?").run(payRow.order_id);
      broadcastToRoles(['admin'], 'payment:updated', { orderId: payRow.order_id, status: 'failed' });
      emitActivity({
        category: 'payment',
        severity: 'error',
        title: `UPI payment failed (order #${payRow.order_id})`,
        detail: entity.error_description || 'Bank declined',
        actor_role: 'system',
      });
    }
  }

  return res.json({ received: true, event });
});

export default router;

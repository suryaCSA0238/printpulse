import crypto from 'node:crypto';
import { getSetting, setSetting } from './db.js';

function getCredentials() {
  const dbKeyId = getSetting('razorpay_key_id', '') || '';
  const dbKeySecret = getSetting('razorpay_key_secret', '') || '';
  const dbWebhookSecret = getSetting('razorpay_webhook_secret', '') || '';

  const keyId = (dbKeyId || process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (dbKeySecret || process.env.RAZORPAY_KEY_SECRET || '').trim();
  const webhookSecret = (dbWebhookSecret || process.env.RAZORPAY_WEBHOOK_SECRET || 'printpulse_sandbox_webhook_secret').trim();
  const isLiveConfigured = Boolean(keyId && keySecret);
  const mode = !isLiveConfigured
    ? 'razorpay_upi_sandbox'
    : keyId.startsWith('rzp_live_')
    ? 'razorpay_live'
    : 'razorpay_test';

  return { keyId, keySecret, webhookSecret, isLiveConfigured, mode };
}

export function saveGatewayConfig({ keyId = '', keySecret = '', webhookSecret = '' }) {
  setSetting('razorpay_key_id', keyId.trim());
  if (keySecret !== '__UNCHANGED__') {
    setSetting('razorpay_key_secret', keySecret.trim());
  }
  if (webhookSecret !== '__UNCHANGED__') {
    setSetting('razorpay_webhook_secret', webhookSecret.trim());
  }
  return getGatewayInfo();
}

export function getGatewayInfo() {
  const c = getCredentials();
  return {
    mode: c.mode,
    isLiveConfigured: c.isLiveConfigured,
    keyId: c.isLiveConfigured ? c.keyId : 'rzp_test_printpulse_free',
    keySecretSet: Boolean(c.keySecret),
    webhookSecretSet: Boolean(getSetting('razorpay_webhook_secret', '') || process.env.RAZORPAY_WEBHOOK_SECRET),
    supportsUpi: true,
    note: c.isLiveConfigured
      ? `Connected to ${c.mode === 'razorpay_live' ? 'LIVE' : 'TEST'} Razorpay API.`
      : 'Running in Free Local Razorpay UPI Sandbox. Enter real Razorpay Key ID & Secret in Admin → Live & Settings to switch instantly.',
  };
}

export async function createRazorpayOrder({ amountPaise, receipt, notes = {} }) {
  const c = getCredentials();
  if (c.isLiveConfigured) {
    const auth = Buffer.from(`${c.keyId}:${c.keySecret}`).toString('base64');
    const resp = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt,
        notes,
      }),
    });
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(`Razorpay order error: ${txt}`);
    }
    const order = await resp.json();
    return { ...order, sandbox: false, keyId: c.keyId };
  }

  return {
    id: `order_${crypto.randomBytes(7).toString('hex')}`,
    entity: 'order',
    amount: amountPaise,
    currency: 'INR',
    receipt,
    status: 'created',
    notes,
    sandbox: true,
    keyId: 'rzp_test_printpulse_free',
  };
}

export function generateSandboxSignature(razorpayOrderId, razorpayPaymentId) {
  const c = getCredentials();
  const secret = c.keySecret || 'printpulse_sandbox_webhook_secret';
  return crypto
    .createHmac('sha256', secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
}

export function verifyRazorpaySignature(razorpayOrderId, razorpayPaymentId, signature) {
  const expected = generateSandboxSignature(razorpayOrderId, razorpayPaymentId);
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature || ''));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyWebhookSignature(rawBody, signatureHeader) {
  const c = getCredentials();
  const expected = crypto
    .createHmac('sha256', c.webhookSecret)
    .update(rawBody)
    .digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signatureHeader || ''));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function generatePaymentId() {
  return `pay_${crypto.randomBytes(7).toString('hex')}`;
}

export function generateRefundId() {
  return `rfnd_${crypto.randomBytes(7).toString('hex')}`;
}

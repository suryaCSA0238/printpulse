import { createClient } from 'jsr:@supabase/supabase-js@2';

export const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
export const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

export const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Razorpay-Signature',
};

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

export function sanitizeUser(user: any) {
  if (!user) return null;
  const { password_hash, ...safe } = user;
  return {
    ...safe,
    is_suspended: Boolean(safe.is_suspended),
    is_online: Boolean(safe.is_online),
  };
}

export function normalizePhone(phone: string): string {
  return String(phone || '').replace(/[\s\-]/g, '');
}

export function haversineDistanceKm(lat1: any, lng1: any, lat2: any, lng2: any): number | null {
  if (lat1 == null || lng1 == null || lat2 == null || lng2 == null) return null;
  const a1 = Number(lat1), o1 = Number(lng1), a2 = Number(lat2), o2 = Number(lng2);
  if (!Number.isFinite(a1) || !Number.isFinite(o1) || !Number.isFinite(a2) || !Number.isFinite(o2)) return null;
  const R = 6371;
  const dLat = ((a2 - a1) * Math.PI) / 180;
  const dLng = ((o2 - o1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a1 * Math.PI) / 180) * Math.cos((a2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 100) / 100;
}

export function estimateMinutes(distanceKm: number | null, totalPages: number): number {
  const walkMins = distanceKm != null ? Math.ceil(distanceKm * 12) : 6;
  const printMins = Math.max(3, Math.ceil(totalPages / 18));
  return Math.min(90, walkMins + printMins + 2);
}

export async function getSetting(key: string, fallback = ''): Promise<string> {
  const { data } = await supabase.from('platform_settings').select('value').eq('key', key).maybeSingle();
  return data?.value ?? fallback;
}

export async function setSetting(key: string, value: string): Promise<void> {
  await supabase.from('platform_settings').upsert({
    key,
    value: String(value),
    updated_at: new Date().toISOString(),
  });
}

export async function getCommissionPaise(): Promise<number> {
  const v = Number(await getSetting('commission_per_page_paise', '25'));
  return Number.isFinite(v) && v >= 0 ? Math.round(v) : 25;
}

export async function getGatewayCredentials() {
  const [dbKeyId, dbKeySecret, dbWhSecret] = await Promise.all([
    getSetting('razorpay_key_id', ''),
    getSetting('razorpay_key_secret', ''),
    getSetting('razorpay_webhook_secret', ''),
  ]);
  const keyId = (dbKeyId || Deno.env.get('RAZORPAY_KEY_ID') || '').trim();
  const keySecret = (dbKeySecret || Deno.env.get('RAZORPAY_KEY_SECRET') || '').trim();
  const webhookSecret = (dbWhSecret || Deno.env.get('RAZORPAY_WEBHOOK_SECRET') || 'printpulse_sandbox_webhook_secret').trim();
  const isLiveConfigured = Boolean(keyId && keySecret);
  const mode = !isLiveConfigured
    ? 'razorpay_upi_sandbox'
    : keyId.startsWith('rzp_live_')
    ? 'razorpay_live'
    : 'razorpay_test';
  return { keyId, keySecret, webhookSecret, isLiveConfigured, mode };
}

export async function getGatewayInfo() {
  const c = await getGatewayCredentials();
  return {
    mode: c.mode,
    isLiveConfigured: c.isLiveConfigured,
    keyId: c.isLiveConfigured ? c.keyId : 'rzp_test_printpulse_free',
    keySecretSet: Boolean(c.keySecret),
    webhookSecretSet: Boolean(await getSetting('razorpay_webhook_secret', '')),
    supportsUpi: true,
    note: c.isLiveConfigured
      ? `Connected to ${c.mode === 'razorpay_live' ? 'LIVE' : 'TEST'} Razorpay API.`
      : 'Running in Razorpay UPI Sandbox. Add your Razorpay Key ID & Secret in Admin -> Live & Settings to accept live UPI payments.',
  };
}

/**
 * Broadcasts a live real-time event over Supabase Realtime REST Broadcast API
 * so Customer App, Provider App (looping alarm!), and Admin Console update instantly 24/7.
 */
export async function broadcastEvent(type: string, payload: Record<string, unknown>, target?: { userId?: number; roles?: string[] }) {
  try {
    await fetch(`${SUPABASE_URL}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: [
          {
            topic: 'printpulse-live',
            event: 'pp_event',
            payload: { type, payload, target: target || null, timestamp: new Date().toISOString() },
          },
        ],
      }),
    });
  } catch {
    // non-fatal
  }
}

export async function emitActivity({
  category = 'system',
  severity = 'info',
  title,
  detail = '',
  actor_role = 'system',
}: {
  category?: string;
  severity?: string;
  title: string;
  detail?: string;
  actor_role?: string;
}) {
  const { data } = await supabase
    .from('activity_logs')
    .insert({ category, severity, title, detail, actor_role })
    .select('*')
    .single();
  if (data) await broadcastEvent('activity:logged', data, { roles: ['admin'] });
  return data;
}

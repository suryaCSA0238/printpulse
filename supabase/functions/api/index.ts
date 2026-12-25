import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { PDFDocument } from 'pdf-lib';
import QRCode from 'qrcode';
import {
  supabase,
  SUPABASE_URL,
  CORS_HEADERS,
  json,
  sanitizeUser,
  normalizePhone,
  haversineDistanceKm,
  estimateMinutes,
  getSetting,
  setSetting,
  getCommissionPaise,
  getGatewayCredentials,
  getGatewayInfo,
  broadcastEvent,
  emitActivity,
} from './helpers.ts';
import {
  hashPassword,
  verifyPassword,
  signJwt,
  verifyJwt,
  hmacSha256Hex,
  timingSafeEqual,
  randomOtp4,
  randomHex,
} from './crypto.ts';

const BASIC_PRINT_KEYS = ['bw_single', 'bw_double', 'color_single', 'color_double'];
const SHOP_ONLY_KEYS = ['spiral_binding', 'soft_binding', 'lamination'];
const NETLIFY_PUBLIC_BASE = 'https://playful-fairy-652d12.netlify.app';

async function getAuthUser(req: Request, url: URL) {
  let token = '';
  const authHeader = req.headers.get('authorization') || '';
  if (authHeader.startsWith('Bearer ')) token = authHeader.slice(7);
  else if (url.searchParams.get('token')) token = url.searchParams.get('token')!;
  if (!token) return null;
  try {
    const payload = await verifyJwt(token);
    const { data: user } = await supabase.from('users').select('*').eq('id', payload.sub).maybeSingle();
    if (!user) return null;
    if (user.is_suspended) {
      throw new Error(user.suspension_reason ? `Account suspended: ${user.suspension_reason}` : 'Your account has been suspended by an administrator.');
    }
    return user;
  } catch (err: any) {
    if (String(err?.message || '').startsWith('Account suspended') || String(err?.message || '').includes('suspended')) {
      throw err;
    }
    return null;
  }
}

async function getLimitMap() {
  const { data } = await supabase.from('price_limits').select('*').order('category').order('key');
  const rows = data || [];
  return { rows, map: Object.fromEntries(rows.map((r: any) => [r.key, r])) };
}

async function validateProviderPrice(role: string, serviceKey: string, pricePaise: number) {
  const { map } = await getLimitMap();
  const rule = map[serviceKey];
  if (!rule) return { ok: false, error: `Unknown service key: ${serviceKey}` };
  if (role === 'printer_owner' && rule.applies_to === 'print_shop') {
    return { ok: false, error: `Printer Owners are strictly print-only and cannot configure "${rule.label}".` };
  }
  if (!Number.isInteger(pricePaise) || pricePaise < rule.min_price_paise || pricePaise > rule.max_price_paise) {
    return {
      ok: false,
      error: `${rule.label} must be between ₹${(rule.min_price_paise / 100).toFixed(2)} and ₹${(rule.max_price_paise / 100).toFixed(2)}.`,
    };
  }
  return { ok: true, rule };
}

async function calculateQuote({
  provider,
  pageCount,
  copies,
  printType,
  bindingType = 'none',
  lamination = false,
  customServiceIds = [],
}: any) {
  if (!provider) throw new Error('Provider not found');
  if (provider.is_suspended) throw new Error('Selected provider is currently suspended');
  if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 2000) throw new Error('Invalid PDF page count');
  if (!Number.isInteger(copies) || copies < 1 || copies > 200) throw new Error('Copies must be between 1 and 200');
  if (!BASIC_PRINT_KEYS.includes(printType)) throw new Error('Invalid print type');

  const { data: priceRows } = await supabase.from('provider_prices').select('*').eq('provider_id', provider.id);
  const priceMap = Object.fromEntries((priceRows || []).map((r: any) => [r.service_key, r]));
  const printCfg = priceMap[printType];
  if (!printCfg || !printCfg.enabled) throw new Error(`Provider does not offer ${printType.replace('_', ' ')} printing.`);

  const totalPages = pageCount * copies;
  const printSubtotalPaise = printCfg.price_paise * totalPages;
  let servicesSubtotalPaise = 0;
  const customSnapshots: any[] = [];

  if (provider.role === 'printer_owner') {
    if (bindingType !== 'none' || lamination || customServiceIds.length > 0) {
      throw new Error('Printer Owners are strictly print-only (no binding, lamination, or custom services).');
    }
  } else {
    if (bindingType === 'spiral' || bindingType === 'soft') {
      const key = bindingType === 'spiral' ? 'spiral_binding' : 'soft_binding';
      const cfg = priceMap[key];
      if (!cfg || !cfg.enabled) throw new Error(`Provider does not offer ${bindingType} binding.`);
      servicesSubtotalPaise += cfg.price_paise * copies;
    }
    if (lamination) {
      const cfg = priceMap['lamination'];
      if (!cfg || !cfg.enabled) throw new Error('Provider does not offer lamination.');
      servicesSubtotalPaise += cfg.price_paise * copies;
    }
    if (Array.isArray(customServiceIds) && customServiceIds.length > 0) {
      const { data: csvcs } = await supabase
        .from('custom_services')
        .select('*')
        .in('id', customServiceIds.map(Number))
        .eq('provider_id', provider.id);
      for (const id of customServiceIds) {
        const svc = (csvcs || []).find((c: any) => c.id === Number(id));
        if (!svc || svc.status !== 'approved' || !svc.enabled) {
          throw new Error(`Custom service #${id} is unavailable or pending approval.`);
        }
        servicesSubtotalPaise += svc.price_paise * copies;
        customSnapshots.push({ id: svc.id, name: svc.name, unit: svc.unit, price_paise: svc.price_paise });
      }
    }
  }

  const totalAmountPaise = printSubtotalPaise + servicesSubtotalPaise;
  const commissionPerPagePaise = await getCommissionPaise();
  const commissionPaise = Math.min(totalAmountPaise, totalPages * commissionPerPagePaise);
  const providerPayoutPaise = Math.max(0, totalAmountPaise - commissionPaise);

  return {
    totalPages,
    unitPrintPricePaise: printCfg.price_paise,
    printSubtotalPaise,
    servicesSubtotalPaise,
    totalAmountPaise,
    commissionPerPagePaise,
    commissionPaise,
    providerPayoutPaise,
    customSnapshots,
    bindingType,
    lamination: Boolean(lamination),
  };
}

function toCsv(rows: any[]): string {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
}

async function formatCustomerOrders(rows: any[]) {
  if (!rows.length) return [];
  const pIds = [...new Set(rows.map((r) => r.provider_id))];
  const oIds = rows.map((r) => r.id);
  const [{ data: provs }, { data: pays }, { data: evs }] = await Promise.all([
    supabase.from('users').select('id, name, role, phone, address, college_name, lat, lng, is_online, rating').in('id', pIds),
    supabase.from('payments').select('*').in('order_id', oIds).order('id', { ascending: false }),
    supabase.from('order_events').select('order_id, status, title, actor_role, created_at').in('order_id', oIds).order('id', { ascending: true }),
  ]);
  const provMap = Object.fromEntries((provs || []).map((p: any) => [p.id, p]));
  return rows.map((r) => ({
    ...r,
    custom_services: Array.isArray(r.custom_services_snapshot_json) ? r.custom_services_snapshot_json : [],
    pickup_otp: r.status === 'READY' ? r.pickup_otp : null,
    provider: provMap[r.provider_id] || null,
    payment: (pays || []).find((p: any) => p.order_id === r.id) || null,
    events: (evs || []).filter((e: any) => e.order_id === r.id),
  }));
}

async function formatProviderOrders(rows: any[]) {
  if (!rows.length) return [];
  const cIds = [...new Set(rows.map((r) => r.customer_id))];
  const oIds = rows.map((r) => r.id);
  const [{ data: custs }, { data: evs }] = await Promise.all([
    supabase.from('users').select('id, name, phone, college_name').in('id', cIds),
    supabase.from('order_events').select('order_id, status, title, actor_role, created_at').in('order_id', oIds).order('id', { ascending: true }),
  ]);
  const custMap = Object.fromEntries((custs || []).map((c: any) => [c.id, c]));
  return rows.map((r) => {
    const { pickup_otp, ...safe } = r;
    return {
      ...safe,
      has_pickup_otp: Boolean(pickup_otp),
      custom_services: Array.isArray(r.custom_services_snapshot_json) ? r.custom_services_snapshot_json : [],
      customer: custMap[r.customer_id] || null,
      events: (evs || []).filter((e: any) => e.order_id === r.id),
    };
  });
}

function normalizePath(pathname: string): string {
  let p = pathname;
  // Strip /functions/v1/api or /api prefix cleanly
  p = p.replace(/^\/functions\/v1\/api/, '');
  p = p.replace(/^\/api/, '');
  if (!p.startsWith('/')) p = '/' + p;
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const url = new URL(req.url);
  const path = normalizePath(url.pathname);
  const method = req.method.toUpperCase();

  try {
    // ── HEALTH & NETWORK INFO ──────────────────────────────────────
    if (method === 'GET' && (path === '/health' || path === '/')) {
      return json({
        ok: true,
        platform: 'PrintPulse Cloud (Supabase)',
        mode: '100%_online',
        region: 'ap-south-1',
        storage: 'supabase_storage',
        database: 'supabase_postgres',
        gateway: await getGatewayInfo(),
        time: new Date().toISOString(),
      });
    }

    if (method === 'GET' && path === '/network-info') {
      const origin = Deno.env.get('PUBLIC_WEB_URL') || NETLIFY_PUBLIC_BASE;
      const urls = {
        portal: `${origin}/`,
        customer: `${origin}/customer/`,
        provider: `${origin}/provider/`,
        admin: `${origin}/admin/`,
        webhook: `${SUPABASE_URL}/functions/v1/api/webhooks/razorpay`,
        lanIp: 'cloud',
        port: 443,
      };
      const [customerQr, providerQr, adminQr] = await Promise.all([
        QRCode.toDataURL(urls.customer, { margin: 1, width: 180, color: { dark: '#0F172A', light: '#FFFFFF' } }),
        QRCode.toDataURL(urls.provider, { margin: 1, width: 180, color: { dark: '#0F172A', light: '#FFFFFF' } }),
        QRCode.toDataURL(urls.admin, { margin: 1, width: 180, color: { dark: '#0F172A', light: '#FFFFFF' } }),
      ]);
      return json({
        ...urls,
        qr: { customer: customerQr, provider: providerQr, admin: adminQr },
        sockets: { total: 1, customer: 0, print_shop: 0, printer_owner: 0, admin: 1, guest: 0 },
        gateway: await getGatewayInfo(),
      });
    }

    // ── AUTH ROUTES (Public) ───────────────────────────────────────
    if (method === 'GET' && path === '/auth/setup-status') {
      const { count } = await supabase.from('users').select('id', { count: 'exact', head: true }).eq('role', 'admin');
      return json({ needsAdminSetup: (count || 0) === 0 });
    }

    if (method === 'POST' && path === '/auth/setup-admin') {
      const { count } = await supabase.from('users').select('id', { count: 'exact', head: true }).eq('role', 'admin');
      if ((count || 0) > 0) return json({ error: 'Admin account is already configured. Please sign in.' }, 403);
      const body = await req.json();
      const name = String(body.name || '').trim();
      const phone = normalizePhone(body.phone);
      const password = String(body.password || '');
      if (name.length < 2 || !/^[0-9+]{8,15}$/.test(phone) || password.length < 6) {
        return json({ error: 'Enter a valid name, phone number, and password (min 6 characters).' }, 400);
      }
      const { data: user, error } = await supabase
        .from('users')
        .insert({
          role: 'admin',
          name,
          phone,
          password_hash: await hashPassword(password),
          address: 'PrintPulse Admin',
          is_online: true,
          rating: 5.0,
        })
        .select('*')
        .single();
      if (error) return json({ error: error.message.includes('unique') ? 'Phone number already registered.' : error.message }, 409);
      const token = await signJwt({ sub: user.id, role: user.role, phone: user.phone });
      await emitActivity({ category: 'account', severity: 'success', title: 'Admin account initialized', detail: name, actor_role: 'admin' });
      return json({ token, user: sanitizeUser(user) }, 201);
    }

    if (method === 'POST' && path === '/auth/signup') {
      const body = await req.json();
      const role = body.role;
      const name = String(body.name || '').trim();
      const phone = normalizePhone(body.phone);
      const password = String(body.password || '');
      const address = String(body.address || '').trim();
      const college_name = String(body.college_name || '').trim();
      const upi_id = String(body.upi_id || '').trim() || `${phone.slice(-10)}@upi`;
      const lat = body.lat != null ? Number(body.lat) : 13.0285;
      const lng = body.lng != null ? Number(body.lng) : 80.0159;

      if (!['customer', 'print_shop', 'printer_owner'].includes(role)) return json({ error: 'Invalid role.' }, 400);
      if (name.length < 2) return json({ error: 'Name must be at least 2 characters.' }, 400);
      if (!/^[0-9+]{8,15}$/.test(phone)) return json({ error: 'Enter a valid phone number.' }, 400);
      if (password.length < 6) return json({ error: 'Password must be at least 6 characters.' }, 400);
      if ((role === 'print_shop' || role === 'printer_owner') && address.length < 4) {
        return json({ error: 'Providers must enter a pickup address.' }, 400);
      }

      const { data: exists } = await supabase.from('users').select('id').eq('phone', phone).maybeSingle();
      if (exists) return json({ error: 'An account with this phone number already exists.' }, 409);

      const { data: user, error } = await supabase
        .from('users')
        .insert({
          role,
          name,
          phone,
          password_hash: await hashPassword(password),
          address,
          college_name,
          lat,
          lng,
          is_online: true,
          upi_id,
        })
        .select('*')
        .single();
      if (error) return json({ error: error.message }, 400);

      if (role === 'print_shop' || role === 'printer_owner') {
        const { map } = await getLimitMap();
        const defaults: Record<string, number> = {
          bw_single: 200, bw_double: 300, color_single: 800, color_double: 1200,
          spiral_binding: 3500, soft_binding: 6000, lamination: 2500,
        };
        const keys = role === 'print_shop' ? [...BASIC_PRINT_KEYS, ...SHOP_ONLY_KEYS] : BASIC_PRINT_KEYS;
        const rows = keys.map((k) => {
          const rule = map[k];
          const p = rule ? Math.min(Math.max(defaults[k], rule.min_price_paise), rule.max_price_paise) : defaults[k];
          return { provider_id: user.id, service_key: k, enabled: true, price_paise: p };
        });
        await supabase.from('provider_prices').insert(rows);
        await broadcastEvent('provider:status_changed', { providerId: user.id, isOnline: true, action: 'registered' });
      }

      await broadcastEvent('account:updated', { user: sanitizeUser(user), action: 'created' }, { roles: ['admin'] });
      await emitActivity({ category: 'account', severity: 'info', title: `New ${role.replace('_', ' ')} registered`, detail: name, actor_role: role });
      const token = await signJwt({ sub: user.id, role: user.role, phone: user.phone });
      return json({ token, user: sanitizeUser(user) }, 201);
    }

    if (method === 'POST' && path === '/auth/login') {
      const body = await req.json();
      const phone = normalizePhone(body.phone);
      const password = String(body.password || '');
      const expectedRole = body.expectedRole;

      const { data: user } = await supabase.from('users').select('*').eq('phone', phone).maybeSingle();
      if (!user || !(await verifyPassword(password, user.password_hash))) {
        return json({ error: 'Invalid phone number or password.' }, 401);
      }
      if (expectedRole === 'customer' && user.role !== 'customer') {
        return json({ error: 'Please use the Provider App or Admin Console for this account.' }, 403);
      }
      if (expectedRole === 'provider' && !['print_shop', 'printer_owner'].includes(user.role)) {
        return json({ error: 'This login is restricted to Print Shops and Printer Owners.' }, 403);
      }
      if (expectedRole === 'admin' && user.role !== 'admin') {
        return json({ error: 'Administrator privileges are required.' }, 403);
      }
      if (user.is_suspended) {
        return json({ error: user.suspension_reason ? `Account suspended: ${user.suspension_reason}` : 'Your account has been suspended.' }, 403);
      }
      const token = await signJwt({ sub: user.id, role: user.role, phone: user.phone });
      return json({ token, user: sanitizeUser(user) });
    }

    // ── RAZORPAY WEBHOOK (HMAC Verified, Public) ───────────────────
    if (method === 'POST' && path === '/webhooks/razorpay') {
      const rawBody = await req.text();
      const sig = req.headers.get('x-razorpay-signature') || '';
      const creds = await getGatewayCredentials();
      const expected = await hmacSha256Hex(creds.webhookSecret, rawBody);
      if (!timingSafeEqual(expected, sig)) {
        await emitActivity({ category: 'security', severity: 'warn', title: 'Rejected invalid Razorpay webhook signature', actor_role: 'system' });
        return json({ error: 'Invalid webhook signature' }, 401);
      }
      const body = JSON.parse(rawBody);
      const ev = body.event;
      const entity = body.payload?.payment?.entity;
      if (ev === 'payment.captured' && entity) {
        const { data: payRow } = await supabase.from('payments').select('*').eq('razorpay_order_id', entity.order_id).maybeSingle();
        if (payRow && payRow.status !== 'captured') {
          await supabase.from('payments').update({ status: 'captured', razorpay_payment_id: entity.id, upi_vpa: entity.vpa || payRow.upi_vpa, updated_at: new Date().toISOString() }).eq('id', payRow.id);
          await supabase.from('orders').update({ payment_status: 'paid', status: 'SENT', alarm_acknowledged: false, updated_at: new Date().toISOString() }).eq('id', payRow.order_id);
          const { data: order } = await supabase.from('orders').select('*').eq('id', payRow.order_id).single();
          if (order) {
            await supabase.from('order_events').insert({ order_id: order.id, status: 'SENT', title: 'Razorpay webhook confirmed UPI capture', actor_role: 'system' });
            await broadcastEvent('order:created', { orderId: order.id, orderCode: order.order_code, totalPages: order.total_pages }, { userId: order.provider_id });
            await broadcastEvent('order:updated', { orderId: order.id, orderCode: order.order_code, status: 'SENT' }, { userId: order.customer_id });
            await broadcastEvent('payment:updated', { orderId: order.id, status: 'captured' }, { roles: ['admin'] });
            await emitActivity({ category: 'payment', severity: 'success', title: `Webhook captured UPI for ${order.order_code}`, detail: entity.id, actor_role: 'system' });
          }
        }
      }
      return json({ received: true, event: ev });
    }

    // ── AUTHENTICATED ROUTES BELOW ─────────────────────────────────
    let user: any = null;
    try {
      user = await getAuthUser(req, url);
    } catch (e: any) {
      return json({ error: e.message }, 403);
    }
    if (!user) return json({ error: 'Authentication required' }, 401);

    if (method === 'GET' && path === '/auth/me') {
      return json({ user: sanitizeUser(user) });
    }

    if (method === 'PATCH' && path === '/auth/profile') {
      const b = await req.json();
      const patch: any = { updated_at: new Date().toISOString() };
      for (const k of ['name', 'address', 'college_name', 'upi_id', 'lat', 'lng']) {
        if (b[k] !== undefined) patch[k] = b[k];
      }
      const { data: updated } = await supabase.from('users').update(patch).eq('id', user.id).select('*').single();
      return json({ user: sanitizeUser(updated) });
    }

    // ── PRIVATE STORAGE FILE DOWNLOAD ──────────────────────────────
    const fileMatch = path.match(/^\/files\/([^/]+)$/);
    if (method === 'GET' && fileMatch) {
      const fileId = fileMatch[1];
      const { data: file } = await supabase.from('files').select('*').eq('id', fileId).maybeSingle();
      if (!file) return json({ error: 'File not found' }, 404);
      let allowed = user.role === 'admin' || file.owner_id === user.id;
      if (!allowed && ['print_shop', 'printer_owner'].includes(user.role)) {
        const { data: ord } = await supabase
          .from('orders')
          .select('id')
          .eq('provider_id', user.id)
          .or(`pdf_file_id.eq.${file.id},voice_file_id.eq.${file.id}`)
          .limit(1)
          .maybeSingle();
        allowed = Boolean(ord);
      }
      if (!allowed) return json({ error: 'Not authorized' }, 403);
      const bucket = file.kind === 'pdf' ? 'printpulse-pdfs' : 'printpulse-voice';
      const { data: blob, error } = await supabase.storage.from(bucket).download(file.stored_name);
      if (error || !blob) return json({ error: 'File missing in storage' }, 404);
      return new Response(blob, {
        headers: {
          ...CORS_HEADERS,
          'Content-Type': file.mime_type,
          'Content-Disposition': `inline; filename="${encodeURIComponent(file.original_name)}"`,
        },
      });
    }

    // ── CUSTOMER ROUTES ────────────────────────────────────────────
    if (method === 'GET' && path === '/customer/banners') {
      const { data: banners } = await supabase.from('ad_banners').select('*').eq('is_active', true).order('sort_order').order('id', { ascending: false });
      for (const b of banners || []) {
        await supabase.from('ad_banners').update({ impressions: (b.impressions || 0) + 1 }).eq('id', b.id);
      }
      return json({ banners: banners || [], gateway: await getGatewayInfo() });
    }

    const bannerClick = path.match(/^\/customer\/banners\/(\d+)\/click$/);
    if (method === 'POST' && bannerClick) {
      const id = Number(bannerClick[1]);
      const { data: b } = await supabase.from('ad_banners').select('clicks').eq('id', id).maybeSingle();
      if (b) await supabase.from('ad_banners').update({ clicks: (b.clicks || 0) + 1 }).eq('id', id);
      return json({ ok: true });
    }

    if (method === 'GET' && path === '/customer/providers') {
      const lat = url.searchParams.get('lat') != null ? Number(url.searchParams.get('lat')) : user.lat ?? 13.0285;
      const lng = url.searchParams.get('lng') != null ? Number(url.searchParams.get('lng')) : user.lng ?? 80.0159;
      const includeOffline = url.searchParams.get('includeOffline') === 'true';
      const typeFilter = url.searchParams.get('type');

      let q = supabase.from('users').select('id, role, name, phone, address, college_name, lat, lng, is_online, rating, completed_orders').eq('is_suspended', false);
      if (typeFilter === 'print_shop' || typeFilter === 'printer_owner') q = q.eq('role', typeFilter);
      else q = q.in('role', ['print_shop', 'printer_owner']);
      if (!includeOffline) q = q.eq('is_online', true);

      const { data: providers } = await q;
      const { map: limitMap } = await getLimitMap();
      const ids = (providers || []).map((p: any) => p.id);
      const [{ data: allPrices }, { data: allCustom }] = ids.length
        ? await Promise.all([
            supabase.from('provider_prices').select('*').in('provider_id', ids).eq('enabled', true),
            supabase.from('custom_services').select('id, provider_id, name, description, unit, price_paise').in('provider_id', ids).eq('status', 'approved').eq('enabled', true),
          ])
        : [{ data: [] }, { data: [] }];

      const enriched = (providers || []).map((p: any) => {
        const dist = haversineDistanceKm(lat, lng, p.lat, p.lng);
        const prices = (allPrices || [])
          .filter((pr: any) => pr.provider_id === p.id)
          .map((pr: any) => ({
            ...pr,
            label: limitMap[pr.service_key]?.label || pr.service_key,
            category: limitMap[pr.service_key]?.category || 'print',
            unit: limitMap[pr.service_key]?.unit || 'per page',
          }));
        const bw = prices.find((x: any) => x.service_key === 'bw_single');
        return {
          ...p,
          is_online: Boolean(p.is_online),
          distance_km: dist,
          eta_minutes: estimateMinutes(dist, 10),
          starting_price_paise: bw ? bw.price_paise : null,
          prices,
          custom_services: p.role === 'print_shop' ? (allCustom || []).filter((c: any) => c.provider_id === p.id) : [],
        };
      });
      enriched.sort((a: any, b: any) => (a.is_online !== b.is_online ? (a.is_online ? -1 : 1) : (a.distance_km ?? 9999) - (b.distance_km ?? 9999)));
      return json({ providers: enriched, origin: { lat, lng } });
    }

    if (method === 'POST' && path === '/customer/upload/pdf') {
      if (user.role !== 'customer') return json({ error: 'Customer role required' }, 403);
      const fd = await req.formData();
      const file = fd.get('file') as File | null;
      if (!file) return json({ error: 'Please select a PDF file.' }, 400);
      const buf = new Uint8Array(await file.arrayBuffer());
      let pageCount = 0;
      try {
        const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
        pageCount = doc.getPageCount();
      } catch {
        return json({ error: 'Could not read PDF file. Ensure it is a valid, uncorrupted PDF.' }, 400);
      }
      if (pageCount < 1) return json({ error: 'PDF must contain at least 1 page.' }, 400);

      const id = crypto.randomUUID();
      const storedName = `${id}.pdf`;
      const { error: upErr } = await supabase.storage.from('printpulse-pdfs').upload(storedName, buf, { contentType: 'application/pdf' });
      if (upErr) return json({ error: upErr.message }, 500);
      await supabase.from('files').insert({
        id,
        owner_id: user.id,
        kind: 'pdf',
        original_name: file.name || 'document.pdf',
        stored_name: storedName,
        mime_type: 'application/pdf',
        size_bytes: buf.byteLength,
        page_count: pageCount,
        storage_provider: 'supabase_storage',
      });
      return json({ file: { id, original_name: file.name, size_bytes: buf.byteLength, page_count: pageCount, storage_provider: 'supabase_storage' } }, 201);
    }

    if (method === 'POST' && path === '/customer/upload/voice') {
      if (user.role !== 'customer') return json({ error: 'Customer role required' }, 403);
      const fd = await req.formData();
      const file = fd.get('file') as File | null;
      if (!file) return json({ error: 'No audio recording provided.' }, 400);
      const durationSec = Number(fd.get('duration_sec') || 0) || null;
      const buf = new Uint8Array(await file.arrayBuffer());
      const mimeType = file.type && file.type.startsWith('audio/') ? file.type : 'audio/webm';
      const id = crypto.randomUUID();
      const storedName = `${id}.webm`;
      const { error: upErr } = await supabase.storage.from('printpulse-voice').upload(storedName, buf, { contentType: mimeType });
      if (upErr) return json({ error: upErr.message }, 500);
      await supabase.from('files').insert({
        id,
        owner_id: user.id,
        kind: 'voice',
        original_name: file.name || 'voice-note.webm',
        stored_name: storedName,
        mime_type: mimeType,
        size_bytes: buf.byteLength,
        duration_sec: durationSec,
        storage_provider: 'supabase_storage',
      });
      return json({ file: { id, duration_sec: durationSec, size_bytes: buf.byteLength } }, 201);
    }

    if (method === 'POST' && path === '/customer/quote') {
      if (user.role !== 'customer') return json({ error: 'Customer role required' }, 403);
      const b = await req.json();
      const { data: provider } = await supabase.from('users').select('*').eq('id', Number(b.provider_id)).in('role', ['print_shop', 'printer_owner']).maybeSingle();
      const { data: pdf } = await supabase.from('files').select('*').eq('id', b.pdf_file_id).eq('owner_id', user.id).eq('kind', 'pdf').maybeSingle();
      if (!pdf) return json({ error: 'Uploaded PDF not found' }, 404);
      const quote = await calculateQuote({
        provider,
        pageCount: pdf.page_count,
        copies: Number(b.copies || 1),
        printType: b.print_type || 'bw_single',
        bindingType: b.binding_type || 'none',
        lamination: Boolean(b.lamination),
        customServiceIds: Array.isArray(b.custom_service_ids) ? b.custom_service_ids : [],
      });
      return json({ quote, page_count: pdf.page_count });
    }

    if (method === 'POST' && path === '/customer/orders') {
      if (user.role !== 'customer') return json({ error: 'Customer role required' }, 403);
      const d = await req.json();
      const { data: provider } = await supabase.from('users').select('*').eq('id', Number(d.provider_id)).in('role', ['print_shop', 'printer_owner']).maybeSingle();
      if (!provider) return json({ error: 'Selected provider not found' }, 404);
      if (!provider.is_online) return json({ error: 'This provider is currently offline.' }, 400);
      const { data: pdf } = await supabase.from('files').select('*').eq('id', d.pdf_file_id).eq('owner_id', user.id).eq('kind', 'pdf').maybeSingle();
      if (!pdf) return json({ error: 'Uploaded PDF not found' }, 404);

      const quote = await calculateQuote({
        provider,
        pageCount: pdf.page_count,
        copies: Number(d.copies || 1),
        printType: d.print_type,
        bindingType: d.binding_type || 'none',
        lamination: Boolean(d.lamination),
        customServiceIds: Array.isArray(d.custom_service_ids) ? d.custom_service_ids : [],
      });

      const distanceKm = haversineDistanceKm(d.lat ?? user.lat, d.lng ?? user.lng, provider.lat, provider.lng);
      const eta = estimateMinutes(distanceKm, quote.totalPages);
      const orderCode = `PP-${new Date().getFullYear().toString().slice(-2)}${randomOtp4()}${Math.floor(Math.random() * 90 + 10)}`;

      const { data: order, error } = await supabase
        .from('orders')
        .insert({
          order_code: orderCode,
          customer_id: user.id,
          provider_id: provider.id,
          pdf_file_id: pdf.id,
          pdf_name: pdf.original_name,
          page_count: pdf.page_count,
          copies: Number(d.copies || 1),
          total_pages: quote.totalPages,
          print_type: d.print_type,
          paper_size: d.paper_size || 'A4',
          orientation: d.orientation || 'portrait',
          page_range: d.page_range || 'All',
          binding_type: quote.bindingType,
          lamination: quote.lamination,
          custom_service_ids_json: d.custom_service_ids || [],
          custom_services_snapshot_json: quote.customSnapshots,
          notes: String(d.notes || ''),
          voice_file_id: d.voice_file_id || null,
          print_subtotal_paise: quote.printSubtotalPaise,
          services_subtotal_paise: quote.servicesSubtotalPaise,
          total_amount_paise: quote.totalAmountPaise,
          commission_per_page_paise: quote.commissionPerPagePaise,
          commission_paise: quote.commissionPaise,
          provider_payout_paise: quote.providerPayoutPaise,
          payment_status: 'pending',
          status: 'AWAITING_PAYMENT',
          distance_km: distanceKm,
          estimated_minutes: eta,
        })
        .select('*')
        .single();
      if (error) return json({ error: error.message }, 400);

      await supabase.from('order_events').insert({ order_id: order.id, status: 'AWAITING_PAYMENT', title: 'Order created — awaiting UPI payment', actor_role: 'customer' });

      const creds = await getGatewayCredentials();
      let rzpOrder: any = { id: `order_${randomHex(7)}`, amount: quote.totalAmountPaise, currency: 'INR', receipt: orderCode, sandbox: true };
      if (creds.isLiveConfigured) {
        const auth = btoa(`${creds.keyId}:${creds.keySecret}`);
        const resp = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ amount: quote.totalAmountPaise, currency: 'INR', receipt: orderCode }),
        });
        if (!resp.ok) return json({ error: await resp.text() }, 502);
        rzpOrder = { ...(await resp.json()), sandbox: false };
      }
      await supabase.from('payments').insert({
        order_id: order.id,
        customer_id: user.id,
        provider_id: provider.id,
        gateway: rzpOrder.sandbox ? 'razorpay_upi_sandbox' : creds.mode,
        razorpay_order_id: rzpOrder.id,
        amount_paise: quote.totalAmountPaise,
        commission_paise: quote.commissionPaise,
        net_provider_paise: quote.providerPayoutPaise,
        status: 'created',
      });

      const [formatted] = await formatCustomerOrders([order]);
      return json({ order: formatted, razorpay: { ...rzpOrder, gateway: await getGatewayInfo() } }, 201);
    }

    const custPayMatch = path.match(/^\/customer\/orders\/(\d+)\/pay$/);
    if (method === 'POST' && custPayMatch) {
      if (user.role !== 'customer') return json({ error: 'Customer role required' }, 403);
      const orderId = Number(custPayMatch[1]);
      const { data: order } = await supabase.from('orders').select('*').eq('id', orderId).eq('customer_id', user.id).maybeSingle();
      if (!order) return json({ error: 'Order not found' }, 404);
      if (order.payment_status === 'paid') {
        const [formatted] = await formatCustomerOrders([order]);
        return json({ order: formatted, alreadyPaid: true });
      }
      const { data: payment } = await supabase.from('payments').select('*').eq('order_id', orderId).order('id', { ascending: false }).limit(1).maybeSingle();
      if (!payment) return json({ error: 'Payment not found' }, 404);
      const b = await req.json().catch(() => ({}));
      const payId = b.razorpay_payment_id || `pay_${randomHex(7)}`;
      const creds = await getGatewayCredentials();
      const sig = b.razorpay_signature || (await hmacSha256Hex(creds.keySecret || 'printpulse_sandbox_webhook_secret', `${payment.razorpay_order_id}|${payId}`));

      await supabase.from('payments').update({ razorpay_payment_id: payId, razorpay_signature: sig, upi_vpa: b.upi_vpa || 'customer@upi', status: 'captured', updated_at: new Date().toISOString() }).eq('id', payment.id);
      const { data: updated } = await supabase.from('orders').update({ payment_status: 'paid', status: 'SENT', alarm_acknowledged: false, updated_at: new Date().toISOString() }).eq('id', orderId).select('*').single();
      await supabase.from('order_events').insert({ order_id: orderId, status: 'SENT', title: 'UPI payment captured — order sent to provider', actor_role: 'customer' });

      await broadcastEvent('order:created', { orderId, orderCode: updated.order_code, customerName: user.name, pdfName: updated.pdf_name, totalPages: updated.total_pages, totalAmountPaise: updated.total_amount_paise }, { userId: order.provider_id });
      await broadcastEvent('order:created', { orderId, orderCode: updated.order_code }, { roles: ['admin'] });
      await broadcastEvent('payment:updated', { orderId, status: 'captured' }, { roles: ['admin'] });
      await emitActivity({ category: 'order', severity: 'success', title: `New paid order ${updated.order_code} sent`, detail: `${user.name} • ${updated.total_pages} pg • ₹${(updated.total_amount_paise / 100).toFixed(2)}`, actor_role: 'customer' });
      const [formatted] = await formatCustomerOrders([updated]);
      return json({ order: formatted, paymentId: payId });
    }

    if (method === 'GET' && path === '/customer/orders') {
      if (user.role !== 'customer') return json({ error: 'Customer role required' }, 403);
      const { data: rows } = await supabase.from('orders').select('*').eq('customer_id', user.id).order('id', { ascending: false }).limit(100);
      return json({ orders: await formatCustomerOrders(rows || []) });
    }

    const custOrderOne = path.match(/^\/customer\/orders\/(\d+)$/);
    if (method === 'GET' && custOrderOne) {
      if (user.role !== 'customer') return json({ error: 'Customer role required' }, 403);
      const { data: row } = await supabase.from('orders').select('*').eq('id', Number(custOrderOne[1])).eq('customer_id', user.id).maybeSingle();
      if (!row) return json({ error: 'Order not found' }, 404);
      const [formatted] = await formatCustomerOrders([row]);
      return json({ order: formatted });
    }

    // ── PROVIDER ROUTES ────────────────────────────────────────────
    if (path.startsWith('/provider/')) {
      if (!['print_shop', 'printer_owner'].includes(user.role)) return json({ error: 'Provider role required' }, 403);

      if (method === 'GET' && path === '/provider/dashboard') {
        const [{ data: orders }, { data: payouts }] = await Promise.all([
          supabase.from('orders').select('*').eq('provider_id', user.id).neq('status', 'AWAITING_PAYMENT').order('id', { ascending: false }).limit(100),
          supabase.from('payouts').select('*').eq('provider_id', user.id).order('id', { ascending: false }).limit(20),
        ]);
        const list = orders || [];
        const paid = list.filter((o: any) => o.payment_status === 'paid');
        return json({
          provider: sanitizeUser(user),
          stats: {
            paid_orders: paid.length,
            received_count: list.filter((o: any) => o.status === 'SENT').length,
            on_process_count: list.filter((o: any) => o.status === 'ON_PROCESS').length,
            ready_count: list.filter((o: any) => o.status === 'READY').length,
            completed_count: list.filter((o: any) => o.status === 'PICKED_UP').length,
            total_pages: paid.reduce((s: number, o: any) => s + (o.total_pages || 0), 0),
            gross_revenue_paise: paid.reduce((s: number, o: any) => s + (o.total_amount_paise || 0), 0),
            commission_deducted_paise: paid.reduce((s: number, o: any) => s + (o.commission_paise || 0), 0),
            net_earnings_paise: paid.reduce((s: number, o: any) => s + (o.provider_payout_paise || 0), 0),
            unacknowledged_alarms: list.filter((o: any) => o.status === 'SENT' && !o.alarm_acknowledged).length,
          },
          orders: await formatProviderOrders(list),
          payouts: payouts || [],
        });
      }

      if (method === 'PATCH' && path === '/provider/status') {
        const b = await req.json();
        const isOnline = Boolean(b.is_online);
        const { data: updated } = await supabase.from('users').update({ is_online: isOnline, updated_at: new Date().toISOString() }).eq('id', user.id).select('*').single();
        await broadcastEvent('provider:status_changed', { providerId: user.id, name: user.name, role: user.role, isOnline });
        await emitActivity({ category: 'provider', severity: isOnline ? 'success' : 'warn', title: `${user.name} went ${isOnline ? 'ONLINE' : 'OFFLINE'}`, actor_role: user.role });
        return json({ provider: sanitizeUser(updated) });
      }

      if (method === 'GET' && path === '/provider/services') {
        const isShop = user.role === 'print_shop';
        const allowed = isShop ? [...BASIC_PRINT_KEYS, ...SHOP_ONLY_KEYS] : BASIC_PRINT_KEYS;
        const { rows: limits, map: limitMap } = await getLimitMap();
        const { data: cur } = await supabase.from('provider_prices').select('*').eq('provider_id', user.id);
        const pMap = Object.fromEntries((cur || []).map((p: any) => [p.service_key, p]));
        const services = limits.filter((l: any) => allowed.includes(l.key)).map((l: any) => ({
          key: l.key, label: l.label, category: l.category, unit: l.unit, description: l.description,
          min_price_paise: l.min_price_paise, max_price_paise: l.max_price_paise,
          enabled: Boolean(pMap[l.key]?.enabled ?? l.category === 'print'),
          price_paise: pMap[l.key]?.price_paise ?? l.min_price_paise,
        }));
        const { data: customServices } = isShop ? await supabase.from('custom_services').select('*').eq('provider_id', user.id).order('id', { ascending: false }) : { data: [] };
        return json({
          role: user.role,
          can_manage_addons: isShop,
          services,
          custom_services: customServices || [],
          custom_price_limit: limitMap['custom_service'] || { min_price_paise: 500, max_price_paise: 250000 },
        });
      }

      if (method === 'PUT' && path === '/provider/services') {
        const b = await req.json();
        const items = Array.isArray(b.items) ? b.items : [];
        for (const item of items) {
          const check = await validateProviderPrice(user.role, item.key, Number(item.price_paise));
          if (!check.ok) return json({ error: check.error, serviceKey: item.key }, 400);
        }
        for (const item of items) {
          await supabase.from('provider_prices').upsert({
            provider_id: user.id,
            service_key: item.key,
            enabled: Boolean(item.enabled),
            price_paise: Number(item.price_paise),
            updated_at: new Date().toISOString(),
          }, { onConflict: 'provider_id,service_key' });
        }
        await broadcastEvent('pricing:updated', { providerId: user.id });
        return json({ ok: true, message: 'Prices saved and verified within admin limits.' });
      }

      if (method === 'POST' && path === '/provider/custom-services') {
        if (user.role !== 'print_shop') return json({ error: 'Printer Owners are strictly print-only and cannot add custom services.' }, 403);
        const b = await req.json();
        const { map } = await getLimitMap();
        const cap = map['custom_service'] || { min_price_paise: 500, max_price_paise: 250000 };
        const p = Number(b.price_paise);
        if (!Number.isInteger(p) || p < cap.min_price_paise || p > cap.max_price_paise) {
          return json({ error: `Price must be between ₹${(cap.min_price_paise / 100).toFixed(2)} and ₹${(cap.max_price_paise / 100).toFixed(2)}.` }, 400);
        }
        const { data: svc } = await supabase.from('custom_services').insert({
          provider_id: user.id,
          name: String(b.name || '').trim(),
          description: String(b.description || '').trim(),
          unit: String(b.unit || 'per job'),
          price_paise: p,
          status: 'pending',
          enabled: true,
        }).select('*').single();
        await broadcastEvent('service:updated', { action: 'submitted', service: svc }, { roles: ['admin'] });
        return json({ service: svc }, 201);
      }

      const csDel = path.match(/^\/provider\/custom-services\/(\d+)$/);
      if (method === 'DELETE' && csDel) {
        if (user.role !== 'print_shop') return json({ error: 'Print Shop only' }, 403);
        await supabase.from('custom_services').delete().eq('id', Number(csDel[1])).eq('provider_id', user.id);
        await broadcastEvent('service:updated', { action: 'deleted', providerId: user.id });
        return json({ ok: true });
      }

      const ackMatch = path.match(/^\/provider\/orders\/(\d+)\/ack$/);
      if (method === 'POST' && ackMatch) {
        await supabase.from('orders').update({ alarm_acknowledged: true, updated_at: new Date().toISOString() }).eq('id', Number(ackMatch[1])).eq('provider_id', user.id);
        return json({ ok: true });
      }

      const statusMatch = path.match(/^\/provider\/orders\/(\d+)\/status$/);
      if (method === 'PATCH' && statusMatch) {
        const orderId = Number(statusMatch[1]);
        const b = await req.json();
        const nextStatus = b.status;
        if (!['ON_PROCESS', 'READY'].includes(nextStatus)) return json({ error: 'Invalid status transition' }, 400);
        const { data: order } = await supabase.from('orders').select('*').eq('id', orderId).eq('provider_id', user.id).maybeSingle();
        if (!order) return json({ error: 'Order not found' }, 404);
        if (nextStatus === 'ON_PROCESS') {
          await supabase.from('orders').update({ status: 'ON_PROCESS', alarm_acknowledged: true, updated_at: new Date().toISOString() }).eq('id', orderId);
          await supabase.from('order_events').insert({ order_id: orderId, status: 'ON_PROCESS', title: 'Provider started printing your document', actor_role: user.role });
        } else {
          const otp = randomOtp4();
          await supabase.from('orders').update({ status: 'READY', alarm_acknowledged: true, pickup_otp: otp, otp_generated_at: new Date().toISOString(), otp_failed_attempts: 0, updated_at: new Date().toISOString() }).eq('id', orderId);
          await supabase.from('order_events').insert({ order_id: orderId, status: 'READY', title: 'Order ready to pick up — secure 4-digit OTP generated', actor_role: user.role });
          await supabase.from('otp_logs').insert({ order_id: orderId, order_code: order.order_code, event_type: 'GENERATED', actor_id: user.id, actor_role: user.role, actor_name: user.name, otp_masked: `••${otp.slice(-2)}`, note: 'Auto-generated upon Ready' });
          await broadcastEvent('otp:generated', { orderId, orderCode: order.order_code, status: 'READY' }, { userId: order.customer_id });
          await emitActivity({ category: 'otp', severity: 'info', title: `Pickup OTP generated for ${order.order_code}`, actor_role: user.role });
        }
        const { data: updated } = await supabase.from('orders').select('*').eq('id', orderId).single();
        await broadcastEvent('order:updated', { orderId, orderCode: order.order_code, status: nextStatus }, { userId: order.customer_id });
        await broadcastEvent('order:updated', { orderId, orderCode: order.order_code, status: nextStatus }, { roles: ['admin'] });
        const [formatted] = await formatProviderOrders([updated]);
        return json({ order: formatted });
      }

      const verifyMatch = path.match(/^\/provider\/orders\/(\d+)\/verify-otp$/);
      if (method === 'POST' && verifyMatch) {
        const orderId = Number(verifyMatch[1]);
        const b = await req.json();
        const entered = String(b.otp || '').trim();
        const { data: order } = await supabase.from('orders').select('*').eq('id', orderId).eq('provider_id', user.id).maybeSingle();
        if (!order || order.status !== 'READY') return json({ error: 'Order not ready for OTP verification' }, 400);
        if (order.otp_failed_attempts >= 5) return json({ error: 'OTP locked after 5 failed attempts.' }, 429);
        if (entered !== order.pickup_otp) {
          const fails = (order.otp_failed_attempts || 0) + 1;
          await supabase.from('orders').update({ otp_failed_attempts: fails }).eq('id', orderId);
          await supabase.from('otp_logs').insert({ order_id: orderId, order_code: order.order_code, event_type: fails >= 5 ? 'LOCKED' : 'FAILED_ATTEMPT', actor_id: user.id, actor_role: user.role, actor_name: user.name, entered_otp: entered, otp_masked: `••${order.pickup_otp.slice(-2)}`, note: `Invalid attempt #${fails}` });
          return json({ error: fails >= 5 ? 'OTP locked after 5 failed attempts.' : `Incorrect OTP. ${5 - fails} attempt(s) remaining.` }, 400);
        }
        await supabase.from('orders').update({ status: 'PICKED_UP', otp_verified_at: new Date().toISOString() }).eq('id', orderId);
        await supabase.from('users').update({ completed_orders: (user.completed_orders || 0) + 1 }).eq('id', user.id);
        await supabase.from('order_events').insert({ order_id: orderId, status: 'PICKED_UP', title: 'Pickup OTP verified — order completed', actor_role: user.role });
        await supabase.from('otp_logs').insert({ order_id: orderId, order_code: order.order_code, event_type: 'VERIFIED', actor_id: user.id, actor_role: user.role, actor_name: user.name, entered_otp: '••••', otp_masked: `••${order.pickup_otp.slice(-2)}`, note: 'Verified cleanly' });
        await broadcastEvent('order:updated', { orderId, orderCode: order.order_code, status: 'PICKED_UP' }, { userId: order.customer_id });
        await broadcastEvent('order:updated', { orderId, orderCode: order.order_code, status: 'PICKED_UP' }, { roles: ['admin'] });
        await emitActivity({ category: 'otp', severity: 'success', title: `Pickup OTP verified for ${order.order_code}`, detail: user.name, actor_role: user.role });
        const { data: updated } = await supabase.from('orders').select('*').eq('id', orderId).single();
        const [formatted] = await formatProviderOrders([updated]);
        return json({ ok: true, order: formatted });
      }
    }

    // ── ADMIN ROUTES ───────────────────────────────────────────────
    if (path.startsWith('/admin/')) {
      if (user.role !== 'admin') return json({ error: 'Administrator privileges required' }, 403);

      if (method === 'GET' && path === '/admin/overview') {
        const [{ data: users }, { data: orders }, { data: pays }, { count: pendingCs }, { count: activeBanners }] = await Promise.all([
          supabase.from('users').select('id, role, name, is_online, is_suspended'),
          supabase.from('orders').select('*'),
          supabase.from('payments').select('status, amount_paise'),
          supabase.from('custom_services').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
          supabase.from('ad_banners').select('id', { count: 'exact', head: true }).eq('is_active', true),
        ]);
        const uList = users || [];
        const oList = orders || [];
        const paid = oList.filter((o: any) => o.payment_status === 'paid');
        const byDay: Record<string, any> = {};
        for (const o of paid) {
          const day = String(o.created_at).slice(0, 10);
          byDay[day] = byDay[day] || { day, orders: 0, revenue_paise: 0, commission_paise: 0, pages: 0 };
          byDay[day].orders++;
          byDay[day].revenue_paise += o.total_amount_paise || 0;
          byDay[day].commission_paise += o.commission_paise || 0;
          byDay[day].pages += o.total_pages || 0;
        }
        const topProviders = uList
          .filter((u: any) => ['print_shop', 'printer_owner'].includes(u.role))
          .map((u: any) => {
            const po = paid.filter((o: any) => o.provider_id === u.id);
            return {
              id: u.id, name: u.name, role: u.role, is_online: Boolean(u.is_online),
              orders_count: po.length,
              total_pages: po.reduce((s: number, x: any) => s + (x.total_pages || 0), 0),
              gross_paise: po.reduce((s: number, x: any) => s + (x.total_amount_paise || 0), 0),
              commission_paise: po.reduce((s: number, x: any) => s + (x.commission_paise || 0), 0),
            };
          })
          .sort((a: any, b: any) => b.gross_paise - a.gross_paise)
          .slice(0, 6);

        return json({
          users: {
            customers: uList.filter((u: any) => u.role === 'customer').length,
            print_shops: uList.filter((u: any) => u.role === 'print_shop').length,
            online_shops: uList.filter((u: any) => u.role === 'print_shop' && u.is_online && !u.is_suspended).length,
            printer_owners: uList.filter((u: any) => u.role === 'printer_owner').length,
            online_owners: uList.filter((u: any) => u.role === 'printer_owner' && u.is_online && !u.is_suspended).length,
            suspended_accounts: uList.filter((u: any) => u.is_suspended).length,
          },
          orders: {
            total_orders: oList.length,
            sent_orders: oList.filter((o: any) => o.status === 'SENT').length,
            on_process_orders: oList.filter((o: any) => o.status === 'ON_PROCESS').length,
            ready_orders: oList.filter((o: any) => o.status === 'READY').length,
            completed_orders: oList.filter((o: any) => o.status === 'PICKED_UP').length,
            total_pages_printed: paid.reduce((s: number, o: any) => s + (o.total_pages || 0), 0),
            gross_revenue_paise: paid.reduce((s: number, o: any) => s + (o.total_amount_paise || 0), 0),
            total_commission_paise: paid.reduce((s: number, o: any) => s + (o.commission_paise || 0), 0),
            net_provider_liability_paise: paid.reduce((s: number, o: any) => s + (o.provider_payout_paise || 0), 0),
          },
          payments: {
            captured_count: (pays || []).filter((p: any) => p.status === 'captured').length,
            failed_count: (pays || []).filter((p: any) => p.status === 'failed').length,
            refunded_count: (pays || []).filter((p: any) => p.status === 'refunded').length,
            refunded_paise: (pays || []).filter((p: any) => p.status === 'refunded').reduce((s: number, p: any) => s + (p.amount_paise || 0), 0),
          },
          pending_custom_services: pendingCs || 0,
          active_banners: activeBanners || 0,
          commission_per_page_paise: await getCommissionPaise(),
          revenue_by_day: Object.values(byDay).sort((a: any, b: any) => a.day.localeCompare(b.day)),
          top_providers: topProviders,
          system: {
            gateway: await getGatewayInfo(),
            sockets: { total: 1, customer: 0, print_shop: 0, printer_owner: 0, admin: 1, guest: 0 },
            db_size_bytes: 0,
            mode: 'Supabase Cloud (ap-south-1)',
          },
        });
      }

      if (method === 'GET' && path === '/admin/price-limits') {
        const { rows } = await getLimitMap();
        return json({ limits: rows, commission_per_page_paise: await getCommissionPaise() });
      }

      const plMatch = path.match(/^\/admin\/price-limits\/([^/]+)$/);
      if (method === 'PUT' && plMatch) {
        const b = await req.json();
        if (Number(b.min_price_paise) > Number(b.max_price_paise)) return json({ error: 'Min cannot exceed max' }, 400);
        const { data: limit } = await supabase.from('price_limits').update({ min_price_paise: Number(b.min_price_paise), max_price_paise: Number(b.max_price_paise), updated_at: new Date().toISOString() }).eq('key', plMatch[1]).select('*').single();
        await broadcastEvent('pricing:updated', { key: plMatch[1] });
        return json({ limit });
      }

      if (method === 'PUT' && path === '/admin/commission') {
        const b = await req.json();
        const val = Number(b.commission_per_page_paise);
        if (!Number.isInteger(val) || val < 0 || val > 500) return json({ error: 'Invalid commission' }, 400);
        await setSetting('commission_per_page_paise', String(val));
        await broadcastEvent('pricing:updated', { commission_per_page_paise: val });
        return json({ commission_per_page_paise: val });
      }

      if (method === 'GET' && path === '/admin/custom-services') {
        const { data: rows } = await supabase.from('custom_services').select('*, users(name, phone, role)').order('id', { ascending: false });
        return json({
          services: (rows || []).map((r: any) => ({
            ...r, provider_name: r.users?.name || '', provider_phone: r.users?.phone || '', provider_role: r.users?.role || '',
          })),
        });
      }

      const csAdmin = path.match(/^\/admin\/custom-services\/(\d+)$/);
      if (method === 'PATCH' && csAdmin) {
        const b = await req.json();
        const { data: svc } = await supabase.from('custom_services').update({ status: b.status, admin_note: b.admin_note || '', updated_at: new Date().toISOString() }).eq('id', Number(csAdmin[1])).select('*').single();
        if (svc) await broadcastEvent('service:updated', { service: svc });
        return json({ service: svc });
      }

      if (method === 'GET' && path === '/admin/payments') {
        const { data: rows } = await supabase.from('payments').select('*, orders(order_code, total_pages, pdf_name, status)').order('id', { ascending: false }).limit(200);
        const { data: users } = await supabase.from('users').select('id, name, phone, role');
        const uMap = Object.fromEntries((users || []).map((u: any) => [u.id, u]));
        return json({
          payments: (rows || []).map((p: any) => ({
            ...p,
            order_code: p.orders?.order_code || '',
            customer_name: uMap[p.customer_id]?.name || '',
            provider_name: uMap[p.provider_id]?.name || '',
          })),
          gateway: await getGatewayInfo(),
        });
      }

      const refundMatch = path.match(/^\/admin\/payments\/(\d+)\/refund$/);
      if (method === 'POST' && refundMatch) {
        const b = await req.json().catch(() => ({}));
        const { data: payment } = await supabase.from('payments').select('*').eq('id', Number(refundMatch[1])).maybeSingle();
        if (!payment || payment.status !== 'captured') return json({ error: 'Only captured payments can be refunded.' }, 400);
        const refundId = `rfnd_${randomHex(7)}`;
        await supabase.from('payments').update({ status: 'refunded', refund_id: refundId, failure_reason: b.reason || 'Admin refund', refunded_at: new Date().toISOString() }).eq('id', payment.id);
        await supabase.from('orders').update({ payment_status: 'refunded', status: 'CANCELLED' }).eq('id', payment.order_id);
        await broadcastEvent('payment:updated', { paymentId: payment.id, status: 'refunded' });
        return json({ ok: true, refund_id: refundId });
      }

      if (method === 'GET' && path === '/admin/payouts') {
        const [{ data: payouts }, { data: users }, { data: orders }] = await Promise.all([
          supabase.from('payouts').select('*, users(name, role, upi_id)').order('id', { ascending: false }).limit(100),
          supabase.from('users').select('id, name, role, upi_id').in('role', ['print_shop', 'printer_owner']),
          supabase.from('orders').select('*').eq('payment_status', 'paid'),
        ]);
        const summary = (users || []).map((u: any) => {
          const po = (orders || []).filter((o: any) => o.provider_id === u.id);
          const settled = (payouts || []).filter((py: any) => py.provider_id === u.id && py.status === 'settled').reduce((s: number, py: any) => s + (py.net_payout_paise || 0), 0);
          return {
            provider_id: u.id, provider_name: u.name, provider_role: u.role, upi_id: u.upi_id,
            paid_orders: po.length,
            total_pages: po.reduce((s: number, o: any) => s + (o.total_pages || 0), 0),
            gross_amount_paise: po.reduce((s: number, o: any) => s + (o.total_amount_paise || 0), 0),
            commission_deducted_paise: po.reduce((s: number, o: any) => s + (o.commission_paise || 0), 0),
            net_earned_paise: po.reduce((s: number, o: any) => s + (o.provider_payout_paise || 0), 0),
            already_settled_paise: settled,
          };
        });
        return json({ payouts: (payouts || []).map((p: any) => ({ ...p, provider_name: p.users?.name || '', provider_role: p.users?.role || '' })), summary });
      }

      if (method === 'POST' && path === '/admin/payouts/settle') {
        const b = await req.json();
        const providerId = Number(b.provider_id);
        const [{ data: po }, { data: py }] = await Promise.all([
          supabase.from('orders').select('*').eq('provider_id', providerId).eq('payment_status', 'paid'),
          supabase.from('payouts').select('net_payout_paise').eq('provider_id', providerId).eq('status', 'settled'),
        ]);
        const earned = (po || []).reduce((s: number, o: any) => s + (o.provider_payout_paise || 0), 0);
        const settled = (py || []).reduce((s: number, x: any) => s + (x.net_payout_paise || 0), 0);
        const due = earned - settled;
        if (due <= 0) return json({ error: 'No pending balance due.' }, 400);
        const utr = `UTR${Date.now().toString().slice(-8)}${randomOtp4().slice(0, 3)}`;
        await supabase.from('payouts').insert({
          provider_id: providerId,
          period_label: new Date().toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) + ' Settlement',
          orders_count: (po || []).length,
          total_pages: (po || []).reduce((s: number, o: any) => s + (o.total_pages || 0), 0),
          gross_amount_paise: (po || []).reduce((s: number, o: any) => s + (o.total_amount_paise || 0), 0),
          commission_deducted_paise: (po || []).reduce((s: number, o: any) => s + (o.commission_paise || 0), 0),
          net_payout_paise: due,
          status: 'settled',
          utr_reference: utr,
          settled_at: new Date().toISOString(),
        });
        await broadcastEvent('payout:settled', { amountPaise: due, utr }, { userId: providerId });
        return json({ ok: true, utr, net_payout_paise: due }, 201);
      }

      if (method === 'GET' && path === '/admin/banners') {
        const { data } = await supabase.from('ad_banners').select('*').order('sort_order').order('id', { ascending: false });
        return json({ banners: data || [] });
      }
      if (method === 'POST' && path === '/admin/banners') {
        const b = await req.json();
        const { data: banner } = await supabase.from('ad_banners').insert({
          title: b.title, subtitle: b.subtitle, cta_label: b.cta_label || 'Explore',
          badge_text: b.badge_text || '', theme: b.theme || 'indigo', is_active: true,
        }).select('*').single();
        await broadcastEvent('banner:updated', { action: 'created' });
        return json({ banner }, 201);
      }
      const bnPatch = path.match(/^\/admin\/banners\/(\d+)$/);
      if (method === 'PATCH' && bnPatch) {
        const b = await req.json();
        const { data: banner } = await supabase.from('ad_banners').update({ ...b, updated_at: new Date().toISOString() }).eq('id', Number(bnPatch[1])).select('*').single();
        await broadcastEvent('banner:updated', { action: 'updated' });
        return json({ banner });
      }
      if (method === 'DELETE' && bnPatch) {
        await supabase.from('ad_banners').delete().eq('id', Number(bnPatch[1]));
        await broadcastEvent('banner:updated', { action: 'deleted' });
        return json({ ok: true });
      }

      if (method === 'GET' && path === '/admin/users') {
        const { data } = await supabase.from('users').select('*').order('id', { ascending: false });
        return json({ users: (data || []).map(sanitizeUser) });
      }
      const suspMatch = path.match(/^\/admin\/users\/(\d+)\/suspend$/);
      if (method === 'PATCH' && suspMatch) {
        const id = Number(suspMatch[1]);
        if (id === user.id) return json({ error: 'Cannot suspend yourself.' }, 400);
        const b = await req.json();
        const isSuspended = Boolean(b.is_suspended);
        const { data: updated } = await supabase.from('users').update({
          is_suspended: isSuspended, suspension_reason: isSuspended ? (b.reason || '') : '', is_online: isSuspended ? false : undefined,
        }).eq('id', id).select('*').single();
        await broadcastEvent('account:suspended', { suspended: isSuspended, reason: b.reason || '' }, { userId: id });
        return json({ user: sanitizeUser(updated) });
      }

      if (method === 'GET' && path === '/admin/orders') {
        const { data: rows } = await supabase.from('orders').select('*').order('id', { ascending: false }).limit(200);
        const { data: users } = await supabase.from('users').select('id, name, phone, role');
        const uMap = Object.fromEntries((users || []).map((u: any) => [u.id, u]));
        return json({
          orders: (rows || []).map((r: any) => ({
            ...r,
            customer_name: uMap[r.customer_id]?.name || '',
            provider_name: uMap[r.provider_id]?.name || '',
            custom_services: Array.isArray(r.custom_services_snapshot_json) ? r.custom_services_snapshot_json : [],
          })),
        });
      }

      const resetOtp = path.match(/^\/admin\/orders\/(\d+)\/reset-otp$/);
      if (method === 'POST' && resetOtp) {
        const id = Number(resetOtp[1]);
        const newOtp = randomOtp4();
        const { data: order } = await supabase.from('orders').update({ pickup_otp: newOtp, otp_generated_at: new Date().toISOString(), otp_failed_attempts: 0 }).eq('id', id).select('*').single();
        if (order) {
          await supabase.from('otp_logs').insert({ order_id: id, order_code: order.order_code, event_type: 'GENERATED', actor_id: user.id, actor_role: 'admin', actor_name: user.name, otp_masked: `••${newOtp.slice(-2)}`, note: 'Admin regenerated Pickup OTP' });
          await broadcastEvent('otp:generated', { orderId: id, orderCode: order.order_code, status: 'READY' }, { userId: order.customer_id });
        }
        return json({ ok: true, otp_masked: `••${newOtp.slice(-2)}` });
      }

      if (method === 'GET' && path === '/admin/otp-logs') {
        const { data } = await supabase.from('otp_logs').select('*').order('id', { ascending: false }).limit(200);
        return json({ logs: data || [] });
      }

      if (method === 'GET' && path === '/admin/activity') {
        const { data } = await supabase.from('activity_logs').select('*').order('id', { ascending: false }).limit(60);
        return json({ logs: data || [] });
      }

      if (method === 'GET' && path === '/admin/gateway') {
        return json({ gateway: await getGatewayInfo() });
      }

      if (method === 'PUT' && path === '/admin/gateway') {
        const b = await req.json();
        await setSetting('razorpay_key_id', String(b.keyId || '').trim());
        if (b.keySecret && b.keySecret !== '__UNCHANGED__') await setSetting('razorpay_key_secret', String(b.keySecret).trim());
        if (b.webhookSecret && b.webhookSecret !== '__UNCHANGED__') await setSetting('razorpay_webhook_secret', String(b.webhookSecret).trim());
        return json({ gateway: await getGatewayInfo() });
      }

      const expMatch = path.match(/^\/admin\/export\/([^/]+)$/);
      if (method === 'GET' && expMatch) {
        const t = expMatch[1];
        const table = t === 'orders' ? 'orders' : t === 'payments' ? 'payments' : t === 'payouts' ? 'payouts' : null;
        if (!table) return json({ error: 'Invalid export type' }, 400);
        const { data } = await supabase.from(table).select('*').order('id', { ascending: false });
        return new Response(toCsv(data || []), {
          headers: { ...CORS_HEADERS, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="printpulse-${t}.csv"` },
        });
      }
    }

    return json({ error: `Route not found: ${method} ${path}` }, 404);
  } catch (err: any) {
    return json({ error: err?.message || 'Internal server error' }, 500);
  }
});

import { createClient } from '@supabase/supabase-js';

export const TOKEN_KEY = 'pp_customer_token';
const SUPABASE_URL = 'https://saaanevwourqifpzkppq.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_4hGEMoxoRtcg4pVPde_69g_wksVuFiV';
export const API_BASE = ((import.meta as any).env?.VITE_API_URL || `${SUPABASE_URL}/functions/v1/api`).replace(/\/+$/, '');

const rtClient = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function parseTokenMeta(token: string | null): { userId?: number; role?: string } {
  if (!token) return {};
  try {
    const part = token.split('.')[1];
    if (!part) return {};
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
    return { userId: Number(json.sub), role: json.role };
  } catch {
    return {};
  }
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

function normalizePath(path: string): string {
  // Edge function accepts paths with or without leading /api
  return path.startsWith('/api/') ? path.slice(4) : path;
}

export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (!(options.body instanceof FormData) && options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${API_BASE}${normalizePath(path)}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export function fileUrl(fileId: string): string {
  const t = getToken() || '';
  return `${API_BASE}/files/${fileId}?token=${encodeURIComponent(t)}`;
}

export function fmtMoney(paise: number | null | undefined): string {
  const val = (Number(paise || 0) / 100).toFixed(2);
  return `₹${val.endsWith('.00') ? val.slice(0, -3) : val}`;
}

export function fmtDist(km: number | null | undefined): string {
  if (km == null) return '—';
  if (km < 1) return `${Math.max(20, Math.round(km * 1000))} m`;
  return `${km.toFixed(1)} km`;
}

export function fmtTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z');
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function connectWs(token: string | null, onEvent: (ev: any) => void, onStatus: (ok: boolean) => void) {
  const meta = parseTokenMeta(token);
  const liveChannel = rtClient
    .channel('printpulse-live')
    .on('broadcast', { event: 'pp_event' }, ({ payload }) => {
      if (!payload) return;
      const t = payload.target;
      if (t?.userId && Number(t.userId) !== meta.userId) return;
      if (t?.roles && Array.isArray(t.roles) && !t.roles.includes(meta.role)) return;
      onEvent(payload);
    })
    .subscribe((status) => {
      onStatus(status === 'SUBSCRIBED');
    });

  return () => {
    rtClient.removeChannel(liveChannel);
  };
}

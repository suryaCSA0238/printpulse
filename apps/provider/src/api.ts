export const TOKEN_KEY = 'pp_provider_token';
const API_BASE = ((import.meta as any).env?.VITE_API_URL || '').replace(/\/+$/, '');

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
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
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export function fileUrl(fileId: string): string {
  return `${API_BASE}/api/files/${fileId}?token=${encodeURIComponent(getToken() || '')}`;
}

export function fmtMoney(paise: number | null | undefined): string {
  const val = (Number(paise || 0) / 100).toFixed(2);
  return `₹${val.endsWith('.00') ? val.slice(0, -3) : val}`;
}

export function fmtTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z');
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function connectWs(token: string | null, onEvent: (ev: any) => void, onStatus: (ok: boolean) => void) {
  const baseUrl = API_BASE || window.location.origin;
  const wsBase = baseUrl.replace(/^http/i, 'ws');
  const url = `${wsBase}/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`;
  let ws: WebSocket | null = null;
  let closed = false;
  let timer: any = null;

  const open = () => {
    if (closed) return;
    ws = new WebSocket(url);
    ws.onopen = () => onStatus(true);
    ws.onmessage = (e) => {
      try { onEvent(JSON.parse(e.data)); } catch {}
    };
    ws.onclose = () => {
      onStatus(false);
      if (!closed) timer = setTimeout(open, 2500);
    };
    ws.onerror = () => ws?.close();
  };
  open();
  return () => {
    closed = true;
    clearTimeout(timer);
    ws?.close();
  };
}

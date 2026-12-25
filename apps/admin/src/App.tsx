import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard, Sliders, ClipboardCheck, CreditCard, Wallet, Megaphone,
  Users, Package, ShieldAlert, Printer, LogOut, RefreshCw, CheckCircle2,
  XCircle, AlertCircle, ExternalLink, Volume2, Plus, Trash2, KeyRound,
  Store, Laptop, Server, RotateCcw, Ban, ShieldCheck, Radio, Download,
  Smartphone, Settings, Copy,
} from 'lucide-react';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid,
  BarChart, Bar,
} from 'recharts';
import { api, API_BASE, getToken, setToken, fmtMoney, fmtTime, fileUrl, connectWs } from './api';

type Section = 'overview' | 'pricing' | 'services' | 'payments' | 'payouts' | 'banners' | 'users' | 'orders' | 'otp' | 'live';

const NAV_ITEMS: { id: Section; label: string; icon: any }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'pricing', label: 'Price Limits', icon: Sliders },
  { id: 'services', label: 'Custom Services', icon: ClipboardCheck },
  { id: 'payments', label: 'Razorpay & UPI', icon: CreditCard },
  { id: 'payouts', label: 'Provider Payouts', icon: Wallet },
  { id: 'banners', label: 'Ad Banners', icon: Megaphone },
  { id: 'users', label: 'Accounts', icon: Users },
  { id: 'orders', label: 'Orders', icon: Package },
  { id: 'otp', label: 'OTP Audit Logs', icon: ShieldAlert },
  { id: 'live', label: 'Live & Settings', icon: Settings },
];

export default function App() {
  const [user, setUser] = useState<any>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);

  // Login & First-Run Setup state
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [setupName, setSetupName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [authErr, setAuthErr] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const [section, setSection] = useState<Section>('overview');
  const [toast, setToast] = useState<{ msg: string; type?: 'ok' | 'err' } | null>(null);

  // Data slices
  const [overview, setOverview] = useState<any>(null);
  const [limits, setLimits] = useState<any[]>([]);
  const [limitDrafts, setLimitDrafts] = useState<Record<string, { min: string; max: string }>>({});
  const [commissionRupees, setCommissionRupees] = useState('0.25');
  const [customServices, setCustomServices] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [paymentFilter, setPaymentFilter] = useState<'all' | 'captured' | 'failed' | 'refunded'>('all');
  const [payoutsData, setPayoutsData] = useState<{ payouts: any[]; summary: any[] }>({ payouts: [], summary: [] });
  const [banners, setBanners] = useState<any[]>([]);
  const [usersList, setUsersList] = useState<any[]>([]);
  const [userRoleFilter, setUserRoleFilter] = useState<'all' | 'customer' | 'print_shop' | 'printer_owner'>('all');
  const [orders, setOrders] = useState<any[]>([]);
  const [otpLogs, setOtpLogs] = useState<any[]>([]);
  const [activityLogs, setActivityLogs] = useState<any[]>([]);
  const [liveSockets, setLiveSockets] = useState<any>({ total: 0, customer: 0, print_shop: 0, printer_owner: 0, admin: 0, guest: 0 });
  const [networkInfo, setNetworkInfo] = useState<any>(null);
  const [gwForm, setGwForm] = useState({ keyId: '', keySecret: '', webhookSecret: '' });
  const [gwSaving, setGwSaving] = useState(false);

  // New Banner form
  const [newBanner, setNewBanner] = useState({ title: '', subtitle: '', cta_label: 'Print Now', badge_text: 'NEW', theme: 'indigo' });

  const showToast = useCallback((msg: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  }, []);

  const fetchAll = useCallback(async () => {
    try {
      const [ov, pl, cs, pay, py, bn, us, ord, otp, act, net] = await Promise.all([
        api('/api/admin/overview'),
        api('/api/admin/price-limits'),
        api('/api/admin/custom-services'),
        api('/api/admin/payments'),
        api('/api/admin/payouts'),
        api('/api/admin/banners'),
        api('/api/admin/users'),
        api('/api/admin/orders'),
        api('/api/admin/otp-logs'),
        api('/api/admin/activity'),
        api('/api/network-info'),
      ]);
      setOverview(ov);
      if (ov.system?.sockets) setLiveSockets(ov.system.sockets);
      setLimits(pl.limits || []);
      setCommissionRupees((pl.commission_per_page_paise / 100).toFixed(2));
      const drafts: Record<string, { min: string; max: string }> = {};
      for (const l of pl.limits || []) {
        drafts[l.key] = { min: (l.min_price_paise / 100).toFixed(2), max: (l.max_price_paise / 100).toFixed(2) };
      }
      setLimitDrafts(drafts);
      setCustomServices(cs.services || []);
      setPayments(pay.payments || []);
      setPayoutsData({ payouts: py.payouts || [], summary: py.summary || [] });
      setBanners(bn.banners || []);
      setUsersList(us.users || []);
      setOrders(ord.orders || []);
      setOtpLogs(otp.logs || []);
      setActivityLogs(act.logs || []);
      setNetworkInfo(net);
      setGwForm((prev) => ({
        ...prev,
        keyId: net?.gateway?.isLiveConfigured ? net.gateway.keyId : prev.keyId,
      }));
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  }, [showToast]);

  useEffect(() => {
    api('/api/auth/setup-status')
      .then((res) => setNeedsAdminSetup(Boolean(res.needsAdminSetup)))
      .catch(() => {});
    const token = getToken();
    if (!token) { setAuthLoading(false); return; }
    api('/api/auth/me')
      .then((res) => {
        if (res.user.role !== 'admin') { setToken(null); return; }
        setUser(res.user);
      })
      .catch(() => setToken(null))
      .finally(() => setAuthLoading(false));
  }, []);

  useEffect(() => {
    if (user) fetchAll();
  }, [user, fetchAll]);

  useEffect(() => {
    if (!user) return;
    return connectWs(
      getToken(),
      (ev) => {
        if (ev.type === 'connected' && ev.sockets) {
          setLiveSockets(ev.sockets);
        } else if (ev.type === 'presence:updated' && ev.payload) {
          setLiveSockets(ev.payload);
        } else if (ev.type === 'activity:logged' && ev.payload) {
          setActivityLogs((prev) => [ev.payload, ...prev].slice(0, 60));
        } else if (['order:created', 'order:updated', 'provider:status_changed', 'payment:updated', 'service:updated', 'otp:logged', 'account:updated', 'banner:updated', 'gateway:updated'].includes(ev.type)) {
          fetchAll();
        }
      },
      setWsConnected
    );
  }, [user, fetchAll]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthErr('');
    setAuthBusy(true);
    try {
      const endpoint = needsAdminSetup ? '/api/auth/setup-admin' : '/api/auth/login';
      const body = needsAdminSetup
        ? { name: setupName, phone, password }
        : { phone, password, expectedRole: 'admin' };
      const res = await api(endpoint, { method: 'POST', body: JSON.stringify(body) });
      setToken(res.token);
      setNeedsAdminSetup(false);
      setUser(res.user);
    } catch (err: any) {
      setAuthErr(err.message);
    } finally {
      setAuthBusy(false);
    }
  };

  const savePriceLimit = async (key: string) => {
    const d = limitDrafts[key];
    if (!d) return;
    try {
      await api(`/api/admin/price-limits/${key}`, {
        method: 'PUT',
        body: JSON.stringify({
          min_price_paise: Math.round(Number(d.min) * 100),
          max_price_paise: Math.round(Number(d.max) * 100),
        }),
      });
      showToast(`Updated price cap for ${key}. Synced live to providers!`);
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const saveCommission = async () => {
    try {
      const paise = Math.round(Number(commissionRupees) * 100);
      await api('/api/admin/commission', {
        method: 'PUT',
        body: JSON.stringify({ commission_per_page_paise: paise }),
      });
      showToast(`Platform commission updated to ₹${(paise / 100).toFixed(2)}/page.`);
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const reviewCustomService = async (id: number, status: 'approved' | 'rejected') => {
    const note = window.prompt(`Optional admin note for ${status}:`, status === 'approved' ? 'Approved — matches local rates' : 'Pricing or category needs revision') || '';
    try {
      await api(`/api/admin/custom-services/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, admin_note: note }),
      });
      showToast(`Custom service ${status}.`);
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const refundPayment = async (id: number) => {
    const reason = window.prompt('Reason for refund:', 'Order cancelled upon customer request');
    if (reason === null) return;
    try {
      const res = await api(`/api/admin/payments/${id}/refund`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      showToast(`Refund issued! Ref: ${res.refund_id}`);
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const settlePayout = async (providerId: number, providerName: string) => {
    if (!window.confirm(`Settle all due net payout balance for ${providerName}?`)) return;
    try {
      const res = await api('/api/admin/payouts/settle', {
        method: 'POST',
        body: JSON.stringify({ provider_id: providerId }),
      });
      showToast(`Settled ${fmtMoney(res.net_payout_paise)}! UTR: ${res.utr}`);
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const createBanner = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api('/api/admin/banners', { method: 'POST', body: JSON.stringify(newBanner) });
      setNewBanner({ title: '', subtitle: '', cta_label: 'Print Now', badge_text: 'NEW', theme: 'indigo' });
      showToast('Ad banner published live to Customer App!');
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const toggleBanner = async (id: number, active: boolean) => {
    try {
      await api(`/api/admin/banners/${id}`, { method: 'PATCH', body: JSON.stringify({ is_active: active }) });
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const deleteBanner = async (id: number) => {
    try {
      await api(`/api/admin/banners/${id}`, { method: 'DELETE' });
      showToast('Banner deleted.');
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const toggleSuspend = async (u: any) => {
    const next = !u.is_suspended;
    const reason = next ? (window.prompt(`Reason for suspending ${u.name}:`, 'Policy or pricing violation') || 'Suspended by admin') : '';
    if (next && reason === null) return;
    try {
      await api(`/api/admin/users/${u.id}/suspend`, {
        method: 'PATCH',
        body: JSON.stringify({ is_suspended: next, reason }),
      });
      showToast(`${u.name} ${next ? 'suspended' : 'reinstated'}.`);
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const resetOtp = async (orderId: number) => {
    try {
      const res = await api(`/api/admin/orders/${orderId}/reset-otp`, { method: 'POST' });
      showToast(`New Pickup OTP generated (${res.otp_masked}). Sent to customer live.`);
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const saveGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    setGwSaving(true);
    try {
      await api('/api/admin/gateway', {
        method: 'PUT',
        body: JSON.stringify({
          keyId: gwForm.keyId,
          keySecret: gwForm.keySecret || '__UNCHANGED__',
          webhookSecret: gwForm.webhookSecret || '__UNCHANGED__',
        }),
      });
      setGwForm((prev) => ({ ...prev, keySecret: '', webhookSecret: '' }));
      showToast('Razorpay gateway settings hot-reloaded live!');
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    } finally {
      setGwSaving(false);
    }
  };

  const downloadCsv = async (type: 'orders' | 'payments' | 'payouts') => {
    try {
      const res = await fetch(`${API_BASE}/api/admin/export/${type}`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `printpulse-${type}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported printpulse-${type}.csv`);
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const copyText = (txt: string) => {
    navigator.clipboard?.writeText(txt).catch(() => {});
    showToast('Copied to clipboard!');
  };

  if (authLoading) {
    return <div className="min-h-screen grid place-items-center bg-[#F4F6FA] text-sm font-semibold text-slate-500">Loading PrintPulse Admin Console...</div>;
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#0B1120] flex items-center justify-center p-6">
        <div className="w-full max-w-[420px] bg-white rounded-3xl p-8 shadow-2xl space-y-6">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-slate-950 text-white grid place-items-center">
              <Printer className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-extrabold text-xl tracking-tight text-slate-900">PrintPulse Admin</h1>
              <p className="text-xs text-slate-500 font-medium">Enterprise Monitoring &amp; Control Console</p>
            </div>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            {needsAdminSetup && (
              <>
                <div className="rounded-xl bg-blue-50 border border-blue-200 text-blue-900 text-xs p-3 leading-relaxed">
                  <strong>First-Time Setup:</strong> Create your administrator account to secure PrintPulse.
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Admin Full Name</label>
                  <input required value={setupName} onChange={(e) => setSetupName(e.target.value)} placeholder="Your name" className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none" />
                </div>
              </>
            )}
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Admin Phone</label>
              <input required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="10-digit phone number" className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none" />
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Password</label>
              <input required type="password" minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={needsAdminSetup ? 'Create a strong password (min 6 chars)' : 'Enter admin password'} className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none" />
            </div>
            {authErr && <div className="rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs p-3 font-medium">{authErr}</div>}
            <button disabled={authBusy} className="w-full py-3 rounded-xl bg-slate-950 hover:bg-slate-800 text-white text-sm font-bold transition">
              {authBusy ? 'Authenticating...' : needsAdminSetup ? 'Create Admin Account' : 'Sign In to Admin Console'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const pendingServicesCount = customServices.filter((c) => c.status === 'pending').length;
  const chartData = (overview?.revenue_by_day || []).map((d: any) => ({
    day: d.day.slice(5),
    revenue: Math.round(d.revenue_paise / 100),
    commission: Number((d.commission_paise / 100).toFixed(2)),
    pages: d.pages,
  }));

  const shopVsOwnerData = [
    { name: 'Print Shops', total: overview?.users?.print_shops || 0, online: overview?.users?.online_shops || 0 },
    { name: 'Printer Owners', total: overview?.users?.printer_owners || 0, online: overview?.users?.online_owners || 0 },
  ];

  const filteredPayments = paymentFilter === 'all' ? payments : payments.filter((p) => p.status === paymentFilter);
  const filteredUsers = userRoleFilter === 'all' ? usersList : usersList.filter((u) => u.role === userRoleFilter);

  return (
    <div className="min-h-screen flex bg-[#F4F6FA] text-slate-900">
      {/* Sidebar */}
      <aside className="w-64 bg-slate-950 text-slate-300 flex flex-col shrink-0 sticky top-0 h-screen">
        <div className="px-5 py-5 border-b border-white/10 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-blue-600 text-white grid place-items-center shrink-0">
            <Printer className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0">
            <p className="font-extrabold text-sm text-white tracking-tight">PrintPulse</p>
            <p className="text-[10px] text-blue-400 font-bold uppercase tracking-wider">Admin Console</p>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            const badge = item.id === 'services' && pendingServicesCount > 0 ? pendingServicesCount : null;
            return (
              <button
                key={item.id}
                onClick={() => setSection(item.id)}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-semibold transition ${
                  active ? 'bg-blue-600 text-white shadow' : 'text-slate-400 hover:text-white hover:bg-white/5'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4" />
                  {item.label}
                </span>
                {badge && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-black">{badge}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/10 space-y-2.5">
          <div className="flex items-center gap-2 text-[11px] font-semibold">
            <span className={`w-2 h-2 rounded-full ${wsConnected ? 'bg-emerald-400' : 'bg-amber-400'}`} />
            <span className="text-slate-300">{wsConnected ? 'Live WebSocket Sync' : 'Reconnecting...'}</span>
          </div>
          <div className="text-[11px] text-slate-400 truncate">{user.name}</div>
          <button
            onClick={() => { setToken(null); setUser(null); }}
            className="w-full py-2 rounded-lg bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-200 flex items-center justify-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" /> Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 bg-white/95 backdrop-blur-md border-b border-slate-200 px-8 py-4 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-extrabold tracking-tight text-slate-900">
              {NAV_ITEMS.find((n) => n.id === section)?.label}
            </h2>
            <p className="text-xs text-slate-500">
              Real-time monitoring across Customer App, Provider App &amp; SQLite Database Server
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <a href="/customer/" target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700">Customer App ↗</a>
            <a href="/provider/" target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700">Provider App ↗</a>
            <button onClick={fetchAll} className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600" title="Refresh all">
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Toast */}
        {toast && (
          <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-2xl text-xs font-bold shadow-2xl border flex items-center gap-2 ${
            toast.type === 'err' ? 'bg-red-600 text-white border-red-500' : 'bg-slate-900 text-white border-slate-800'
          }`}>
            {toast.type === 'err' ? <AlertCircle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
            <span>{toast.msg}</span>
          </div>
        )}

        <main className="p-8 space-y-6 flex-1">
          {/* OVERVIEW */}
          {section === 'overview' && overview && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <KpiCard title="Gross Revenue" value={fmtMoney(overview.orders.gross_revenue_paise)} sub={`${overview.orders.total_pages_printed} total pages printed`} accent="blue" />
                <KpiCard title="Platform Commission" value={fmtMoney(overview.orders.total_commission_paise)} sub={`₹${(overview.commission_per_page_paise / 100).toFixed(2)}/page server-enforced`} accent="emerald" />
                <KpiCard title="Active Providers" value={`${overview.users.online_shops} ${overview.users.online_shops === 1 ? 'Shop' : 'Shops'} · ${overview.users.online_owners} ${overview.users.online_owners === 1 ? 'Owner' : 'Owners'}`} sub={`of ${overview.users.print_shops} shops / ${overview.users.printer_owners} owners`} accent="indigo" />
                <KpiCard title="Customers & Orders" value={`${overview.orders.total_orders} Orders`} sub={`${overview.users.customers} customers • ${overview.pending_custom_services} pending services`} accent="slate" />
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-900">Revenue &amp; Commission Trend</h3>
                      <p className="text-xs text-slate-500">Captured Razorpay UPI orders by day</p>
                    </div>
                  </div>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={chartData}>
                        <defs>
                          <linearGradient id="revGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#1D4ED8" stopOpacity={0.22} />
                            <stop offset="95%" stopColor="#1D4ED8" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                        <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#64748B' }} />
                        <YAxis tick={{ fontSize: 11, fill: '#64748B' }} />
                        <Tooltip formatter={(v: any) => `₹${v}`} />
                        <Area type="monotone" dataKey="revenue" stroke="#1D4ED8" strokeWidth={2.5} fill="url(#revGrad)" name="Revenue" />
                        <Area type="monotone" dataKey="commission" stroke="#059669" strokeWidth={2} fill="transparent" name="Commission" />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex flex-col">
                  <h3 className="text-sm font-extrabold text-slate-900 mb-1">Print Shops vs Printer Owners</h3>
                  <p className="text-xs text-slate-500 mb-4">Total registered vs currently online</p>
                  <div className="h-52">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={shopVsOwnerData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                        <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Bar dataKey="total" fill="#CBD5E1" radius={[6, 6, 0, 0]} name="Total" />
                        <Bar dataKey="online" fill="#059669" radius={[6, 6, 0, 0]} name="Online" />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="mt-auto pt-3 border-t border-slate-100 text-[11px] text-slate-500 flex items-center justify-between">
                    <span className="flex items-center gap-1"><Server className="w-3.5 h-3.5" /> SQLite DB {(overview.system.db_size_bytes / 1024).toFixed(0)} KB</span>
                    <span className="flex items-center gap-1.5 font-semibold text-emerald-700">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                      {liveSockets.total} live socket{liveSockets.total === 1 ? '' : 's'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Real-Time Live Activity Stream */}
              <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Radio className="w-4 h-4 text-emerald-600 animate-pulse" />
                    <h3 className="text-sm font-extrabold text-slate-900">Real-Time Live Activity Feed</h3>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] font-semibold text-slate-500">
                    <span>Customers: <strong className="text-slate-900">{liveSockets.customer}</strong></span>
                    <span>Shops: <strong className="text-slate-900">{liveSockets.print_shop}</strong></span>
                    <span>Owners: <strong className="text-slate-900">{liveSockets.printer_owner}</strong></span>
                    <span>Admin: <strong className="text-slate-900">{liveSockets.admin}</strong></span>
                  </div>
                </div>
                <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto">
                  {activityLogs.length === 0 ? (
                    <p className="text-xs text-slate-400 text-center py-6">Waiting for live events...</p>
                  ) : (
                    activityLogs.slice(0, 12).map((act) => (
                      <div key={act.id} className="px-5 py-2.5 flex items-center justify-between gap-3 text-xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${
                            act.severity === 'success' ? 'bg-emerald-500'
                            : act.severity === 'warn' ? 'bg-amber-500'
                            : act.severity === 'error' ? 'bg-red-500'
                            : 'bg-blue-500'
                          }`} />
                          <span className="font-bold text-slate-800 truncate">{act.title}</span>
                          {act.detail && <span className="text-slate-400 truncate hidden sm:inline">• {act.detail}</span>}
                        </div>
                        <span className="text-[10px] text-slate-400 shrink-0 tabular-nums">{fmtTime(act.created_at)}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Top Providers Table */}
              <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                  <h3 className="text-sm font-extrabold text-slate-900">Provider Performance &amp; Commission Ledger</h3>
                  <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full">
                    Gateway: {overview.system.gateway.mode === 'razorpay_configured' ? 'Razorpay Live/Test' : 'Razorpay UPI Sandbox'}
                  </span>
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider text-[10px]">
                    <tr>
                      <th className="px-5 py-3">Provider</th>
                      <th className="px-5 py-3">Type</th>
                      <th className="px-5 py-3">Status</th>
                      <th className="px-5 py-3 text-right">Orders</th>
                      <th className="px-5 py-3 text-right">Pages</th>
                      <th className="px-5 py-3 text-right">Gross</th>
                      <th className="px-5 py-3 text-right">Commission</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(overview.top_providers || []).map((p: any) => (
                      <tr key={p.id} className="hover:bg-slate-50">
                        <td className="px-5 py-3 font-bold text-slate-900">{p.name}</td>
                        <td className="px-5 py-3">
                          <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${p.role === 'print_shop' ? 'bg-blue-50 text-blue-700' : 'bg-emerald-50 text-emerald-700'}`}>
                            {p.role === 'print_shop' ? 'Print Shop' : 'Printer Owner'}
                          </span>
                        </td>
                        <td className="px-5 py-3">{p.is_online ? <span className="text-emerald-600 font-bold">● Online</span> : <span className="text-slate-400 font-semibold">○ Offline</span>}</td>
                        <td className="px-5 py-3 text-right font-semibold tabular-nums">{p.orders_count}</td>
                        <td className="px-5 py-3 text-right tabular-nums">{p.total_pages}</td>
                        <td className="px-5 py-3 text-right font-bold tabular-nums">{fmtMoney(p.gross_paise)}</td>
                        <td className="px-5 py-3 text-right font-bold text-emerald-700 tabular-nums">{fmtMoney(p.commission_paise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {/* PRICE LIMITS & COMMISSION */}
          {section === 'pricing' && (
            <div className="space-y-6">
              <div className="bg-slate-950 text-white rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">Global Platform Commission</p>
                  <h3 className="text-lg font-extrabold mt-0.5">Per-Page Commission Deduction</h3>
                  <p className="text-xs text-slate-400 mt-1">Automatically deducted server-side on every paid order before provider payout.</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-slate-300">₹</span>
                  <input
                    type="number"
                    step="0.05"
                    value={commissionRupees}
                    onChange={(e) => setCommissionRupees(e.target.value)}
                    className="w-24 px-3 py-2 rounded-xl bg-white/10 border border-white/20 text-white font-extrabold text-sm text-right"
                  />
                  <span className="text-xs text-slate-400">/ page</span>
                  <button onClick={saveCommission} className="ml-2 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-slate-950 text-xs font-extrabold">
                    Update
                  </button>
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                <div className="px-5 py-4 border-b border-slate-100">
                  <h3 className="text-sm font-extrabold">Global Min / Max Price Caps</h3>
                  <p className="text-xs text-slate-500">Providers are blocked server-side from setting prices outside these caps.</p>
                </div>
                <div className="divide-y divide-slate-100">
                  {limits.map((l) => {
                    const d = limitDrafts[l.key] || { min: '', max: '' };
                    return (
                      <div key={l.key} className="px-5 py-4 flex flex-wrap items-center justify-between gap-4">
                        <div className="min-w-[220px]">
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-extrabold text-slate-900">{l.label}</p>
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-bold uppercase">{l.applies_to === 'all' ? 'All Providers' : 'Shops Only'}</span>
                          </div>
                          <p className="text-xs text-slate-500 mt-0.5">{l.description} • {l.unit}</p>
                        </div>
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-semibold text-slate-500 flex items-center gap-1">
                            Min ₹
                            <input type="number" step="0.25" value={d.min} onChange={(e) => setLimitDrafts((prev) => ({ ...prev, [l.key]: { ...d, min: e.target.value } }))} className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-900 text-right" />
                          </label>
                          <label className="text-xs font-semibold text-slate-500 flex items-center gap-1">
                            Max ₹
                            <input type="number" step="0.25" value={d.max} onChange={(e) => setLimitDrafts((prev) => ({ ...prev, [l.key]: { ...d, max: e.target.value } }))} className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-900 text-right" />
                          </label>
                          <button onClick={() => savePriceLimit(l.key)} className="px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold">
                            Save
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* CUSTOM SERVICES APPROVAL QUEUE */}
          {section === 'services' && (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
              <div className="px-5 py-4 border-b border-slate-100">
                <h3 className="text-sm font-extrabold">Print Shop Custom Services Review Queue</h3>
                <p className="text-xs text-slate-500">Approve or reject custom "+ Add More" services before they appear in the Customer App.</p>
              </div>
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                  <tr>
                    <th className="px-5 py-3">Service</th>
                    <th className="px-5 py-3">Print Shop</th>
                    <th className="px-5 py-3">Price</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {customServices.map((cs) => (
                    <tr key={cs.id}>
                      <td className="px-5 py-3">
                        <p className="font-bold text-slate-900">{cs.name}</p>
                        <p className="text-[11px] text-slate-500">{cs.description || 'No description'}</p>
                      </td>
                      <td className="px-5 py-3 font-semibold">{cs.provider_name}</td>
                      <td className="px-5 py-3 font-bold tabular-nums">{fmtMoney(cs.price_paise)} <span className="text-slate-400 font-normal">/ {cs.unit}</span></td>
                      <td className="px-5 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          cs.status === 'approved' ? 'bg-emerald-50 text-emerald-700' : cs.status === 'rejected' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'
                        }`}>
                          {cs.status}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right space-x-2">
                        {cs.status !== 'approved' && (
                          <button onClick={() => reviewCustomService(cs.id, 'approved')} className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700 inline-flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                          </button>
                        )}
                        {cs.status !== 'rejected' && (
                          <button onClick={() => reviewCustomService(cs.id, 'rejected')} className="px-2.5 py-1 rounded-lg bg-red-50 text-red-700 border border-red-200 font-bold hover:bg-red-100 inline-flex items-center gap-1">
                            <XCircle className="w-3.5 h-3.5" /> Reject
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* RAZORPAY & UPI PAYMENTS */}
          {section === 'payments' && (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                {(['all', 'captured', 'failed', 'refunded'] as const).map((f) => (
                  <button key={f} onClick={() => setPaymentFilter(f)} className={`px-3.5 py-1.5 rounded-full text-xs font-bold capitalize border ${
                    paymentFilter === f ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'
                  }`}>{f}</button>
                ))}
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto shadow-sm">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                    <tr>
                      <th className="px-4 py-3">Order</th>
                      <th className="px-4 py-3">Customer / UPI</th>
                      <th className="px-4 py-3">Provider</th>
                      <th className="px-4 py-3">Razorpay IDs</th>
                      <th className="px-4 py-3 text-right">Gross</th>
                      <th className="px-4 py-3 text-right">Fee</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredPayments.map((p) => (
                      <tr key={p.id}>
                        <td className="px-4 py-3 font-bold">{p.order_code}<div className="text-[10px] text-slate-400 font-normal">{fmtTime(p.created_at)}</div></td>
                        <td className="px-4 py-3">{p.customer_name}<div className="text-[10px] text-slate-500 font-mono">{p.upi_vpa || '—'}</div></td>
                        <td className="px-4 py-3">{p.provider_name}</td>
                        <td className="px-4 py-3 font-mono text-[10px] text-slate-500">
                          <div>{p.razorpay_order_id}</div>
                          <div>{p.razorpay_payment_id || p.refund_id || '—'}</div>
                        </td>
                        <td className="px-4 py-3 text-right font-bold">{fmtMoney(p.amount_paise)}</td>
                        <td className="px-4 py-3 text-right text-emerald-700 font-semibold">{fmtMoney(p.commission_paise)}</td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            p.status === 'captured' ? 'bg-emerald-50 text-emerald-700'
                            : p.status === 'failed' ? 'bg-red-50 text-red-700'
                            : p.status === 'refunded' ? 'bg-purple-50 text-purple-700'
                            : 'bg-amber-50 text-amber-700'
                          }`}>{p.status}</span>
                          {p.failure_reason && <div className="text-[10px] text-slate-400 mt-0.5 max-w-[160px] truncate">{p.failure_reason}</div>}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {p.status === 'captured' && (
                            <button onClick={() => refundPayment(p.id)} className="px-2.5 py-1 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 font-bold inline-flex items-center gap-1">
                              <RotateCcw className="w-3 h-3" /> Refund
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* PROVIDER PAYOUTS */}
          {section === 'payouts' && (
            <div className="space-y-6">
              <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto shadow-sm">
                <div className="px-5 py-4 border-b border-slate-100">
                  <h3 className="text-sm font-extrabold">Provider Net Payout Balances</h3>
                  <p className="text-xs text-slate-500">Automatically deducts ₹0.25/page platform commission from gross captured orders.</p>
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                    <tr>
                      <th className="px-5 py-3">Provider</th>
                      <th className="px-5 py-3">UPI ID</th>
                      <th className="px-5 py-3 text-right">Pages</th>
                      <th className="px-5 py-3 text-right">Gross</th>
                      <th className="px-5 py-3 text-right">Commission</th>
                      <th className="px-5 py-3 text-right">Settled</th>
                      <th className="px-5 py-3 text-right">Due Balance</th>
                      <th className="px-5 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {payoutsData.summary.map((row) => {
                      const due = Math.max(0, row.net_earned_paise - row.already_settled_paise);
                      return (
                        <tr key={row.provider_id}>
                          <td className="px-5 py-3 font-bold">{row.provider_name}<div className="text-[10px] text-slate-400 font-normal uppercase">{row.provider_role.replace('_', ' ')}</div></td>
                          <td className="px-5 py-3 font-mono text-[11px]">{row.upi_id || '—'}</td>
                          <td className="px-5 py-3 text-right">{row.total_pages}</td>
                          <td className="px-5 py-3 text-right">{fmtMoney(row.gross_amount_paise)}</td>
                          <td className="px-5 py-3 text-right text-amber-700 font-semibold">-{fmtMoney(row.commission_deducted_paise)}</td>
                          <td className="px-5 py-3 text-right text-slate-500">{fmtMoney(row.already_settled_paise)}</td>
                          <td className="px-5 py-3 text-right font-extrabold text-emerald-700">{fmtMoney(due)}</td>
                          <td className="px-5 py-3 text-right">
                            <button
                              disabled={due <= 0}
                              onClick={() => settlePayout(row.provider_id, row.provider_name)}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold"
                            >
                              {due > 0 ? 'Settle Payout' : 'Settled'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
                <div className="px-5 py-4 border-b border-slate-100"><h3 className="text-sm font-extrabold">Completed Settlement History</h3></div>
                <div className="divide-y divide-slate-100">
                  {payoutsData.payouts.map((py) => (
                    <div key={py.id} className="px-5 py-3 flex items-center justify-between text-xs">
                      <div>
                        <p className="font-bold">{py.provider_name} · {py.period_label}</p>
                        <p className="text-[11px] text-slate-500 font-mono">{py.utr_reference} · {fmtTime(py.settled_at)}</p>
                      </div>
                      <span className="font-extrabold text-emerald-700">{fmtMoney(py.net_payout_paise)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* AD BANNERS */}
          {section === 'banners' && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <form onSubmit={createBanner} className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 h-fit shadow-sm">
                <h3 className="text-sm font-extrabold flex items-center gap-1.5"><Plus className="w-4 h-4 text-blue-600" /> Publish New Banner</h3>
                <input required value={newBanner.title} onChange={(e) => setNewBanner({ ...newBanner, title: e.target.value })} placeholder="Headline title" className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs" />
                <textarea required rows={3} value={newBanner.subtitle} onChange={(e) => setNewBanner({ ...newBanner, subtitle: e.target.value })} placeholder="Promo description shown on Customer Home" className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs" />
                <div className="grid grid-cols-2 gap-2">
                  <input value={newBanner.badge_text} onChange={(e) => setNewBanner({ ...newBanner, badge_text: e.target.value })} placeholder="Badge (e.g. OFFER)" className="px-3 py-2 rounded-xl border border-slate-300 text-xs" />
                  <input value={newBanner.cta_label} onChange={(e) => setNewBanner({ ...newBanner, cta_label: e.target.value })} placeholder="CTA Label" className="px-3 py-2 rounded-xl border border-slate-300 text-xs" />
                </div>
                <select value={newBanner.theme} onChange={(e) => setNewBanner({ ...newBanner, theme: e.target.value })} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-bold">
                  <option value="indigo">Indigo / Blue</option>
                  <option value="emerald">Emerald / Teal</option>
                  <option value="amber">Amber / Orange</option>
                  <option value="rose">Rose / Pink</option>
                  <option value="slate">Dark Slate</option>
                </select>
                <button className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold">Publish to Customer App</button>
              </form>

              <div className="lg:col-span-2 space-y-3">
                {banners.map((b) => {
                  const ctr = b.impressions > 0 ? ((b.clicks / b.impressions) * 100).toFixed(1) : '0.0';
                  return (
                    <div key={b.id} className="bg-white rounded-2xl border border-slate-200 p-4 flex items-center justify-between gap-4 shadow-sm">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-bold uppercase">{b.badge_text || 'BANNER'}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${b.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                            {b.is_active ? 'LIVE' : 'PAUSED'}
                          </span>
                        </div>
                        <p className="font-extrabold text-sm text-slate-900 mt-1.5">{b.title}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{b.subtitle}</p>
                        <p className="text-[11px] text-slate-400 mt-2">{b.impressions} impressions · {b.clicks} clicks · <strong>{ctr}% CTR</strong></p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button onClick={() => toggleBanner(b.id, !b.is_active)} className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold hover:bg-slate-50">
                          {b.is_active ? 'Pause' : 'Activate'}
                        </button>
                        <button onClick={() => deleteBanner(b.id)} className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ACCOUNTS & SUSPENSION */}
          {section === 'users' && (
            <div className="space-y-4">
              <div className="flex gap-2">
                {[
                  { id: 'all', label: 'All Accounts' },
                  { id: 'customer', label: 'Customers' },
                  { id: 'print_shop', label: 'Print Shops' },
                  { id: 'printer_owner', label: 'Printer Owners' },
                ].map((f) => (
                  <button key={f.id} onClick={() => setUserRoleFilter(f.id as any)} className={`px-3.5 py-1.5 rounded-full text-xs font-bold border ${
                    userRoleFilter === f.id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'
                  }`}>{f.label}</button>
                ))}
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto shadow-sm">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                    <tr>
                      <th className="px-5 py-3">Account</th>
                      <th className="px-5 py-3">Role</th>
                      <th className="px-5 py-3">College / Address</th>
                      <th className="px-5 py-3">Status</th>
                      <th className="px-5 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredUsers.map((u) => (
                      <tr key={u.id}>
                        <td className="px-5 py-3 font-bold text-slate-900">{u.name}<div className="text-[11px] text-slate-500 font-normal">{u.phone}</div></td>
                        <td className="px-5 py-3">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                            u.role === 'print_shop' ? 'bg-blue-50 text-blue-700'
                            : u.role === 'printer_owner' ? 'bg-emerald-50 text-emerald-700'
                            : u.role === 'admin' ? 'bg-slate-900 text-white'
                            : 'bg-slate-100 text-slate-700'
                          }`}>
                            {u.role === 'print_shop' && <Store className="w-3 h-3" />}
                            {u.role === 'printer_owner' && <Laptop className="w-3 h-3" />}
                            {u.role.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="px-5 py-3 text-slate-500 max-w-[240px] truncate">{u.college_name || u.address || '—'}</td>
                        <td className="px-5 py-3">
                          {u.is_suspended ? (
                            <span className="px-2 py-0.5 rounded-full bg-red-50 text-red-700 text-[10px] font-bold">SUSPENDED</span>
                          ) : u.role !== 'customer' && u.role !== 'admin' ? (
                            <span className={`text-[11px] font-bold ${u.is_online ? 'text-emerald-600' : 'text-slate-400'}`}>
                              {u.is_online ? '● Online' : '○ Offline'}
                            </span>
                          ) : (
                            <span className="text-emerald-600 font-semibold text-[11px]">Active</span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-right">
                          {u.role !== 'admin' && (
                            <button
                              onClick={() => toggleSuspend(u)}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border inline-flex items-center gap-1 ${
                                u.is_suspended
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                                  : 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                              }`}
                            >
                              {u.is_suspended ? <><ShieldCheck className="w-3.5 h-3.5" /> Reinstate</> : <><Ban className="w-3.5 h-3.5" /> Suspend</>}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ALL ORDERS INSPECTOR */}
          {section === 'orders' && (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto shadow-sm">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                  <tr>
                    <th className="px-4 py-3">Order</th>
                    <th className="px-4 py-3">Customer → Provider</th>
                    <th className="px-4 py-3">Document &amp; Files</th>
                    <th className="px-4 py-3 text-right">Total / Fee</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">OTP Control</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {orders.map((o) => (
                    <tr key={o.id}>
                      <td className="px-4 py-3 font-bold">{o.order_code}<div className="text-[10px] text-slate-400 font-normal">{fmtTime(o.created_at)}</div></td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-800">{o.customer_name}</div>
                        <div className="text-[10px] text-slate-500">→ {o.provider_name}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium truncate max-w-[180px]">{o.pdf_name} ({o.total_pages} pg)</div>
                        <div className="flex items-center gap-3 mt-1">
                          <a href={fileUrl(o.pdf_file_id)} target="_blank" rel="noreferrer" className="text-blue-600 font-bold inline-flex items-center gap-0.5 hover:underline">PDF <ExternalLink className="w-3 h-3" /></a>
                          {o.voice_file_id && (
                            <a href={fileUrl(o.voice_file_id)} target="_blank" rel="noreferrer" className="text-indigo-600 font-bold inline-flex items-center gap-0.5 hover:underline"><Volume2 className="w-3 h-3" /> Voice</a>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-bold">
                        {fmtMoney(o.total_amount_paise)}
                        <div className="text-[10px] text-emerald-700 font-semibold">Fee {fmtMoney(o.commission_paise)}</div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-bold">{o.status}</span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {o.status === 'READY' && (
                          <button onClick={() => resetOtp(o.id)} className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 font-bold inline-flex items-center gap-1 hover:bg-amber-100">
                            <KeyRound className="w-3 h-3" /> Reset OTP
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* OTP AUDIT LOGS */}
          {section === 'otp' && (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto shadow-sm">
              <div className="px-5 py-4 border-b border-slate-100">
                <h3 className="text-sm font-extrabold">Immutable Pickup OTP Audit Trail</h3>
                <p className="text-xs text-slate-500">Every OTP generation, verification, failed attempt, and admin lockout event.</p>
              </div>
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                  <tr>
                    <th className="px-5 py-3">Timestamp</th>
                    <th className="px-5 py-3">Order</th>
                    <th className="px-5 py-3">Event</th>
                    <th className="px-5 py-3">Actor</th>
                    <th className="px-5 py-3">OTP Masked</th>
                    <th className="px-5 py-3">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {otpLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="px-5 py-3 text-slate-500">{fmtTime(log.created_at)}</td>
                      <td className="px-5 py-3 font-bold">{log.order_code}</td>
                      <td className="px-5 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          log.event_type === 'VERIFIED' ? 'bg-emerald-50 text-emerald-700'
                          : log.event_type === 'GENERATED' ? 'bg-blue-50 text-blue-700'
                          : 'bg-red-50 text-red-700'
                        }`}>{log.event_type}</span>
                      </td>
                      <td className="px-5 py-3">{log.actor_name} <span className="text-slate-400">({log.actor_role})</span></td>
                      <td className="px-5 py-3 font-mono font-bold">{log.otp_masked}</td>
                      <td className="px-5 py-3 text-slate-500">{log.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* LIVE & SETTINGS (Real Phone QR, Razorpay Hot-Reload Keys, Webhooks, CSV Exports) */}
          {section === 'live' && networkInfo && (
            <div className="space-y-6">
              {/* Real Phone QR Access */}
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2"><Smartphone className="w-4 h-4 text-blue-600" /> Connect Real Phones (Same Wi-Fi)</h3>
                    <p className="text-xs text-slate-500 mt-0.5">Scan with your phone camera to place real orders and hear the live looping alarm instantly.</p>
                  </div>
                  <span className="px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold border border-emerald-200">
                    LAN {networkInfo.lanIp}:{networkInfo.port}
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {[
                    { label: 'Customer App', url: networkInfo.customer, qr: networkInfo.qr.customer },
                    { label: 'Provider App', url: networkInfo.provider, qr: networkInfo.qr.provider },
                    { label: 'Admin Console', url: networkInfo.admin, qr: networkInfo.qr.admin },
                  ].map((item) => (
                    <div key={item.label} className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-center space-y-2">
                      <img src={item.qr} alt={item.label} className="w-36 h-36 mx-auto rounded-xl border border-slate-200 bg-white" />
                      <p className="text-xs font-extrabold text-slate-900">{item.label}</p>
                      <button onClick={() => copyText(item.url)} className="inline-flex items-center gap-1 text-[10px] font-mono text-blue-700 bg-white border border-slate-200 px-2.5 py-1 rounded-lg hover:bg-blue-50">
                        <Copy className="w-3 h-3" /> {item.url}
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Razorpay Live / Test Key Hot-Reload */}
                <form onSubmit={saveGateway} className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-3.5">
                  <div>
                    <h3 className="text-sm font-extrabold text-slate-900">Razorpay Live / Test API Keys</h3>
                    <p className="text-xs text-slate-500 mt-0.5">{networkInfo.gateway?.note}</p>
                  </div>
                  <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-[11px] flex items-center justify-between gap-2">
                    <span className="text-slate-600">Webhook URL:</span>
                    <button type="button" onClick={() => copyText(networkInfo.webhook)} className="font-mono font-bold text-blue-700 flex items-center gap-1 truncate">
                      {networkInfo.webhook} <Copy className="w-3 h-3 shrink-0" />
                    </button>
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Razorpay Key ID (leave empty for free sandbox)</label>
                    <input value={gwForm.keyId} onChange={(e) => setGwForm({ ...gwForm, keyId: e.target.value })} placeholder="rzp_test_... or rzp_live_..." className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono" />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Razorpay Key Secret {networkInfo.gateway?.keySecretSet ? '(saved — leave blank to keep)' : ''}</label>
                    <input type="password" value={gwForm.keySecret} onChange={(e) => setGwForm({ ...gwForm, keySecret: e.target.value })} placeholder="Enter secret to update" className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono" />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Webhook Secret {networkInfo.gateway?.webhookSecretSet ? '(saved — leave blank to keep)' : ''}</label>
                    <input type="password" value={gwForm.webhookSecret} onChange={(e) => setGwForm({ ...gwForm, webhookSecret: e.target.value })} placeholder="HMAC SHA-256 webhook secret" className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono" />
                  </div>
                  <button disabled={gwSaving} className="w-full py-2.5 rounded-xl bg-slate-950 hover:bg-slate-800 text-white text-xs font-extrabold">
                    {gwSaving ? 'Applying...' : 'Save & Hot-Reload Payment Gateway'}
                  </button>
                </form>

                {/* CSV Reports & Export */}
                <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4 h-fit">
                  <div>
                    <h3 className="text-sm font-extrabold text-slate-900">Accounting &amp; CSV Exports</h3>
                    <p className="text-xs text-slate-500 mt-0.5">Download live snapshots of orders, UPI payments, and provider payouts for Excel or GST reconciliation.</p>
                  </div>
                  <div className="space-y-2.5">
                    {[
                      { id: 'orders', label: 'Export All Print Orders (.csv)' },
                      { id: 'payments', label: 'Export Razorpay UPI Ledger (.csv)' },
                      { id: 'payouts', label: 'Export Provider Settlements (.csv)' },
                    ].map((exp) => (
                      <button
                        key={exp.id}
                        onClick={() => downloadCsv(exp.id as any)}
                        className="w-full py-3 px-4 rounded-xl border border-slate-200 hover:border-blue-400 hover:bg-blue-50/40 text-xs font-bold text-slate-800 flex items-center justify-between transition"
                      >
                        <span>{exp.label}</span>
                        <Download className="w-4 h-4 text-blue-600" />
                      </button>
                    ))}
                  </div>
                  <div className="rounded-xl bg-blue-50 border border-blue-200 p-3.5 text-[11px] text-blue-900 leading-relaxed">
                    <strong>Public Internet / HTTPS Deploy:</strong> Ready-to-deploy <code>Dockerfile</code>, <code>render.yaml</code>, and <code>.env.example</code> are included in the project root for free hosting with HTTPS (recommended for mobile background GPS, microphone &amp; live Razorpay webhooks).
                  </div>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function KpiCard({ title, value, sub, accent }: { title: string; value: string; sub: string; accent: string }) {
  const colors: Record<string, string> = {
    blue: 'border-t-blue-600',
    emerald: 'border-t-emerald-600',
    indigo: 'border-t-indigo-600',
    slate: 'border-t-slate-900',
  };
  return (
    <div className={`bg-white rounded-2xl border border-slate-200 border-t-4 ${colors[accent] || colors.blue} p-5 shadow-sm`}>
      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{title}</p>
      <p className="text-xl font-black text-slate-900 mt-1.5 tracking-tight tabular-nums">{value}</p>
      <p className="text-xs text-slate-500 mt-1">{sub}</p>
    </div>
  );
}

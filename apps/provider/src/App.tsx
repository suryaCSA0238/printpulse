import React, { useCallback, useEffect, useState } from 'react';
import {
  Store, Laptop, Power, BellRing, BellOff, FileText, Volume2, CheckCircle2,
  Clock, IndianRupee, Settings2, Plus, Trash2, KeyRound, ShieldCheck, AlertCircle,
  LocateFixed, LogOut, ExternalLink, RefreshCw, Inbox, Wallet, Lock, Printer,
} from 'lucide-react';
import { api, getToken, setToken, fmtMoney, fmtTime, fileUrl, connectWs } from './api';
import { orderAlarm } from './alarm';

const PRINT_TYPE_LABELS: Record<string, string> = {
  bw_single: 'B&W Single',
  bw_double: 'B&W Double',
  color_single: 'Color Single',
  color_double: 'Color Double',
};

export default function App() {
  const [user, setUser] = useState<any>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);

  // Auth state
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [signupRole, setSignupRole] = useState<'print_shop' | 'printer_owner'>('print_shop');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [collegeName, setCollegeName] = useState('');
  const [upiId, setUpiId] = useState('');
  const [lat, setLat] = useState(13.0282);
  const [lng, setLng] = useState(80.0155);
  const [authErr, setAuthErr] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  // Dashboard state
  const [tab, setTab] = useState<'orders' | 'pricing' | 'earnings' | 'profile'>('orders');
  const [stats, setStats] = useState<any>({});
  const [orders, setOrders] = useState<any[]>([]);
  const [payouts, setPayouts] = useState<any[]>([]);
  const [orderFilter, setOrderFilter] = useState<'all' | 'SENT' | 'ON_PROCESS' | 'READY' | 'PICKED_UP'>('all');
  const [alarmOrder, setAlarmOrder] = useState<any>(null);
  const [otpInputs, setOtpInputs] = useState<Record<number, string>>({});
  const [otpBusy, setOtpBusy] = useState<number | null>(null);
  const [toast, setToast] = useState<{ msg: string; type?: 'ok' | 'err' } | null>(null);

  // Services / Pricing state
  const [services, setServices] = useState<any[]>([]);
  const [customServices, setCustomServices] = useState<any[]>([]);
  const [customLimit, setCustomLimit] = useState<{ min_price_paise: number; max_price_paise: number }>({
    min_price_paise: 500,
    max_price_paise: 250000,
  });
  const [priceDraft, setPriceDraft] = useState<Record<string, { enabled: boolean; rupees: string }>>({});
  const [savingPrices, setSavingPrices] = useState(false);
  const [showAddCustom, setShowAddCustom] = useState(false);
  const [newCsName, setNewCsName] = useState('');
  const [newCsDesc, setNewCsDesc] = useState('');
  const [newCsUnit, setNewCsUnit] = useState('per job');
  const [newCsPrice, setNewCsPrice] = useState('');
  const [addingCs, setAddingCs] = useState(false);

  // Profile edit
  const [profName, setProfName] = useState('');
  const [profAddr, setProfAddr] = useState('');
  const [profCollege, setProfCollege] = useState('');
  const [profUpi, setProfUpi] = useState('');

  const showToast = useCallback((msg: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  }, []);

  const fetchAll = useCallback(async (u = user) => {
    if (!u) return;
    try {
      const [dash, svc] = await Promise.all([api('/api/provider/dashboard'), api('/api/provider/services')]);
      setUser(dash.provider);
      setStats(dash.stats || {});
      setOrders(dash.orders || []);
      setPayouts(dash.payouts || []);

      const unack = (dash.orders || []).find((o: any) => o.status === 'SENT' && !o.alarm_acknowledged);
      if (unack) {
        setAlarmOrder(unack);
        orderAlarm.start();
      } else {
        setAlarmOrder(null);
        orderAlarm.stop();
      }

      setServices(svc.services || []);
      setCustomServices(svc.custom_services || []);
      if (svc.custom_price_limit) setCustomLimit(svc.custom_price_limit);
      const draft: Record<string, { enabled: boolean; rupees: string }> = {};
      for (const s of svc.services || []) {
        draft[s.key] = { enabled: s.enabled, rupees: (s.price_paise / 100).toFixed(2).replace(/\.00$/, '') };
      }
      setPriceDraft(draft);
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  }, [user, showToast]);

  useEffect(() => {
    const token = getToken();
    if (!token) { setAuthLoading(false); return; }
    api('/api/auth/me')
      .then((res) => {
        if (!['print_shop', 'printer_owner'].includes(res.user.role)) {
          setToken(null);
          return;
        }
        setUser(res.user);
        setProfName(res.user.name);
        setProfAddr(res.user.address || '');
        setProfCollege(res.user.college_name || '');
        setProfUpi(res.user.upi_id || '');
      })
      .catch(() => setToken(null))
      .finally(() => setAuthLoading(false));
  }, []);

  useEffect(() => {
    if (user) fetchAll(user);
    return () => orderAlarm.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(user)]);

  const [alertsEnabled, setAlertsEnabled] = useState(false);

  // Register Provider PWA Service Worker
  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/provider/sw.js').catch(() => {});
    }
  }, []);

  const enableLiveAlerts = async () => {
    orderAlarm.testOnce();
    if ('Notification' in window && Notification.permission === 'default') {
      await Notification.requestPermission().catch(() => {});
    }
    setAlertsEnabled(true);
    showToast('Live audio alarm & browser alerts enabled!');
  };

  // Real-time WebSocket for instant new order looping alarm + admin updates
  useEffect(() => {
    if (!user) return;
    return connectWs(
      getToken(),
      (ev) => {
        if (ev.type === 'order:created') {
          orderAlarm.start();
          fetchAll(user);
          const msg = `New print order ${ev.payload.orderCode} (${ev.payload.totalPages} pg) received!`;
          showToast(`🔔 ${msg}`);
          if ('Notification' in window && Notification.permission === 'granted') {
            new Notification('PrintPulse — NEW ORDER ALARM', { body: msg, requireInteraction: true });
          }
        }
        if (['order:updated', 'service:updated', 'pricing:updated', 'payout:settled'].includes(ev.type)) {
          fetchAll(user);
          if (ev.type === 'payout:settled') {
            showToast(`Payout of ${fmtMoney(ev.payload.amountPaise)} settled! UTR: ${ev.payload.utr}`);
          }
        }
        if (ev.type === 'account:suspended' && ev.payload?.suspended) {
          orderAlarm.stop();
          setToken(null);
          setUser(null);
          showToast('Account suspended by administrator.', 'err');
        }
      },
      setWsConnected
    );
  }, [user, fetchAll, showToast]);

  const detectGps = () => {
    if (!navigator.geolocation) return showToast('GPS unavailable in browser.', 'err');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude);
        setLng(pos.coords.longitude);
        showToast('Captured GPS coordinates!');
      },
      () => showToast('GPS permission denied. Using default campus location.', 'err')
    );
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthErr('');
    setAuthBusy(true);
    try {
      const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/signup';
      const body =
        authMode === 'login'
          ? { phone, password, expectedRole: 'provider' }
          : { role: signupRole, name, phone, password, address, college_name: collegeName, upi_id: upiId, lat, lng };
      const res = await api(endpoint, { method: 'POST', body: JSON.stringify(body) });
      setToken(res.token);
      setUser(res.user);
      setProfName(res.user.name);
      setProfAddr(res.user.address || '');
      setProfCollege(res.user.college_name || '');
      setProfUpi(res.user.upi_id || '');
    } catch (err: any) {
      setAuthErr(err.message);
    } finally {
      setAuthBusy(false);
    }
  };

  const toggleOnline = async () => {
    try {
      const next = !user.is_online;
      const res = await api('/api/provider/status', {
        method: 'PATCH',
        body: JSON.stringify({ is_online: next }),
      });
      setUser(res.provider);
      showToast(next ? 'You are now ONLINE and visible to nearby customers.' : 'You are now OFFLINE.');
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const acknowledgeAlarm = async (orderId: number, moveToProcess = false) => {
    orderAlarm.stop();
    setAlarmOrder(null);
    try {
      await api(`/api/provider/orders/${orderId}/ack`, { method: 'POST' });
      if (moveToProcess) {
        await api(`/api/provider/orders/${orderId}/status`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'ON_PROCESS' }),
        });
        showToast('Alarm muted & order moved to On Process!');
      } else {
        showToast('Order alarm acknowledged.');
      }
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const updateOrderStatus = async (orderId: number, nextStatus: 'ON_PROCESS' | 'READY') => {
    try {
      await api(`/api/provider/orders/${orderId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      showToast(
        nextStatus === 'READY'
          ? 'Marked Ready! Secure 4-digit Pickup OTP sent to customer.'
          : 'Order marked On Process.'
      );
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const verifyOtp = async (orderId: number) => {
    const code = (otpInputs[orderId] || '').trim();
    if (!/^\d{4}$/.test(code)) return showToast('Enter the 4-digit Pickup OTP.', 'err');
    setOtpBusy(orderId);
    try {
      await api(`/api/provider/orders/${orderId}/verify-otp`, {
        method: 'POST',
        body: JSON.stringify({ otp: code }),
      });
      setOtpInputs((prev) => ({ ...prev, [orderId]: '' }));
      showToast('✅ Pickup OTP verified! Order completed.');
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
      fetchAll();
    } finally {
      setOtpBusy(null);
    }
  };

  const savePricing = async () => {
    setSavingPrices(true);
    try {
      const items = services.map((s) => {
        const d = priceDraft[s.key] || { enabled: s.enabled, rupees: (s.price_paise / 100).toFixed(2) };
        const paise = Math.round(Number(d.rupees) * 100);
        return { key: s.key, enabled: d.enabled, price_paise: paise };
      });
      await api('/api/provider/services', {
        method: 'PUT',
        body: JSON.stringify({ items }),
      });
      showToast('Prices verified within admin limits & saved!');
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    } finally {
      setSavingPrices(false);
    }
  };

  const addCustomService = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddingCs(true);
    try {
      const paise = Math.round(Number(newCsPrice) * 100);
      await api('/api/provider/custom-services', {
        method: 'POST',
        body: JSON.stringify({ name: newCsName, description: newCsDesc, unit: newCsUnit, price_paise: paise }),
      });
      setShowAddCustom(false);
      setNewCsName('');
      setNewCsDesc('');
      setNewCsPrice('');
      showToast('Custom service submitted for Admin approval!');
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    } finally {
      setAddingCs(false);
    }
  };

  const deleteCustomService = async (id: number) => {
    try {
      await api(`/api/provider/custom-services/${id}`, { method: 'DELETE' });
      showToast('Custom service removed.');
      fetchAll();
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name: profName, address: profAddr, college_name: profCollege, upi_id: profUpi }),
      });
      setUser(res.user);
      showToast('Provider profile updated!');
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100">
        <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white grid place-items-center shadow-lg">
          <Printer className="w-6 h-6 animate-pulse" />
        </div>
      </div>
    );
  }

  // AUTH SCREEN
  if (!user) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-100 via-emerald-50/40 to-slate-200 flex items-center justify-center p-0 sm:p-6">
        <div className="w-full max-w-[430px] min-h-screen sm:min-h-[760px] bg-white sm:rounded-[34px] sm:shadow-2xl sm:border border-slate-200 flex flex-col overflow-hidden">
          <div className="bg-slate-950 text-white px-6 pt-10 pb-8 relative overflow-hidden">
            <div className="absolute -right-10 -top-10 w-44 h-44 rounded-full bg-emerald-500/25 blur-2xl" />
            <div className="flex items-center gap-2.5 mb-4 relative">
              <div className="w-10 h-10 rounded-2xl bg-emerald-600 grid place-items-center shadow-lg">
                <Store className="w-5 h-5" />
              </div>
              <div>
                <p className="font-extrabold text-lg tracking-tight leading-none">PrintPulse</p>
                <p className="text-[11px] text-emerald-300 font-semibold mt-0.5">Provider App • Shop &amp; Owner</p>
              </div>
            </div>
            <h1 className="text-2xl font-extrabold tracking-tight leading-snug relative">
              Turn every print order<br />into instant revenue.
            </h1>
            <p className="text-xs text-slate-300 mt-2 relative leading-relaxed">
              Live looping order alarms, strict price limits, OTP pickup verification, and transparent ₹0.25/page platform fee.
            </p>
          </div>

          <div className="p-6 flex-1 flex flex-col">
            <div className="grid grid-cols-2 bg-slate-100 p-1 rounded-xl mb-4">
              <button onClick={() => { setAuthMode('login'); setAuthErr(''); }} className={`py-2 rounded-lg text-xs font-bold ${authMode === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>Sign In</button>
              <button onClick={() => { setAuthMode('signup'); setAuthErr(''); }} className={`py-2 rounded-lg text-xs font-bold ${authMode === 'signup' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>Register Provider</button>
            </div>

            <form onSubmit={handleAuth} className="space-y-3 flex-1">
              {authMode === 'signup' && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setSignupRole('print_shop')}
                      className={`p-2.5 rounded-xl border text-left transition ${signupRole === 'print_shop' ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-slate-200 text-slate-600'}`}
                    >
                      <Store className="w-4 h-4 mb-1" />
                      <p className="text-xs font-extrabold">Print Shop</p>
                      <p className="text-[10px] opacity-75">Full service + custom</p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSignupRole('printer_owner')}
                      className={`p-2.5 rounded-xl border text-left transition ${signupRole === 'printer_owner' ? 'border-emerald-600 bg-emerald-50 text-emerald-800' : 'border-slate-200 text-slate-600'}`}
                    >
                      <Laptop className="w-4 h-4 mb-1" />
                      <p className="text-xs font-extrabold">Printer Owner</p>
                      <p className="text-[10px] opacity-75">Strictly print-only</p>
                    </button>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">{signupRole === 'print_shop' ? 'Shop Name' : 'Owner Name'}</label>
                    <input required value={name} onChange={(e) => setName(e.target.value)} placeholder={signupRole === 'print_shop' ? 'Your print shop name' : 'Your full name'} className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm" />
                  </div>
                </>
              )}

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Phone Number</label>
                <input required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="10-digit mobile number" className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm" />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Password</label>
                <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Minimum 6 characters" className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm" />
              </div>

              {authMode === 'signup' && (
                <>
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">Pickup Address</label>
                    <input required value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Shop / Hostel room / Home address" className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm" />
                  </div>
                  {signupRole === 'printer_owner' && (
                    <div>
                      <label className="text-xs font-semibold text-slate-700 block mb-1">College / School Name <span className="text-slate-400 font-normal">(optional)</span></label>
                      <input value={collegeName} onChange={(e) => setCollegeName(e.target.value)} placeholder="Campus name" className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-sm" />
                    </div>
                  )}
                  <div className="flex items-center justify-between bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
                    <span className="text-[11px] text-emerald-800 font-semibold">GPS: {lat.toFixed(4)}, {lng.toFixed(4)}</span>
                    <button type="button" onClick={detectGps} className="px-2 py-1 rounded-lg bg-white border border-emerald-300 text-emerald-700 text-[11px] font-bold flex items-center gap-1">
                      <LocateFixed className="w-3 h-3" /> Locate
                    </button>
                  </div>
                </>
              )}

              {authErr && (
                <div className="flex items-start gap-2 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl p-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{authErr}</span>
                </div>
              )}

              <button disabled={authBusy} className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm shadow-lg transition disabled:opacity-60">
                {authBusy ? 'Please wait...' : authMode === 'login' ? 'Sign In to Dashboard' : 'Register Provider'}
              </button>
            </form>

            <div className="mt-4 pt-3 border-t border-slate-100">
              <p className="text-center text-[11px] text-slate-400">
                Customer or Admin? <a href="/customer/" className="text-emerald-700 font-semibold">Customer App</a> · <a href="/admin/" className="text-emerald-700 font-semibold">Admin Console</a>
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const isShop = user.role === 'print_shop';
  const filteredOrders = orderFilter === 'all' ? orders : orders.filter((o) => o.status === orderFilter);

  return (
    <div className="min-h-screen bg-slate-100 flex justify-center">
      <div className="w-full max-w-[440px] min-h-screen bg-[#F8FAFC] flex flex-col relative shadow-xl border-x border-slate-200/80">
        {/* Toast */}
        {toast && (
          <div className={`fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-2xl text-xs font-bold shadow-xl border flex items-center gap-2 max-w-[380px] ${
            toast.type === 'err' ? 'bg-red-600 text-white border-red-500' : 'bg-slate-900 text-white border-slate-800'
          }`}>
            {toast.type === 'err' ? <AlertCircle className="w-4 h-4 shrink-0" /> : <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}
            <span>{toast.msg}</span>
          </div>
        )}

        {/* LOOPING INCOMING ORDER ALARM OVERLAY */}
        {alarmOrder && (
          <div className="fixed inset-0 z-50 bg-red-950/90 backdrop-blur-sm flex items-center justify-center p-5">
            <div className="w-full max-w-[380px] bg-white rounded-3xl p-6 text-center shadow-2xl alarm-pulse border-4 border-red-500 space-y-4">
              <div className="w-16 h-16 rounded-full bg-red-100 text-red-600 mx-auto grid place-items-center">
                <BellRing className="w-8 h-8 animate-bounce" />
              </div>
              <div>
                <p className="text-[11px] font-extrabold uppercase tracking-widest text-red-600">New Print Order Alarm</p>
                <h2 className="text-xl font-black text-slate-900 mt-1">{alarmOrder.order_code}</h2>
                <p className="text-xs font-semibold text-slate-600 mt-1 truncate">{alarmOrder.pdf_name}</p>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3 text-xs space-y-1">
                <div className="flex justify-between"><span className="text-slate-500">Customer</span><span className="font-bold">{alarmOrder.customer?.name}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Total Pages</span><span className="font-bold">{alarmOrder.total_pages} pages</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Order Total</span><span className="font-extrabold text-emerald-700">{fmtMoney(alarmOrder.total_amount_paise)}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Net Earnings (-₹0.25/pg)</span><span className="font-extrabold text-slate-900">{fmtMoney(alarmOrder.provider_payout_paise)}</span></div>
              </div>
              <button
                onClick={() => acknowledgeAlarm(alarmOrder.id, true)}
                className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-sm shadow-lg"
              >
                Stop Alarm &amp; Start Processing
              </button>
              <button
                onClick={() => acknowledgeAlarm(alarmOrder.id, false)}
                className="w-full py-2.5 rounded-xl border border-slate-200 text-slate-600 text-xs font-bold flex items-center justify-center gap-1.5"
              >
                <BellOff className="w-3.5 h-3.5" /> Mute Alarm Only
              </button>
            </div>
          </div>
        )}

        {/* Top Header + Live Online/Offline Toggle */}
        <header className={`sticky top-0 z-30 border-b px-4 py-3 flex items-center justify-between transition ${
          user.is_online ? 'bg-white/95 border-slate-200' : 'bg-slate-900 text-white border-slate-800'
        } backdrop-blur-md`}>
          <div className="flex items-center gap-2.5 min-w-0">
            <div className={`w-9 h-9 rounded-xl grid place-items-center shrink-0 ${isShop ? 'bg-blue-600 text-white' : 'bg-emerald-600 text-white'}`}>
              {isShop ? <Store className="w-4.5 h-4.5" /> : <Laptop className="w-4.5 h-4.5" />}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <p className="font-extrabold text-sm truncate max-w-[170px]">{user.name}</p>
                <span className={`w-2 h-2 rounded-full shrink-0 ${wsConnected ? 'bg-emerald-500' : 'bg-amber-400'}`} />
              </div>
              <p className={`text-[10px] font-bold uppercase tracking-wide ${user.is_online ? 'text-slate-500' : 'text-slate-400'}`}>
                {isShop ? 'Full-Service Print Shop' : 'Printer Owner • Print Only'}
              </p>
            </div>
          </div>

          <button
            onClick={toggleOnline}
            className={`px-3 py-1.5 rounded-full text-[11px] font-extrabold flex items-center gap-1.5 border transition shrink-0 ${
              user.is_online
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                : 'bg-red-600 text-white border-red-500 hover:bg-red-700'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            {user.is_online ? 'ONLINE' : 'OFFLINE'}
          </button>
        </header>

        {/* Main Content */}
        <main className="flex-1 overflow-y-auto pb-24 px-4 pt-4 space-y-4">
          {/* ORDERS TAB */}
          {tab === 'orders' && (
            <>
              {/* Audio/Notification Unlock Banner for Real Browsers */}
              {!alertsEnabled && (
                <button
                  onClick={enableLiveAlerts}
                  className="w-full rounded-2xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 flex items-center justify-between text-left hover:bg-amber-100 transition"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <BellRing className="w-4 h-4 text-amber-600 shrink-0" />
                    <p className="text-[11px] font-bold text-amber-900 truncate">Tap to unlock live audio alarm &amp; OS alerts</p>
                  </div>
                  <span className="text-[10px] font-extrabold text-amber-700 bg-white border border-amber-200 px-2 py-0.5 rounded-lg shrink-0">Enable</span>
                </button>
              )}

              {/* Quick KPI Strip */}
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-2xl bg-white border border-slate-200 p-3 text-center">
                  <p className="text-lg font-black text-blue-700 tabular-nums">{stats.received_count || 0}</p>
                  <p className="text-[10px] font-bold text-slate-500 uppercase">Received</p>
                </div>
                <div className="rounded-2xl bg-white border border-slate-200 p-3 text-center">
                  <p className="text-lg font-black text-indigo-700 tabular-nums">{stats.on_process_count || 0}</p>
                  <p className="text-[10px] font-bold text-slate-500 uppercase">In Process</p>
                </div>
                <div className="rounded-2xl bg-white border border-slate-200 p-3 text-center">
                  <p className="text-lg font-black text-emerald-700 tabular-nums">{stats.ready_count || 0}</p>
                  <p className="text-[10px] font-bold text-slate-500 uppercase">Ready OTP</p>
                </div>
              </div>

              {/* Filter + Test Alarm */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex gap-1.5 overflow-x-auto pb-1">
                  {[
                    { id: 'all', label: 'All' },
                    { id: 'SENT', label: 'New' },
                    { id: 'ON_PROCESS', label: 'Process' },
                    { id: 'READY', label: 'Ready' },
                    { id: 'PICKED_UP', label: 'Done' },
                  ].map((f) => (
                    <button
                      key={f.id}
                      onClick={() => setOrderFilter(f.id as any)}
                      className={`shrink-0 px-3 py-1 rounded-full text-[11px] font-bold border ${
                        orderFilter === f.id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => { orderAlarm.testOnce(); showToast('Order alarm chime tested!'); }}
                  className="shrink-0 p-2 rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-blue-600"
                  title="Test order alarm sound"
                >
                  <BellRing className="w-4 h-4" />
                </button>
              </div>

              {/* Orders Queue */}
              <div className="space-y-3">
                {filteredOrders.length === 0 ? (
                  <div className="rounded-2xl bg-white border border-slate-200 p-8 text-center">
                    <Inbox className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                    <p className="text-sm font-bold text-slate-700">Queue is clear</p>
                    <p className="text-xs text-slate-500 mt-1">New paid orders will trigger a looping alarm instantly.</p>
                  </div>
                ) : (
                  filteredOrders.map((ord) => (
                    <div key={ord.id} className={`rounded-2xl bg-white border p-4 shadow-sm space-y-3 ${
                      ord.status === 'SENT' ? 'border-blue-400 ring-1 ring-blue-100' : 'border-slate-200'
                    }`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-extrabold text-slate-900">{ord.order_code}</span>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              ord.status === 'SENT' ? 'bg-blue-50 text-blue-700'
                              : ord.status === 'ON_PROCESS' ? 'bg-indigo-50 text-indigo-700'
                              : ord.status === 'READY' ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-slate-100 text-slate-600'
                            }`}>
                              {ord.status === 'SENT' ? 'RECEIVED' : ord.status.replace('_', ' ')}
                            </span>
                          </div>
                          <p className="text-xs font-bold text-slate-800 mt-1 truncate">{ord.customer?.name} · {ord.customer?.phone}</p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-sm font-extrabold text-emerald-700">{fmtMoney(ord.provider_payout_paise)}</p>
                          <p className="text-[10px] text-slate-400">Net (-{fmtMoney(ord.commission_paise)} fee)</p>
                        </div>
                      </div>

                      {/* PDF & Spec Card */}
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <FileText className="w-4 h-4 text-blue-600 shrink-0" />
                            <span className="text-xs font-bold text-slate-800 truncate">{ord.pdf_name}</span>
                          </div>
                          <a href={fileUrl(ord.pdf_file_id)} target="_blank" rel="noreferrer" className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[10px] font-bold hover:bg-blue-700">
                            Open PDF <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                        <p className="text-[11px] text-slate-600 font-medium">
                          {ord.page_count} pg × {ord.copies} copy = <strong>{ord.total_pages} pg</strong> · {PRINT_TYPE_LABELS[ord.print_type]} · {ord.paper_size} ({ord.orientation})
                        </p>
                        {(ord.binding_type !== 'none' || ord.lamination || ord.custom_services?.length > 0) && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {ord.binding_type !== 'none' && (
                              <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold capitalize">{ord.binding_type} Binding</span>
                            )}
                            {ord.lamination && (
                              <span className="px-2 py-0.5 rounded bg-purple-50 text-purple-700 text-[10px] font-bold">Lamination</span>
                            )}
                            {ord.custom_services?.map((c: any) => (
                              <span key={c.id} className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 text-[10px] font-bold">{c.name}</span>
                            ))}
                          </div>
                        )}
                        {ord.notes && (
                          <p className="text-[11px] text-slate-700 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 mt-1">
                            "{ord.notes}"
                          </p>
                        )}
                      </div>

                      {/* Voice Note Player */}
                      {ord.voice_file_id && (
                        <div className="rounded-xl bg-indigo-50/70 border border-indigo-200 p-2.5 flex items-center gap-2">
                          <Volume2 className="w-4 h-4 text-indigo-600 shrink-0" />
                          <audio controls src={fileUrl(ord.voice_file_id)} className="h-8 flex-1" />
                        </div>
                      )}

                      {/* Status Action Buttons */}
                      {ord.status === 'SENT' && (
                        <div className="grid grid-cols-2 gap-2">
                          <button onClick={() => updateOrderStatus(ord.id, 'ON_PROCESS')} className="py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold">
                            Start Processing
                          </button>
                          <button onClick={() => updateOrderStatus(ord.id, 'READY')} className="py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold">
                            Mark Ready + OTP
                          </button>
                        </div>
                      )}

                      {ord.status === 'ON_PROCESS' && (
                        <button onClick={() => updateOrderStatus(ord.id, 'READY')} className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold">
                          Mark Ready &amp; Generate Pickup OTP
                        </button>
                      )}

                      {/* Pickup OTP Verification */}
                      {ord.status === 'READY' && (
                        <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 space-y-2">
                          <p className="text-[11px] font-bold text-emerald-800 flex items-center gap-1.5">
                            <KeyRound className="w-3.5 h-3.5" /> Enter Customer's 4-Digit Pickup OTP
                          </p>
                          <div className="flex gap-2">
                            <input
                              maxLength={4}
                              inputMode="numeric"
                              value={otpInputs[ord.id] || ''}
                              onChange={(e) => setOtpInputs((prev) => ({ ...prev, [ord.id]: e.target.value.replace(/\D/g, '') }))}
                              placeholder="••••"
                              className="flex-1 px-3 py-2 rounded-xl border border-emerald-300 bg-white text-center font-black text-lg tracking-[0.3em] tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-500"
                            />
                            <button
                              disabled={otpBusy === ord.id}
                              onClick={() => verifyOtp(ord.id)}
                              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold"
                            >
                              {otpBusy === ord.id ? '...' : 'Verify'}
                            </button>
                          </div>
                          {ord.otp_failed_attempts > 0 && (
                            <p className="text-[10px] font-semibold text-red-600">{ord.otp_failed_attempts}/5 failed attempts</p>
                          )}
                        </div>
                      )}

                      {ord.status === 'PICKED_UP' && (
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
                          <ShieldCheck className="w-4 h-4 text-emerald-600" /> Verified &amp; Completed • {fmtTime(ord.otp_verified_at)}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </>
          )}

          {/* SERVICES & PRICING TAB */}
          {tab === 'pricing' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-extrabold text-slate-900">Pricing &amp; Services</h2>
                  <p className="text-[11px] text-slate-500">Strictly enforced within Admin min/max caps</p>
                </div>
                <button onClick={() => fetchAll()} className="p-2 rounded-xl bg-white border border-slate-200 text-slate-500">
                  <RefreshCw className="w-4 h-4" />
                </button>
              </div>

              {!isShop && (
                <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-3.5 text-xs text-emerald-900 flex items-start gap-2.5">
                  <Lock className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
                  <div>
                    <p className="font-bold">Printer Owner Mode (Print-Only)</p>
                    <p className="text-[11px] opacity-85 mt-0.5">Binding, lamination, and custom "+ Add More" services are restricted to full-service Print Shops.</p>
                  </div>
                </div>
              )}

              <div className="rounded-2xl bg-white border border-slate-200 divide-y divide-slate-100 overflow-hidden">
                {services.map((s) => {
                  const d = priceDraft[s.key] || { enabled: s.enabled, rupees: (s.price_paise / 100).toFixed(2) };
                  return (
                    <div key={s.key} className="p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={d.enabled}
                            onChange={(e) => setPriceDraft((prev) => ({ ...prev, [s.key]: { ...d, enabled: e.target.checked } }))}
                            className="w-4 h-4 accent-emerald-600 rounded"
                          />
                          <span className="text-xs font-extrabold text-slate-900 truncate">{s.label}</span>
                        </div>
                        <p className="text-[10px] text-slate-500 mt-1 pl-6">
                          Limit: {fmtMoney(s.min_price_paise)} – {fmtMoney(s.max_price_paise)} ({s.unit})
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="text-xs font-bold text-slate-400">₹</span>
                        <input
                          type="number"
                          step="0.25"
                          value={d.rupees}
                          onChange={(e) => setPriceDraft((prev) => ({ ...prev, [s.key]: { ...d, rupees: e.target.value } }))}
                          className="w-20 px-2.5 py-2 rounded-xl border border-slate-300 text-xs font-extrabold text-right tabular-nums"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <button
                disabled={savingPrices}
                onClick={savePricing}
                className="w-full py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-extrabold shadow"
              >
                {savingPrices ? 'Validating Limits...' : 'Save Prices & Services'}
              </button>

              {/* PRINT SHOP ONLY: + Add More Custom Services */}
              {isShop && (
                <div className="space-y-3 pt-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-900">Custom Services</h3>
                      <p className="text-[11px] text-slate-500">Admin reviews &amp; approves before customers see them</p>
                    </div>
                    <button
                      onClick={() => setShowAddCustom(true)}
                      className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-extrabold flex items-center gap-1 shadow"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add More
                    </button>
                  </div>

                  {customServices.length === 0 ? (
                    <div className="rounded-2xl bg-white border border-slate-200 p-5 text-center text-xs text-slate-500">
                      Add hard binding, passport photos, glossy prints, etc.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {customServices.map((cs) => (
                        <div key={cs.id} className="rounded-2xl bg-white border border-slate-200 p-3.5 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="text-xs font-extrabold text-slate-900">{cs.name}</p>
                              <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold uppercase ${
                                cs.status === 'approved' ? 'bg-emerald-50 text-emerald-700'
                                : cs.status === 'rejected' ? 'bg-red-50 text-red-700'
                                : 'bg-amber-50 text-amber-700'
                              }`}>
                                {cs.status}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 mt-0.5">{fmtMoney(cs.price_paise)} • {cs.unit}</p>
                            {cs.admin_note && <p className="text-[10px] text-slate-400 italic mt-0.5">Admin: {cs.admin_note}</p>}
                          </div>
                          <button onClick={() => deleteCustomService(cs.id)} className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* EARNINGS TAB */}
          {tab === 'earnings' && (
            <div className="space-y-4">
              <div className="rounded-3xl bg-slate-950 text-white p-5 space-y-3 shadow-lg">
                <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">Net Earnings (After ₹0.25/page fee)</p>
                <p className="text-3xl font-black tabular-nums">{fmtMoney(stats.net_earnings_paise)}</p>
                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-white/10 text-[11px]">
                  <div>
                    <p className="text-slate-400">Gross</p>
                    <p className="font-bold">{fmtMoney(stats.gross_revenue_paise)}</p>
                  </div>
                  <div>
                    <p className="text-slate-400">Commission</p>
                    <p className="font-bold text-amber-400">-{fmtMoney(stats.commission_deducted_paise)}</p>
                  </div>
                  <div>
                    <p className="text-slate-400">Pages</p>
                    <p className="font-bold">{stats.total_pages || 0}</p>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl bg-white border border-slate-200 p-4 space-y-2.5">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">Settlement Payout History</h3>
                {payouts.length === 0 ? (
                  <p className="text-xs text-slate-400 py-3 text-center">No settlements processed yet.</p>
                ) : (
                  payouts.map((py) => (
                    <div key={py.id} className="flex items-center justify-between py-2.5 border-b border-slate-100 last:border-0 text-xs">
                      <div>
                        <p className="font-bold text-slate-900">{py.period_label}</p>
                        <p className="text-[10px] text-slate-500">{py.orders_count} orders · {py.total_pages} pages · {py.utr_reference}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-extrabold text-emerald-700">{fmtMoney(py.net_payout_paise)}</p>
                        <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700">{py.status}</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* PROFILE TAB */}
          {tab === 'profile' && (
            <div className="space-y-4">
              <div className="rounded-2xl bg-slate-950 text-white p-5 flex items-center gap-3.5">
                <div className={`w-12 h-12 rounded-2xl grid place-items-center text-white ${isShop ? 'bg-blue-600' : 'bg-emerald-600'}`}>
                  {isShop ? <Store className="w-6 h-6" /> : <Laptop className="w-6 h-6" />}
                </div>
                <div className="min-w-0">
                  <p className="font-extrabold text-base truncate">{user.name}</p>
                  <p className="text-xs text-slate-300">{user.phone}</p>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 mt-0.5">
                    {isShop ? 'Full-Service Print Shop' : 'Printer Owner (Print Only)'}
                  </p>
                </div>
              </div>

              <form onSubmit={saveProfile} className="rounded-2xl bg-white border border-slate-200 p-4 space-y-3">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">{isShop ? 'Shop Name' : 'Owner Name'}</label>
                  <input value={profName} onChange={(e) => setProfName(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Address</label>
                  <input value={profAddr} onChange={(e) => setProfAddr(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">College / School (Optional)</label>
                  <input value={profCollege} onChange={(e) => setProfCollege(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Payout UPI ID</label>
                  <input value={profUpi} onChange={(e) => setProfUpi(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm" />
                </div>
                <button className="w-full py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700">Save Profile</button>
              </form>

              <button
                onClick={() => { orderAlarm.stop(); setToken(null); setUser(null); }}
                className="w-full py-3 rounded-2xl bg-white border border-red-200 text-red-600 text-xs font-bold flex items-center justify-center gap-2 hover:bg-red-50"
              >
                <LogOut className="w-4 h-4" /> Sign Out
              </button>
            </div>
          )}
        </main>

        {/* Bottom Nav */}
        <nav className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[440px] bg-white/95 backdrop-blur-md border-t border-slate-200 px-3 py-2 flex items-center justify-around z-30">
          {[
            { id: 'orders', icon: Inbox, label: 'Orders', badge: (stats.received_count || 0) },
            { id: 'pricing', icon: Settings2, label: 'Services' },
            { id: 'earnings', icon: Wallet, label: 'Earnings' },
            { id: 'profile', icon: IndianRupee, label: 'Profile' },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id as any)}
                className={`relative flex flex-col items-center gap-0.5 px-4 py-1.5 rounded-xl transition ${
                  active ? 'text-emerald-700 bg-emerald-50' : 'text-slate-500'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-bold">{item.label}</span>
                {item.badge ? (
                  <span className="absolute top-0.5 right-2 w-4 h-4 rounded-full bg-red-600 text-white text-[9px] font-extrabold grid place-items-center">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* Add Custom Service Modal (Print Shop ONLY) */}
        {showAddCustom && isShop && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
            <form onSubmit={addCustomService} className="w-full max-w-[420px] bg-white rounded-t-3xl sm:rounded-3xl p-5 space-y-3 shadow-2xl">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-extrabold text-slate-900">+ Add Custom Service</h3>
                <button type="button" onClick={() => setShowAddCustom(false)} className="text-xs font-bold text-slate-500">Close</button>
              </div>
              <p className="text-[11px] text-slate-500">
                Global limit: {fmtMoney(customLimit.min_price_paise)} – {fmtMoney(customLimit.max_price_paise)}. Requires Admin approval.
              </p>
              <input required value={newCsName} onChange={(e) => setNewCsName(e.target.value)} placeholder="Service name (e.g. Hard Binding)" className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm" />
              <textarea rows={2} value={newCsDesc} onChange={(e) => setNewCsDesc(e.target.value)} placeholder="Short description (optional)" className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs" />
              <div className="grid grid-cols-2 gap-2">
                <input required type="number" step="0.5" value={newCsPrice} onChange={(e) => setNewCsPrice(e.target.value)} placeholder="Price (₹)" className="px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-bold" />
                <select value={newCsUnit} onChange={(e) => setNewCsUnit(e.target.value)} className="px-3 py-2.5 rounded-xl border border-slate-300 text-xs font-bold">
                  <option>per job</option>
                  <option>per copy</option>
                  <option>per sheet</option>
                  <option>per pack</option>
                </select>
              </div>
              <button disabled={addingCs} className="w-full py-3 rounded-xl bg-blue-600 text-white text-xs font-extrabold">
                {addingCs ? 'Submitting...' : 'Submit for Admin Approval'}
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}

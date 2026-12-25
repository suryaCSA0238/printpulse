import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Printer, MapPin, Upload, FileText, ChevronRight, Home, Package, User,
  Sparkles, CheckCircle2, Clock, ShieldCheck, Store, Laptop, LocateFixed,
  Plus, Minus, Volume2, ArrowLeft, LogOut, RefreshCw, AlertCircle, Lock,
  ExternalLink, Star, Filter, KeyRound,
} from 'lucide-react';
import { api, getToken, setToken, fmtMoney, fmtDist, fmtTime, fileUrl, connectWs } from './api';
import VoiceRecorder from './VoiceRecorder';
import UpiCheckoutModal from './UpiCheckoutModal';

const BANNER_GRADIENTS: Record<string, string> = {
  indigo: 'from-blue-700 via-indigo-700 to-slate-900',
  emerald: 'from-emerald-700 via-teal-700 to-slate-900',
  amber: 'from-amber-600 via-orange-600 to-slate-900',
  rose: 'from-rose-600 via-pink-700 to-slate-900',
  slate: 'from-slate-800 via-slate-900 to-black',
};

const PRINT_TYPE_LABELS: Record<string, string> = {
  bw_single: 'B&W Single',
  bw_double: 'B&W Double',
  color_single: 'Color Single',
  color_double: 'Color Double',
};

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; cls: string }> = {
    AWAITING_PAYMENT: { label: 'Payment Pending', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
    SENT: { label: 'Sent to Provider', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
    ON_PROCESS: { label: 'On Process', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
    READY: { label: 'Ready to Pick', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    PICKED_UP: { label: 'Picked Up', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
    CANCELLED: { label: 'Cancelled / Refunded', cls: 'bg-red-50 text-red-700 border-red-200' },
  };
  const info = map[status] || { label: status, cls: 'bg-slate-100 text-slate-600 border-slate-200' };
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${info.cls}`}>
      {info.label}
    </span>
  );
}

export default function App() {
  const [user, setUser] = useState<any>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);

  // Auth form state
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authErr, setAuthErr] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [collegeName, setCollegeName] = useState('');
  const [signupLoc, setSignupLoc] = useState<{ lat: number | null; lng: number | null; label: string }>({
    lat: null,
    lng: null,
    label: 'Tap Detect for GPS location',
  });

  // App state
  const [tab, setTab] = useState<'home' | 'order' | 'orders' | 'profile'>('home');
  const [banners, setBanners] = useState<any[]>([]);
  const [bannerIdx, setBannerIdx] = useState(0);
  const [providers, setProviders] = useState<any[]>([]);
  const [providerFilter, setProviderFilter] = useState<'all' | 'print_shop' | 'printer_owner'>('all');
  const [includeOffline, setIncludeOffline] = useState(false);
  const [orders, setOrders] = useState<any[]>([]);
  const [toast, setToast] = useState<{ msg: string; type?: 'ok' | 'err' } | null>(null);
  const [loc, setLoc] = useState<{ lat: number; lng: number; label: string }>({ lat: 13.0285, lng: 80.0159, label: 'Set GPS Location' });
  const [showLocPicker, setShowLocPicker] = useState(false);

  // New Order wizard state
  const [pdfFile, setPdfFile] = useState<{ id: string; original_name: string; page_count: number; size_bytes: number } | null>(null);
  const [pdfUploading, setPdfUploading] = useState(false);
  const [selectedProviderId, setSelectedProviderId] = useState<number | null>(null);
  const [printType, setPrintType] = useState<'bw_single' | 'bw_double' | 'color_single' | 'color_double'>('bw_single');
  const [copies, setCopies] = useState(1);
  const [paperSize, setPaperSize] = useState<'A4' | 'A3' | 'Letter' | 'Legal'>('A4');
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('portrait');
  const [pageRange, setPageRange] = useState('All');
  const [bindingType, setBindingType] = useState<'none' | 'spiral' | 'soft'>('none');
  const [lamination, setLamination] = useState(false);
  const [customIds, setCustomIds] = useState<number[]>([]);
  const [notes, setNotes] = useState('');
  const [voiceFile, setVoiceFile] = useState<{ id: string; duration_sec: number } | null>(null);
  const [quote, setQuote] = useState<any>(null);
  const [quoteErr, setQuoteErr] = useState('');
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [checkoutData, setCheckoutData] = useState<{ order: any; razorpay: any } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Profile edit state
  const [profName, setProfName] = useState('');
  const [profCollege, setProfCollege] = useState('');
  const [profUpi, setProfUpi] = useState('');
  const [profSaving, setProfSaving] = useState(false);

  const showToast = useCallback((msg: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3200);
  }, []);

  const fetchData = useCallback(async (u = user) => {
    if (!u) return;
    try {
      const [bRes, pRes, oRes] = await Promise.all([
        api('/api/customer/banners'),
        api(`/api/customer/providers?lat=${loc.lat}&lng=${loc.lng}&includeOffline=${includeOffline}&type=${providerFilter}`),
        api('/api/customer/orders'),
      ]);
      setBanners(bRes.banners || []);
      setProviders(pRes.providers || []);
      setOrders(oRes.orders || []);
    } catch (err: any) {
      showToast(err.message, 'err');
    }
  }, [user, loc.lat, loc.lng, includeOffline, providerFilter, showToast]);

  // Restore session
  useEffect(() => {
    const token = getToken();
    if (!token) {
      setAuthLoading(false);
      return;
    }
    api('/api/auth/me')
      .then((res) => {
        if (res.user.role !== 'customer') {
          setToken(null);
          return;
        }
        setUser(res.user);
        setProfName(res.user.name);
        setProfCollege(res.user.college_name || '');
        setProfUpi(res.user.upi_id || '');
        if (res.user.lat && res.user.lng) {
          setLoc({ lat: res.user.lat, lng: res.user.lng, label: 'Current GPS' });
        }
      })
      .catch(() => setToken(null))
      .finally(() => setAuthLoading(false));
  }, []);

  useEffect(() => {
    if (user) fetchData(user);
  }, [user, loc.lat, loc.lng, includeOffline, providerFilter, fetchData]);

  // Auto-rotate banners
  useEffect(() => {
    if (banners.length <= 1) return;
    const t = setInterval(() => setBannerIdx((i) => (i + 1) % banners.length), 5000);
    return () => clearInterval(t);
  }, [banners.length]);

  // Register PWA Service Worker for OS push notifications
  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/customer/sw.js').catch(() => {});
    }
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  }, []);

  // Real-time WebSocket sync
  useEffect(() => {
    if (!user) return;
    return connectWs(
      getToken(),
      (ev) => {
        if (['provider:status_changed', 'pricing:updated', 'service:updated', 'banner:updated'].includes(ev.type)) {
          fetchData(user);
          if (ev.type === 'provider:status_changed' && ev.payload?.providerId === selectedProviderId && !ev.payload?.isOnline) {
            showToast('Selected provider just went offline. Please pick another.', 'err');
          }
        }
        if (ev.type === 'order:updated' || ev.type === 'otp:generated') {
          fetchData(user);
          if (ev.type === 'otp:generated') {
            const msg = `Order ${ev.payload.orderCode} is Ready! Pickup OTP generated.`;
            showToast(msg);
            if ('Notification' in window && Notification.permission === 'granted') {
              new Notification('PrintPulse — Ready to Pick Up!', { body: msg });
            }
          } else if (ev.type === 'order:updated' && ev.payload?.status === 'ON_PROCESS') {
            showToast(`Order ${ev.payload.orderCode} is now printing!`);
            if ('Notification' in window && Notification.permission === 'granted') {
              new Notification('PrintPulse — Printing Started', { body: `Order ${ev.payload.orderCode} is On Process.` });
            }
          }
        }
        if (ev.type === 'account:suspended' && ev.payload?.suspended) {
          setToken(null);
          setUser(null);
          showToast('Your account was suspended by admin.', 'err');
        }
      },
      setWsConnected
    );
  }, [user, fetchData, showToast, selectedProviderId]);

  const selectedProvider = providers.find((p) => p.id === selectedProviderId) || providers.find((p) => p.is_online) || null;

  // Keep selections valid when switching between Print Shop and Printer Owner
  useEffect(() => {
    if (!selectedProvider) return;
    const availablePrintKeys = selectedProvider.prices
      .filter((pr: any) => pr.category === 'print')
      .map((pr: any) => pr.service_key);
    if (availablePrintKeys.length > 0 && !availablePrintKeys.includes(printType)) {
      setPrintType(availablePrintKeys[0]);
    }
    if (selectedProvider.role === 'printer_owner') {
      setBindingType('none');
      setLamination(false);
      setCustomIds([]);
    }
  }, [selectedProvider, printType]);

  // Live server-side quote calculation
  useEffect(() => {
    if (!pdfFile || !selectedProvider) {
      setQuote(null);
      setQuoteErr('');
      return;
    }
    let cancelled = false;
    api('/api/customer/quote', {
      method: 'POST',
      body: JSON.stringify({
        provider_id: selectedProvider.id,
        pdf_file_id: pdfFile.id,
        copies,
        print_type: printType,
        binding_type: bindingType,
        lamination,
        custom_service_ids: customIds,
      }),
    })
      .then((res) => {
        if (!cancelled) {
          setQuote(res.quote);
          setQuoteErr('');
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setQuote(null);
          setQuoteErr(err.message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [pdfFile, selectedProvider, copies, printType, bindingType, lamination, customIds]);

  const detectGps = (forSignup = false) => {
    if (!navigator.geolocation) {
      showToast('Browser GPS unavailable — choose a campus zone.', 'err');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const next = { lat: pos.coords.latitude, lng: pos.coords.longitude, label: 'Live GPS' };
        if (forSignup) setSignupLoc(next);
        else {
          setLoc(next);
          api('/api/auth/profile', { method: 'PATCH', body: JSON.stringify({ lat: next.lat, lng: next.lng }) }).catch(() => {});
          showToast('Updated GPS location!');
        }
      },
      () => showToast('GPS denied — select a campus landmark instead.', 'err'),
      { timeout: 6000 }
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
          ? { phone, password, expectedRole: 'customer' }
          : {
              role: 'customer',
              name,
              phone,
              password,
              college_name: collegeName,
              lat: signupLoc.lat,
              lng: signupLoc.lng,
            };
      const res = await api(endpoint, { method: 'POST', body: JSON.stringify(body) });
      setToken(res.token);
      setUser(res.user);
      setProfName(res.user.name);
      setProfCollege(res.user.college_name || '');
      setProfUpi(res.user.upi_id || '');
      if (res.user.lat && res.user.lng) setLoc({ lat: res.user.lat, lng: res.user.lng, label: 'Current GPS' });
    } catch (err: any) {
      setAuthErr(err.message);
    } finally {
      setAuthBusy(false);
    }
  };

  const handlePdfUpload = async (file: File) => {
    setPdfUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await api('/api/customer/upload/pdf', { method: 'POST', body: fd });
      setPdfFile(res.file);
      showToast(`Uploaded ${res.file.original_name} (${res.file.page_count} pages)`);
    } catch (err: any) {
      showToast(err.message, 'err');
    } finally {
      setPdfUploading(false);
    }
  };

  const handleCreateOrder = async () => {
    if (!pdfFile || !selectedProvider) return;
    setCreatingOrder(true);
    try {
      const res = await api('/api/customer/orders', {
        method: 'POST',
        body: JSON.stringify({
          provider_id: selectedProvider.id,
          pdf_file_id: pdfFile.id,
          copies,
          print_type: printType,
          paper_size: paperSize,
          orientation,
          page_range: pageRange || 'All',
          binding_type: bindingType,
          lamination,
          custom_service_ids: customIds,
          notes,
          voice_file_id: voiceFile?.id || null,
          lat: loc.lat,
          lng: loc.lng,
        }),
      });
      setCheckoutData({ order: res.order, razorpay: res.razorpay });
    } catch (err: any) {
      showToast(err.message, 'err');
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleCompletePayment = async (simulate: 'success' | 'fail', upiVpa: string) => {
    if (!checkoutData) return;
    try {
      await api(`/api/customer/orders/${checkoutData.order.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({ simulate, upi_vpa: upiVpa }),
      });
      setCheckoutData(null);
      setPdfFile(null);
      setVoiceFile(null);
      setNotes('');
      setCustomIds([]);
      setBindingType('none');
      setLamination(false);
      setCopies(1);
      await fetchData();
      setTab('orders');
      showToast('Payment successful! Order sent to provider.');
    } catch (err: any) {
      await fetchData();
      throw err;
    }
  };

  const retryFailedOrder = (ord: any) => {
    setCheckoutData({
      order: ord,
      razorpay: { gateway: { mode: 'razorpay_upi_sandbox' } },
    });
  };

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfSaving(true);
    try {
      const res = await api('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name: profName, college_name: profCollege, upi_id: profUpi }),
      });
      setUser(res.user);
      showToast('Profile saved!');
    } catch (err: any) {
      showToast(err.message, 'err');
    } finally {
      setProfSaving(false);
    }
  };

  const logout = () => {
    setToken(null);
    setUser(null);
    setTab('home');
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100">
        <div className="flex flex-col items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-blue-600 text-white grid place-items-center shadow-lg">
            <Printer className="w-6 h-6 animate-pulse" />
          </div>
          <p className="text-xs font-semibold text-slate-500">Loading PrintPulse...</p>
        </div>
      </div>
    );
  }

  // AUTH SCREEN
  if (!user) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-100 via-blue-50/40 to-slate-200 flex items-center justify-center p-0 sm:p-6">
        <div className="w-full max-w-[430px] min-h-screen sm:min-h-[760px] bg-white sm:rounded-[34px] sm:shadow-2xl sm:border border-slate-200 flex flex-col overflow-hidden">
          <div className="bg-slate-950 text-white px-6 pt-10 pb-8 relative overflow-hidden">
            <div className="absolute -right-10 -top-10 w-44 h-44 rounded-full bg-blue-600/25 blur-2xl" />
            <div className="flex items-center gap-2.5 mb-5 relative">
              <div className="w-10 h-10 rounded-2xl bg-blue-600 grid place-items-center shadow-lg shadow-blue-600/30">
                <Printer className="w-5 h-5" />
              </div>
              <div>
                <p className="font-extrabold text-lg tracking-tight leading-none">PrintPulse</p>
                <p className="text-[11px] text-blue-300 font-semibold mt-0.5">Customer Mobile App</p>
              </div>
            </div>
            <h1 className="text-2xl font-extrabold tracking-tight leading-snug relative">
              Print in minutes.<br />Pick up with OTP.
            </h1>
            <p className="text-xs text-slate-300 mt-2 relative leading-relaxed">
              Upload PDFs, compare nearby Print Shops &amp; Campus Printer Owners, send voice notes, and pay with UPI.
            </p>
          </div>

          <div className="p-6 flex-1 flex flex-col">
            <div className="grid grid-cols-2 bg-slate-100 p-1 rounded-xl mb-5">
              <button
                onClick={() => { setAuthMode('login'); setAuthErr(''); }}
                className={`py-2 rounded-lg text-xs font-bold transition ${authMode === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}
              >
                Sign In
              </button>
              <button
                onClick={() => { setAuthMode('signup'); setAuthErr(''); }}
                className={`py-2 rounded-lg text-xs font-bold transition ${authMode === 'signup' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}
              >
                Create Account
              </button>
            </div>

            <form onSubmit={handleAuth} className="space-y-3.5 flex-1">
              {authMode === 'signup' && (
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Full Name</label>
                  <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Your full name" className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none" />
                </div>
              )}

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Phone Number</label>
                <input required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="10-digit mobile number" className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none" />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Password</label>
                <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Minimum 6 characters" className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none" />
              </div>

              {authMode === 'signup' && (
                <>
                  <div>
                    <label className="text-xs font-semibold text-slate-700 block mb-1">College Name <span className="text-slate-400 font-normal">(optional)</span></label>
                    <input value={collegeName} onChange={(e) => setCollegeName(e.target.value)} placeholder="Your college or school" className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-500 focus:outline-none" />
                  </div>
                  <div className="rounded-xl bg-blue-50 border border-blue-100 p-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] font-bold text-blue-800">GPS Location</p>
                      <p className="text-[11px] text-blue-600 truncate">
                        {signupLoc.lat != null && signupLoc.lng != null
                          ? `${signupLoc.label} (${signupLoc.lat.toFixed(4)}, ${signupLoc.lng.toFixed(4)})`
                          : signupLoc.label}
                      </p>
                    </div>
                    <button type="button" onClick={() => detectGps(true)} className="shrink-0 px-2.5 py-1.5 rounded-lg bg-white border border-blue-200 text-blue-700 text-[11px] font-bold flex items-center gap-1">
                      <LocateFixed className="w-3.5 h-3.5" /> Detect
                    </button>
                  </div>
                </>
              )}

              {authErr && (
                <div className="flex items-start gap-2 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl p-3">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{authErr}</span>
                </div>
              )}

              <button disabled={authBusy} className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm shadow-lg shadow-blue-600/20 transition disabled:opacity-60">
                {authBusy ? 'Please wait...' : authMode === 'login' ? 'Sign In' : 'Sign Up & Start Printing'}
              </button>
            </form>

            <div className="mt-5 pt-4 border-t border-slate-100">
              <p className="text-center text-[11px] text-slate-400">
                Provider or Admin? <a href="/provider/" className="text-blue-600 font-semibold">Provider App</a> · <a href="/admin/" className="text-blue-600 font-semibold">Admin Console</a>
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const activeBanner = banners[bannerIdx];
  const readyOrdersCount = orders.filter((o) => o.status === 'READY').length;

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

        {/* Top Header */}
        <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200/80 px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-600 text-white grid place-items-center shadow-sm shrink-0">
              <Printer className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-extrabold text-sm tracking-tight text-slate-900">PrintPulse</span>
                <span className={`w-2 h-2 rounded-full ${wsConnected ? 'bg-emerald-500' : 'bg-amber-400'}`} title={wsConnected ? 'Live sync active' : 'Reconnecting'} />
              </div>
              <button onClick={() => setShowLocPicker(true)} className="flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-blue-600 truncate max-w-[200px]">
                <MapPin className="w-3 h-3 text-blue-600 shrink-0" />
                <span className="truncate">{loc.label}</span>
              </button>
            </div>
          </div>
          <button onClick={() => fetchData()} className="p-2 rounded-xl hover:bg-slate-100 text-slate-500" title="Refresh">
            <RefreshCw className="w-4 h-4" />
          </button>
        </header>

        {/* Main Scroll Content */}
        <main className="flex-1 overflow-y-auto pb-24 px-4 pt-4 space-y-4">
          {/* HOME TAB */}
          {tab === 'home' && (
            <>
              {/* Admin-Managed Ad Banner Carousel */}
              {activeBanner && (
                <div
                  onClick={() => api(`/api/customer/banners/${activeBanner.id}/click`, { method: 'POST' }).catch(() => {})}
                  className={`rounded-3xl p-5 text-white bg-gradient-to-br ${BANNER_GRADIENTS[activeBanner.theme] || BANNER_GRADIENTS.indigo} shadow-lg relative overflow-hidden cursor-pointer`}
                >
                  <div className="absolute -right-8 -bottom-10 w-36 h-36 rounded-full bg-white/10 blur-xl" />
                  {activeBanner.badge_text && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/20 text-[10px] font-bold tracking-wider uppercase mb-2.5">
                      <Sparkles className="w-3 h-3" /> {activeBanner.badge_text}
                    </span>
                  )}
                  <h2 className="text-lg font-extrabold tracking-tight leading-snug">{activeBanner.title}</h2>
                  <p className="text-xs text-white/80 mt-1.5 leading-relaxed pr-4">{activeBanner.subtitle}</p>
                  <div className="mt-4 flex items-center justify-between">
                    <button
                      onClick={(e) => { e.stopPropagation(); setTab('order'); }}
                      className="px-4 py-2 rounded-xl bg-white text-slate-900 text-xs font-extrabold shadow hover:bg-slate-50 transition"
                    >
                      {activeBanner.cta_label || 'Print Now'} →
                    </button>
                    {banners.length > 1 && (
                      <div className="flex gap-1.5">
                        {banners.map((_, idx) => (
                          <button
                            key={idx}
                            onClick={(e) => { e.stopPropagation(); setBannerIdx(idx); }}
                            className={`h-1.5 rounded-full transition-all ${idx === bannerIdx ? 'w-5 bg-white' : 'w-1.5 bg-white/40'}`}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Quick Print CTA */}
              <button
                onClick={() => setTab('order')}
                className="w-full rounded-2xl bg-white border border-slate-200 p-4 flex items-center justify-between shadow-sm hover:border-blue-400 hover:shadow-md transition text-left"
              >
                <div className="flex items-center gap-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 grid place-items-center shrink-0">
                    <Upload className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="text-sm font-extrabold text-slate-900">Upload PDF &amp; Print</p>
                    <p className="text-[11px] text-slate-500 mt-0.5">Auto page count • Voice note • Instant UPI</p>
                  </div>
                </div>
                <ChevronRight className="w-5 h-5 text-slate-400" />
              </button>

              {/* Filter Bar */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-extrabold text-slate-900">Nearby Providers</h3>
                  <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 cursor-pointer">
                    <input type="checkbox" checked={includeOffline} onChange={(e) => setIncludeOffline(e.target.checked)} className="rounded accent-blue-600" />
                    Show offline
                  </label>
                </div>
                <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                  {[
                    { id: 'all', label: 'All Nearby' },
                    { id: 'print_shop', label: 'Print Shops' },
                    { id: 'printer_owner', label: 'Printer Owners' },
                  ].map((f) => (
                    <button
                      key={f.id}
                      onClick={() => setProviderFilter(f.id as any)}
                      className={`shrink-0 px-3.5 py-1.5 rounded-full text-xs font-bold border transition ${
                        providerFilter === f.id
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Providers List */}
              <div className="space-y-3">
                {providers.length === 0 && (
                  <div className="rounded-2xl bg-white border border-slate-200 p-8 text-center">
                    <Filter className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                    <p className="text-sm font-bold text-slate-700">No providers online right now</p>
                    <p className="text-xs text-slate-500 mt-1">Toggle "Show offline" or switch filter above.</p>
                  </div>
                )}

                {providers.map((p) => {
                  const isShop = p.role === 'print_shop';
                  const hasBinding = p.prices.some((x: any) => x.service_key === 'spiral_binding' || x.service_key === 'soft_binding');
                  const hasLam = p.prices.some((x: any) => x.service_key === 'lamination');
                  return (
                    <div
                      key={p.id}
                      onClick={() => {
                        if (!p.is_online) return showToast('This provider is currently offline.', 'err');
                        setSelectedProviderId(p.id);
                        setTab('order');
                      }}
                      className={`rounded-2xl bg-white border p-4 shadow-sm transition cursor-pointer ${
                        p.is_online ? 'border-slate-200 hover:border-blue-400 hover:shadow-md' : 'border-slate-200/70 opacity-65'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <div className={`w-11 h-11 rounded-2xl grid place-items-center shrink-0 ${isShop ? 'bg-blue-50 text-blue-700' : 'bg-emerald-50 text-emerald-700'}`}>
                            {isShop ? <Store className="w-5 h-5" /> : <Laptop className="w-5 h-5" />}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <p className="text-sm font-extrabold text-slate-900 truncate">{p.name}</p>
                            </div>
                            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                              <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wide ${
                                isShop ? 'bg-blue-50 text-blue-700' : 'bg-emerald-50 text-emerald-700'
                              }`}>
                                {isShop ? 'Print Shop' : 'Printer Owner • Print Only'}
                              </span>
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500">
                                <span className={`w-1.5 h-1.5 rounded-full ${p.is_online ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                                {p.is_online ? 'Online' : 'Offline'}
                              </span>
                            </div>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-extrabold text-slate-900">{fmtDist(p.distance_km)}</p>
                          <p className="text-[10px] font-semibold text-slate-400 mt-0.5">~{p.eta_minutes} min</p>
                        </div>
                      </div>

                      <p className="text-[11px] text-slate-500 mt-2.5 flex items-center gap-1 truncate">
                        <MapPin className="w-3 h-3 shrink-0 text-slate-400" /> {p.address}
                      </p>

                      <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {p.starting_price_paise != null && (
                            <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 text-[11px] font-bold">
                              From {fmtMoney(p.starting_price_paise)}/pg
                            </span>
                          )}
                          {isShop && hasBinding && <span className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 text-[10px] font-semibold">Binding</span>}
                          {isShop && hasLam && <span className="px-2 py-0.5 rounded-md bg-purple-50 text-purple-700 text-[10px] font-semibold">Lamination</span>}
                          {isShop && p.custom_services?.length > 0 && (
                            <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 text-[10px] font-semibold">
                              +{p.custom_services.length} custom
                            </span>
                          )}
                        </div>
                        <span className="inline-flex items-center gap-0.5 text-[11px] font-bold text-slate-700 shrink-0">
                          <Star className="w-3 h-3 fill-amber-400 text-amber-400" /> {p.rating}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* NEW ORDER FLOW */}
          {tab === 'order' && (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <button onClick={() => setTab('home')} className="p-2 rounded-xl bg-white border border-slate-200 text-slate-600">
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div>
                  <h2 className="text-base font-extrabold text-slate-900">Create Print Order</h2>
                  <p className="text-[11px] text-slate-500">Server verifies page count, limits &amp; UPI payment</p>
                </div>
              </div>

              {/* Step 1: Upload PDF */}
              <div className="rounded-2xl bg-white border border-slate-200 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-slate-900 uppercase tracking-wider">1. Upload PDF Document</span>
                  {pdfFile && <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">{pdfFile.page_count} pages detected</span>}
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handlePdfUpload(f);
                    e.target.value = '';
                  }}
                />

                {!pdfFile ? (
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    disabled={pdfUploading}
                    className="w-full rounded-2xl border-2 border-dashed border-slate-300 hover:border-blue-500 hover:bg-blue-50/40 p-6 flex flex-col items-center gap-2 transition"
                  >
                    <div className="w-11 h-11 rounded-2xl bg-blue-50 text-blue-600 grid place-items-center">
                      <Upload className="w-5 h-5" />
                    </div>
                    <p className="text-xs font-bold text-slate-800">{pdfUploading ? 'Reading PDF pages...' : 'Tap to choose a PDF file'}</p>
                    <p className="text-[11px] text-slate-400">Auto page count • Up to 30 MB</p>
                  </button>
                ) : (
                  <div className="rounded-xl bg-blue-50/70 border border-blue-200 p-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <FileText className="w-8 h-8 text-blue-600 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 truncate">{pdfFile.original_name}</p>
                        <p className="text-[11px] text-slate-600">{pdfFile.page_count} pages • {(pdfFile.size_bytes / 1024).toFixed(0)} KB</p>
                      </div>
                    </div>
                    <button onClick={() => setPdfFile(null)} className="text-[11px] font-bold text-blue-700 hover:underline shrink-0">Change</button>
                  </div>
                )}
              </div>

              {/* Step 2: Choose Provider */}
              <div className="rounded-2xl bg-white border border-slate-200 p-4 space-y-2.5">
                <span className="text-xs font-extrabold text-slate-900 uppercase tracking-wider block">2. Choose Online Provider</span>
                <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
                  {providers.filter((p) => p.is_online).map((p) => {
                    const active = selectedProvider?.id === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSelectedProviderId(p.id)}
                        className={`w-full text-left p-3 rounded-xl border transition flex items-center justify-between gap-2 ${
                          active ? 'border-blue-600 bg-blue-50/60 ring-1 ring-blue-600' : 'border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-extrabold text-slate-900 truncate">{p.name}</p>
                          <p className="text-[10px] font-semibold text-slate-500 mt-0.5">
                            {p.role === 'print_shop' ? 'Full-Service Shop' : 'Printer Owner (Print Only)'} • {fmtDist(p.distance_km)}
                          </p>
                        </div>
                        <span className="text-xs font-extrabold text-blue-700 shrink-0">
                          {p.starting_price_paise != null ? `${fmtMoney(p.starting_price_paise)}/pg` : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Step 3: Customize based on provider offerings */}
              {selectedProvider && (
                <div className="rounded-2xl bg-white border border-slate-200 p-4 space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold text-slate-900 uppercase tracking-wider">3. Print Customization</span>
                    <span className="text-[10px] font-bold text-slate-500">
                      {selectedProvider.role === 'print_shop' ? 'Full-Service Menu' : 'Print-Only Menu'}
                    </span>
                  </div>

                  {/* Print Type Grid */}
                  <div className="grid grid-cols-2 gap-2">
                    {selectedProvider.prices
                      .filter((pr: any) => pr.category === 'print')
                      .map((pr: any) => (
                        <button
                          key={pr.service_key}
                          type="button"
                          onClick={() => setPrintType(pr.service_key)}
                          className={`p-2.5 rounded-xl border text-left transition ${
                            printType === pr.service_key
                              ? 'border-blue-600 bg-blue-50 text-blue-800'
                              : 'border-slate-200 bg-white text-slate-700'
                          }`}
                        >
                          <p className="text-xs font-bold">{PRINT_TYPE_LABELS[pr.service_key] || pr.label}</p>
                          <p className="text-[11px] font-semibold opacity-75">{fmtMoney(pr.price_paise)} / page</p>
                        </button>
                      ))}
                  </div>

                  {/* Copies & Page Range */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-semibold text-slate-600 block mb-1">Copies</label>
                      <div className="flex items-center justify-between border border-slate-200 rounded-xl p-1 bg-slate-50">
                        <button type="button" onClick={() => setCopies((c) => Math.max(1, c - 1))} className="w-8 h-8 rounded-lg bg-white border border-slate-200 grid place-items-center"><Minus className="w-3.5 h-3.5" /></button>
                        <span className="text-sm font-extrabold tabular-nums">{copies}</span>
                        <button type="button" onClick={() => setCopies((c) => Math.min(200, c + 1))} className="w-8 h-8 rounded-lg bg-white border border-slate-200 grid place-items-center"><Plus className="w-3.5 h-3.5" /></button>
                      </div>
                    </div>
                    <div>
                      <label className="text-[11px] font-semibold text-slate-600 block mb-1">Paper &amp; Range</label>
                      <div className="flex gap-1.5">
                        <select value={paperSize} onChange={(e) => setPaperSize(e.target.value as any)} className="px-2 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold flex-1">
                          <option>A4</option><option>A3</option><option>Letter</option><option>Legal</option>
                        </select>
                        <input value={pageRange} onChange={(e) => setPageRange(e.target.value)} placeholder="All" className="w-14 px-2 py-2 rounded-xl border border-slate-200 text-xs text-center font-semibold" />
                      </div>
                    </div>
                  </div>

                  {/* Orientation */}
                  <div className="flex gap-2">
                    {(['portrait', 'landscape'] as const).map((o) => (
                      <button
                        key={o}
                        type="button"
                        onClick={() => setOrientation(o)}
                        className={`flex-1 py-2 rounded-xl border text-xs font-bold capitalize ${
                          orientation === o ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 text-slate-600'
                        }`}
                      >
                        {o}
                      </button>
                    ))}
                  </div>

                  {/* Print Shop Add-ons (Hidden strictly for Printer Owners) */}
                  {selectedProvider.role === 'print_shop' ? (
                    <div className="space-y-3 pt-2 border-t border-slate-100">
                      <div>
                        <p className="text-[11px] font-bold text-slate-700 mb-1.5">Binding</p>
                        <div className="grid grid-cols-3 gap-2">
                          <button type="button" onClick={() => setBindingType('none')} className={`py-2 px-2 rounded-xl border text-[11px] font-bold ${bindingType === 'none' ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-600'}`}>None</button>
                          {selectedProvider.prices.find((x: any) => x.service_key === 'spiral_binding') && (
                            <button type="button" onClick={() => setBindingType('spiral')} className={`py-2 px-1 rounded-xl border text-[11px] font-bold ${bindingType === 'spiral' ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-600'}`}>
                              Spiral ({fmtMoney(selectedProvider.prices.find((x: any) => x.service_key === 'spiral_binding').price_paise)})
                            </button>
                          )}
                          {selectedProvider.prices.find((x: any) => x.service_key === 'soft_binding') && (
                            <button type="button" onClick={() => setBindingType('soft')} className={`py-2 px-1 rounded-xl border text-[11px] font-bold ${bindingType === 'soft' ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-slate-200 text-slate-600'}`}>
                              Soft ({fmtMoney(selectedProvider.prices.find((x: any) => x.service_key === 'soft_binding').price_paise)})
                            </button>
                          )}
                        </div>
                      </div>

                      {selectedProvider.prices.find((x: any) => x.service_key === 'lamination') && (
                        <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-50">
                          <div>
                            <p className="text-xs font-bold text-slate-800">Thermal Lamination</p>
                            <p className="text-[11px] text-slate-500">{fmtMoney(selectedProvider.prices.find((x: any) => x.service_key === 'lamination').price_paise)} per copy</p>
                          </div>
                          <input type="checkbox" checked={lamination} onChange={(e) => setLamination(e.target.checked)} className="w-4 h-4 accent-blue-600" />
                        </label>
                      )}

                      {selectedProvider.custom_services?.length > 0 && (
                        <div className="space-y-1.5">
                          <p className="text-[11px] font-bold text-slate-700">Shop Custom Services</p>
                          {selectedProvider.custom_services.map((cs: any) => {
                            const checked = customIds.includes(cs.id);
                            return (
                              <label key={cs.id} className={`flex items-center justify-between p-2.5 rounded-xl border cursor-pointer ${checked ? 'border-blue-500 bg-blue-50/40' : 'border-slate-200'}`}>
                                <div className="min-w-0 pr-2">
                                  <p className="text-xs font-bold text-slate-800 truncate">{cs.name}</p>
                                  <p className="text-[10px] text-slate-500">{fmtMoney(cs.price_paise)} • {cs.unit}</p>
                                </div>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setCustomIds((prev) =>
                                      checked ? prev.filter((id) => id !== cs.id) : [...prev, cs.id]
                                    )
                                  }
                                  className="w-4 h-4 accent-blue-600 shrink-0"
                                />
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-[11px] text-emerald-800 font-medium">
                      Printer Owner offers print-only service (no binding, lamination, or custom add-ons).
                    </div>
                  )}

                  {/* Text Notes & Voice Message */}
                  <div>
                    <label className="text-[11px] font-semibold text-slate-600 block mb-1">Instructions / Notes (Optional)</label>
                    <textarea
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="e.g. Use blue spiral coil, skip blank page 4..."
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs focus:ring-2 focus:ring-blue-500 focus:outline-none"
                    />
                  </div>

                  <VoiceRecorder existing={voiceFile} onUploaded={setVoiceFile} />
                </div>
              )}

              {/* Step 4: Live Price Summary & Pay CTA */}
              {quote && (
                <div className="rounded-2xl bg-slate-950 text-white p-4 space-y-2.5 shadow-lg">
                  <div className="flex justify-between text-xs text-slate-300">
                    <span>Printing ({pdfFile?.page_count} pg × {copies} copy)</span>
                    <span className="font-semibold text-white">{fmtMoney(quote.printSubtotalPaise)}</span>
                  </div>
                  {quote.servicesSubtotalPaise > 0 && (
                    <div className="flex justify-between text-xs text-slate-300">
                      <span>Binding / Add-ons</span>
                      <span className="font-semibold text-white">{fmtMoney(quote.servicesSubtotalPaise)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Platform fee (included in total)</span>
                    <span>₹0.25/pg ({fmtMoney(quote.commissionPaise)})</span>
                  </div>
                  <div className="border-t border-white/15 pt-2.5 flex items-center justify-between">
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-blue-300 font-bold">Total Payable</p>
                      <p className="text-2xl font-extrabold tabular-nums">{fmtMoney(quote.totalAmountPaise)}</p>
                    </div>
                    <button
                      disabled={creatingOrder}
                      onClick={handleCreateOrder}
                      className="px-5 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold shadow-lg shadow-blue-600/30 transition disabled:opacity-60"
                    >
                      {creatingOrder ? 'Preparing...' : 'Pay via UPI →'}
                    </button>
                  </div>
                </div>
              )}

              {quoteErr && (
                <div className="rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-700 font-semibold">{quoteErr}</div>
              )}
            </div>
          )}

          {/* LIVE ORDERS & PICKUP OTP TAB */}
          {tab === 'orders' && (
            <div className="space-y-3.5">
              <h2 className="text-base font-extrabold text-slate-900">Your Print Orders</h2>
              {orders.length === 0 ? (
                <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center">
                  <Package className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                  <p className="text-sm font-bold text-slate-700">No orders yet</p>
                  <p className="text-xs text-slate-500 mt-1">Upload a PDF to send your first print job.</p>
                  <button onClick={() => setTab('order')} className="mt-4 px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold">New Order</button>
                </div>
              ) : (
                orders.map((ord) => {
                  const steps = ['SENT', 'ON_PROCESS', 'READY', 'PICKED_UP'];
                  const currentStepIdx = steps.indexOf(ord.status);
                  return (
                    <div key={ord.id} className="rounded-2xl bg-white border border-slate-200 p-4 shadow-sm space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-extrabold text-slate-900">{ord.order_code}</span>
                            <StatusBadge status={ord.status} />
                          </div>
                          <p className="text-xs font-semibold text-slate-700 mt-1 truncate">{ord.pdf_name}</p>
                          <p className="text-[11px] text-slate-500">
                            {ord.provider?.name} • {ord.total_pages} pages • {PRINT_TYPE_LABELS[ord.print_type]}
                          </p>
                        </div>
                        <span className="text-sm font-extrabold text-slate-900 shrink-0">{fmtMoney(ord.total_amount_paise)}</span>
                      </div>

                      {/* 3-Stage Live Tracker */}
                      {ord.payment_status === 'paid' && ord.status !== 'CANCELLED' && (
                        <div className="pt-1">
                          <div className="grid grid-cols-3 gap-1">
                            {[
                              { key: 'SENT', label: 'Sent' },
                              { key: 'ON_PROCESS', label: 'On Process' },
                              { key: 'READY', label: 'Ready to Pick' },
                            ].map((s, idx) => {
                              const done = currentStepIdx >= idx;
                              return (
                                <div key={s.key} className="space-y-1">
                                  <div className={`h-1.5 rounded-full transition-colors ${done ? (ord.status === 'READY' || ord.status === 'PICKED_UP' ? 'bg-emerald-500' : 'bg-blue-600') : 'bg-slate-200'}`} />
                                  <p className={`text-[10px] font-bold text-center ${done ? 'text-slate-800' : 'text-slate-400'}`}>{s.label}</p>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* SECURE PICKUP OTP VAULT (ONLY WHEN READY!) */}
                      {ord.status === 'READY' && ord.pickup_otp && (
                        <div className="rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 text-white p-3.5 flex items-center justify-between shadow-md">
                          <div>
                            <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-100 flex items-center gap-1">
                              <KeyRound className="w-3.5 h-3.5" /> Pickup OTP Ready
                            </p>
                            <p className="text-[11px] text-emerald-50 mt-0.5">Show this code to collect prints</p>
                          </div>
                          <div className="px-4 py-2 rounded-xl bg-white text-emerald-800 text-2xl font-black tracking-[0.22em] tabular-nums shadow">
                            {ord.pickup_otp}
                          </div>
                        </div>
                      )}

                      {ord.status === 'PICKED_UP' && (
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 bg-slate-50 rounded-xl px-3 py-2">
                          <ShieldCheck className="w-4 h-4 text-emerald-600" /> OTP verified &amp; picked up • {fmtTime(ord.otp_verified_at)}
                        </div>
                      )}

                      {ord.payment_status === 'failed' && (
                        <div className="rounded-xl bg-red-50 border border-red-200 p-3 flex items-center justify-between gap-2">
                          <p className="text-[11px] text-red-700 font-semibold">UPI payment failed</p>
                          <button onClick={() => retryFailedOrder(ord)} className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-[11px] font-bold">Retry UPI</button>
                        </div>
                      )}

                      <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-[11px]">
                        <span className="text-slate-400 flex items-center gap-1"><Clock className="w-3 h-3" /> {fmtTime(ord.created_at)}</span>
                        <div className="flex items-center gap-3">
                          {ord.voice_file_id && (
                            <span className="inline-flex items-center gap-1 text-indigo-600 font-semibold">
                              <Volume2 className="w-3.5 h-3.5" /> Voice Note
                            </span>
                          )}
                          <a href={fileUrl(ord.pdf_file_id)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-600 font-bold hover:underline">
                            PDF <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* PROFILE TAB */}
          {tab === 'profile' && (
            <div className="space-y-4">
              <div className="rounded-2xl bg-slate-950 text-white p-5 flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-2xl bg-blue-600 text-lg font-extrabold grid place-items-center">
                  {user.name.slice(0, 1).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <p className="font-extrabold text-base truncate">{user.name}</p>
                  <p className="text-xs text-slate-300">{user.phone}</p>
                  {user.college_name && <p className="text-[11px] text-blue-300 truncate mt-0.5">{user.college_name}</p>}
                </div>
              </div>

              <form onSubmit={saveProfile} className="rounded-2xl bg-white border border-slate-200 p-4 space-y-3">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">Account Details</h3>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Full Name</label>
                  <input value={profName} onChange={(e) => setProfName(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm" />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">College Name</label>
                  <input value={profCollege} onChange={(e) => setProfCollege(e.target.value)} placeholder="Optional" className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm" />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Default UPI ID</label>
                  <input value={profUpi} onChange={(e) => setProfUpi(e.target.value)} placeholder="name@okaxis" className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm" />
                </div>
                <button disabled={profSaving} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-xs font-bold hover:bg-blue-700">
                  {profSaving ? 'Saving...' : 'Save Changes'}
                </button>
              </form>

              <button onClick={logout} className="w-full py-3 rounded-2xl bg-white border border-red-200 text-red-600 text-xs font-bold flex items-center justify-center gap-2 hover:bg-red-50">
                <LogOut className="w-4 h-4" /> Sign Out
              </button>

              <div className="flex items-center justify-center gap-2 text-[11px] text-slate-400">
                <Lock className="w-3 h-3" /> Secured by PrintPulse Real-Time Engine
              </div>
            </div>
          )}
        </main>

        {/* Bottom Mobile Tab Bar */}
        <nav className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[440px] bg-white/95 backdrop-blur-md border-t border-slate-200 px-3 py-2 flex items-center justify-around z-30">
          {[
            { id: 'home', icon: Home, label: 'Home' },
            { id: 'order', icon: Upload, label: 'Print' },
            { id: 'orders', icon: Package, label: 'Orders', badge: readyOrdersCount },
            { id: 'profile', icon: User, label: 'Profile' },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id as any)}
                className={`relative flex flex-col items-center gap-0.5 px-4 py-1.5 rounded-xl transition ${
                  active ? 'text-blue-600 bg-blue-50/70' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-bold">{item.label}</span>
                {item.badge ? (
                  <span className="absolute top-0.5 right-2 w-4 h-4 rounded-full bg-emerald-600 text-white text-[9px] font-extrabold grid place-items-center">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* GPS Location Modal */}
        {showLocPicker && (
          <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
            <div className="w-full max-w-[420px] bg-white rounded-t-3xl sm:rounded-3xl p-5 space-y-3 shadow-2xl">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-extrabold text-slate-900">Update Your GPS Location</h3>
                <button onClick={() => setShowLocPicker(false)} className="text-xs font-bold text-slate-500">Close</button>
              </div>
              <button
                onClick={() => { detectGps(false); setShowLocPicker(false); }}
                className="w-full py-3 rounded-xl bg-blue-600 text-white text-xs font-bold flex items-center justify-center gap-2"
              >
                <LocateFixed className="w-4 h-4" /> Detect Current GPS Location
              </button>
              <p className="text-[11px] text-slate-500 text-center">
                Current coordinates: {loc.lat.toFixed(4)}, {loc.lng.toFixed(4)}
              </p>
            </div>
          </div>
        )}

        {/* Razorpay UPI Checkout Modal */}
        {checkoutData && (
          <UpiCheckoutModal
            order={checkoutData.order}
            razorpay={checkoutData.razorpay}
            defaultVpa={user.upi_id || 'student@okaxis'}
            onPay={handleCompletePayment}
            onClose={() => setCheckoutData(null)}
          />
        )}
      </div>
    </div>
  );
}

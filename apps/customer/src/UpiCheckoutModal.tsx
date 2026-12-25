import React, { useState } from 'react';
import { ShieldCheck, Smartphone, X, CheckCircle2, AlertTriangle, Loader2 } from 'lucide-react';
import { fmtMoney } from './api';

interface Props {
  order: any;
  razorpay: any;
  defaultVpa?: string;
  onPay: (simulate: 'success' | 'fail', vpa: string) => Promise<void>;
  onClose: () => void;
}

export default function UpiCheckoutModal({ order, razorpay, defaultVpa = 'student@okaxis', onPay, onClose }: Props) {
  const [vpa, setVpa] = useState(defaultVpa);
  const [selectedApp, setSelectedApp] = useState('GPay');
  const [busy, setBusy] = useState<'success' | 'fail' | null>(null);
  const [err, setErr] = useState('');

  const handlePay = async (mode: 'success' | 'fail') => {
    setErr('');
    setBusy(mode);
    try {
      await onPay(mode, vpa.trim() || 'customer@okaxis');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/60 backdrop-blur-sm p-0 sm:p-4">
      <div className="w-full max-w-[420px] bg-white rounded-t-3xl sm:rounded-3xl overflow-hidden shadow-2xl border border-slate-200 animate-in">
        {/* Razorpay-inspired Header */}
        <div className="bg-slate-950 text-white px-5 py-4 flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-md bg-blue-600 flex items-center justify-center text-xs font-extrabold">P</span>
              <span className="font-bold text-sm tracking-tight">Razorpay UPI Checkout</span>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Order {order.order_code} • {razorpay?.gateway?.mode === 'razorpay_live' ? 'Live Razorpay UPI' : 'UPI Payment'}
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-full hover:bg-white/10 text-slate-300">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-center justify-between bg-blue-50 border border-blue-100 rounded-2xl px-4 py-3">
            <div>
              <p className="text-[11px] font-semibold text-blue-700 uppercase tracking-wider">Amount Payable</p>
              <p className="text-2xl font-extrabold text-slate-900 tabular-nums">{fmtMoney(order.total_amount_paise)}</p>
            </div>
            <div className="text-right">
              <p className="text-[11px] text-slate-500">{order.total_pages} total pages</p>
              <p className="text-[11px] font-medium text-emerald-700 flex items-center justify-end gap-1 mt-0.5">
                <ShieldCheck className="w-3.5 h-3.5" /> Verified Escrow
              </p>
            </div>
          </div>

          <div>
            <p className="text-xs font-semibold text-slate-700 mb-2">Select UPI App</p>
            <div className="grid grid-cols-3 gap-2">
              {['GPay', 'PhonePe', 'Paytm'].map((app) => (
                <button
                  key={app}
                  type="button"
                  onClick={() => setSelectedApp(app)}
                  className={`py-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition ${
                    selectedApp === app
                      ? 'border-blue-600 bg-blue-50 text-blue-700'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" /> {app}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">UPI ID (VPA)</label>
            <input
              value={vpa}
              onChange={(e) => setVpa(e.target.value)}
              placeholder="name@okaxis"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {err && (
            <div className="flex items-start gap-2 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl p-3">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{err}</span>
            </div>
          )}

          <button
            disabled={busy !== null}
            onClick={() => handlePay('success')}
            className="w-full py-3.5 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-blue-600/20 transition disabled:opacity-60"
          >
            {busy === 'success' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
            Pay {fmtMoney(order.total_amount_paise)} via {selectedApp}
          </button>
        </div>
      </div>
    </div>
  );
}

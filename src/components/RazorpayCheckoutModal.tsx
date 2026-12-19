import React, { useState } from 'react';
import { CreditCard, Lock, ShieldCheck, Smartphone, Building2, X, AlertCircle } from 'lucide-react';
import { apiRequest, formatINR } from '../lib/api';

export interface RazorpaySessionPayload {
  kind: 'normal' | 'preorder';
  internalId: string;
  amount: number;
  razorpayOrderId: string;
  gatewayMode: 'live' | 'test_simulator';
  keyId: string | null;
  itemLabel: string;
  customer: { name: string; email: string; contact: string };
}

interface RazorpayCheckoutModalProps {
  session: RazorpaySessionPayload;
  onVerified: (result: unknown) => void;
  onFailedOrCancelled: (reason: 'failed' | 'cancelled', message: string) => void;
  onClose: () => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

export const RazorpayCheckoutModal: React.FC<RazorpayCheckoutModalProps> = ({
  session,
  onVerified,
  onFailedOrCancelled,
  onClose,
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<'upi' | 'card' | 'netbanking'>('upi');

  const isPreOrder = session.kind === 'preorder';

  const verifyWithBackend = async (payload: {
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
    paid_amount: number;
  }) => {
    if (isPreOrder) {
      return apiRequest('/api/preorders/verify-payment', {
        method: 'POST',
        body: JSON.stringify({
          pre_order_internal_id: session.internalId,
          ...payload,
        }),
      });
    }
    return apiRequest('/api/orders/verify-payment', {
      method: 'POST',
      body: JSON.stringify({
        order_internal_id: session.internalId,
        ...payload,
      }),
    });
  };

  const reportFailure = async (reason: 'failed' | 'cancelled') => {
    const endpoint = isPreOrder ? '/api/preorders/payment-failed' : '/api/orders/payment-failed';
    const body = isPreOrder
      ? { pre_order_internal_id: session.internalId, reason }
      : { order_internal_id: session.internalId, reason };
    try {
      await apiRequest(endpoint, { method: 'POST', body: JSON.stringify(body) });
    } catch {
      // Proceed to surface clear status
    }
  };

  const handleLiveRazorpay = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!window.Razorpay) {
        await new Promise<void>((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'https://checkout.razorpay.com/v1/checkout.js';
          script.onload = () => resolve();
          script.onerror = () => reject(new Error('Could not load Razorpay Checkout script.'));
          document.body.appendChild(script);
        });
      }
      const rzp = new window.Razorpay!({
        key: session.keyId,
        amount: Math.round(session.amount * 100),
        currency: 'INR',
        name: 'FreshHarvest Market',
        description: isPreOrder ? `Full Pre-Order Payment: ${session.itemLabel}` : session.itemLabel,
        order_id: session.razorpayOrderId,
        prefill: session.customer,
        theme: { color: '#15803d' },
        handler: async (resp: {
          razorpay_order_id: string;
          razorpay_payment_id: string;
          razorpay_signature: string;
        }) => {
          try {
            const verified = await verifyWithBackend({
              razorpay_order_id: resp.razorpay_order_id,
              razorpay_payment_id: resp.razorpay_payment_id,
              razorpay_signature: resp.razorpay_signature,
              paid_amount: session.amount,
            });
            onVerified(verified);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Backend verification failed.');
            setBusy(false);
          }
        },
        modal: {
          ondismiss: async () => {
            await reportFailure('cancelled');
            onFailedOrCancelled(
              'cancelled',
              isPreOrder
                ? 'Payment was cancelled. Your pre-order is NOT confirmed and will not enter preparation.'
                : 'Payment was cancelled. No stock has been deducted.'
            );
          },
        },
      });
      rzp.open();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to open Razorpay Checkout.');
      setBusy(false);
    }
  };

  const handleSimulatedOutcome = async (outcome: 'success' | 'failed' | 'cancelled') => {
    setBusy(true);
    setError(null);
    try {
      if (outcome !== 'success') {
        await reportFailure(outcome);
        onFailedOrCancelled(
          outcome,
          outcome === 'cancelled'
            ? isPreOrder
              ? 'Payment cancelled. No confirmed Pre-Order ID was generated and preparation is blocked.'
              : 'Payment cancelled. Your order was not confirmed.'
            : isPreOrder
            ? 'Payment failed. No confirmed Pre-Order ID was generated. You may retry full payment.'
            : 'Payment failed. No stock was deducted. You may retry checkout.'
        );
        return;
      }

      // Server generates HMAC-SHA256 signed test payment payload, then we pass it through the exact same backend verification endpoint
      const sim = await apiRequest<{
        razorpay_order_id: string;
        razorpay_payment_id: string;
        razorpay_signature: string;
        paid_amount: number;
      }>('/api/payments/test-simulate-outcome', {
        method: 'POST',
        body: JSON.stringify({
          razorpay_order_id: session.razorpayOrderId,
          amount: session.amount,
          outcome: 'success',
        }),
      });

      const verified = await verifyWithBackend({
        razorpay_order_id: sim.razorpay_order_id,
        razorpay_payment_id: sim.razorpay_payment_id,
        razorpay_signature: sim.razorpay_signature,
        paid_amount: sim.paid_amount,
      });
      onVerified(verified);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment verification failed.');
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-100 bg-emerald-900 px-6 py-5 text-white">
          <div>
            <div className="flex items-center gap-2 text-xs text-emerald-200">
              <Lock className="h-3.5 w-3.5" />
              <span>{session.gatewayMode === 'live' ? 'Razorpay Checkout' : 'Razorpay Test Mode Simulator'}</span>
            </div>
            <h2 className="mt-1 font-display text-xl font-semibold">FreshHarvest Payment</h2>
            <p className="mt-0.5 font-mono text-xs text-emerald-200 tabular-nums">{session.razorpayOrderId}</p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleSimulatedOutcome('cancelled')}
            className="rounded-lg p-1 text-emerald-200 transition-colors hover:bg-white/10 hover:text-white"
            aria-label="Cancel payment"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-5 p-6">
          <div className="flex items-baseline justify-between border-b border-slate-100 pb-4">
            <div>
              <p className="text-xs text-slate-500">{session.itemLabel}</p>
              <p className="mt-0.5 text-sm font-medium text-slate-900">{session.customer.name}</p>
            </div>
            <div className="text-right">
              <p className="text-xs text-slate-500">{isPreOrder ? 'Full Payment (100%)' : 'Amount Payable'}</p>
              <p className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                {formatINR(session.amount)}
              </p>
            </div>
          </div>

          {isPreOrder && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-3 text-xs leading-relaxed text-emerald-900">
              <div className="flex items-center gap-1.5 font-semibold">
                <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0" />
                <span>100% Full Payment Required</span>
              </div>
              <p className="mt-1 text-emerald-800">
                Pre-orders are confirmed only after backend verification of the full booking amount. Partial advance, pay-at-pickup, and COD are not offered.
              </p>
            </div>
          )}

          {session.gatewayMode === 'test_simulator' && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              Live Razorpay keys are not set in environment secrets yet. This Test Mode panel runs full server-side HMAC-SHA256 signature and amount verification.
            </div>
          )}

          <div>
            <p className="mb-2 text-xs font-medium text-slate-600">Payment Method</p>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'upi' as const, label: 'UPI', icon: Smartphone },
                { id: 'card' as const, label: 'Card', icon: CreditCard },
                { id: 'netbanking' as const, label: 'NetBanking', icon: Building2 },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMethod(m.id)}
                  className={`flex flex-col items-center gap-1 rounded-lg border px-2 py-2.5 text-xs font-medium transition-colors ${
                    method === m.id
                      ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <m.icon className="h-4 w-4" />
                  <span>{m.label}</span>
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-800">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {session.gatewayMode === 'live' ? (
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handleLiveRazorpay}
                className="w-full rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-800 disabled:opacity-50"
              >
                {busy ? 'Opening Razorpay…' : `Pay ${formatINR(session.amount)} Securely`}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="w-full rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleSimulatedOutcome('success')}
                className="w-full rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-800 disabled:opacity-50"
              >
                {busy ? 'Verifying on server…' : `Verify & Pay Full ${formatINR(session.amount)}`}
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleSimulatedOutcome('failed')}
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                >
                  Simulate Failed
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleSimulatedOutcome('cancelled')}
                  className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  Cancel Payment
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

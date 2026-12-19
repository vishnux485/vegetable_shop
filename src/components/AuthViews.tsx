import React, { useEffect, useState } from 'react';
import { ArrowLeft, Eye, EyeOff, Leaf, Lock, ShieldCheck, Store, User } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import type { AuthSessionUser, UserRole } from '../types';

interface AuthViewProps {
  portal: UserRole;
  initialMode?: 'login' | 'register';
  onSuccess: (user: AuthSessionUser) => void;
  onBack: () => void;
  onSwitchPortal: (portal: UserRole) => void;
}

export const AuthView: React.FC<AuthViewProps> = ({
  portal,
  initialMode = 'login',
  onSuccess,
  onBack,
  onSwitchPortal,
}) => {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'admin-setup'>(
    portal === 'customer' ? initialMode : 'login'
  );
  const [fullName, setFullName] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [rememberEmail, setRememberEmail] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [adminSetupNeeded, setAdminSetupNeeded] = useState(false);

  useEffect(() => {
    setError(null);
    setInfo(null);
    if (portal !== 'customer' && mode === 'register') {
      setMode('login');
    }
    const savedEmail = localStorage.getItem(`fh_last_email_${portal}`);
    if (savedEmail) setEmail(savedEmail);

    if (portal === 'admin') {
      apiRequest<{ hasAdmin: boolean; adminSetupRequired: boolean }>('/api/auth/status')
        .then((s) => {
          setAdminSetupNeeded(s.adminSetupRequired);
          if (s.adminSetupRequired) setMode('admin-setup');
        })
        .catch(() => {});
    }
  }, [portal]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);

    if (mode === 'forgot') {
      setLoading(true);
      try {
        const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
          method: 'POST',
          body: JSON.stringify({ email }),
        });
        setInfo(res.message);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to process request.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (mode === 'register' || mode === 'admin-setup') {
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setLoading(true);
    try {
      let data: { token: string; user: AuthSessionUser };
      if (mode === 'admin-setup') {
        data = await apiRequest('/api/auth/admin-setup', {
          method: 'POST',
          body: JSON.stringify({
            full_name: fullName,
            email,
            mobile_number: mobile,
            password,
          }),
        });
      } else if (mode === 'register') {
        data = await apiRequest('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            full_name: fullName,
            mobile_number: mobile,
            email,
            password,
          }),
        });
      } else {
        data = await apiRequest('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password, portal }),
        });
      }

      if (rememberEmail && email.trim()) {
        localStorage.setItem(`fh_last_email_${portal}`, email.trim().toLowerCase());
      }
      setAuthToken(data.token);
      onSuccess(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const portalMeta = {
    customer: {
      title: mode === 'register' ? 'Create customer account' : 'Customer sign in',
      subtitle: 'Order fresh vegetables and manage advance harvest pre-orders.',
      icon: User,
      accent: 'text-emerald-700',
    },
    shopkeeper: {
      title: 'Shopkeeper sign in',
      subtitle: 'Prepare verified orders, search IDs, and confirm customer handovers.',
      icon: Store,
      accent: 'text-emerald-800',
    },
    admin: {
      title: mode === 'admin-setup' ? 'First-time admin setup' : 'Administrator sign in',
      subtitle:
        mode === 'admin-setup'
          ? 'Create the primary administrator account to unlock catalog, inventory, and reporting.'
          : 'Manage products, pre-order schedules, inventory, staff, and analytics.',
      icon: ShieldCheck,
      accent: 'text-slate-900',
    },
  }[portal];

  const Icon = portalMeta.icon;

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6 lg:flex lg:items-center lg:justify-center">
      <div className="mx-auto grid w-full max-w-4xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:grid-cols-12">
        {/* Left Editorial Panel */}
        <div className="relative hidden flex-col justify-between bg-emerald-900 p-10 text-white lg:col-span-5 lg:flex">
          <div>
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-200 transition-colors hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to storefront
            </button>
            <div className="mt-10 flex items-center gap-2">
              <Leaf className="h-6 w-6 text-emerald-300" />
              <span className="font-display text-xl font-bold tracking-tight">FreshHarvest</span>
            </div>
            <h2 className="mt-6 font-display text-3xl font-semibold leading-tight text-balance">
              Fresh produce from harvest table to pickup counter.
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-emerald-100/90">
              One connected system linking customer shopping, advance full-payment pre-orders, shopkeeper fulfillment, and admin inventory control.
            </p>
          </div>
          <div className="space-y-3 border-t border-white/15 pt-6 text-xs text-emerald-100/80">
            <div className="flex items-center gap-2">
              <Lock className="h-3.5 w-3.5 text-emerald-300" />
              <span>Role-protected access with server-verified sessions</span>
            </div>
            <p className="text-emerald-200/70">Switch portal</p>
            <div className="flex flex-wrap gap-3 text-xs font-medium">
              {(['customer', 'shopkeeper', 'admin'] as UserRole[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => onSwitchPortal(p)}
                  className={`capitalize underline-offset-4 transition-colors ${
                    portal === p ? 'text-white underline' : 'text-emerald-200/80 hover:text-white'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right Form Panel */}
        <div className="p-6 sm:p-10 lg:col-span-7">
          <div className="mb-6 flex items-center justify-between lg:hidden">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Storefront
            </button>
            <div className="flex gap-3 text-xs font-medium">
              {(['customer', 'shopkeeper', 'admin'] as UserRole[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => onSwitchPortal(p)}
                  className={`capitalize ${portal === p ? 'text-emerald-700 underline' : 'text-slate-500'}`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2.5 text-sm font-medium text-slate-500">
            <Icon className={`h-5 w-5 ${portalMeta.accent}`} />
            <span className="capitalize">{portal} portal</span>
          </div>
          <h1 className="mt-2 font-display text-2xl font-bold tracking-tight text-slate-900">
            {portalMeta.title}
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">{portalMeta.subtitle}</p>

          {portal === 'admin' && adminSetupNeeded && mode === 'admin-setup' && (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              No administrator account exists yet. Complete this one-time setup to claim the admin console; it locks permanently once submitted.
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {(mode === 'register' || mode === 'admin-setup') && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Full Name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Arun Kumar"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition-colors focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Mobile Number</label>
                  <input
                    type="tel"
                    required
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    placeholder="e.g. 9876543210"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition-colors focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100"
                  />
                </div>
              </>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Email Address</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition-colors focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100"
              />
            </div>

            {mode !== 'forgot' && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Password</label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={mode === 'admin-setup' ? 8 : 6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 pr-10 text-sm text-slate-900 outline-none transition-colors focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            )}

            {(mode === 'register' || mode === 'admin-setup') && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Confirm Password</label>
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition-colors focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100"
                />
              </div>
            )}

            {mode === 'login' && (
              <div className="flex items-center justify-between text-xs">
                <label className="flex items-center gap-2 text-slate-600">
                  <input
                    type="checkbox"
                    checked={rememberEmail}
                    onChange={(e) => setRememberEmail(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  Remember email
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setMode('forgot');
                    setError(null);
                    setInfo(null);
                  }}
                  className="font-medium text-emerald-700 hover:text-emerald-800"
                >
                  Forgot password?
                </button>
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
                {error}
              </div>
            )}
            {info && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
                {info}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-800 disabled:opacity-50"
            >
              {loading
                ? 'Please wait…'
                : mode === 'admin-setup'
                ? 'Create Admin Account'
                : mode === 'register'
                ? 'Create Account'
                : mode === 'forgot'
                ? 'Request Reset Instructions'
                : 'Sign In'}
            </button>
          </form>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-5 text-xs text-slate-600">
            {portal === 'customer' && mode === 'login' && (
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className="font-medium text-emerald-700 hover:text-emerald-800"
              >
                Create new customer account
              </button>
            )}
            {(mode === 'register' || mode === 'forgot') && (
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                  setInfo(null);
                }}
                className="font-medium text-emerald-700 hover:text-emerald-800"
              >
                Back to sign in
              </button>
            )}
            {portal === 'shopkeeper' && (
              <span className="text-slate-500">Shopkeeper accounts are created by the Admin.</span>
            )}
            {portal === 'admin' && !adminSetupNeeded && (
              <span className="text-slate-500">Protected administrator access.</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

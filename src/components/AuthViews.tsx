import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Leaf,
  Loader2,
  Lock,
  LogIn,
  ShieldCheck,
  Store,
  User,
} from 'lucide-react';
import { extractFriendlyError } from '../lib/firebase';
import {
  AdminRegistrationError,
  checkAdminUsernameAvailability,
  forgotPasswordByUsername,
  loginWithUsername,
  registerAdminAccount,
  registerCustomerWithUsername,
} from '../lib/firestoreService';
import type { AuthSessionUser, UserRole } from '../types';

export type AuthMode = 'login' | 'register' | 'register-admin';

interface AuthViewProps {
  portal: UserRole;
  initialMode?: AuthMode;
  onSuccess: (user: AuthSessionUser) => void;
  onBack: () => void;
  onSwitchPortal: (portal: UserRole) => void;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const USERNAME_PATTERN = /^[a-z0-9._-]{3,32}$/;

function getPasswordChecks(pw: string) {
  return [
    { label: 'At least 8 characters', ok: pw.length >= 8 },
    { label: 'Uppercase letter (A-Z)', ok: /[A-Z]/.test(pw) },
    { label: 'Lowercase letter (a-z)', ok: /[a-z]/.test(pw) },
    { label: 'Number (0-9)', ok: /\d/.test(pw) },
    { label: 'Special character (!@#$…)', ok: /[^A-Za-z0-9]/.test(pw) },
  ];
}

export const AuthView: React.FC<AuthViewProps> = ({
  portal,
  initialMode = 'login',
  onSuccess,
  onBack: _onBack,
  onSwitchPortal,
}) => {
  const resolveInitialMode = (p: UserRole, m: AuthMode): 'login' | 'register' | 'register-admin' => {
    if (p === 'admin' && m === 'register-admin') return 'register-admin';
    if (p === 'customer' && m === 'register') return 'register';
    return 'login';
  };

  const [mode, setMode] = useState<'login' | 'register' | 'register-admin' | 'forgot'>(
    resolveInitialMode(portal, initialMode)
  );
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [adminCode, setAdminCode] = useState('');
  const [rememberUsername, setRememberUsername] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [showAdminCode, setShowAdminCode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicateEmailPrompt, setDuplicateEmailPrompt] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const [usernameStatus, setUsernameStatus] = useState<
    | { state: 'idle' }
    | { state: 'checking' }
    | { state: 'available'; username: string; message: string }
    | { state: 'taken'; username: string; message: string }
    | { state: 'error'; message: string }
  >({ state: 'idle' });
  const submitLockRef = useRef(false);
  const usernameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setError(null);
    setInfo(null);
    setDuplicateEmailPrompt(false);
    setAdminCode('');
    setUsernameStatus({ state: 'idle' });
    if (portal === 'shopkeeper') {
      setMode('login');
    } else if (portal === 'admin' && mode === 'register') {
      setMode('login');
    } else if (portal === 'customer' && mode === 'register-admin') {
      setMode('login');
    }
    const savedUsername = localStorage.getItem(`sfc_last_username_${portal}`);
    if (savedUsername) setUsername(savedUsername);
  }, [portal]);

  const passwordChecks = getPasswordChecks(password);
  const isStrongPassword = passwordChecks.every((c) => c.ok);

  const switchToAdminLogin = () => {
    setMode('login');
    setError(null);
    setInfo(null);
    setDuplicateEmailPrompt(false);
    setUsernameStatus({ state: 'idle' });
    setAdminCode('');
    setPassword('');
    setConfirmPassword('');
  };

  const handleCheckAdminUsername = async () => {
    const cleaned = username.trim().toLowerCase();
    if (!USERNAME_PATTERN.test(cleaned) || cleaned.includes('..')) {
      setUsernameStatus({
        state: 'error',
        message:
          'Username must be 3–32 characters using lowercase letters, numbers, dot (.), hyphen (-), or underscore (_).',
      });
      return;
    }
    if (!adminCode.trim()) {
      setUsernameStatus({
        state: 'error',
        message: 'Enter your Admin Registration Code below first to check username availability.',
      });
      return;
    }
    setUsernameStatus({ state: 'checking' });
    try {
      const result = await checkAdminUsernameAvailability(cleaned, adminCode.trim());
      setUsernameStatus(
        result.available
          ? { state: 'available', username: result.username, message: result.message }
          : { state: 'taken', username: result.username, message: result.message }
      );
    } catch (err) {
      setUsernameStatus({
        state: 'error',
        message: extractFriendlyError(err, 'Could not verify username availability.'),
      });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || loading) return;
    setError(null);
    setInfo(null);
    setDuplicateEmailPrompt(false);

    if (mode === 'forgot') {
      const cleanedUser = username.trim().toLowerCase();
      if (!USERNAME_PATTERN.test(cleanedUser)) {
        setError('Please enter your username (3–32 characters: lowercase letters, numbers, ., -, or _).');
        return;
      }
      submitLockRef.current = true;
      setLoading(true);
      try {
        const msg = await forgotPasswordByUsername(cleanedUser);
        setInfo(msg);
      } catch (err) {
        setError(extractFriendlyError(err, 'Unable to process password reset request.'));
      } finally {
        submitLockRef.current = false;
        setLoading(false);
      }
      return;
    }

    if (mode === 'register-admin') {
      const trimmedName = fullName.trim();
      const trimmedUsername = username.trim().toLowerCase();
      const trimmedEmail = email.trim().toLowerCase();
      const trimmedPhone = mobile.trim();
      const phoneDigits = trimmedPhone.replace(/\D/g, '');

      if (trimmedName.length < 2) {
        setError('Please enter your full name (at least 2 characters).');
        return;
      }
      if (!USERNAME_PATTERN.test(trimmedUsername) || trimmedUsername.includes('..')) {
        setError(
          'Username must be 3–32 characters using only lowercase letters, numbers, dot (.), hyphen (-), or underscore (_), without consecutive dots.'
        );
        return;
      }
      if (usernameStatus.state === 'taken' && usernameStatus.username === trimmedUsername) {
        setError(usernameStatus.message);
        return;
      }
      if (!EMAIL_PATTERN.test(trimmedEmail)) {
        setError('Please enter a valid email address.');
        return;
      }
      if (phoneDigits.length < 10 || phoneDigits.length > 15) {
        setError('Please enter a valid phone number (10 to 15 digits).');
        return;
      }
      if (!isStrongPassword) {
        setError(
          'Password must be at least 8 characters and include uppercase, lowercase, a number, and a special character.'
        );
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      if (!adminCode.trim()) {
        setError('Admin Registration Code is required.');
        return;
      }

      submitLockRef.current = true;
      setLoading(true);
      try {
        // Validate username availability on the server before attempting registration
        const availability = await checkAdminUsernameAvailability(trimmedUsername, adminCode.trim());
        if (!availability.available) {
          setUsernameStatus({
            state: 'taken',
            username: availability.username,
            message: availability.message,
          });
          setError(availability.message);
          return;
        }
        setUsernameStatus({
          state: 'available',
          username: availability.username,
          message: availability.message,
        });

        const signedIn = await registerAdminAccount({
          fullName: trimmedName,
          username: trimmedUsername,
          email: trimmedEmail,
          phoneNumber: trimmedPhone,
          password,
          confirmPassword,
          adminRegistrationCode: adminCode.trim(),
        });
        setAdminCode('');
        if (rememberUsername && trimmedUsername) {
          localStorage.setItem('sfc_last_username_admin', trimmedUsername);
        }
        onSuccess(signedIn);
      } catch (err) {
        if (err instanceof AdminRegistrationError && err.code === 'USERNAME_TAKEN') {
          setUsernameStatus({
            state: 'taken',
            username: trimmedUsername,
            message: err.message,
          });
          setError(err.message);
        } else if (err instanceof AdminRegistrationError && (err.code === 'EMAIL_ALREADY_EXISTS' || err.status === 409)) {
          setDuplicateEmailPrompt(true);
          setError(err.message);
        } else {
          setError(extractFriendlyError(err, 'Unable to register administrator account.'));
        }
      } finally {
        submitLockRef.current = false;
        setLoading(false);
      }
      return;
    }

    if (mode === 'register') {
      const trimmedUser = username.trim().toLowerCase();
      const trimmedEmail = email.trim().toLowerCase();
      if (!USERNAME_PATTERN.test(trimmedUser) || trimmedUser.includes('..')) {
        setError('Username must be 3–32 characters using only lowercase letters, numbers, dot (.), hyphen (-), or underscore (_).');
        return;
      }
      if (!EMAIL_PATTERN.test(trimmedEmail)) {
        setError('Please enter a valid email address (for example: name@example.com).');
        return;
      }
      if (password.length < 6) {
        setError('Password must be at least 6 characters long.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    } else if (mode === 'login') {
      const trimmedUser = username.trim().toLowerCase();
      if (!trimmedUser || !password) {
        setError('Please enter both username and password.');
        return;
      }
    }

    submitLockRef.current = true;
    setLoading(true);
    try {
      let signedIn: AuthSessionUser;
      if (mode === 'register') {
        signedIn = await registerCustomerWithUsername({
          fullName: fullName.trim(),
          username: username.trim().toLowerCase(),
          mobileNumber: mobile.trim(),
          email: email.trim().toLowerCase(),
          password,
        });
      } else {
        signedIn = await loginWithUsername(username.trim().toLowerCase(), password, portal);
      }

      if (rememberUsername && username.trim()) {
        localStorage.setItem(`sfc_last_username_${portal}`, username.trim().toLowerCase());
      }
      onSuccess(signedIn);
    } catch (err) {
      setError(extractFriendlyError(err, 'Invalid username or password.'));
    } finally {
      submitLockRef.current = false;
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
      subtitle: 'Manage product stock, prepare confirmed orders, and handle handovers.',
      icon: Store,
      accent: 'text-emerald-800',
    },
    admin: {
      title: mode === 'register-admin' ? 'Admin registration' : 'Administrator sign in',
      subtitle:
        mode === 'register-admin'
          ? 'Create a verified administrator account using your server-issued registration code.'
          : 'Manage products, prices, pre-orders, inventory, shopkeepers, and financial reports.',
      icon: ShieldCheck,
      accent: 'text-slate-900',
    },
  }[portal];

  const Icon = portalMeta.icon;
  const isAnyRegister = mode === 'register' || mode === 'register-admin';

  const handleTopRightLogin = () => {
    setMode('login');
    setError(null);
    setInfo(null);
    setDuplicateEmailPrompt(false);
    window.setTimeout(() => usernameInputRef.current?.focus(), 0);
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar with Sree Fresh Cuts brand left and Login button top-right */}
      <header className="sticky top-0 z-20 border-b border-slate-200/90 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-2 font-display text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            <Leaf className="h-5 w-5 text-emerald-700 shrink-0" />
            <span>Sree Fresh Cuts</span>
          </div>
          <div className="flex items-center gap-4 shrink-0">
            <div className="hidden items-center gap-4 text-xs font-medium text-slate-600 sm:flex">
              {(['customer', 'shopkeeper', 'admin'] as UserRole[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => onSwitchPortal(p)}
                  className={`capitalize underline-offset-4 transition-colors ${
                    portal === p ? 'text-emerald-800 font-semibold underline' : 'hover:text-emerald-700'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={handleTopRightLogin}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 whitespace-nowrap shrink-0"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>Login</span>
            </button>
          </div>
        </div>
      </header>

      <div className="flex flex-1 items-center justify-center px-4 py-8 sm:px-6">
      <div className="mx-auto grid w-full max-w-4xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:grid-cols-12">
        {/* Left Editorial Panel */}
        <div className="relative hidden flex-col justify-between bg-emerald-900 p-10 text-white lg:col-span-5 lg:flex">
          <div>
            <div className="flex items-center gap-2">
              <Leaf className="h-6 w-6 text-emerald-300" />
              <span className="font-display text-xl font-bold tracking-tight">Sree Fresh Cuts</span>
            </div>
            <h2 className="mt-6 font-display text-3xl font-semibold leading-tight text-balance">
              Fresh produce from harvest table to pickup counter.
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-emerald-100/90">
              Sign in to browse fresh vegetables, place UPI orders, track status live, or manage store fulfillment.
            </p>
          </div>
          <div className="space-y-3 border-t border-white/15 pt-6 text-xs text-emerald-100/80">
            <div className="flex items-center gap-2">
              <Lock className="h-3.5 w-3.5 text-emerald-300" />
              <span>Protected by Firebase Authentication &amp; Security Rules</span>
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
          <div className="mb-6 flex items-center justify-between sm:hidden">
            <span className="text-xs font-medium text-slate-500">Switch portal</span>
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

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {isAnyRegister && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Full Name</label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={120}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder={mode === 'register-admin' ? 'e.g. Store Administrator' : 'e.g. Arun Kumar'}
                    autoComplete="name"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition-colors focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    {mode === 'register-admin' ? 'Phone Number' : 'Mobile Number'}
                  </label>
                  <input
                    type="tel"
                    required
                    maxLength={32}
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    placeholder="e.g. +91 9876543210"
                    autoComplete="tel"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition-colors focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100"
                  />
                </div>
              </>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Username</label>
              <div className="flex gap-2">
                <input
                  ref={usernameInputRef}
                  type="text"
                  required
                  minLength={3}
                  maxLength={32}
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (usernameStatus.state !== 'idle') {
                      setUsernameStatus({ state: 'idle' });
                    }
                  }}
                  placeholder={mode === 'register-admin' ? 'e.g. store.admin' : 'e.g. arun.kumar'}
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition-colors focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100"
                />
                {mode === 'register-admin' && (
                  <button
                    type="button"
                    disabled={usernameStatus.state === 'checking'}
                    onClick={handleCheckAdminUsername}
                    className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60"
                  >
                    {usernameStatus.state === 'checking' ? 'Checking…' : 'Check'}
                  </button>
                )}
              </div>
              {isAnyRegister && (
                <p className="mt-1 text-[11px] text-slate-500">
                  3–32 characters. Lowercase letters, numbers, dot (.), hyphen (-), or underscore (_). Case-insensitive uniqueness.
                </p>
              )}
              {mode === 'register-admin' && usernameStatus.state === 'available' && (
                <p className="mt-1 flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{usernameStatus.message}</span>
                </p>
              )}
              {mode === 'register-admin' &&
                (usernameStatus.state === 'taken' || usernameStatus.state === 'error') && (
                  <p className="mt-1 text-[11px] font-medium text-rose-700">{usernameStatus.message}</p>
                )}
            </div>

            {isAnyRegister && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Email Address</label>
                <input
                  type="email"
                  required
                  maxLength={200}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  autoComplete="email"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition-colors focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100"
                />
                {mode === 'register-admin' && (
                  <p className="mt-1 text-[11px] text-slate-500">
                    Used for Firebase Authentication and password recovery. You will sign in with your Username.
                  </p>
                )}
              </div>
            )}

            {mode !== 'forgot' && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Password</label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={mode === 'register-admin' ? 8 : 6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === 'register-admin' ? 'Create a strong password' : 'Enter password'}
                    autoComplete={isAnyRegister ? 'new-password' : 'current-password'}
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

                {mode === 'register-admin' && password.length > 0 && (
                  <ul className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {passwordChecks.map((check) => (
                      <li
                        key={check.label}
                        className={`flex items-center gap-1.5 text-[11px] ${
                          check.ok ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        <CheckCircle2
                          className={`h-3 w-3 shrink-0 ${check.ok ? 'text-emerald-600' : 'text-slate-300'}`}
                        />
                        <span>{check.label}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {isAnyRegister && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Confirm Password</label>
                <div className="relative">
                  <input
                    type={mode === 'register-admin' ? (showConfirmPassword ? 'text' : 'password') : showPassword ? 'text' : 'password'}
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    autoComplete="new-password"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 pr-10 text-sm text-slate-900 outline-none transition-colors focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100"
                  />
                  {mode === 'register-admin' && (
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                      aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    >
                      {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  )}
                </div>
                {confirmPassword.length > 0 && confirmPassword !== password && (
                  <p className="mt-1 text-[11px] text-rose-600">Passwords do not match.</p>
                )}
              </div>
            )}

            {mode === 'register-admin' && (
              <div>
                <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-700">
                  <KeyRound className="h-3.5 w-3.5 text-slate-500" />
                  Admin Registration Code
                </label>
                <div className="relative">
                  <input
                    type={showAdminCode ? 'text' : 'password'}
                    required
                    autoComplete="off"
                    value={adminCode}
                    onChange={(e) => {
                      setAdminCode(e.target.value);
                      if (usernameStatus.state !== 'idle') {
                        setUsernameStatus({ state: 'idle' });
                      }
                    }}
                    placeholder="Enter server-issued registration code"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 pr-10 text-sm text-slate-900 outline-none transition-colors focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAdminCode((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    aria-label={showAdminCode ? 'Hide registration code' : 'Show registration code'}
                  >
                    {showAdminCode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  Verified strictly on the server via Netlify Functions &amp; Firebase Admin SDK. Never stored in the browser.
                </p>
              </div>
            )}

            {mode === 'login' && (
              <div className="flex items-center justify-between text-xs">
                <label className="flex items-center gap-2 text-slate-600">
                  <input
                    type="checkbox"
                    checked={rememberUsername}
                    onChange={(e) => setRememberUsername(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  Remember username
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
              <div className="whitespace-pre-line break-words rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs leading-relaxed text-rose-800">
                <p>{error}</p>
                {duplicateEmailPrompt && (
                  <button
                    type="button"
                    onClick={switchToAdminLogin}
                    className="mt-2 inline-flex items-center font-semibold text-emerald-800 underline underline-offset-2 hover:text-emerald-900"
                  >
                    Go to Admin Login
                  </button>
                )}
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
              aria-busy={loading}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>
                {loading
                  ? mode === 'register-admin'
                    ? 'Creating admin account…'
                    : mode === 'register'
                    ? 'Creating account…'
                    : mode === 'forgot'
                    ? 'Sending reset link…'
                    : 'Signing in…'
                  : mode === 'register-admin'
                  ? 'Register Admin'
                  : mode === 'register'
                  ? 'Create Account'
                  : mode === 'forgot'
                  ? 'Send Reset Link'
                  : 'Sign In'}
              </span>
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
            {portal === 'admin' && mode === 'login' && (
              <button
                type="button"
                onClick={() => {
                  setMode('register-admin');
                  setError(null);
                  setInfo(null);
                  setDuplicateEmailPrompt(false);
                  setPassword('');
                  setConfirmPassword('');
                  setAdminCode('');
                  setUsername('');
                  setUsernameStatus({ state: 'idle' });
                }}
                className="font-medium text-emerald-700 hover:text-emerald-800"
              >
                Register Admin account
              </button>
            )}
            {(mode === 'register' || mode === 'register-admin' || mode === 'forgot') && (
              <button
                type="button"
                onClick={switchToAdminLogin}
                className="font-medium text-emerald-700 hover:text-emerald-800"
              >
                Back to Login
              </button>
            )}
            {portal === 'shopkeeper' && (
              <span className="text-slate-500">Shopkeeper accounts are created by the Admin only.</span>
            )}
            {portal === 'admin' && mode === 'login' && (
              <span className="text-slate-500">Requires trusted Admin claim or code.</span>
            )}
          </div>
          {mode === 'login' && portal === 'customer' && (
            <p className="mt-3 text-[11px] text-slate-400">
              Admin, Shopkeeper, and Customer accounts can all sign in here and are redirected automatically to their assigned dashboard.
            </p>
          )}
          {mode === 'register' && (
            <p className="mt-3 text-[11px] text-slate-400">
              Public registration always creates a Customer account.
            </p>
          )}
          {mode === 'register-admin' && (
            <p className="mt-3 text-[11px] text-slate-400">
              Admin accounts are provisioned exclusively by the trusted backend with verified Custom Claims and a matching <code className="font-mono">/admins</code> record.
            </p>
          )}
        </div>
      </div>
      </div>
    </div>
  );
};

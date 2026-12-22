import { useEffect, useRef, useState, type FormEvent } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { Loader2, UserCheck, X } from 'lucide-react';
import { AdminPortal } from './components/AdminPortal';
import { AuthView, type AuthMode } from './components/AuthViews';
import { CustomerPortal } from './components/CustomerPortal';
import { ShopkeeperPortal } from './components/ShopkeeperPortal';
import { auth } from './lib/firebase';
import { resolveSessionUser, setAccountUsername, signOutUser } from './lib/firestoreService';
import type { AuthSessionUser, UserRole } from './types';

type ActiveRoute =
  | { view: 'auth'; portal: UserRole; mode: AuthMode }
  | { view: 'customer' }
  | { view: 'shopkeeper' }
  | { view: 'admin' };

const LOGIN_ROUTE: ActiveRoute = { view: 'auth', portal: 'customer', mode: 'login' };

function routeForRole(role: UserRole): ActiveRoute {
  if (role === 'admin') return { view: 'admin' };
  if (role === 'shopkeeper') return { view: 'shopkeeper' };
  return { view: 'customer' };
}

export default function App() {
  const [user, setUser] = useState<AuthSessionUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [route, setRoute] = useState<ActiveRoute>(LOGIN_ROUTE);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const [usernameBannerDismissedFor, setUsernameBannerDismissedFor] = useState<string | null>(null);
  const [setupUsername, setSetupUsername] = useState('');
  const [setupUsernameBusy, setSetupUsernameBusy] = useState(false);
  const [setupUsernameError, setSetupUsernameError] = useState('');
  const [setupUsernameSuccess, setSetupUsernameSuccess] = useState('');
  const userRef = useRef<AuthSessionUser | null>(null);
  const lastUidRef = useRef<string | null>(null);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!firebaseUser) {
        const hadSession = lastUidRef.current !== null;
        lastUidRef.current = null;
        userRef.current = null;
        setUser(null);
        setRoute(LOGIN_ROUTE);
        if (hadSession) {
          setSessionEpoch((e) => e + 1);
          window.history.replaceState({ sfcView: 'login' }, '', window.location.pathname);
        }
        setAuthReady(true);
        return;
      }

      try {
        const resolved = await resolveSessionUser(firebaseUser);
        if (resolved.status === 'inactive') {
          await signOutUser();
          lastUidRef.current = null;
          userRef.current = null;
          setUser(null);
          setRoute(LOGIN_ROUTE);
          setSessionEpoch((e) => e + 1);
          window.history.replaceState({ sfcView: 'login' }, '', window.location.pathname);
          return;
        }

        const switchedAccount = lastUidRef.current !== null && lastUidRef.current !== resolved.id;
        lastUidRef.current = resolved.id;
        userRef.current = resolved;
        setUser(resolved);
        if (switchedAccount) {
          setSessionEpoch((e) => e + 1);
        }

        setRoute((prev) => {
          if (prev.view === 'auth' || switchedAccount) {
            const next = routeForRole(resolved.role);
            window.history.replaceState({ sfcView: next.view }, '', window.location.pathname);
            return next;
          }
          if (prev.view === 'admin' && resolved.role !== 'admin') {
            return routeForRole(resolved.role);
          }
          if (prev.view === 'shopkeeper' && resolved.role !== 'shopkeeper' && resolved.role !== 'admin') {
            return routeForRole(resolved.role);
          }
          return prev;
        });
      } catch (err) {
        console.error('[Sree Fresh Cuts Auth] Failed to resolve Firebase session:', err);
        lastUidRef.current = null;
        userRef.current = null;
        setUser(null);
        setRoute(LOGIN_ROUTE);
        setSessionEpoch((e) => e + 1);
      } finally {
        setAuthReady(true);
      }
    });
    return () => unsubscribe();
  }, []);

  // Prevent browser Back navigation from exposing protected pages after logout
  useEffect(() => {
    const handlePopState = () => {
      if (!userRef.current) {
        setRoute(LOGIN_ROUTE);
        window.history.replaceState({ sfcView: 'login' }, '', window.location.pathname);
        return;
      }
      const next = routeForRole(userRef.current.role);
      setRoute(next);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const handleLogout = async () => {
    try {
      await signOutUser();
    } catch {
      // Proceed to clear UI state even if network sign-out returns an error
    }
    lastUidRef.current = null;
    userRef.current = null;
    setUser(null);
    setSessionEpoch((e) => e + 1);
    setRoute(LOGIN_ROUTE);
    window.history.replaceState({ sfcView: 'login' }, '', window.location.pathname);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handleAuthSuccess = (signedInUser: AuthSessionUser) => {
    const switchedAccount = lastUidRef.current !== null && lastUidRef.current !== signedInUser.id;
    lastUidRef.current = signedInUser.id;
    userRef.current = signedInUser;
    setUser(signedInUser);
    if (switchedAccount) {
      setSessionEpoch((e) => e + 1);
    }
    const next = routeForRole(signedInUser.role);
    setRoute(next);
    window.history.replaceState({ sfcView: next.view }, '', window.location.pathname);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const openPortal = (portal: UserRole) => {
    const current = userRef.current;
    if (!current) {
      setRoute({ view: 'auth', portal, mode: 'login' });
      return;
    }
    if (portal === 'customer') {
      setRoute({ view: 'customer' });
      return;
    }
    if (current.role === portal || (portal === 'shopkeeper' && current.role === 'admin')) {
      setRoute({ view: portal });
      return;
    }
    setRoute({ view: 'auth', portal, mode: 'login' });
  };

  // Wait for Firebase Authentication state to resolve before rendering Login/Sign Out or any protected view
  if (!authReady) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 text-slate-600">
        <Loader2 className="h-7 w-7 animate-spin text-emerald-700" />
        <p className="text-sm font-medium">Loading Sree Fresh Cuts…</p>
      </div>
    );
  }

  // Strictly block unauthenticated access to any protected page — Login is always the first page
  if (!user || route.view === 'auth') {
    const portal: UserRole = route.view === 'auth' ? route.portal : 'customer';
    const mode: AuthMode = route.view === 'auth' ? route.mode : 'login';
    return (
      <AuthView
        portal={portal}
        initialMode={mode}
        onBack={() => {
          if (user) {
            setRoute(routeForRole(user.role));
          } else {
            setRoute(LOGIN_ROUTE);
          }
        }}
        onSwitchPortal={(nextPortal) => setRoute({ view: 'auth', portal: nextPortal, mode: 'login' })}
        onSuccess={handleAuthSuccess}
      />
    );
  }

  const handleSaveOwnUsername = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || setupUsernameBusy) return;
    const normalized = setupUsername.trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(normalized)) {
      setSetupUsernameError('Username must be 3–32 characters (lowercase letters, numbers, ., -, _).');
      return;
    }
    setSetupUsernameError('');
    setSetupUsernameSuccess('');
    setSetupUsernameBusy(true);
    try {
      const res = await setAccountUsername(normalized);
      const updated: AuthSessionUser = { ...user, username: res.username };
      userRef.current = updated;
      setUser(updated);
      setSetupUsername('');
      setSetupUsernameSuccess(`Username "@${res.username}" saved! Use it next time you sign in.`);
    } catch (err) {
      setSetupUsernameError(err instanceof Error ? err.message : 'Unable to save username.');
    } finally {
      setSetupUsernameBusy(false);
    }
  };

  const showUsernameSetupBanner =
    Boolean(user && !user.username && usernameBannerDismissedFor !== user.id);

  const usernamePrompt = showUsernameSetupBanner && user ? (
    <div className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-amber-950">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs font-medium">
          <UserCheck className="h-4 w-4 shrink-0 text-amber-700" />
          <span>
            Please set a unique <strong>Username</strong> for your account so you can sign in with Username + Password next time.
          </span>
        </div>
        <form onSubmit={handleSaveOwnUsername} className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            required
            minLength={3}
            maxLength={32}
            value={setupUsername}
            onChange={(e) => setSetupUsername(e.target.value.toLowerCase())}
            placeholder="choose.username"
            aria-label="Choose username"
            className="w-44 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-emerald-700"
          />
          <button
            type="submit"
            disabled={setupUsernameBusy}
            className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
          >
            {setupUsernameBusy ? 'Saving…' : 'Save Username'}
          </button>
          <button
            type="button"
            onClick={() => setUsernameBannerDismissedFor(user.id)}
            aria-label="Dismiss username setup banner"
            className="rounded-lg p-1 text-amber-800 hover:bg-amber-100"
          >
            <X className="h-4 w-4" />
          </button>
        </form>
      </div>
      {(setupUsernameError || setupUsernameSuccess) && (
        <p className={`mx-auto mt-1 max-w-7xl text-xs font-medium ${setupUsernameError ? 'text-rose-700' : 'text-emerald-700'}`}>
          {setupUsernameError || setupUsernameSuccess}
        </p>
      )}
    </div>
  ) : null;

  if (route.view === 'admin') {
    if (user.role !== 'admin') {
      return (
        <AuthView
          portal="admin"
          onBack={() => setRoute(routeForRole(user.role))}
          onSwitchPortal={(nextPortal) => setRoute({ view: 'auth', portal: nextPortal, mode: 'login' })}
          onSuccess={handleAuthSuccess}
        />
      );
    }
    return (
      <>
        {usernamePrompt}
        <AdminPortal
          key={`admin-${sessionEpoch}-${user.id}`}
          user={user}
          onLogout={handleLogout}
          onBackToStore={() => setRoute({ view: 'customer' })}
        />
      </>
    );
  }

  if (route.view === 'shopkeeper') {
    if (user.role !== 'shopkeeper' && user.role !== 'admin') {
      return (
        <AuthView
          portal="shopkeeper"
          onBack={() => setRoute(routeForRole(user.role))}
          onSwitchPortal={(nextPortal) => setRoute({ view: 'auth', portal: nextPortal, mode: 'login' })}
          onSuccess={handleAuthSuccess}
        />
      );
    }
    return (
      <>
        {usernamePrompt}
        <ShopkeeperPortal
          key={`shopkeeper-${sessionEpoch}-${user.id}`}
          user={user}
          onLogout={handleLogout}
          onBackToStore={() => setRoute({ view: 'customer' })}
        />
      </>
    );
  }

  return (
    <>
      {usernamePrompt}
      <CustomerPortal
        key={`customer-${sessionEpoch}-${user.id}`}
        user={user}
        onUserUpdated={(updated) => {
          userRef.current = updated;
          setUser(updated);
        }}
        onRequireAuth={(portal, mode: AuthMode = 'login') => setRoute({ view: 'auth', portal, mode })}
        onLogout={handleLogout}
        onOpenPortal={openPortal}
      />
    </>
  );
}

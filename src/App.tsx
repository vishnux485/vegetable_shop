import { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { Loader2 } from 'lucide-react';
import { AdminPortal } from './components/AdminPortal';
import { AuthView, type AuthMode } from './components/AuthViews';
import { CustomerPortal } from './components/CustomerPortal';
import { ShopkeeperPortal } from './components/ShopkeeperPortal';
import { auth } from './lib/firebase';
import { resolveSessionUser, signOutUser } from './lib/firestoreService';
import type { AuthSessionUser, UserRole } from './types';

type ActiveRoute =
  | { view: 'customer' }
  | { view: 'auth'; portal: UserRole; mode: AuthMode }
  | { view: 'shopkeeper' }
  | { view: 'admin' };

export default function App() {
  const [user, setUser] = useState<AuthSessionUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [route, setRoute] = useState<ActiveRoute>({ view: 'customer' });

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!firebaseUser) {
        setUser(null);
        setAuthReady(true);
        return;
      }
      try {
        const resolved = await resolveSessionUser(firebaseUser);
        if (resolved.status === 'inactive') {
          await signOutUser();
          setUser(null);
        } else {
          setUser(resolved);
          setRoute((prev) => {
            if (prev.view === 'auth') {
              if (
                prev.portal === 'customer' ||
                resolved.role === prev.portal ||
                (prev.portal === 'shopkeeper' && resolved.role === 'admin')
              ) {
                if (resolved.role === 'admin') return { view: 'admin' };
                if (resolved.role === 'shopkeeper') return { view: 'shopkeeper' };
                return { view: 'customer' };
              }
            }
            return prev;
          });
        }
      } catch (err) {
        console.error('Failed to resolve Firebase session:', err);
        setUser(null);
      } finally {
        setAuthReady(true);
      }
    });
    return () => unsubscribe();
  }, []);

  const handleLogout = async () => {
    try {
      await signOutUser();
    } catch {
      // ignore sign-out errors
    }
    setUser(null);
    setRoute({ view: 'customer' });
  };

  const openPortal = (portal: UserRole) => {
    if (portal === 'customer') {
      setRoute({ view: 'customer' });
      return;
    }
    if (user?.role === portal || (portal === 'shopkeeper' && user?.role === 'admin')) {
      setRoute({ view: portal });
      return;
    }
    setRoute({ view: 'auth', portal, mode: 'login' });
  };

  if (!authReady) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50 text-slate-600">
        <Loader2 className="h-7 w-7 animate-spin text-emerald-700" />
        <p className="text-sm font-medium">Loading FreshHarvest…</p>
      </div>
    );
  }

  if (route.view === 'auth') {
    return (
      <AuthView
        portal={route.portal}
        initialMode={route.mode}
        onBack={() => setRoute({ view: 'customer' })}
        onSwitchPortal={(portal) => setRoute({ view: 'auth', portal, mode: 'login' })}
        onSuccess={(signedInUser) => {
          setUser(signedInUser);
          if (signedInUser.role === 'admin') setRoute({ view: 'admin' });
          else if (signedInUser.role === 'shopkeeper') setRoute({ view: 'shopkeeper' });
          else setRoute({ view: 'customer' });
        }}
      />
    );
  }

  if (route.view === 'admin') {
    if (!user || user.role !== 'admin') {
      return (
        <AuthView
          portal="admin"
          onBack={() => setRoute({ view: 'customer' })}
          onSwitchPortal={(portal) => setRoute({ view: 'auth', portal, mode: 'login' })}
          onSuccess={(u) => {
            setUser(u);
            setRoute({ view: u.role });
          }}
        />
      );
    }
    return (
      <AdminPortal
        user={user}
        onLogout={handleLogout}
        onBackToStore={() => setRoute({ view: 'customer' })}
      />
    );
  }

  if (route.view === 'shopkeeper') {
    if (!user || (user.role !== 'shopkeeper' && user.role !== 'admin')) {
      return (
        <AuthView
          portal="shopkeeper"
          onBack={() => setRoute({ view: 'customer' })}
          onSwitchPortal={(portal) => setRoute({ view: 'auth', portal, mode: 'login' })}
          onSuccess={(u) => {
            setUser(u);
            setRoute({ view: u.role });
          }}
        />
      );
    }
    return (
      <ShopkeeperPortal
        user={user}
        onLogout={handleLogout}
        onBackToStore={() => setRoute({ view: 'customer' })}
      />
    );
  }

  return (
    <CustomerPortal
      user={user}
      onUserUpdated={(updated) => setUser(updated)}
      onRequireAuth={(portal, mode: AuthMode = 'login') => setRoute({ view: 'auth', portal, mode })}
      onLogout={handleLogout}
      onOpenPortal={openPortal}
    />
  );
}

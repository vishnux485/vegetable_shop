import { useEffect, useState } from 'react';
import { AdminPortal } from './components/AdminPortal';
import { AuthView } from './components/AuthViews';
import { CustomerPortal } from './components/CustomerPortal';
import { ShopkeeperPortal } from './components/ShopkeeperPortal';
import { apiRequest, logoutSession, setAuthToken } from './lib/api';
import type { AuthSessionUser, UserRole } from './types';

type ActiveRoute =
  | { view: 'customer' }
  | { view: 'auth'; portal: UserRole; mode: 'login' | 'register' }
  | { view: 'shopkeeper' }
  | { view: 'admin' };

export default function App() {
  const [user, setUser] = useState<AuthSessionUser | null>(null);
  const [route, setRoute] = useState<ActiveRoute>({ view: 'customer' });

  useEffect(() => {
    let active = true;
    apiRequest<{ user: AuthSessionUser }>('/api/auth/me')
      .then((res) => {
        if (active && res?.user) {
          setUser(res.user);
        }
      })
      .catch(() => {
        // No active session cookie — stay signed out cleanly
      });
    return () => {
      active = false;
    };
  }, []);

  const handleLogout = () => {
    void logoutSession();
    setAuthToken(null);
    setUser(null);
    setRoute({ view: 'customer' });
  };

  const openPortal = (portal: UserRole) => {
    if (portal === 'customer') {
      setRoute({ view: 'customer' });
      return;
    }
    if (user?.role === portal) {
      setRoute({ view: portal });
      return;
    }
    setRoute({ view: 'auth', portal, mode: 'login' });
  };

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
      onRequireAuth={(portal, mode = 'login') => setRoute({ view: 'auth', portal, mode })}
      onLogout={handleLogout}
      onOpenPortal={openPortal}
    />
  );
}

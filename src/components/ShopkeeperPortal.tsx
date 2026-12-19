import React, { useEffect, useMemo, useState, useCallback } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  History,
  LayoutDashboard,
  Leaf,
  LogOut,
  Menu,
  PackageCheck,
  Search,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import { apiRequest, formatDate, formatINR } from '../lib/api';
import { NotificationCenter } from './NotificationCenter';
import { StatusText } from './StatusText';
import type { AuthSessionUser, NormalOrderStatus, Order, PreOrder, PreOrderStatus } from '../types';

type ShopTab =
  | 'dashboard'
  | 'orders'
  | 'preorders'
  | 'search'
  | 'collections'
  | 'completed_orders'
  | 'completed_preorders'
  | 'profile';

interface ShopkeeperDashboard {
  total_orders: number;
  new_orders: number;
  pending_orders: number;
  preparing_orders: number;
  ready_orders: number;
  completed_orders: number;
  total_preorders: number;
  upcoming_collections: number;
  today_collections: number;
}

interface ShopkeeperPortalProps {
  user: AuthSessionUser;
  onLogout: () => void;
  onBackToStore: () => void;
}

export const ShopkeeperPortal: React.FC<ShopkeeperPortalProps> = ({
  user,
  onLogout,
  onBackToStore,
}) => {
  const [tab, setTab] = useState<ShopTab>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [stats, setStats] = useState<ShopkeeperDashboard | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [preOrders, setPreOrders] = useState<PreOrder[]>([]);
  const [collectionFilter, setCollectionFilter] = useState<'today' | 'tomorrow' | 'upcoming' | 'completed'>('today');
  const [searchCode, setSearchCode] = useState('');
  const [searchResult, setSearchResult] = useState<{ orders: Order[]; pre_orders: PreOrder[] } | null>(null);
  const [historyDate, setHistoryDate] = useState('');
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast((p) => (p?.text === text ? null : p)), 4000);
  }, []);

  const loadData = useCallback(async () => {
    try {
      const [d, o, p] = await Promise.all([
        apiRequest<ShopkeeperDashboard>('/api/shopkeeper/dashboard'),
        apiRequest<Order[]>('/api/shopkeeper/orders'),
        apiRequest<PreOrder[]>('/api/shopkeeper/preorders'),
      ]);
      setStats(d);
      setOrders(o);
      setPreOrders(p);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Unable to load orders.');
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
    const id = setInterval(loadData, 25000);
    return () => clearInterval(id);
  }, [loadData]);

  const updateOrderStatus = async (orderId: string, status: NormalOrderStatus) => {
    setBusyId(orderId);
    try {
      await apiRequest(`/api/shopkeeper/orders/${orderId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      showToast('ok', `Order updated to ${status}.`);
      loadData();
      if (searchCode.trim()) runSearch(searchCode);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Could not update order.');
    } finally {
      setBusyId(null);
    }
  };

  const updatePreOrderStatus = async (preId: string, status: PreOrderStatus) => {
    setBusyId(preId);
    try {
      await apiRequest(`/api/shopkeeper/preorders/${preId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      showToast('ok', `Pre-order updated to ${status}.`);
      loadData();
      if (searchCode.trim()) runSearch(searchCode);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Could not update pre-order.');
    } finally {
      setBusyId(null);
    }
  };

  const runSearch = async (query: string) => {
    const q = query.trim();
    if (!q) return;
    try {
      const res = await apiRequest<{
        type: string;
        results?: Order[] | PreOrder[];
        orders?: Order[];
        pre_orders?: PreOrder[];
      }>(`/api/shopkeeper/orders/search/${encodeURIComponent(q)}`);
      if (res.type === 'order') {
        setSearchResult({ orders: (res.results as Order[]) || [], pre_orders: [] });
      } else if (res.type === 'preorder') {
        setSearchResult({ orders: [], pre_orders: (res.results as PreOrder[]) || [] });
      } else {
        setSearchResult({ orders: res.orders || [], pre_orders: res.pre_orders || [] });
      }
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Search failed.');
    }
  };

  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

  const filteredCollections = useMemo(() => {
    return preOrders.filter((p) => {
      if (collectionFilter === 'completed') return p.pre_order_status === 'Completed';
      if (p.pre_order_status === 'Completed' || p.pre_order_status === 'Cancelled') return false;
      if (collectionFilter === 'today') return p.expected_collection_date === today;
      if (collectionFilter === 'tomorrow') return p.expected_collection_date === tomorrow;
      return p.expected_collection_date >= today;
    });
  }, [preOrders, collectionFilter, today, tomorrow]);

  const activeNormalOrders = orders.filter((o) => o.order_status !== 'Completed' && o.order_status !== 'Cancelled');
  const completedNormalOrders = orders.filter(
    (o) => o.order_status === 'Completed' && (!historyDate || o.created_at.startsWith(historyDate))
  );
  const activePreOrders = preOrders.filter(
    (p) => p.pre_order_status !== 'Completed' && p.pre_order_status !== 'Cancelled'
  );
  const completedPreOrders = preOrders.filter(
    (p) => p.pre_order_status === 'Completed' && (!historyDate || p.expected_collection_date.startsWith(historyDate))
  );

  const navItems: { id: ShopTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'orders', label: 'Normal Orders', icon: ClipboardList },
    { id: 'preorders', label: 'Pre-Orders', icon: ShieldCheck },
    { id: 'search', label: 'Search Order', icon: Search },
    { id: 'collections', label: 'Upcoming Collections', icon: CalendarClock },
    { id: 'completed_orders', label: 'Completed Orders', icon: PackageCheck },
    { id: 'completed_preorders', label: 'Completed Pre-Orders', icon: History },
    { id: 'profile', label: 'Profile', icon: User },
  ];

  const renderOrderCard = (o: Order) => (
    <div key={o.id} className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">{o.order_id}</span>
            <span className="text-xs font-medium text-emerald-800">Regular Order</span>
            <span className="text-xs text-slate-400">·</span>
            <span className="text-sm font-medium text-slate-800">{o.customer_name}</span>
            <span className="font-mono text-xs text-slate-500">({o.customer_id})</span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">{o.customer_mobile} · Ordered {formatDate(o.created_at)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <StatusText status={o.payment_status} />
          <StatusText status={o.order_status} />
          <span className="font-mono text-base font-bold text-slate-900 tabular-nums">{formatINR(o.total_amount)}</span>
        </div>
      </div>

      <div className="mt-3 overflow-x-auto rounded-lg border border-slate-100">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-100 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2">Variant ID</th>
              <th className="px-3 py-2">Product</th>
              <th className="px-3 py-2">Pack Size</th>
              <th className="px-3 py-2 text-right">Ordered Qty</th>
              <th className="px-3 py-2 text-right">Unit Price</th>
              <th className="px-3 py-2 text-right">Subtotal</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {o.items.map((item) => (
              <tr key={item.id} className="hover:bg-slate-50/60">
                <td className="px-3 py-2 font-mono font-bold text-emerald-800 tabular-nums whitespace-nowrap">
                  {item.variant_code ? `#${item.variant_code}` : '—'}
                </td>
                <td className="px-3 py-2 font-medium text-slate-900">
                  {item.variant_code && (
                    <span className="mr-1.5 inline-block rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-800">
                      ID {item.variant_code}
                    </span>
                  )}
                  {item.product_name}
                </td>
                <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                  {item.pack_size || item.unit}
                </td>
                <td className="px-3 py-2 text-right font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                  {item.quantity} {item.pack_size ? (item.quantity === 1 ? 'pack' : 'packs') : item.unit}
                </td>
                <td className="px-3 py-2 text-right font-mono text-slate-600 tabular-nums whitespace-nowrap">
                  {formatINR(item.unit_price)}
                </td>
                <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                  {formatINR(item.subtotal)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {o.order_status !== 'Completed' && o.order_status !== 'Cancelled' && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
          {o.order_status === 'Confirmed' && (
            <button
              type="button"
              disabled={busyId === o.id}
              onClick={() => updateOrderStatus(o.id, 'Preparing')}
              className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              Start Preparation
            </button>
          )}
          {o.order_status === 'Preparing' && (
            <button
              type="button"
              disabled={busyId === o.id}
              onClick={() => updateOrderStatus(o.id, 'Ready for Pickup')}
              className="rounded-lg bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
            >
              Mark Ready for Pickup
            </button>
          )}
          {o.order_status === 'Ready for Pickup' && (
            <button
              type="button"
              disabled={busyId === o.id}
              onClick={() => updateOrderStatus(o.id, 'Completed')}
              className="rounded-lg bg-emerald-800 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-900 disabled:opacity-50"
            >
              Confirm Handover (Complete)
            </button>
          )}
        </div>
      )}
    </div>
  );

  const renderPreOrderCard = (p: PreOrder) => {
    const canPrepare =
      (p.payment_status === 'Successful' || p.payment_status === 'Paid' || p.payment_status === 'Approved') &&
      p.payment_verified &&
      Boolean(p.pre_order_id);
    return (
      <div key={p.id} className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                {p.pre_order_id || 'UNVERIFIED'}
              </span>
              <span className="text-xs font-medium text-sky-800">Pre-Order</span>
              <span className="text-xs text-slate-400">·</span>
              <span className="text-sm font-medium text-slate-800">{p.customer_name}</span>
              <span className="font-mono text-xs text-slate-500">({p.customer_id})</span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              {p.customer_mobile} · Ordered {formatDate(p.created_at)} · Pickup:{' '}
              <strong className="text-slate-900">{formatDate(p.expected_collection_date)}</strong>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <StatusText status={p.payment_verified ? 'Verified' : p.payment_status} />
            <StatusText status={p.pre_order_status} />
            <span className="font-mono text-base font-bold text-emerald-800 tabular-nums">
              {formatINR(p.total_amount)} paid
            </span>
          </div>
        </div>

        <div className="mt-3 overflow-x-auto rounded-lg border border-slate-100">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-100 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2">Variant ID</th>
                <th className="px-3 py-2">Product</th>
                <th className="px-3 py-2">Pack Size</th>
                <th className="px-3 py-2 text-right">Ordered Qty</th>
                <th className="px-3 py-2 text-right">Unit Price</th>
                <th className="px-3 py-2 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="px-3 py-2 font-mono font-bold text-emerald-800 tabular-nums whitespace-nowrap">
                  {p.variant_code ? `#${p.variant_code}` : '—'}
                </td>
                <td className="px-3 py-2 font-medium text-slate-900">
                  {p.variant_code && (
                    <span className="mr-1.5 inline-block rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-800">
                      ID {p.variant_code}
                    </span>
                  )}
                  {p.product_name}
                </td>
                <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                  {p.pack_size || p.unit}
                </td>
                <td className="px-3 py-2 text-right font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                  {p.quantity} {p.pack_size ? (p.quantity === 1 ? 'pack' : 'packs') : p.unit}
                </td>
                <td className="px-3 py-2 text-right font-mono text-slate-600 tabular-nums whitespace-nowrap">
                  {formatINR(p.unit_price)}
                </td>
                <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                  {formatINR(p.total_amount)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        {p.notes && <p className="mt-2 text-xs italic text-slate-500">Note: {p.notes}</p>}

        {p.pre_order_status !== 'Completed' && p.pre_order_status !== 'Cancelled' && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            {p.pre_order_status === 'Confirmed' && (
              <button
                type="button"
                disabled={!canPrepare || busyId === p.id}
                onClick={() => updatePreOrderStatus(p.id, 'Preparing')}
                className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Start Preparation
              </button>
            )}
            {p.pre_order_status === 'Preparing' && (
              <button
                type="button"
                disabled={!canPrepare || busyId === p.id}
                onClick={() => updatePreOrderStatus(p.id, 'Ready for Pickup')}
                className="rounded-lg bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-40"
              >
                Mark Ready for Pickup
              </button>
            )}
            {p.pre_order_status === 'Ready for Pickup' && (
              <button
                type="button"
                disabled={!canPrepare || busyId === p.id}
                onClick={() => updatePreOrderStatus(p.id, 'Completed')}
                className="rounded-lg bg-emerald-800 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-900 disabled:opacity-40"
              >
                Confirm Handover (Complete)
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-slate-200 bg-white transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
          <button
            type="button"
            onClick={onBackToStore}
            className="flex items-center gap-2 font-display text-lg font-bold text-slate-900"
          >
            <Leaf className="h-5 w-5 text-emerald-700" />
            <span>FreshHarvest</span>
          </button>
          <button type="button" onClick={() => setSidebarOpen(false)} className="text-slate-500 lg:hidden">
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setSidebarOpen(false);
                }}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  tab === item.id
                    ? 'bg-emerald-50 text-emerald-800'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4">
          <p className="text-xs font-semibold text-slate-900">{user.full_name}</p>
          <p className="font-mono text-[11px] text-slate-500">
            {user.shopkeeper_id || 'Shopkeeper'}
          </p>
          <button
            type="button"
            onClick={onLogout}
            className="mt-3 flex w-full items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            Logout
          </button>
        </div>
      </aside>

      {sidebarOpen && <div className="fixed inset-0 z-30 bg-slate-950/30 lg:hidden" onClick={() => setSidebarOpen(false)} />}

      {/* Main */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-200 bg-white px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-700 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <p className="text-sm font-medium text-slate-500">
              Shopkeeper Console <span className="text-slate-300">/</span>{' '}
              <span className="font-semibold text-slate-900 capitalize">
                {tab.replace('_', ' ')}
              </span>
            </p>
          </div>
          <NotificationCenter enabled={true} />
        </header>

        {toast && (
          <div className="fixed bottom-5 right-5 z-50 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm shadow-lg">
            <span className={toast.kind === 'ok' ? 'text-emerald-800' : 'text-rose-700'}>{toast.text}</span>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8">
          {tab === 'dashboard' && (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">Fulfillment Overview</h1>
                <p className="text-sm text-slate-500">Live normal orders and fully paid pre-orders awaiting pickup.</p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  { label: 'Total Normal Orders', value: stats?.total_orders ?? 0 },
                  { label: 'New Orders', value: stats?.new_orders ?? 0 },
                  { label: 'Being Prepared', value: stats?.preparing_orders ?? 0 },
                  { label: 'Ready for Pickup', value: stats?.ready_orders ?? 0 },
                  { label: 'Completed Orders', value: stats?.completed_orders ?? 0 },
                  { label: 'Verified Pre-Orders', value: stats?.total_preorders ?? 0 },
                  { label: "Today's Collections", value: stats?.today_collections ?? 0 },
                  { label: 'Upcoming Collections', value: stats?.upcoming_collections ?? 0 },
                ].map((k) => (
                  <div key={k.label} className="rounded-xl border border-slate-200 bg-white p-5">
                    <p className="text-xs font-medium text-slate-500">{k.label}</p>
                    <p className="mt-2 font-display text-3xl font-bold text-slate-900 tabular-nums">{k.value}</p>
                  </div>
                ))}
              </div>
              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="font-display text-lg font-semibold">Incoming Normal Orders</h2>
                    <button type="button" onClick={() => setTab('orders')} className="text-xs font-medium text-emerald-700 hover:underline">
                      Open queue
                    </button>
                  </div>
                  {activeNormalOrders.length === 0 ? (
                    <p className="py-6 text-sm text-slate-500">No pending normal orders right now.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 text-sm">
                      {activeNormalOrders.slice(0, 5).map((o) => (
                        <div key={o.id} className="flex items-center justify-between py-2.5">
                          <div>
                            <span className="font-mono font-semibold text-slate-900">{o.order_id}</span>
                            <span className="ml-2 text-slate-600">{o.customer_name}</span>
                          </div>
                          <StatusText status={o.order_status} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="font-display text-lg font-semibold">Verified Pre-Orders</h2>
                    <button type="button" onClick={() => setTab('preorders')} className="text-xs font-medium text-emerald-700 hover:underline">
                      Open queue
                    </button>
                  </div>
                  {activePreOrders.length === 0 ? (
                    <p className="py-6 text-sm text-slate-500">No upcoming verified pre-orders right now.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 text-sm">
                      {activePreOrders.slice(0, 5).map((p) => (
                        <div key={p.id} className="flex items-center justify-between py-2.5">
                          <div>
                            <span className="font-mono font-semibold text-slate-900">{p.pre_order_id}</span>
                            {p.variant_code && (
                              <span className="ml-2 font-mono text-[11px] font-semibold text-emerald-800">
                                #{p.variant_code}
                              </span>
                            )}
                            <span className="ml-2 text-slate-600">
                              {p.product_name}
                              {p.pack_size ? ` (${p.pack_size})` : ''}
                            </span>
                          </div>
                          <span className="text-xs text-slate-500 tabular-nums">{formatDate(p.expected_collection_date)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'orders' && (
            <div className="space-y-4">
              <h1 className="font-display text-2xl font-bold text-slate-900">Normal Orders Queue</h1>
              {activeNormalOrders.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
                  No active normal orders waiting for preparation.
                </div>
              ) : (
                activeNormalOrders.map(renderOrderCard)
              )}
            </div>
          )}

          {tab === 'preorders' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs text-emerald-900">
                <div className="flex items-center gap-1.5 font-semibold">
                  <ShieldCheck className="h-4 w-4 text-emerald-700" />
                  <span>Full-Payment Preparation Guard Active</span>
                </div>
                <p className="mt-1">
                  This queue displays strictly pre-orders with admin-verified 100% full payment and Confirmed status. Unverified, pending, rejected, cancelled, or refunded bookings are blocked at the server level.
                </p>
              </div>
              <h1 className="font-display text-2xl font-bold text-slate-900">Verified Pre-Orders Queue</h1>
              {activePreOrders.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
                  No fully paid pre-orders currently waiting for preparation.
                </div>
              ) : (
                activePreOrders.map(renderPreOrderCard)
              )}
            </div>
          )}

          {tab === 'search' && (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">Search Order or Pre-Order</h1>
                <p className="text-sm text-slate-500">Enter an Order ID (ORD1001), Pre-Order ID (PRE1001), or Customer ID (USR1001).</p>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  runSearch(searchCode);
                }}
                className="flex max-w-xl gap-2"
              >
                <input
                  type="text"
                  value={searchCode}
                  onChange={(e) => setSearchCode(e.target.value)}
                  placeholder="ORD1001, PRE1001, or USR1001"
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-4 py-2.5 font-mono text-sm outline-none focus:border-emerald-700"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
                >
                  Search
                </button>
              </form>
              {searchResult && (
                <div className="space-y-5">
                  {searchResult.orders.length === 0 && searchResult.pre_orders.length === 0 && (
                    <p className="text-sm text-slate-500">No verified orders or pre-orders matched "{searchCode}".</p>
                  )}
                  {searchResult.orders.map(renderOrderCard)}
                  {searchResult.pre_orders.map(renderPreOrderCard)}
                </div>
              )}
            </div>
          )}

          {tab === 'collections' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="font-display text-2xl font-bold text-slate-900">Upcoming Pre-Order Collections</h1>
                <div className="flex gap-1 rounded-lg bg-slate-200/70 p-1">
                  {(['today', 'tomorrow', 'upcoming', 'completed'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setCollectionFilter(f)}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
                        collectionFilter === f ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>
              {filteredCollections.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
                  No collections scheduled for this filter.
                </div>
              ) : (
                filteredCollections.map(renderPreOrderCard)
              )}
            </div>
          )}

          {(tab === 'completed_orders' || tab === 'completed_preorders') && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="font-display text-2xl font-bold text-slate-900">
                  {tab === 'completed_orders' ? 'Completed Normal Orders' : 'Completed Pre-Orders'}
                </h1>
                <input
                  type="date"
                  value={historyDate}
                  onChange={(e) => setHistoryDate(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
              {tab === 'completed_orders'
                ? completedNormalOrders.length === 0
                  ? <p className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">No completed normal orders yet.</p>
                  : completedNormalOrders.map(renderOrderCard)
                : completedPreOrders.length === 0
                ? <p className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">No completed pre-orders yet.</p>
                : completedPreOrders.map(renderPreOrderCard)}
            </div>
          )}

          {tab === 'profile' && (
            <div className="max-w-lg rounded-xl border border-slate-200 bg-white p-6">
              <h1 className="font-display text-2xl font-bold text-slate-900">Shopkeeper Profile</h1>
              <dl className="mt-5 space-y-3 text-sm">
                <div className="flex justify-between border-b border-slate-100 pb-2">
                  <dt className="text-slate-500">Shopkeeper ID</dt>
                  <dd className="font-mono font-semibold text-slate-900">{user.shopkeeper_id || '—'}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-2">
                  <dt className="text-slate-500">Full Name</dt>
                  <dd className="font-medium text-slate-900">{user.full_name}</dd>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-2">
                  <dt className="text-slate-500">Email</dt>
                  <dd className="text-slate-900">{user.email}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-slate-500">Access Scope</dt>
                  <dd className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Order &amp; Pre-Order Fulfillment Only
                  </dd>
                </div>
              </dl>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};

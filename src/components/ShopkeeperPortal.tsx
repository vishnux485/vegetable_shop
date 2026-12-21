import React, { useEffect, useMemo, useState, useCallback } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Leaf,
  LogOut,
  MapPin,
  Menu,
  Package,
  Search,
  Store,
  Truck,
  X,
} from 'lucide-react';
import { formatDateTime } from '../lib/api';
import { extractFriendlyError } from '../lib/firebase';
import {
  shopkeeperUpdateOrderStatus,
  subscribeShopkeeperWorkspace,
} from '../lib/firestoreService';
import { StatusText } from './StatusText';
import type {
  AuthSessionUser,
  NormalOrderStatus,
  ShopkeeperOrder,
} from '../types';

type ShopkeeperTab = 'search' | 'completed';

interface ShopkeeperPortalProps {
  user: AuthSessionUser;
  onLogout: () => void;
  onBackToStore: () => void;
}

const NEXT_STATUS_MAP: Partial<Record<NormalOrderStatus, { next: NormalOrderStatus; label: string; icon: React.ComponentType<{ className?: string }> }>> = {
  Confirmed: { next: 'Preparing', label: 'Mark as Preparing', icon: Package },
  Preparing: { next: 'Ready for Delivery', label: 'Mark Ready for Delivery', icon: ClipboardCheck },
  'Ready for Delivery': { next: 'Out for Delivery', label: 'Mark Out for Delivery', icon: Truck },
  'Out for Delivery': { next: 'Delivered', label: 'Mark as Delivered', icon: CheckCircle2 },
};

const WORKFLOW_STEPS: NormalOrderStatus[] = [
  'Confirmed',
  'Preparing',
  'Ready for Delivery',
  'Out for Delivery',
  'Delivered',
];

export const ShopkeeperPortal: React.FC<ShopkeeperPortalProps> = ({
  user,
  onLogout,
  onBackToStore,
}) => {
  const [tab, setTab] = useState<ShopkeeperTab>('search');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [orders, setOrders] = useState<ShopkeeperOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);

  // Exact Order ID search for Search Orders section
  const [searchInput, setSearchInput] = useState('');
  const [searchedId, setSearchedId] = useState('');

  // Search filter for Completed Orders section
  const [completedSearch, setCompletedSearch] = useState('');

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast((prev) => (prev?.text === text ? null : prev)), 4000);
  }, []);

  useEffect(() => {
    const unsub = subscribeShopkeeperWorkspace({
      onOrders: (list) => {
        setOrders(list);
        setLoading(false);
        setErrorBanner(null);
      },
      onError: (err) => {
        setErrorBanner(err.message);
        setLoading(false);
      },
    });
    return () => unsub();
  }, []);

  const matchedOrder = useMemo(() => {
    const needle = searchedId.trim().toLowerCase();
    if (!needle) return null;
    return orders.find((o) => o.order_id.trim().toLowerCase() === needle) || null;
  }, [orders, searchedId]);

  const completedOrders = useMemo(() => {
    const q = completedSearch.trim().toLowerCase();
    return orders
      .filter((o) => o.order_status === 'Delivered')
      .filter((o) => !q || o.order_id.toLowerCase().includes(q))
      .sort((a, b) => {
        const aTime = a.delivered_at || a.status_updated_at || a.updated_at || '';
        const bTime = b.delivered_at || b.status_updated_at || b.updated_at || '';
        return bTime.localeCompare(aTime);
      });
  }, [orders, completedSearch]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSearchedId(searchInput.trim());
  };

  const handleAdvanceStatus = async (order: ShopkeeperOrder, nextStatus: NormalOrderStatus) => {
    setBusyOrderId(order.id);
    try {
      await shopkeeperUpdateOrderStatus({
        orderId: order.id,
        orderRef: order.order_id,
        previousStatus: order.order_status,
        status: nextStatus,
        actor: user,
      });
      showToast('ok', `Order ${order.order_id} updated to ${nextStatus}.`);
    } catch (err) {
      showToast('err', extractFriendlyError(err, 'Could not update order status.'));
    } finally {
      setBusyOrderId(null);
    }
  };

  const navItems: { id: ShopkeeperTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'search', label: 'Search Orders', icon: Search },
    { id: 'completed', label: 'Completed Orders', icon: CheckCircle2 },
  ];

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-950/40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Strictly Two-Section Navigation */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-slate-200 bg-white transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
          <button
            type="button"
            onClick={onBackToStore}
            className="flex items-center gap-2 font-display text-lg font-bold tracking-tight text-slate-900"
          >
            <Leaf className="h-5 w-5 text-emerald-700" />
            <span>Sri Fresh Cuts</span>
          </button>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="text-slate-500 lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="border-b border-slate-100 px-5 py-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Shopkeeper Portal
          </p>
          <p className="mt-0.5 truncate text-sm font-semibold text-slate-900">{user.full_name}</p>
          <p className="font-mono text-[11px] text-slate-500">{user.shopkeeper_id || 'STAFF'}</p>
        </div>

        <nav className="flex-1 space-y-1 px-3 py-4">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setSidebarOpen(false);
                }}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? 'bg-emerald-50 text-emerald-900'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-3">
          <button
            type="button"
            onClick={onLogout}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-rose-700 hover:bg-rose-50"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span>Logout</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white/95 px-4 backdrop-blur-sm sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-100 whitespace-nowrap shrink-0"
              aria-label="Sign out"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 lg:hidden shrink-0"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="truncate font-display text-base font-bold text-slate-900 sm:text-xl">
              {tab === 'search' ? 'Search Orders' : 'Completed Orders'}
            </h1>
          </div>
          <span className="hidden text-xs font-medium text-slate-500 sm:inline">Shopkeeper</span>
        </header>

        {toast && (
          <div className="fixed bottom-5 right-5 z-50 max-w-sm rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-lg">
            <div className="flex items-start gap-2.5 text-sm">
              {toast.kind === 'ok' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
              ) : (
                <X className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              )}
              <span className="text-slate-800">{toast.text}</span>
            </div>
          </div>
        )}

        <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
          {errorBanner && (
            <div className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              {errorBanner}
            </div>
          )}

          {/* SECTION 1: SEARCH ORDERS (Default Landing Page) */}
          {tab === 'search' && (
            <div className="space-y-6">
              <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  Find Order by Exact Order ID
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Enter the exact Order ID (for example: <span className="font-mono font-semibold text-slate-700">ORD1001</span>) to view packing details and update fulfillment status.
                </p>
                <form onSubmit={handleSearchSubmit} className="mt-4 flex flex-col gap-2.5 sm:flex-row">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={searchInput}
                      onChange={(e) => setSearchInput(e.target.value)}
                      placeholder="Enter exact Order ID (e.g. ORD1001)"
                      className="h-11 w-full rounded-lg border border-slate-300 bg-white pl-10 pr-3 font-mono text-sm uppercase outline-none focus:border-emerald-700"
                    />
                  </div>
                  <button
                    type="submit"
                    className="h-11 rounded-lg bg-emerald-700 px-6 text-sm font-semibold text-white hover:bg-emerald-800 whitespace-nowrap"
                  >
                    Search Order
                  </button>
                  {searchedId && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchInput('');
                        setSearchedId('');
                      }}
                      className="h-11 rounded-lg border border-slate-200 px-4 text-sm font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap"
                    >
                      Clear
                    </button>
                  )}
                </form>
              </div>

              {loading ? (
                <div className="h-44 animate-pulse rounded-2xl bg-slate-200/70" />
              ) : !searchedId ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
                  <Search className="mx-auto mb-3 h-8 w-8 text-slate-400" />
                  <p className="text-sm font-medium text-slate-700">
                    Enter an exact Order ID above to pull up its packing details.
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Only confirmed orders sent for fulfillment are searchable here.
                  </p>
                </div>
              ) : !matchedOrder ? (
                <div className="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center">
                  <p className="text-sm font-semibold text-slate-900">
                    No order found matching &ldquo;{searchedId}&rdquo;
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Check the exact Order ID spelling (for example, ORD1001) and try again.
                  </p>
                </div>
              ) : (() => {
                const currentIdx = WORKFLOW_STEPS.indexOf(matchedOrder.order_status);
                const nextAction = NEXT_STATUS_MAP[matchedOrder.order_status];
                const NextIcon = nextAction?.icon;
                return (
                  <article className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
                    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                      <div>
                        <p className="text-xs font-medium text-slate-500">Order ID</p>
                        <h3 className="mt-0.5 font-mono text-2xl font-bold text-slate-900">
                          {matchedOrder.order_id}
                        </h3>
                        <p className="mt-1 text-xs text-slate-500">
                          Customer: <strong className="text-slate-900">{matchedOrder.customer_name}</strong>
                        </p>
                      </div>
                      <StatusText status={matchedOrder.order_status} />
                    </div>

                    <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-sm">
                      <div className="flex items-start gap-2.5">
                        {matchedOrder.fulfillment_type === 'pickup' ? (
                          <Store className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                        ) : (
                          <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                        )}
                        <div>
                          <p className="text-xs font-semibold text-slate-600">
                            {matchedOrder.fulfillment_type === 'pickup'
                              ? 'Fulfillment: Store Pickup'
                              : 'Fulfillment: Delivery'}
                          </p>
                          <p className="mt-0.5 text-slate-900">
                            {matchedOrder.fulfillment_type === 'pickup'
                              ? 'Customer will pick up this order at the store (no delivery address required).'
                              : matchedOrder.delivery_address || 'Delivery address not specified'}
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="mt-5">
                      <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Ordered Products &amp; Packet Quantities
                      </h4>
                      <div className="overflow-x-auto rounded-xl border border-slate-200">
                        <table className="w-full text-left text-sm">
                          <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                            <tr>
                              <th className="px-4 py-2.5">Product ID</th>
                              <th className="px-4 py-2.5">Product Name</th>
                              <th className="px-4 py-2.5">Pack Size</th>
                              <th className="px-4 py-2.5 text-right">Packets</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {matchedOrder.items.map((item, idx) => (
                              <tr key={`${item.product_id}-${idx}`}>
                                <td className="px-4 py-2.5 font-mono text-xs font-bold text-emerald-800 whitespace-nowrap">
                                  {item.product_code || (item.variant_code ? `#${item.variant_code}` : '—')}
                                </td>
                                <td className="px-4 py-2.5 font-medium text-slate-900">
                                  {item.product_name}
                                </td>
                                <td className="px-4 py-2.5 text-slate-600">
                                  {item.pack_size || item.unit}
                                </td>
                                <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                                  {item.quantity} packet{item.quantity === 1 ? '' : 's'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* Workflow progress bar */}
                    <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-5">
                      {WORKFLOW_STEPS.map((step, i) => (
                        <div key={step} className="text-center">
                          <div
                            className={`mb-1.5 h-1.5 w-full rounded-full ${
                              currentIdx >= i ? 'bg-emerald-700' : 'bg-slate-200'
                            }`}
                          />
                          <span
                            className={`text-[11px] leading-tight ${
                              currentIdx >= i ? 'font-semibold text-emerald-900' : 'text-slate-400'
                            }`}
                          >
                            {step}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                      <p className="text-xs text-slate-500">
                        Last updated:{' '}
                        {formatDateTime(matchedOrder.status_updated_at || matchedOrder.updated_at)}
                      </p>
                      {nextAction && NextIcon ? (
                        <button
                          type="button"
                          disabled={busyOrderId === matchedOrder.id}
                          onClick={() => handleAdvanceStatus(matchedOrder, nextAction.next)}
                          className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                        >
                          <NextIcon className="h-4 w-4" />
                          <span>
                            {busyOrderId === matchedOrder.id ? 'Updating…' : nextAction.label}
                          </span>
                        </button>
                      ) : matchedOrder.order_status === 'Delivered' ? (
                        <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-700">
                          <CheckCircle2 className="h-4 w-4" />
                          Delivered
                        </span>
                      ) : (
                        <span className="text-xs text-slate-500">
                          No further status transition available.
                        </span>
                      )}
                    </div>
                  </article>
                );
              })()}
            </div>
          )}

          {/* SECTION 2: COMPLETED ORDERS (Delivered Only) */}
          {tab === 'completed' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-slate-600">
                  Delivered orders ({completedOrders.length})
                </p>
                <div className="relative w-full sm:w-72">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={completedSearch}
                    onChange={(e) => setCompletedSearch(e.target.value)}
                    placeholder="Search by Order ID…"
                    className="h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 font-mono text-xs outline-none focus:border-emerald-700"
                  />
                </div>
              </div>

              {loading ? (
                <div className="h-44 animate-pulse rounded-2xl bg-slate-200/70" />
              ) : completedOrders.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white px-6 py-14 text-center text-sm text-slate-500">
                  No delivered orders match your search yet.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                      <tr>
                        <th className="px-4 py-3">Order ID</th>
                        <th className="px-4 py-3">Customer Name</th>
                        <th className="px-4 py-3">Fulfillment</th>
                        <th className="px-4 py-3">Ordered Products &amp; Quantities</th>
                        <th className="px-4 py-3 whitespace-nowrap">Delivery Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {completedOrders.map((ord) => (
                        <tr key={ord.id}>
                          <td className="px-4 py-3 font-mono text-xs font-bold text-slate-900 whitespace-nowrap">
                            {ord.order_id}
                          </td>
                          <td className="px-4 py-3 text-sm font-medium text-slate-800 whitespace-nowrap">
                            {ord.customer_name}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700 whitespace-nowrap">
                            {ord.fulfillment_type === 'pickup' ? 'Store Pickup' : 'Delivery'}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">
                            <ul className="space-y-1">
                              {ord.items.map((it, idx) => (
                                <li key={`${it.product_id}-${idx}`}>
                                  {(it.product_code || it.variant_code) && (
                                    <span className="mr-1.5 font-mono text-[11px] font-bold text-emerald-800">
                                      {it.product_code ? `[${it.product_code}]` : `#${it.variant_code}`}
                                    </span>
                                  )}
                                  <span className="font-medium text-slate-900">{it.product_name}</span>
                                  {it.pack_size ? ` (${it.pack_size})` : ''} —{' '}
                                  <span className="font-mono font-semibold tabular-nums">
                                    {it.quantity} packet{it.quantity === 1 ? '' : 's'}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                            {formatDateTime(ord.delivered_at || ord.status_updated_at || ord.updated_at)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
};

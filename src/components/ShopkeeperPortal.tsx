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
  Package,
  PackageCheck,
  Save,
  Search,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import { formatDate, formatDateTime } from '../lib/api';
import { extractFriendlyError } from '../lib/firebase';
import {
  shopkeeperUpdateOrderStatus,
  shopkeeperUpdatePreOrderStatus,
  shopkeeperUpdateStock,
  shopkeeperUpdateVariantStock,
  subscribeShopkeeperWorkspace,
} from '../lib/firestoreService';
import { NotificationCenter } from './NotificationCenter';
import { StatusText } from './StatusText';
import { VegetableVisual } from './VegetableVisual';
import type {
  AuthSessionUser,
  Category,
  NormalOrderStatus,
  PreOrderStatus,
  ShopkeeperOrder,
  ShopkeeperPreOrder,
  ShopkeeperProduct,
  ShopkeeperVariant,
} from '../types';

type ShopTab =
  | 'dashboard'
  | 'products'
  | 'orders'
  | 'preorders'
  | 'search'
  | 'collections'
  | 'completed_orders'
  | 'completed_preorders'
  | 'profile';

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
  const [products, setProducts] = useState<ShopkeeperProduct[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [orders, setOrders] = useState<ShopkeeperOrder[]>([]);
  const [preOrders, setPreOrders] = useState<ShopkeeperPreOrder[]>([]);
  const [collectionFilter, setCollectionFilter] = useState<'today' | 'tomorrow' | 'upcoming' | 'completed'>('today');
  const [searchCode, setSearchCode] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [stockDrafts, setStockDrafts] = useState<Record<string, number>>({});
  const [availDrafts, setAvailDrafts] = useState<Record<string, 'available' | 'out_of_stock' | 'disabled'>>({});
  const [historyDate, setHistoryDate] = useState('');
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast((p) => (p?.text === text ? null : p)), 4000);
  }, []);

  useEffect(() => {
    const unsub = subscribeShopkeeperWorkspace({
      onProducts: setProducts,
      onCategories: setCategories,
      onOrders: setOrders,
      onPreOrders: setPreOrders,
      onError: (err) => showToast('err', err.message),
    });
    return () => unsub();
  }, [showToast]);

  const catName = (catId: string) =>
    categories.find((c) => c.id === catId)?.category_name || 'Produce';

  const updateOrderStatus = async (order: ShopkeeperOrder, status: NormalOrderStatus) => {
    setBusyId(order.id);
    try {
      await shopkeeperUpdateOrderStatus({
        orderId: order.id,
        orderRef: order.order_id,
        previousStatus: order.order_status,
        status,
        actor: user,
      });
      showToast('ok', `Order ${order.order_id} updated to ${status}.`);
    } catch (err) {
      showToast('err', extractFriendlyError(err, 'Could not update order.'));
    } finally {
      setBusyId(null);
    }
  };

  const updatePreOrderStatus = async (pre: ShopkeeperPreOrder, status: PreOrderStatus) => {
    setBusyId(pre.id);
    try {
      await shopkeeperUpdatePreOrderStatus({
        preOrderId: pre.id,
        orderRef: pre.pre_order_id,
        previousStatus: pre.pre_order_status,
        status,
        actor: user,
      });
      showToast('ok', `Pre-order ${pre.pre_order_id} updated to ${status}.`);
    } catch (err) {
      showToast('err', extractFriendlyError(err, 'Could not update pre-order.'));
    } finally {
      setBusyId(null);
    }
  };

  const saveProductStock = async (product: ShopkeeperProduct) => {
    const nextStock = stockDrafts[product.id] ?? product.stock_quantity;
    const nextAvail = availDrafts[product.id] ?? product.availability;
    setBusyId(product.id);
    try {
      await shopkeeperUpdateStock({
        actorUid: user.id,
        product,
        newStock: nextStock,
        availability: nextAvail,
      });
      showToast('ok', `${product.product_name} stock updated to ${nextStock}.`);
    } catch (err) {
      showToast('err', extractFriendlyError(err, 'Could not update stock.'));
    } finally {
      setBusyId(null);
    }
  };

  const saveVariantStock = async (productName: string, v: ShopkeeperVariant) => {
    const key = `var:${v.id}`;
    const nextStock = stockDrafts[key] ?? v.stock_quantity;
    const nextAvail = availDrafts[key] ?? v.availability;
    setBusyId(key);
    try {
      await shopkeeperUpdateVariantStock({
        actorUid: user.id,
        variant: v,
        productName,
        newStock: nextStock,
        availability: nextAvail,
      });
      showToast('ok', `${productName} (#${v.variant_code} · ${v.pack_size}) stock updated.`);
    } catch (err) {
      showToast('err', extractFriendlyError(err, 'Could not update variant stock.'));
    } finally {
      setBusyId(null);
    }
  };

  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

  const stats = useMemo(() => {
    const active = orders.filter((o) => !['Completed', 'Delivered', 'Cancelled'].includes(o.order_status));
    return {
      total_orders: orders.length,
      new_orders: orders.filter((o) => o.order_status === 'Confirmed').length,
      preparing_orders: orders.filter((o) => o.order_status === 'Preparing' || o.order_status === 'Processing').length,
      ready_orders: orders.filter((o) => o.order_status === 'Ready for Pickup' || o.order_status === 'Ready for Delivery' || o.order_status === 'Out for Delivery').length,
      completed_orders: orders.filter((o) => o.order_status === 'Completed' || o.order_status === 'Delivered').length,
      total_preorders: preOrders.length,
      today_collections: preOrders.filter(
        (p) => !['Completed', 'Delivered', 'Cancelled'].includes(p.pre_order_status) && p.expected_collection_date === today
      ).length,
      upcoming_collections: preOrders.filter(
        (p) => !['Completed', 'Delivered', 'Cancelled'].includes(p.pre_order_status) && p.expected_collection_date >= today
      ).length,
      active_count: active.length,
    };
  }, [orders, preOrders, today]);

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.product_name.toLowerCase().includes(q) ||
        p.product_code.toLowerCase().includes(q) ||
        catName(p.category_id).toLowerCase().includes(q) ||
        (p.variants || []).some((v) => String(v.variant_code).includes(q) || v.pack_size.toLowerCase().includes(q))
    );
  }, [products, productSearch, categories]);

  const filteredCollections = useMemo(() => {
    return preOrders.filter((p) => {
      if (collectionFilter === 'completed') return p.pre_order_status === 'Completed' || p.pre_order_status === 'Delivered';
      if (['Completed', 'Delivered', 'Cancelled'].includes(p.pre_order_status)) return false;
      if (collectionFilter === 'today') return p.expected_collection_date === today;
      if (collectionFilter === 'tomorrow') return p.expected_collection_date === tomorrow;
      return p.expected_collection_date >= today;
    });
  }, [preOrders, collectionFilter, today, tomorrow]);

  const searchResult = useMemo(() => {
    const q = searchCode.trim().toLowerCase();
    if (!q) return null;
    return {
      orders: orders.filter(
        (o) =>
          o.order_id.toLowerCase().includes(q) ||
          o.customer_id.toLowerCase().includes(q) ||
          o.customer_name.toLowerCase().includes(q)
      ),
      pre_orders: preOrders.filter(
        (p) =>
          p.pre_order_id.toLowerCase().includes(q) ||
          p.customer_id.toLowerCase().includes(q) ||
          p.customer_name.toLowerCase().includes(q)
      ),
    };
  }, [searchCode, orders, preOrders]);

  const activeNormalOrders = orders.filter((o) => !['Completed', 'Delivered', 'Cancelled'].includes(o.order_status));
  const completedNormalOrders = orders.filter(
    (o) => (o.order_status === 'Completed' || o.order_status === 'Delivered') && (!historyDate || o.created_at.startsWith(historyDate))
  );
  const activePreOrders = preOrders.filter(
    (p) => !['Completed', 'Delivered', 'Cancelled'].includes(p.pre_order_status)
  );
  const completedPreOrders = preOrders.filter(
    (p) => (p.pre_order_status === 'Completed' || p.pre_order_status === 'Delivered') && (!historyDate || p.expected_collection_date.startsWith(historyDate))
  );

  const navItems: { id: ShopTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'products', label: 'Products & Stock', icon: Package },
    { id: 'orders', label: 'Normal Orders', icon: ClipboardList },
    { id: 'preorders', label: 'Pre-Orders', icon: ShieldCheck },
    { id: 'search', label: 'Search Order', icon: Search },
    { id: 'collections', label: 'Upcoming Collections', icon: CalendarClock },
    { id: 'completed_orders', label: 'Completed Orders', icon: PackageCheck },
    { id: 'completed_preorders', label: 'Completed Pre-Orders', icon: History },
    { id: 'profile', label: 'Profile', icon: User },
  ];

  // STRICTLY PRICE-FREE ORDER CARD (backed by /shopkeeperOrders — zero financial fields exist!)
  const renderOrderCard = (o: ShopkeeperOrder) => (
    <div key={o.id} className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">{o.order_id}</span>
            <span className="text-xs font-medium text-emerald-800">Confirmed Order</span>
            <span className="text-xs text-slate-400">·</span>
            <span className="text-sm font-medium text-slate-800">{o.customer_name}</span>
            <span className="font-mono text-xs text-slate-500">({o.customer_id})</span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            {o.customer_mobile ? `${o.customer_mobile} · ` : ''}Ordered {formatDate(o.created_at)}
            {o.status_updated_at ? (
              <>
                {' · '}Last updated {formatDateTime(o.status_updated_at)}
                {o.status_updated_by_name ? ` by ${o.status_updated_by_name}` : ''}
              </>
            ) : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <StatusText status={o.order_status} />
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
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {o.items.map((item, idx) => (
              <tr key={`${o.id}-it-${idx}`} className="hover:bg-slate-50/60">
                <td className="px-3 py-2 font-mono font-bold text-emerald-800 tabular-nums whitespace-nowrap">
                  {item.variant_code ? `#${item.variant_code}` : '—'}
                </td>
                <td className="px-3 py-2 font-medium text-slate-900">
                  {item.variant_code ? (
                    <span className="mr-1.5 inline-block rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-800">
                      ID {item.variant_code}
                    </span>
                  ) : null}
                  {item.product_name}
                </td>
                <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                  {item.pack_size || item.unit}
                </td>
                <td className="px-3 py-2 text-right font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                  {item.quantity} {item.pack_size ? (item.quantity === 1 ? 'pack' : 'packs') : item.unit}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {o.delivery_instructions && (
        <p className="mt-2.5 text-xs italic text-slate-600">
          Fulfillment instructions: {o.delivery_instructions}
        </p>
      )}

      {!['Completed', 'Delivered', 'Cancelled'].includes(o.order_status) && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
          {o.order_status === 'Confirmed' && (
            <button
              type="button"
              disabled={busyId === o.id}
              onClick={() => updateOrderStatus(o, 'Preparing')}
              className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              Start Preparation
            </button>
          )}
          {(o.order_status === 'Preparing' || o.order_status === 'Processing') && (
            <button
              type="button"
              disabled={busyId === o.id}
              onClick={() => updateOrderStatus(o, 'Ready for Delivery')}
              className="rounded-lg bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
            >
              Mark Ready for Delivery
            </button>
          )}
          {o.order_status === 'Ready for Delivery' && (
            <button
              type="button"
              disabled={busyId === o.id}
              onClick={() => updateOrderStatus(o, 'Out for Delivery')}
              className="rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              Mark Out for Delivery
            </button>
          )}
          {(o.order_status === 'Out for Delivery' || o.order_status === 'Ready for Pickup') && (
            <button
              type="button"
              disabled={busyId === o.id}
              onClick={() => updateOrderStatus(o, 'Delivered')}
              className="rounded-lg bg-emerald-800 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-900 disabled:opacity-50"
            >
              Mark Delivered
            </button>
          )}
        </div>
      )}
    </div>
  );

  // STRICTLY PRICE-FREE PRE-ORDER CARD (backed by /shopkeeperPreOrders — zero financial fields exist!)
  const renderPreOrderCard = (p: ShopkeeperPreOrder) => (
    <div key={p.id} className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
              {p.pre_order_id}
            </span>
            <span className="text-xs font-medium text-sky-800">Verified Pre-Order</span>
            <span className="text-xs text-slate-400">·</span>
            <span className="text-sm font-medium text-slate-800">{p.customer_name}</span>
            <span className="font-mono text-xs text-slate-500">({p.customer_id})</span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            {p.customer_mobile ? `${p.customer_mobile} · ` : ''}Pickup:{' '}
            <strong className="text-slate-900">{formatDate(p.expected_collection_date)}</strong>
            {p.status_updated_at ? (
              <>
                {' · '}Last updated {formatDateTime(p.status_updated_at)}
                {p.status_updated_by_name ? ` by ${p.status_updated_by_name}` : ''}
              </>
            ) : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <StatusText status={p.pre_order_status} />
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
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="px-3 py-2 font-mono font-bold text-emerald-800 tabular-nums whitespace-nowrap">
                {p.variant_code ? `#${p.variant_code}` : '—'}
              </td>
              <td className="px-3 py-2 font-medium text-slate-900">
                {p.variant_code ? (
                  <span className="mr-1.5 inline-block rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-800">
                    ID {p.variant_code}
                  </span>
                ) : null}
                {p.product_name}
              </td>
              <td className="px-3 py-2 text-slate-700 whitespace-nowrap">
                {p.pack_size || p.unit}
              </td>
              <td className="px-3 py-2 text-right font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                {p.quantity} {p.pack_size ? (p.quantity === 1 ? 'pack' : 'packs') : p.unit}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {p.notes && <p className="mt-2 text-xs italic text-slate-500">Note: {p.notes}</p>}

      {!['Completed', 'Delivered', 'Cancelled'].includes(p.pre_order_status) && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          {p.pre_order_status === 'Confirmed' && (
            <button
              type="button"
              disabled={busyId === p.id}
              onClick={() => updatePreOrderStatus(p, 'Preparing')}
              className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-40"
            >
              Start Preparation
            </button>
          )}
          {(p.pre_order_status === 'Preparing' || p.pre_order_status === 'Processing') && (
            <button
              type="button"
              disabled={busyId === p.id}
              onClick={() => updatePreOrderStatus(p, 'Ready for Delivery')}
              className="rounded-lg bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-40"
            >
              Mark Ready for Delivery
            </button>
          )}
          {p.pre_order_status === 'Ready for Delivery' && (
            <button
              type="button"
              disabled={busyId === p.id}
              onClick={() => updatePreOrderStatus(p, 'Out for Delivery')}
              className="rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-40"
            >
              Mark Out for Delivery
            </button>
          )}
          {(p.pre_order_status === 'Out for Delivery' || p.pre_order_status === 'Ready for Pickup') && (
            <button
              type="button"
              disabled={busyId === p.id}
              onClick={() => updatePreOrderStatus(p, 'Delivered')}
              className="rounded-lg bg-emerald-800 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-900 disabled:opacity-40"
            >
              Mark Delivered
            </button>
          )}
        </div>
      )}
    </div>
  );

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
          <p className="mt-1 text-[10px] font-medium text-emerald-700">
            Operational Fulfillment Access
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

      {sidebarOpen && (
        <div className="fixed inset-0 z-30 bg-slate-950/30 lg:hidden" onClick={() => setSidebarOpen(false)} />
      )}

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
          <NotificationCenter enabled={true} user={user} />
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
                <p className="text-sm text-slate-500">
                  Operational stock status, confirmed orders, and verified pre-orders. Financial information is restricted to administrators.
                </p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  { label: 'Active Products', value: products.length },
                  { label: 'Total Confirmed Orders', value: stats.total_orders },
                  { label: 'New Orders', value: stats.new_orders },
                  { label: 'Being Prepared', value: stats.preparing_orders },
                  { label: 'Ready / Out', value: stats.ready_orders },
                  { label: 'Completed Orders', value: stats.completed_orders },
                  { label: "Today's Collections", value: stats.today_collections },
                  { label: 'Upcoming Collections', value: stats.upcoming_collections },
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
                    <h2 className="font-display text-lg font-semibold">Incoming Orders</h2>
                    <button type="button" onClick={() => setTab('orders')} className="text-xs font-medium text-emerald-700 hover:underline">
                      Open queue
                    </button>
                  </div>
                  {activeNormalOrders.length === 0 ? (
                    <p className="py-6 text-sm text-slate-500">No pending orders right now.</p>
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
                            {p.variant_code ? (
                              <span className="ml-2 font-mono text-[11px] font-semibold text-emerald-800">
                                #{p.variant_code}
                              </span>
                            ) : null}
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

          {tab === 'products' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">Products &amp; Stock</h1>
                  <p className="text-sm text-slate-500">
                    Update operational stock quantities and availability. Loaded from the price-free shopkeeper catalog.
                  </p>
                </div>
                <input
                  type="text"
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  placeholder="Search product or variant ID…"
                  className="w-full max-w-xs rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm outline-none focus:border-emerald-700"
                />
              </div>

              {filteredProducts.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
                  No products found in the catalog yet. Products added by the administrator will appear here automatically.
                </div>
              ) : (
                <div className="space-y-4">
                  {filteredProducts.map((p) => {
                    const pStock = stockDrafts[p.id] ?? p.stock_quantity;
                    const pAvail = availDrafts[p.id] ?? p.availability;
                    return (
                      <div key={p.id} className="rounded-xl border border-slate-200 bg-white p-5">
                        <div className="flex flex-wrap items-start gap-4">
                          <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                            <VegetableVisual src={p.image_url} name={p.product_name} className="h-full w-full" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="font-display text-base font-bold text-slate-900">{p.product_name}</h3>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                                {p.product_code}
                              </span>
                              <span className="text-xs text-slate-500">{catName(p.category_id)}</span>
                            </div>
                            {p.description && (
                              <p className="mt-1 line-clamp-2 text-xs text-slate-600">{p.description}</p>
                            )}
                            <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
                              <label className="flex items-center gap-1.5 text-slate-600">
                                <span>Stock ({p.unit}):</span>
                                <input
                                  type="number"
                                  min={0}
                                  value={pStock}
                                  onChange={(e) =>
                                    setStockDrafts((prev) => ({
                                      ...prev,
                                      [p.id]: Math.max(0, Number(e.target.value) || 0),
                                    }))
                                  }
                                  className="w-20 rounded-md border border-slate-300 px-2 py-1 text-right font-mono text-xs text-slate-900"
                                />
                              </label>
                              <select
                                value={pAvail}
                                onChange={(e) =>
                                  setAvailDrafts((prev) => ({
                                    ...prev,
                                    [p.id]: e.target.value as 'available' | 'out_of_stock' | 'disabled',
                                  }))
                                }
                                className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                              >
                                <option value="available">Available</option>
                                <option value="out_of_stock">Out of Stock</option>
                                <option value="disabled">Unavailable</option>
                              </select>
                              <button
                                type="button"
                                disabled={busyId === p.id}
                                onClick={() => saveProductStock(p)}
                                className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                              >
                                <Save className="h-3.5 w-3.5" />
                                Save
                              </button>
                            </div>
                          </div>
                        </div>

                        {p.variants && p.variants.length > 0 && (
                          <div className="mt-4 overflow-x-auto rounded-lg border border-slate-100">
                            <table className="w-full text-left text-xs">
                              <thead className="border-b border-slate-100 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                                <tr>
                                  <th className="px-3 py-2">Variant ID</th>
                                  <th className="px-3 py-2">Pack Size</th>
                                  <th className="px-3 py-2">Unit</th>
                                  <th className="px-3 py-2 text-right">Stock</th>
                                  <th className="px-3 py-2">Availability</th>
                                  <th className="px-3 py-2 text-right">Action</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {p.variants.map((v) => {
                                  const key = `var:${v.id}`;
                                  const vStock = stockDrafts[key] ?? v.stock_quantity;
                                  const vAvail = availDrafts[key] ?? v.availability;
                                  return (
                                    <tr key={v.id}>
                                      <td className="px-3 py-2 font-mono font-bold text-emerald-800">#{v.variant_code}</td>
                                      <td className="px-3 py-2 font-medium text-slate-900">{v.pack_size}</td>
                                      <td className="px-3 py-2 text-slate-600">{v.unit}</td>
                                      <td className="px-3 py-2 text-right">
                                        <input
                                          type="number"
                                          min={0}
                                          value={vStock}
                                          onChange={(e) =>
                                            setStockDrafts((prev) => ({
                                              ...prev,
                                              [key]: Math.max(0, Number(e.target.value) || 0),
                                            }))
                                          }
                                          className="w-20 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs"
                                        />
                                      </td>
                                      <td className="px-3 py-2">
                                        <select
                                          value={vAvail}
                                          onChange={(e) =>
                                            setAvailDrafts((prev) => ({
                                              ...prev,
                                              [key]: e.target.value as 'available' | 'out_of_stock' | 'disabled',
                                            }))
                                          }
                                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                                        >
                                          <option value="available">Available</option>
                                          <option value="out_of_stock">Out of Stock</option>
                                          <option value="disabled">Unavailable</option>
                                        </select>
                                      </td>
                                      <td className="px-3 py-2 text-right">
                                        <button
                                          type="button"
                                          disabled={busyId === key}
                                          onClick={() => saveVariantStock(p.product_name, v)}
                                          className="rounded bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                                        >
                                          Update
                                        </button>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'orders' && (
            <div className="space-y-4">
              <h1 className="font-display text-2xl font-bold text-slate-900">Confirmed Orders Queue</h1>
              {activeNormalOrders.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
                  No active confirmed orders waiting for preparation.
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
                  This queue shows only pre-orders confirmed by the administrator. No pricing or payment data is stored in shopkeeper collections.
                </p>
              </div>
              <h1 className="font-display text-2xl font-bold text-slate-900">Verified Pre-Orders Queue</h1>
              {activePreOrders.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
                  No verified pre-orders currently waiting for preparation.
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
                <p className="text-sm text-slate-500">Enter an Order ID (ORD1001), Pre-Order ID (PRE1001), or Customer ID.</p>
              </div>
              <input
                type="text"
                value={searchCode}
                onChange={(e) => setSearchCode(e.target.value)}
                placeholder="ORD1001, PRE1001, or customer name…"
                className="w-full max-w-xl rounded-lg border border-slate-300 bg-white px-4 py-2.5 font-mono text-sm outline-none focus:border-emerald-700"
              />
              {searchResult && (
                <div className="space-y-5">
                  {searchResult.orders.length === 0 && searchResult.pre_orders.length === 0 && (
                    <p className="text-sm text-slate-500">No confirmed orders or pre-orders matched &quot;{searchCode}&quot;.</p>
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
                  {tab === 'completed_orders' ? 'Completed Orders' : 'Completed Pre-Orders'}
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
                  ? <p className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">No completed orders yet.</p>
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
                  <dd className="inline-flex items-center gap-1 font-medium text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Price-Free Stock &amp; Fulfillment Only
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

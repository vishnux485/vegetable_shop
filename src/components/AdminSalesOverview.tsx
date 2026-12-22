import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, Printer, Search, TrendingDown, TrendingUp } from 'lucide-react';
import { downloadCsv, formatDateTime, formatINR, getIstDateKey, getTodayIstDateKey } from '../lib/api';
import { StatusText } from './StatusText';
import type { Order } from '../types';

type DatePreset =
  | 'today'
  | 'yesterday'
  | 'last7'
  | 'last30'
  | 'this_month'
  | 'prev_month'
  | 'custom';

interface AdminSalesOverviewProps {
  orders: Order[];
  loading: boolean;
}

const CANCELLED_STATUSES = new Set([
  'Cancelled',
  'Payment Failed',
  'Payment Cancelled',
  'Payment Rejected',
]);

const COLLECTED_PAYMENT_STATUSES = new Set([
  'Collected',
  'Paid',
  'Approved',
  'Successful',
]);

function isCancelledOrder(order: Order): boolean {
  return CANCELLED_STATUSES.has(order.order_status);
}

function isCodOrder(order: Order): boolean {
  return order.payment_method === 'cod';
}

function isPaymentCollected(order: Order): boolean {
  if (isCancelledOrder(order)) return false;
  if (order.payment_verified) return true;
  if (COLLECTED_PAYMENT_STATUSES.has(order.payment_status)) return true;
  return false;
}

function displayStatusGroup(order: Order): 'Confirmed' | 'Delivered' | 'Cancelled' {
  if (isCancelledOrder(order)) return 'Cancelled';
  if (order.order_status === 'Delivered' || order.order_status === 'Completed') return 'Delivered';
  return 'Confirmed';
}

function shiftIstDateKey(baseKey: string, deltaDays: number): string {
  const [y, m, d] = baseKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return getIstDateKey(dt);
}

function monthRange(year: number, monthIndex: number): { from: string; to: string } {
  const start = new Date(Date.UTC(year, monthIndex, 1));
  const end = new Date(Date.UTC(year, monthIndex + 1, 0));
  return { from: getIstDateKey(start), to: getIstDateKey(end) };
}

function getIsoWeekLabel(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const day = dt.getUTCDay() || 7;
  const monday = new Date(dt);
  monday.setUTCDate(dt.getUTCDate() - day + 1);
  return getIstDateKey(monday).slice(5); // MM-DD week start
}

function roundMoney(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

const PIE_COLORS = ['#047857', '#d97706'];

export const AdminSalesOverview: React.FC<AdminSalesOverviewProps> = ({ orders, loading }) => {
  const todayKey = useMemo(() => getTodayIstDateKey(), []);
  const [preset, setPreset] = useState<DatePreset>('last30');
  const [customFrom, setCustomFrom] = useState(() => shiftIstDateKey(todayKey, -29));
  const [customTo, setCustomTo] = useState(() => todayKey);
  const [search, setSearch] = useState('');

  const { rangeFrom, rangeTo } = useMemo(() => {
    const [ty, tm] = todayKey.split('-').map(Number);
    switch (preset) {
      case 'today':
        return { rangeFrom: todayKey, rangeTo: todayKey };
      case 'yesterday': {
        const y = shiftIstDateKey(todayKey, -1);
        return { rangeFrom: y, rangeTo: y };
      }
      case 'last7':
        return { rangeFrom: shiftIstDateKey(todayKey, -6), rangeTo: todayKey };
      case 'last30':
        return { rangeFrom: shiftIstDateKey(todayKey, -29), rangeTo: todayKey };
      case 'this_month': {
        const r = monthRange(ty, (tm || 1) - 1);
        return { rangeFrom: r.from, rangeTo: r.to };
      }
      case 'prev_month': {
        const r = monthRange(ty, (tm || 1) - 2);
        return { rangeFrom: r.from, rangeTo: r.to };
      }
      case 'custom':
        return {
          rangeFrom: customFrom <= customTo ? customFrom : customTo,
          rangeTo: customFrom <= customTo ? customTo : customFrom,
        };
    }
  }, [preset, todayKey, customFrom, customTo]);

  // Deduplicate orders strictly by internal ID / order_id
  const uniqueOrders = useMemo(() => {
    const seen = new Set<string>();
    const out: Order[] = [];
    for (const o of orders) {
      const key = o.id || o.order_id;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(o);
    }
    return out;
  }, [orders]);

  const filteredOrders = useMemo(() => {
    return uniqueOrders
      .filter((o) => {
        const day = getIstDateKey(o.created_at);
        if (!day) return false;
        return day >= rangeFrom && day <= rangeTo;
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [uniqueOrders, rangeFrom, rangeTo]);

  const metrics = useMemo(() => {
    let totalSales = 0;
    let collectedRevenue = 0;
    let pendingUpi = 0;
    let pendingCod = 0;
    let confirmedCount = 0;
    let deliveredCount = 0;
    let cancelledCount = 0;
    let activeOrderCount = 0;
    let upiAmount = 0;
    let codAmount = 0;
    let upiCount = 0;
    let codCount = 0;

    for (const o of filteredOrders) {
      const amt = Number.isFinite(o.total_amount) ? o.total_amount : 0;
      const group = displayStatusGroup(o);
      if (group === 'Cancelled') {
        cancelledCount += 1;
        continue;
      }
      activeOrderCount += 1;
      totalSales += amt;

      if (group === 'Delivered') deliveredCount += 1;
      else confirmedCount += 1;

      const cod = isCodOrder(o);
      if (cod) {
        codAmount += amt;
        codCount += 1;
      } else {
        upiAmount += amt;
        upiCount += 1;
      }

      if (isPaymentCollected(o)) {
        collectedRevenue += amt;
      } else if (cod) {
        pendingCod += amt;
      } else {
        pendingUpi += amt;
      }
    }

    const avgOrderValue = activeOrderCount > 0 ? totalSales / activeOrderCount : 0;
    return {
      totalSales: roundMoney(totalSales),
      collectedRevenue: roundMoney(collectedRevenue),
      pendingUpi: roundMoney(pendingUpi),
      pendingCod: roundMoney(pendingCod),
      totalOrders: filteredOrders.length,
      activeOrderCount,
      confirmedCount,
      deliveredCount,
      cancelledCount,
      avgOrderValue: roundMoney(avgOrderValue),
      upiAmount: roundMoney(upiAmount),
      codAmount: roundMoney(codAmount),
      upiCount,
      codCount,
    };
  }, [filteredOrders]);

  // Daily sales trend
  const dailySeries = useMemo(() => {
    const map = new Map<string, { date: string; sales: number; collected: number; orders: number }>();
    for (const o of filteredOrders) {
      if (isCancelledOrder(o)) continue;
      const day = getIstDateKey(o.created_at);
      if (!day) continue;
      const prev = map.get(day) || { date: day, sales: 0, collected: 0, orders: 0 };
      prev.sales = roundMoney(prev.sales + (o.total_amount || 0));
      if (isPaymentCollected(o)) prev.collected = roundMoney(prev.collected + (o.total_amount || 0));
      prev.orders += 1;
      map.set(day, prev);
    }
    return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
  }, [filteredOrders]);

  // Weekly sales comparison
  const weeklySeries = useMemo(() => {
    const map = new Map<string, { week: string; sales: number; orders: number }>();
    for (const o of filteredOrders) {
      if (isCancelledOrder(o)) continue;
      const day = getIstDateKey(o.created_at);
      if (!day) continue;
      const wk = `Wk ${getIsoWeekLabel(day)}`;
      const prev = map.get(wk) || { week: wk, sales: 0, orders: 0 };
      prev.sales = roundMoney(prev.sales + (o.total_amount || 0));
      prev.orders += 1;
      map.set(wk, prev);
    }
    return [...map.values()].sort((a, b) => a.week.localeCompare(b.week));
  }, [filteredOrders]);

  // Monthly sales trend
  const monthlySeries = useMemo(() => {
    const map = new Map<string, { month: string; sales: number; collected: number; orders: number }>();
    for (const o of filteredOrders) {
      if (isCancelledOrder(o)) continue;
      const day = getIstDateKey(o.created_at);
      if (!day) continue;
      const month = day.slice(0, 7);
      const prev = map.get(month) || { month, sales: 0, collected: 0, orders: 0 };
      prev.sales = roundMoney(prev.sales + (o.total_amount || 0));
      if (isPaymentCollected(o)) prev.collected = roundMoney(prev.collected + (o.total_amount || 0));
      prev.orders += 1;
      map.set(month, prev);
    }
    return [...map.values()].sort((a, b) => a.month.localeCompare(b.month));
  }, [filteredOrders]);

  // Product sales performance strictly from non-cancelled order items
  const productPerformance = useMemo(() => {
    const map = new Map<
      string,
      {
        productId: string;
        productCode: string;
        productName: string;
        packetsSold: number;
        salesValue: number;
        orderIds: Set<string>;
      }
    >();
    for (const o of filteredOrders) {
      if (isCancelledOrder(o)) continue;
      for (const it of o.items || []) {
        const key = it.product_id || it.product_code || it.product_name;
        const entry = map.get(key) || {
          productId: it.product_id || '',
          productCode: it.product_code || (it.variant_code ? `#${it.variant_code}` : '—'),
          productName: it.product_name || 'Unknown Product',
          packetsSold: 0,
          salesValue: 0,
          orderIds: new Set<string>(),
        };
        entry.packetsSold += Math.max(0, Number(it.quantity || 0));
        entry.salesValue = roundMoney(entry.salesValue + Number(it.subtotal || it.unit_price * it.quantity || 0));
        entry.orderIds.add(o.id || o.order_id);
        map.set(key, entry);
      }
    }
    return [...map.values()]
      .map((r) => ({
        productId: r.productId,
        productCode: r.productCode,
        productName: r.productName,
        packetsSold: r.packetsSold,
        salesValue: r.salesValue,
        orderCount: r.orderIds.size,
      }))
      .sort((a, b) => b.packetsSold - a.packetsSold);
  }, [filteredOrders]);

  const bestSelling = productPerformance[0] || null;
  const lowestSelling = productPerformance.length > 1 ? productPerformance[productPerformance.length - 1] : null;

  const paymentPieData = useMemo(
    () => [
      { name: 'UPI', value: metrics.upiAmount },
      { name: 'COD (Legacy)', value: metrics.codAmount },
    ].filter((d) => d.value > 0),
    [metrics.upiAmount, metrics.codAmount]
  );

  const statusComparisonData = useMemo(
    () => [
      { status: 'Confirmed', count: metrics.confirmedCount },
      { status: 'Delivered', count: metrics.deliveredCount },
      { status: 'Cancelled', count: metrics.cancelledCount },
    ],
    [metrics.confirmedCount, metrics.deliveredCount, metrics.cancelledCount]
  );

  const topProductsChartData = useMemo(
    () =>
      productPerformance.slice(0, 8).map((p) => ({
        name: p.productName.length > 18 ? `${p.productName.slice(0, 17)}…` : p.productName,
        qty: p.packetsSold,
      })),
    [productPerformance]
  );

  const searchableOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return filteredOrders;
    return filteredOrders.filter(
      (o) =>
        o.order_id.toLowerCase().includes(q) ||
        o.customer_name.toLowerCase().includes(q) ||
        (o.customer_mobile || '').toLowerCase().includes(q) ||
        (o.utr_number || '').toLowerCase().includes(q)
    );
  }, [filteredOrders, search]);

  // CSV exports
  const exportDailyCsv = () => {
    downloadCsv(
      `sree-fresh-cuts-daily-sales-${rangeFrom}-to-${rangeTo}.csv`,
      ['Date (IST)', 'Active Orders', 'Total Sales (INR)', 'Collected Revenue (INR)'],
      dailySeries.map((r) => [r.date, r.orders, r.sales.toFixed(2), r.collected.toFixed(2)])
    );
  };

  const exportMonthlyCsv = () => {
    downloadCsv(
      `sree-fresh-cuts-monthly-sales-${rangeFrom}-to-${rangeTo}.csv`,
      ['Month', 'Active Orders', 'Total Sales (INR)', 'Collected Revenue (INR)'],
      monthlySeries.map((r) => [r.month, r.orders, r.sales.toFixed(2), r.collected.toFixed(2)])
    );
  };

  const exportOrdersCsv = () => {
    downloadCsv(
      `sree-fresh-cuts-orders-${rangeFrom}-to-${rangeTo}.csv`,
      ['Order ID', 'Order Date (IST)', 'Customer', 'Products', 'Total Qty', 'Amount (INR)', 'Payment Method', 'Payment Status', 'Order Status'],
      filteredOrders.map((o) => [
        o.order_id,
        formatDateTime(o.created_at),
        o.customer_name,
        o.items.map((i) => `${i.product_code ? `[${i.product_code}] ` : ''}${i.product_name} x${i.quantity}`).join('; '),
        o.items.reduce((s, i) => s + i.quantity, 0),
        o.total_amount.toFixed(2),
        isCodOrder(o) ? 'COD' : 'UPI',
        o.payment_status,
        displayStatusGroup(o),
      ])
    );
  };

  const exportProductsCsv = () => {
    downloadCsv(
      `sree-fresh-cuts-product-sales-${rangeFrom}-to-${rangeTo}.csv`,
      ['Product ID', 'Product Name', 'Packets Sold', 'Orders Containing Product', 'Total Sales Value (INR)'],
      productPerformance.map((p) => [p.productCode, p.productName, p.packetsSold, p.orderCount, p.salesValue.toFixed(2)])
    );
  };

  const exportPaymentCollectionCsv = () => {
    downloadCsv(
      `sree-fresh-cuts-payment-collection-${rangeFrom}-to-${rangeTo}.csv`,
      ['Order ID', 'Date', 'Customer', 'Method', 'UTR / Ref', 'Amount (INR)', 'Payment Status', 'Collected?'],
      filteredOrders
        .filter((o) => !isCancelledOrder(o))
        .map((o) => [
          o.order_id,
          formatDateTime(o.created_at),
          o.customer_name,
          isCodOrder(o) ? 'COD' : 'UPI',
          o.utr_number || o.razorpay_payment_id || '—',
          o.total_amount.toFixed(2),
          o.payment_status,
          isPaymentCollected(o) ? 'Yes' : 'No (Pending)',
        ])
    );
  };

  const presetButtons: Array<{ id: DatePreset; label: string }> = [
    { id: 'today', label: 'Today' },
    { id: 'yesterday', label: 'Yesterday' },
    { id: 'last7', label: 'Last 7 days' },
    { id: 'last30', label: 'Last 30 days' },
    { id: 'this_month', label: 'This month' },
    { id: 'prev_month', label: 'Previous month' },
    { id: 'custom', label: 'Custom range' },
  ];

  const kpiCards = [
    { label: 'Total Sales', value: formatINR(metrics.totalSales), hint: 'Non-cancelled orders', tone: 'text-slate-900' },
    { label: 'Collected Revenue', value: formatINR(metrics.collectedRevenue), hint: 'Verified UPI & collected COD', tone: 'text-emerald-700' },
    { label: 'Pending Payments (UPI)', value: formatINR(metrics.pendingUpi), hint: 'UTR unverified / pending', tone: 'text-amber-700' },
    { label: 'Pending COD', value: formatINR(metrics.pendingCod), hint: 'Legacy uncollected COD', tone: 'text-amber-700' },
    { label: 'Total Orders', value: String(metrics.totalOrders), hint: `${metrics.activeOrderCount} active`, tone: 'text-slate-900' },
    { label: 'Confirmed Orders', value: String(metrics.confirmedCount), hint: 'Awaiting pickup handover', tone: 'text-emerald-700' },
    { label: 'Delivered Orders', value: String(metrics.deliveredCount), hint: 'Handed over', tone: 'text-emerald-800' },
    { label: 'Cancelled Orders', value: String(metrics.cancelledCount), hint: 'Excluded from sales', tone: 'text-rose-700' },
    { label: 'Average Order Value', value: formatINR(metrics.avgOrderValue), hint: 'Per non-cancelled order', tone: 'text-slate-900' },
  ];

  if (loading && orders.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
        Loading live sales overview…
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Sales Overview &amp; Reports</h1>
          <p className="text-sm text-slate-500">
            Sree Fresh Cuts · Asia/Kolkata (IST) · Range: <span className="font-mono font-medium text-slate-700">{rangeFrom}</span> to{' '}
            <span className="font-mono font-medium text-slate-700">{rangeTo}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="no-print inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
        >
          <Printer className="h-3.5 w-3.5" />
          Print / Save PDF
        </button>
      </div>

      {/* Date Filter Bar */}
      <div className="no-print flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3.5">
        {presetButtons.map((b) => (
          <button
            key={b.id}
            type="button"
            onClick={() => setPreset(b.id)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              preset === b.id ? 'bg-emerald-700 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            {b.label}
          </button>
        ))}
        {preset === 'custom' && (
          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
            <input
              type="date"
              value={customFrom}
              max={todayKey}
              onChange={(e) => setCustomFrom(e.target.value)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
            />
            <span className="text-slate-400">to</span>
            <input
              type="date"
              value={customTo}
              max={todayKey}
              onChange={(e) => setCustomTo(e.target.value)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
            />
          </div>
        )}
      </div>

      {/* 9 Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {kpiCards.map((c) => (
          <div key={c.label} className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium text-slate-500">{c.label}</p>
            <p className={`mt-1 font-display text-xl font-bold tabular-nums ${c.tone}`}>{c.value}</p>
            <p className="mt-0.5 text-[11px] text-slate-400">{c.hint}</p>
          </div>
        ))}
      </div>

      {/* Export Reports */}
      <div className="no-print flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3.5">
        <span className="mr-1 text-xs font-semibold text-slate-700">Export CSV:</span>
        <button type="button" onClick={exportDailyCsv} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
          <Download className="h-3.5 w-3.5" /> Daily Sales
        </button>
        <button type="button" onClick={exportMonthlyCsv} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
          <Download className="h-3.5 w-3.5" /> Monthly Sales
        </button>
        <button type="button" onClick={exportOrdersCsv} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
          <Download className="h-3.5 w-3.5" /> Order Details
        </button>
        <button type="button" onClick={exportProductsCsv} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
          <Download className="h-3.5 w-3.5" /> Product Sales
        </button>
        <button type="button" onClick={exportPaymentCollectionCsv} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
          <Download className="h-3.5 w-3.5" /> Payment Collection
        </button>
      </div>

      {/* 6 Charts */}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-display text-sm font-semibold text-slate-900">1. Daily Sales Trend</h3>
          <div className="mt-4 h-60 w-full">
            {dailySeries.length === 0 ? (
              <p className="flex h-full items-center justify-center text-xs text-slate-400">No sales in selected range.</p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={dailySeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip formatter={(v) => formatINR(Number(v || 0))} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Line type="monotone" dataKey="sales" name="Total Sales" stroke="#047857" strokeWidth={2} />
                  <Line type="monotone" dataKey="collected" name="Collected" stroke="#0ea5e9" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-display text-sm font-semibold text-slate-900">2. Weekly Sales Comparison</h3>
          <div className="mt-4 h-60 w-full">
            {weeklySeries.length === 0 ? (
              <p className="flex h-full items-center justify-center text-xs text-slate-400">No sales in selected range.</p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={weeklySeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="week" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip formatter={(v) => formatINR(Number(v || 0))} />
                  <Bar dataKey="sales" name="Sales" fill="#047857" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-display text-sm font-semibold text-slate-900">3. Monthly Sales Trend</h3>
          <div className="mt-4 h-60 w-full">
            {monthlySeries.length === 0 ? (
              <p className="flex h-full items-center justify-center text-xs text-slate-400">No sales in selected range.</p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={monthlySeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip formatter={(v) => formatINR(Number(v || 0))} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="sales" name="Total Sales" fill="#059669" radius={[6, 6, 0, 0]} />
                  <Bar dataKey="collected" name="Collected" fill="#0284c7" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-display text-sm font-semibold text-slate-900">4. UPI vs COD Breakdown</h3>
          <div className="mt-4 h-60 w-full">
            {paymentPieData.length === 0 ? (
              <p className="flex h-full items-center justify-center text-xs text-slate-400">No active payment data.</p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={paymentPieData} dataKey="value" nameKey="name" innerRadius={50} outerRadius={85} paddingAngle={3}>
                    {paymentPieData.map((entry, idx) => (
                      <Cell key={entry.name} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(v) => formatINR(Number(v || 0))} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-display text-sm font-semibold text-slate-900">5. Confirmed vs Delivered Comparison</h3>
          <div className="mt-4 h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={statusComparisonData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="status" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="count" name="Orders" fill="#0f766e" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-display text-sm font-semibold text-slate-900">6. Best-Selling Products (Qty Sold)</h3>
          <div className="mt-4 h-60 w-full">
            {topProductsChartData.length === 0 ? (
              <p className="flex h-full items-center justify-center text-xs text-slate-400">No product sales in selected range.</p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topProductsChartData} layout="vertical" margin={{ left: 24 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} />
                  <YAxis dataKey="name" type="category" width={110} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="qty" name="Packets Sold" fill="#047857" radius={[0, 6, 6, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {/* Product Sales Performance */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900">Product Sales Performance</h2>
            <p className="text-xs text-slate-500">Calculated strictly from non-cancelled order items (not current stock).</p>
          </div>
          <div className="flex flex-wrap gap-3 text-xs">
            {bestSelling && (
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-1 font-medium text-emerald-800">
                <TrendingUp className="h-3.5 w-3.5" /> Best: {bestSelling.productName} ({bestSelling.packetsSold})
              </span>
            )}
            {lowestSelling && (
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1 font-medium text-amber-800">
                <TrendingDown className="h-3.5 w-3.5" /> Lowest: {lowestSelling.productName} ({lowestSelling.packetsSold})
              </span>
            )}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
              <tr>
                <th className="px-4 py-3">Product ID</th>
                <th className="px-4 py-3">Product Name</th>
                <th className="px-4 py-3 text-right">Packets Sold</th>
                <th className="px-4 py-3 text-right">Orders</th>
                <th className="px-4 py-3 text-right">Sales Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {productPerformance.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-sm text-slate-500">
                    No product sales recorded in this date range.
                  </td>
                </tr>
              ) : (
                productPerformance.map((p) => (
                  <tr key={`${p.productCode}-${p.productName}`}>
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-emerald-800">{p.productCode}</td>
                    <td className="px-4 py-3 font-medium text-slate-900">{p.productName}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{p.packetsSold}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{p.orderCount}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">{formatINR(p.salesValue)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Detailed Sales Table */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <h2 className="font-display text-lg font-semibold text-slate-900">Detailed Sales Report</h2>
          <div className="no-print relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Order ID, customer, UTR…"
              className="rounded-lg border border-slate-300 py-1.5 pl-8 pr-3 text-xs outline-none focus:border-emerald-700"
            />
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3">Order ID</th>
                <th className="px-4 py-3">Order Date</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Products</th>
                <th className="px-4 py-3 text-right">Qty</th>
                <th className="px-4 py-3 text-right">Amount</th>
                <th className="px-4 py-3">Method</th>
                <th className="px-4 py-3">Payment Status</th>
                <th className="px-4 py-3">Order Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {searchableOrders.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-sm text-slate-500">
                    No orders found for the selected period and search.
                  </td>
                </tr>
              ) : (
                searchableOrders.map((o) => {
                  const totalQty = o.items.reduce((s, i) => s + i.quantity, 0);
                  return (
                    <tr key={o.id}>
                      <td className="px-4 py-3 font-mono font-bold text-slate-900 whitespace-nowrap">{o.order_id}</td>
                      <td className="px-4 py-3 text-slate-600 whitespace-nowrap">{formatDateTime(o.created_at)}</td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900">{o.customer_name}</p>
                        <p className="text-[11px] text-slate-500">{o.customer_mobile}</p>
                      </td>
                      <td className="px-4 py-3 max-w-xs">
                        {o.items.map((it) => (
                          <div key={it.id} className="truncate text-slate-700">
                            {it.product_code ? (
                              <span className="mr-1 font-mono text-[10px] font-semibold text-emerald-800">
                                [{it.product_code}]
                              </span>
                            ) : null}
                            {it.product_name} × {it.quantity}
                          </div>
                        ))}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{totalQty}</td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatINR(o.total_amount)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">{isCodOrder(o) ? 'COD' : 'UPI'}</td>
                      <td className="px-4 py-3"><StatusText status={o.payment_status} /></td>
                      <td className="px-4 py-3"><StatusText status={displayStatusGroup(o)} /></td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

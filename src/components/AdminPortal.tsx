import React, { useEffect, useMemo, useState, useCallback } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  CalendarDays,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  Download,
  FolderKanban,
  History,
  IndianRupee,
  LayoutDashboard,
  Leaf,
  LogOut,
  Menu,
  Pencil,
  Plus,
  Printer,
  QrCode,
  Settings,
  ShoppingBasket,
  Store,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  downloadCsv,
  formatDate,
  formatDateTime,
  formatINR,
  formatSellingUnit,
  getIstDateKey,
  getTodayIstDateKey,
  normalizeSellingUnitMeasurement,
  SELLING_UNIT_OPTIONS,
  sellingUnitMeasurementToUnit,
} from '../lib/api';
import {
  adminAdjustInventory,
  adminCreateShopkeeperAccount,
  adminCreateVariant,
  adminDeleteCategory,
  adminDeleteProduct,
  adminDeleteVariant,
  adminImportLegacyBackupJson,
  adminResetAllProductData,
  adminSaveCategory,
  adminSaveProduct,
  adminSaveStoreSettings,
  adminSaveUpiSettings,
  adminToggleAccountStatus,
  adminUpdateOrder,
  adminUpdatePreOrder,
  adminUpdateVariant,
  ensureCountersInitialized,
  fetchAdminSnapshot,
  subscribeAdminOrdersAndHistory,
} from '../lib/firestoreService';
import {
  deleteCloudinaryImage,
  isCloudinaryPublicId,
  uploadImageToCloudinary,
} from '../lib/cloudinaryUpload';
import { NotificationCenter } from './NotificationCenter';
import { StatusText } from './StatusText';
import { VegetableVisual } from './VegetableVisual';
import { isManualUpiMethod } from '../types';
import type {
  AuthSessionUser,
  Category,
  CustomerRecord,
  InventoryLog,
  ManualUpiSettings,
  NormalOrderStatus,
  Order,
  OrderStatusHistoryEntry,
  PaymentRecord,
  PaymentTransactionRecord,
  PreOrder,
  Product,
  ProductVariant,
  SellingUnit,
  SellingUnitMeasurement,
  ShopkeeperRecord,
  StoreSettings,
} from '../types';

type AdminTab =
  | 'dashboard'
  | 'daily_revenue'
  | 'products'
  | 'inventory'
  | 'orders'
  | 'preorders'
  | 'customers'
  | 'shopkeepers'
  | 'payments'
  | 'payment_settings'
  | 'reports'
  | 'categories'
  | 'settings';

interface AdminDashboardData {
  metrics: {
    total_products: number;
    total_categories: number;
    total_customers: number;
    total_shopkeepers: number;
    total_normal_orders: number;
    total_pre_orders: number;
    total_revenue: number;
    normal_revenue: number;
    preorder_revenue: number;
    available_stock: number;
    pending_orders: number;
    completed_orders: number;
    unverified_upi_count: number;
    cod_pending: number;
    pending_payments: number;
    failed_payments: number;
    refunded_payments: number;
  };
  daily_sales: { date: string; normal: number; preorder: number }[];
  monthly_sales: { month: string; normal: number; preorder: number }[];
  recent_orders: Order[];
  recent_preorders: PreOrder[];
  low_stock_products: Product[];
  popular_vegetables: { name: string; sold: number; revenue: number }[];
}

interface AdminCustomerRow extends CustomerRecord {
  orders: Order[];
  pre_orders: PreOrder[];
}

interface AdminPortalProps {
  user: AuthSessionUser;
  onLogout: () => void;
  onBackToStore: () => void;
}

const UNITS: SellingUnit[] = ['KG', 'Gram', 'Piece', 'Bunch', 'Packet'];

export const AdminPortal: React.FC<AdminPortalProps> = ({ user, onLogout, onBackToStore }) => {
  const [tab, setTab] = useState<AdminTab>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [dashboard, setDashboard] = useState<AdminDashboardData | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [logs, setLogs] = useState<InventoryLog[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [preOrders, setPreOrders] = useState<PreOrder[]>([]);
  const [orderHistory, setOrderHistory] = useState<OrderStatusHistoryEntry[]>([]);
  const [historyTarget, setHistoryTarget] = useState<{
    id: string;
    ref: string;
    kind: 'normal' | 'preorder';
    currentStatus: string;
  } | null>(null);
  const [customers, setCustomers] = useState<AdminCustomerRow[]>([]);
  const [shopkeepers, setShopkeepers] = useState<ShopkeeperRecord[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [paymentTransactions, setPaymentTransactions] = useState<PaymentTransactionRecord[]>([]);
  const [settings, setSettings] = useState<StoreSettings | null>(null);
  const [upiSettingsDraft, setUpiSettingsDraft] = useState<Partial<ManualUpiSettings>>({
    enabled: true,
    upi_id: '',
    display_name: '',
    qr_image_url: '',
    qr_public_id: '',
    instructions: '',
  });
  const [savedUpiPublicId, setSavedUpiPublicId] = useState<string>('');
  const [stagedQrPublicIds, setStagedQrPublicIds] = useState<string[]>([]);
  const [reportData, setReportData] = useState<{
    product_sales: { product_name: string; unit: string; normal_qty: number; preorder_qty: number; revenue: number; cost: number; profit: number }[];
  } | null>(null);
  const [imageUploading, setImageUploading] = useState(false);
  const [productUploadProgress, setProductUploadProgress] = useState(0);
  const [productUploadError, setProductUploadError] = useState<string | null>(null);
  const [productSaving, setProductSaving] = useState(false);
  const [originalProductPublicId, setOriginalProductPublicId] = useState<string>('');
  const [stagedProductPublicIds, setStagedProductPublicIds] = useState<string[]>([]);
  const [variantImgUploading, setVariantImgUploading] = useState(false);
  const [qrUploading, setQrUploading] = useState(false);
  const [qrUploadProgress, setQrUploadProgress] = useState(0);
  const [qrUploadError, setQrUploadError] = useState<string | null>(null);
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [migrationBusy, setMigrationBusy] = useState(false);
  const [migrationResult, setMigrationResult] = useState<string | null>(null);
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetProgress, setResetProgress] = useState('');
  const [resetResult, setResetResult] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [orderBusyId, setOrderBusyId] = useState<string | null>(null);

  // Filters & search
  const [prodSearch, setProdSearch] = useState('');
  const [stockSearch, setStockSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'available' | 'low' | 'out'>('all');
  const [thresholdDraft, setThresholdDraft] = useState<number>(15);
  const [selectedIstDate, setSelectedIstDate] = useState<string>(() => getTodayIstDateKey());
  const [orderSearch, setOrderSearch] = useState('');
  const [orderStatusFilter, setOrderStatusFilter] = useState('all');
  const [preOrderSubTab, setPreOrderSubTab] = useState<'bookings' | 'products'>('bookings');
  const [custSearch, setCustSearch] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState<AdminCustomerRow | null>(null);
  const [reportView, setReportView] = useState<'daily' | 'monthly' | 'normal' | 'preorder' | 'product' | 'inventory' | 'payments' | 'customers'>('daily');

  // Product editor modal
  const [editingProduct, setEditingProduct] = useState<Partial<Product> | null>(null);

  // Product Variant manager modal
  const [variantModalProduct, setVariantModalProduct] = useState<Product | null>(null);
  const [variantList, setVariantList] = useState<ProductVariant[]>([]);
  const [variantLoading, setVariantLoading] = useState(false);
  const [variantBusy, setVariantBusy] = useState(false);
  const [editingVariantId, setEditingVariantId] = useState<string | null>(null);
  const [variantDraft, setVariantDraft] = useState<{
    pack_size: string;
    unit: SellingUnit;
    price: number;
    pre_order_price: number;
    stock_quantity: number;
    availability: 'available' | 'out_of_stock' | 'disabled';
    image_url: string;
    image_public_id?: string;
  }>({
    pack_size: '',
    unit: 'Gram',
    price: 20,
    pre_order_price: 20,
    stock_quantity: 25,
    availability: 'available',
    image_url: '',
    image_public_id: '',
  });
  const [newVariantForm, setNewVariantForm] = useState<{
    pack_size: string;
    unit: SellingUnit;
    price: number;
    pre_order_price: number;
    stock_quantity: number;
    availability: 'available' | 'out_of_stock' | 'disabled';
    image_url: string;
    image_public_id?: string;
  }>({
    pack_size: '',
    unit: 'Gram',
    price: 20,
    pre_order_price: 20,
    stock_quantity: 25,
    availability: 'available',
    image_url: '',
    image_public_id: '',
  });

  // Category editor
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);

  // Inventory adjust modal
  const [adjustProd, setAdjustProd] = useState<Product | null>(null);
  const [adjustMode, setAdjustMode] = useState<'add' | 'deduct' | 'set'>('add');
  const [adjustQty, setAdjustQty] = useState(10);
  const [adjustNote, setAdjustNote] = useState('');

  // Create shopkeeper form
  const [skForm, setSkForm] = useState({ full_name: '', email: '', mobile_number: '', password: '' });

  // Settings draft
  const [settingsDraft, setSettingsDraft] = useState<Partial<StoreSettings>>({});

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast((p) => (p?.text === text ? null : p)), 4000);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      await ensureCountersInitialized().catch(() => {});
      const snap = await fetchAdminSnapshot();
      setProducts(snap.products);
      setCategories(snap.categories);
      setLogs(snap.inventoryLogs);
      setOrders(snap.orders);
      setPreOrders(snap.preOrders);
      setShopkeepers(snap.shopkeepers);
      setPayments(snap.payments);
      setPaymentTransactions(snap.paymentTransactions);
      setSettings(snap.settings);
      setSettingsDraft(snap.settings);
      setThresholdDraft(snap.settings.low_stock_threshold ?? 15);
      setUpiSettingsDraft(snap.upiSettings);
      setSavedUpiPublicId(snap.upiSettings.qr_public_id || '');
      setStagedQrPublicIds([]);
      setReportData({ product_sales: snap.productSales });

      const customerRows: AdminCustomerRow[] = snap.customers.map((c) => ({
        ...c,
        orders: snap.orders.filter((o) => o.customer_uid === c.profile_id || o.customer_id === c.customer_id),
        pre_orders: snap.preOrders.filter((p) => p.customer_uid === c.profile_id || p.customer_id === c.customer_id),
      }));
      setCustomers(customerRows);

      const thresholdVal = snap.settings.low_stock_threshold ?? 15;
      const isCollected = (status: string, verified: boolean) =>
        verified && ['Paid', 'Approved', 'Successful', 'Collected'].includes(status);
      const collectedOrders = snap.orders.filter(
        (o) => o.order_status !== 'Cancelled' && isCollected(o.payment_status, o.payment_verified)
      );
      const collectedPre = snap.preOrders.filter(
        (p) => p.pre_order_status !== 'Cancelled' && isCollected(p.payment_status, p.payment_verified)
      );
      const normalRevenue = collectedOrders.reduce((s, o) => s + o.total_amount, 0);
      const preorderRevenue = collectedPre.reduce((s, p) => s + p.total_amount, 0);
      const totalRevenue = normalRevenue + preorderRevenue;

      // Daily collected revenue (last 7 days, Asia/Kolkata)
      const dailyMap = new Map<string, { date: string; normal: number; preorder: number }>();
      for (let i = 6; i >= 0; i--) {
        const dt = new Date(Date.now() - i * 86400000);
        const key = getIstDateKey(dt);
        dailyMap.set(key, {
          date: dt.toLocaleDateString('en-IN', {
            timeZone: 'Asia/Kolkata',
            day: '2-digit',
            month: 'short',
          }),
          normal: 0,
          preorder: 0,
        });
      }
      collectedOrders.forEach((o) => {
        const key = getIstDateKey(o.collected_at || o.approved_at || o.created_at);
        const entry = dailyMap.get(key);
        if (entry) entry.normal += o.total_amount;
      });
      collectedPre.forEach((p) => {
        const key = getIstDateKey(p.approved_at || p.created_at);
        const entry = dailyMap.get(key);
        if (entry) entry.preorder += p.total_amount;
      });

      // Monthly sales (collected only, IST)
      const monthlyMap = new Map<string, { month: string; normal: number; preorder: number }>();
      const addMonth = (iso: string, amount: number, isPre: boolean) => {
        if (!iso) return;
        const m = getIstDateKey(iso).slice(0, 7);
        if (!m) return;
        const entry = monthlyMap.get(m) || { month: m, normal: 0, preorder: 0 };
        if (isPre) entry.preorder += amount;
        else entry.normal += amount;
        monthlyMap.set(m, entry);
      };
      collectedOrders.forEach((o) => addMonth(o.collected_at || o.approved_at || o.created_at, o.total_amount, false));
      collectedPre.forEach((p) => addMonth(p.approved_at || p.created_at, p.total_amount, true));

      const unverifiedUpiCount = snap.orders.filter(
        (o) =>
          o.order_status !== 'Cancelled' &&
          isManualUpiMethod(o.payment_method) &&
          !o.payment_verified
      ).length;
      const pendingOrders = snap.orders.filter(
        (o) => !['Completed', 'Delivered', 'Cancelled'].includes(o.order_status)
      ).length;
      const completedOrders = snap.orders.filter(
        (o) => o.order_status === 'Completed' || o.order_status === 'Delivered'
      ).length;

      setDashboard({
        metrics: {
          total_products: snap.products.length,
          total_categories: snap.categories.length,
          total_customers: snap.customers.length,
          total_shopkeepers: snap.shopkeepers.length,
          total_normal_orders: snap.orders.length,
          total_pre_orders: snap.preOrders.length,
          total_revenue: Math.round(totalRevenue * 100) / 100,
          normal_revenue: Math.round(normalRevenue * 100) / 100,
          preorder_revenue: Math.round(preorderRevenue * 100) / 100,
          available_stock: snap.products.reduce((s, p) => s + p.stock_quantity, 0),
          pending_orders: pendingOrders,
          completed_orders: completedOrders,
          unverified_upi_count: unverifiedUpiCount,
          cod_pending: snap.orders.filter(
            (o) => o.payment_method === 'cod' && !o.payment_verified && o.order_status !== 'Cancelled'
          ).length,
          pending_payments: snap.payments.filter((p) =>
            ['Pending', 'Awaiting Payment', 'Verification Pending', 'UTR Submitted / Unverified'].includes(p.payment_status)
          ).length,
          failed_payments: snap.payments.filter((p) =>
            ['Failed', 'Rejected'].includes(p.payment_status)
          ).length,
          refunded_payments: snap.payments.filter((p) => p.payment_status === 'Refunded').length,
        },
        daily_sales: Array.from(dailyMap.values()),
        monthly_sales: Array.from(monthlyMap.values()).sort((a, b) => b.month.localeCompare(a.month)),
        recent_orders: snap.orders.slice(0, 6),
        recent_preorders: snap.preOrders.slice(0, 6),
        low_stock_products: snap.products.filter((p) => p.stock_quantity <= thresholdVal),
        popular_vegetables: snap.productSales
          .slice(0, 6)
          .map((r) => ({ name: r.product_name, sold: r.normal_qty + r.preorder_qty, revenue: r.revenue })),
      });
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Failed to load admin data.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Real-time Firestore listeners so Shopkeeper & Customer status changes appear live without refresh
  useEffect(() => {
    const unsub = subscribeAdminOrdersAndHistory({
      onOrders: (liveOrders) => {
        setOrders(liveOrders);
        setDashboard((prev) =>
          prev
            ? {
                ...prev,
                recent_orders: liveOrders.slice(0, 6),
                metrics: {
                  ...prev.metrics,
                  total_normal_orders: liveOrders.length,
                  pending_orders: liveOrders.filter(
                    (o) => !['Completed', 'Delivered', 'Cancelled'].includes(o.order_status)
                  ).length,
                  completed_orders: liveOrders.filter(
                    (o) => o.order_status === 'Completed' || o.order_status === 'Delivered'
                  ).length,
                },
              }
            : prev
        );
      },
      onPreOrders: (livePreOrders) => {
        setPreOrders(livePreOrders);
        setDashboard((prev) =>
          prev
            ? {
                ...prev,
                recent_preorders: livePreOrders.slice(0, 6),
                metrics: {
                  ...prev.metrics,
                  total_pre_orders: livePreOrders.length,
                },
              }
            : prev
        );
      },
      onHistory: setOrderHistory,
      onError: (err) => {
        console.warn('[Sri Fresh Cuts Admin] Live order sync error:', err.message);
      },
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!historyTarget) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [historyTarget]);

  const selectedHistoryEntries = useMemo(() => {
    if (!historyTarget) return [];
    return orderHistory.filter((h) => h.order_internal_id === historyTarget.id);
  }, [orderHistory, historyTarget]);

  const threshold = settings?.low_stock_threshold ?? 15;

  const isPaymentCollectedOrder = (o: Order) =>
    o.payment_verified && ['Paid', 'Approved', 'Successful', 'Collected'].includes(o.payment_status);

  // IST Daily Revenue Summary computed strictly from live Firestore orders (no hardcoded data)
  const istRevenueByDate = useMemo(() => {
    const map = new Map<
      string,
      {
        dateKey: string;
        orders: Order[];
        totalOrders: number;
        deliveredCount: number;
        pendingCount: number;
        cancelledCount: number;
        totalSales: number;
        collectedRevenue: number;
        unverifiedUpiAmount: number;
        unverifiedUpiCount: number;
        codPendingAmount: number;
        codPendingCount: number;
        upiSalesTotal: number;
        codSalesTotal: number;
      }
    >();

    const ensureBucket = (key: string) => {
      let bucket = map.get(key);
      if (!bucket) {
        bucket = {
          dateKey: key,
          orders: [],
          totalOrders: 0,
          deliveredCount: 0,
          pendingCount: 0,
          cancelledCount: 0,
          totalSales: 0,
          collectedRevenue: 0,
          unverifiedUpiAmount: 0,
          unverifiedUpiCount: 0,
          codPendingAmount: 0,
          codPendingCount: 0,
          upiSalesTotal: 0,
          codSalesTotal: 0,
        };
        map.set(key, bucket);
      }
      return bucket;
    };

    const seenIds = new Set<string>();
    orders.forEach((o) => {
      if (seenIds.has(o.id)) return;
      seenIds.add(o.id);
      const placedKey = getIstDateKey(o.created_at);
      if (placedKey) {
        const b = ensureBucket(placedKey);
        b.orders.push(o);
        b.totalOrders += 1;
        if (o.order_status === 'Cancelled') {
          b.cancelledCount += 1;
        } else {
          b.totalSales += o.total_amount;
          if (o.order_status === 'Delivered' || o.order_status === 'Completed') {
            b.deliveredCount += 1;
          } else {
            b.pendingCount += 1;
          }
          if (isManualUpiMethod(o.payment_method)) {
            b.upiSalesTotal += o.total_amount;
            if (!isPaymentCollectedOrder(o)) {
              b.unverifiedUpiAmount += o.total_amount;
              b.unverifiedUpiCount += 1;
            }
          } else if (o.payment_method === 'cod') {
            b.codSalesTotal += o.total_amount;
            if (!isPaymentCollectedOrder(o)) {
              b.codPendingAmount += o.total_amount;
              b.codPendingCount += 1;
            }
          }
        }
      }

      if (o.order_status !== 'Cancelled' && isPaymentCollectedOrder(o)) {
        const collectedKey = getIstDateKey(o.collected_at || o.approved_at || o.created_at);
        if (collectedKey) {
          ensureBucket(collectedKey).collectedRevenue += o.total_amount;
        }
      }
    });

    return map;
  }, [orders]);

  const selectedDaySummary = useMemo(() => {
    const empty = {
      dateKey: selectedIstDate,
      orders: [] as Order[],
      totalOrders: 0,
      deliveredCount: 0,
      pendingCount: 0,
      cancelledCount: 0,
      totalSales: 0,
      collectedRevenue: 0,
      unverifiedUpiAmount: 0,
      unverifiedUpiCount: 0,
      codPendingAmount: 0,
      codPendingCount: 0,
      upiSalesTotal: 0,
      codSalesTotal: 0,
    };
    return istRevenueByDate.get(selectedIstDate) || empty;
  }, [istRevenueByDate, selectedIstDate]);

  const todayIstSummary = useMemo(() => {
    const todayKey = getTodayIstDateKey();
    return (
      istRevenueByDate.get(todayKey) || {
        dateKey: todayKey,
        orders: [] as Order[],
        totalOrders: 0,
        deliveredCount: 0,
        pendingCount: 0,
        cancelledCount: 0,
        totalSales: 0,
        collectedRevenue: 0,
        unverifiedUpiAmount: 0,
        unverifiedUpiCount: 0,
        codPendingAmount: 0,
        codPendingCount: 0,
        upiSalesTotal: 0,
        codSalesTotal: 0,
      }
    );
  }, [istRevenueByDate]);

  const dailyRevenueHistory = useMemo(
    () =>
      Array.from(istRevenueByDate.values())
        .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
        .slice(0, 30),
    [istRevenueByDate]
  );

  const filteredProducts = useMemo(() => {
    const q = prodSearch.trim().toLowerCase();
    return products.filter((p) => {
      if (q && !p.product_name.toLowerCase().includes(q) && !p.product_code.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [products, prodSearch]);

  const stockMetrics = useMemo(() => {
    const totalProducts = products.length;
    const totalPackets = products.reduce((s, p) => s + Math.max(0, p.stock_quantity), 0);
    const outOfStock = products.filter((p) => p.stock_quantity === 0).length;
    const lowStock = products.filter((p) => p.stock_quantity > 0 && p.stock_quantity <= threshold).length;
    return { totalProducts, totalPackets, lowStock, outOfStock };
  }, [products, threshold]);

  const filteredStockProducts = useMemo(() => {
    const q = stockSearch.trim().toLowerCase();
    return products.filter((p) => {
      if (q && !p.product_name.toLowerCase().includes(q) && !p.product_code.toLowerCase().includes(q)) {
        return false;
      }
      if (stockFilter === 'out') return p.stock_quantity === 0;
      if (stockFilter === 'low') return p.stock_quantity > 0 && p.stock_quantity <= threshold;
      if (stockFilter === 'available') return p.stock_quantity > threshold;
      return true;
    });
  }, [products, stockSearch, stockFilter, threshold]);

  const filteredOrders = useMemo(() => {
    const q = orderSearch.trim().toLowerCase();
    return orders.filter((o) => {
      if (orderStatusFilter === 'Confirmed') {
        if (o.order_status === 'Delivered' || o.order_status === 'Completed' || o.order_status === 'Cancelled') return false;
      } else if (orderStatusFilter === 'Delivered') {
        if (o.order_status !== 'Delivered' && o.order_status !== 'Completed') return false;
      } else if (orderStatusFilter !== 'all' && o.order_status !== orderStatusFilter) {
        return false;
      }
      if (q && !o.order_id.toLowerCase().includes(q) && !o.customer_id.toLowerCase().includes(q) && !o.customer_name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [orders, orderSearch, orderStatusFilter]);

  const orderStatusCounts = useMemo(() => {
    let waiting = 0;
    let collected = 0;
    for (const o of orders) {
      if (o.order_status === 'Delivered' || o.order_status === 'Completed') collected += 1;
      else if (o.order_status !== 'Cancelled') waiting += 1;
    }
    return { waiting, collected };
  }, [orders]);

  const openProductEditor = (product: Partial<Product>) => {
    setProductUploadError(null);
    setProductUploadProgress(0);
    setOriginalProductPublicId(product.image_public_id || '');
    setStagedProductPublicIds([]);
    const fallbackMeasurement: SellingUnitMeasurement =
      normalizeSellingUnitMeasurement(product.selling_unit_measurement) ??
      normalizeSellingUnitMeasurement(product.unit) ??
      'kg';
    const fallbackQty =
      product.selling_unit_qty && product.selling_unit_qty > 0
        ? product.selling_unit_qty
        : fallbackMeasurement === 'gram'
        ? 500
        : 1;
    setEditingProduct({
      ...product,
      selling_unit_qty: fallbackQty,
      selling_unit_measurement: fallbackMeasurement,
    });
  };

  const closeProductEditor = async () => {
    const toCleanup = [...stagedProductPublicIds];
    setEditingProduct(null);
    setProductUploadError(null);
    setProductUploadProgress(0);
    setOriginalProductPublicId('');
    setStagedProductPublicIds([]);
    await Promise.allSettled(
      toCleanup
        .filter((pid) => isCloudinaryPublicId(pid) && pid !== originalProductPublicId)
        .map((pid) => deleteCloudinaryImage(pid))
    );
  };

  const handleImageFile = async (file: File | undefined) => {
    if (!file || imageUploading) return;
    setProductUploadError(null);
    setProductUploadProgress(0);
    setImageUploading(true);
    try {
      const uploaded = await uploadImageToCloudinary(file, 'product', setProductUploadProgress);
      setStagedProductPublicIds((prev) => [...prev, uploaded.publicId]);
      setEditingProduct((prev) => ({
        ...(prev || {}),
        image_url: uploaded.secureUrl,
        image_public_id: uploaded.publicId,
      }));
      showToast('ok', 'Image uploaded to Cloudinary. Click "Save Vegetable" to publish it.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Image upload failed.';
      setProductUploadError(message);
      showToast('err', message);
    } finally {
      setImageUploading(false);
    }
  };

  const removeProductImage = () => {
    setProductUploadError(null);
    setProductUploadProgress(0);
    setEditingProduct((prev) => ({
      ...(prev || {}),
      image_url: '',
      image_public_id: '',
    }));
  };

  const saveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct || productSaving || imageUploading) return;
    const code = (editingProduct.product_code || '').trim().toUpperCase();
    if (!code) {
      showToast('err', 'Enter a unique Product ID (e.g. SFC-001).');
      return;
    }
    const unitQty = Number(editingProduct.selling_unit_qty);
    if (!Number.isFinite(unitQty) || unitQty <= 0) {
      showToast('err', 'Selling unit quantity must be greater than 0.');
      return;
    }
    const stockVal = Number(editingProduct.stock_quantity);
    if (!Number.isFinite(stockVal) || stockVal < 0 || !Number.isInteger(stockVal)) {
      showToast('err', 'Available stock must be a whole number of packets (0 or greater).');
      return;
    }
    const priceVal = Number(editingProduct.price);
    if (!Number.isFinite(priceVal) || priceVal < 0) {
      showToast('err', 'Selling price must be 0 or greater.');
      return;
    }

    setProductSaving(true);
    try {
      const unitMeasurement: SellingUnitMeasurement =
        normalizeSellingUnitMeasurement(editingProduct.selling_unit_measurement) ?? 'kg';
      const finalPublicId = editingProduct.image_url ? (editingProduct.image_public_id || '') : '';
      await adminSaveProduct(editingProduct.id || null, {
        product_code: code,
        product_name: editingProduct.product_name || '',
        category_id: editingProduct.category_id,
        image_url: editingProduct.image_url || '',
        image_public_id: finalPublicId,
        description: editingProduct.description,
        price: priceVal,
        purchase_cost: editingProduct.purchase_cost,
        selling_unit_qty: unitQty,
        selling_unit_measurement: unitMeasurement,
        unit: sellingUnitMeasurementToUnit(unitMeasurement),
        stock_quantity: stockVal,
        availability: editingProduct.availability || (stockVal > 0 ? 'available' : 'out_of_stock'),
        featured: editingProduct.featured,
        seasonal: editingProduct.seasonal,
        offer_label: editingProduct.offer_label,
        pre_order_enabled: editingProduct.pre_order_enabled,
        pre_order_price: editingProduct.pre_order_price,
        pre_order_expected_date: editingProduct.pre_order_expected_date,
        pre_order_min_qty: editingProduct.pre_order_min_qty,
        pre_order_max_qty: editingProduct.pre_order_max_qty,
        pre_order_window_start: editingProduct.pre_order_window_start,
        pre_order_window_end: editingProduct.pre_order_window_end,
        existingCode: editingProduct.product_code,
        existingBookedQty: editingProduct.pre_order_booked_qty,
      });

      // Safely delete replaced or intermediate Cloudinary assets only after Firestore save succeeds
      const candidates = new Set<string>([...stagedProductPublicIds]);
      if (originalProductPublicId && originalProductPublicId !== finalPublicId) {
        candidates.add(originalProductPublicId);
      }
      candidates.delete(finalPublicId);
      const deletes = Array.from(candidates).filter((pid) => isCloudinaryPublicId(pid));
      if (deletes.length > 0) {
        await Promise.allSettled(deletes.map((pid) => deleteCloudinaryImage(pid)));
      }

      showToast('ok', editingProduct.id ? 'Product updated.' : 'New product added.');
      setEditingProduct(null);
      setOriginalProductPublicId('');
      setStagedProductPublicIds([]);
      setProductUploadProgress(0);
      setProductUploadError(null);
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Unable to save product.');
    } finally {
      setProductSaving(false);
    }
  };

  const deleteProduct = async (id: string) => {
    const target = products.find((p) => p.id === id);
    const oldPublicIds = new Set<string>();
    if (target?.image_public_id) oldPublicIds.add(target.image_public_id);
    target?.variants?.forEach((v) => {
      if (v.image_public_id) oldPublicIds.add(v.image_public_id);
    });
    try {
      await adminDeleteProduct(id);
      const toDelete = Array.from(oldPublicIds).filter((pid) => isCloudinaryPublicId(pid));
      if (toDelete.length > 0) {
        await Promise.allSettled(toDelete.map((pid) => deleteCloudinaryImage(pid)));
      }
      showToast('ok', 'Product deleted.');
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Could not delete product.');
    }
  };

  const toggleProductField = async (p: Product, patch: Partial<Product>) => {
    try {
      const merged = { ...p, ...patch };
      await adminSaveProduct(p.id, {
        product_code: merged.product_code,
        product_name: merged.product_name,
        category_id: merged.category_id,
        image_url: merged.image_url,
        image_public_id: merged.image_public_id,
        description: merged.description,
        price: merged.price,
        purchase_cost: merged.purchase_cost,
        selling_unit_qty: merged.selling_unit_qty ?? 1,
        selling_unit_measurement:
          normalizeSellingUnitMeasurement(merged.selling_unit_measurement) ??
          normalizeSellingUnitMeasurement(merged.unit) ??
          'kg',
        unit: merged.unit,
        stock_quantity: merged.stock_quantity,
        availability: merged.availability,
        featured: merged.featured,
        seasonal: merged.seasonal,
        offer_label: merged.offer_label,
        pre_order_enabled: merged.pre_order_enabled,
        pre_order_price: merged.pre_order_price,
        pre_order_expected_date: merged.pre_order_expected_date,
        pre_order_min_qty: merged.pre_order_min_qty,
        pre_order_max_qty: merged.pre_order_max_qty,
        pre_order_window_start: merged.pre_order_window_start,
        pre_order_window_end: merged.pre_order_window_end,
        existingCode: merged.product_code,
        existingBookedQty: merged.pre_order_booked_qty,
      });
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Update failed.');
    }
  };

  const openVariantManager = async (product: Product) => {
    setVariantModalProduct(product);
    setEditingVariantId(null);
    setNewVariantForm({
      pack_size: '',
      unit: 'Gram',
      price: Math.max(1, Math.round(product.price / 2)),
      pre_order_price: Math.max(1, Math.round((product.pre_order_price || product.price) / 2)),
      stock_quantity: 20,
      availability: 'available',
      image_url: '',
      image_public_id: '',
    });
    setVariantLoading(false);
    setVariantList(product.variants || []);
  };

  const refreshVariants = async (productId: string) => {
    const snap = await fetchAdminSnapshot();
    const updated = snap.products.find((p) => p.id === productId);
    setProducts(snap.products);
    setVariantList(updated?.variants || []);
  };

  const handleVariantImage = async (file: File | undefined, target: 'new' | 'edit') => {
    if (!file || variantImgUploading) return;
    setVariantImgUploading(true);
    try {
      const uploaded = await uploadImageToCloudinary(file, 'product');
      if (target === 'new') {
        setNewVariantForm((prev) => ({
          ...prev,
          image_url: uploaded.secureUrl,
          image_public_id: uploaded.publicId,
        }));
      } else {
        setVariantDraft((prev) => ({
          ...prev,
          image_url: uploaded.secureUrl,
          image_public_id: uploaded.publicId,
        }));
      }
      showToast('ok', 'Variant image uploaded to Cloudinary.');
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Variant image upload failed.');
    } finally {
      setVariantImgUploading(false);
    }
  };

  const createVariant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!variantModalProduct) return;
    setVariantBusy(true);
    try {
      const created = await adminCreateVariant(variantModalProduct.id, newVariantForm);
      showToast('ok', `Added variant #${created.variant_code} (${created.pack_size}).`);
      setNewVariantForm({
        pack_size: '',
        unit: 'Gram',
        price: 20,
        pre_order_price: 20,
        stock_quantity: 25,
        availability: 'available',
        image_url: '',
      });
      await refreshVariants(variantModalProduct.id);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Could not add variant.');
    } finally {
      setVariantBusy(false);
    }
  };

  const startEditVariant = (v: ProductVariant) => {
    setEditingVariantId(v.id);
    setVariantDraft({
      pack_size: v.pack_size,
      unit: v.unit,
      price: v.price,
      pre_order_price: v.pre_order_price ?? v.price,
      stock_quantity: v.stock_quantity,
      availability: v.availability,
      image_url: v.image_url || '',
      image_public_id: v.image_public_id || '',
    });
  };

  const saveVariantEdit = async (v: ProductVariant) => {
    if (!variantModalProduct) return;
    setVariantBusy(true);
    const oldPublicId = v.image_public_id || '';
    const nextPublicId = variantDraft.image_url ? (variantDraft.image_public_id || '') : '';
    try {
      await adminUpdateVariant(v, variantDraft);
      if (oldPublicId && oldPublicId !== nextPublicId && isCloudinaryPublicId(oldPublicId)) {
        await deleteCloudinaryImage(oldPublicId).catch(() => {});
      }
      showToast('ok', `Updated variant #${v.variant_code}.`);
      setEditingVariantId(null);
      await refreshVariants(variantModalProduct.id);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Could not update variant.');
    } finally {
      setVariantBusy(false);
    }
  };

  const removeOrDisableVariant = async (v: ProductVariant) => {
    if (!variantModalProduct) return;
    setVariantBusy(true);
    try {
      const hasHistory =
        orders.some((o) => o.items.some((it) => it.variant_id === v.id)) ||
        preOrders.some((p) => p.variant_id === v.id);
      if (hasHistory) {
        await adminUpdateVariant(v, {
          pack_size: v.pack_size,
          unit: v.unit,
          price: v.price,
          pre_order_price: v.pre_order_price,
          stock_quantity: v.stock_quantity,
          availability: 'disabled',
          image_url: v.image_url,
          image_public_id: v.image_public_id,
        });
        showToast('ok', `Variant #${v.variant_code} disabled to preserve order history.`);
      } else {
        await adminDeleteVariant(v.id);
        if (v.image_public_id && isCloudinaryPublicId(v.image_public_id)) {
          await deleteCloudinaryImage(v.image_public_id).catch(() => {});
        }
        showToast('ok', `Variant #${v.variant_code} deleted.`);
      }
      await refreshVariants(variantModalProduct.id);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Could not remove variant.');
    } finally {
      setVariantBusy(false);
    }
  };

  const saveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await adminSaveCategory(editingCatId, {
        category_name: catName,
        description: catDesc,
        status: 'active',
      });
      showToast('ok', editingCatId ? 'Category updated.' : 'Category created.');
      setCatName('');
      setCatDesc('');
      setEditingCatId(null);
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Category save failed.');
    }
  };

  const deleteCategory = async (id: string) => {
    const linked = products.filter((p) => p.category_id === id).length;
    if (linked > 0) {
      showToast('err', `Cannot delete category while ${linked} product(s) are assigned to it.`);
      return;
    }
    try {
      await adminDeleteCategory(id);
      showToast('ok', 'Category deleted.');
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Cannot delete category.');
    }
  };

  const submitInventoryAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustProd) return;
    try {
      await adminAdjustInventory({
        actorUid: user.id,
        product: adjustProd,
        mode: adjustMode,
        quantity: adjustQty,
        note: adjustNote,
        reason: adjustNote,
      });
      showToast('ok', `Stock updated for ${adjustProd.product_name}.`);
      setAdjustProd(null);
      setAdjustNote('');
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Stock update failed.');
    }
  };

  const saveLowStockThreshold = async () => {
    const val = Math.max(1, Math.floor(Number(thresholdDraft)));
    if (!Number.isFinite(val)) return;
    try {
      await adminSaveStoreSettings({ ...(settings || {}), low_stock_threshold: val });
      showToast('ok', `Low-stock threshold updated to ${val} packets.`);
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Failed to update threshold.');
    }
  };

  const orderAction = async (
    order: Order,
    updates: { order_status?: NormalOrderStatus; action?: 'cancel' | 'refund' | 'mark_collected'; markCodPaid?: boolean }
  ) => {
    setOrderBusyId(order.id);
    try {
      await adminUpdateOrder(user, order, {
        order_status: updates.order_status,
        payment_status: updates.markCodPaid ? 'Collected' : undefined,
        action: updates.markCodPaid ? 'mark_collected' : updates.action,
      });
      showToast(
        'ok',
        updates.action === 'mark_collected' || updates.markCodPaid
          ? `Payment recorded as Collected for ${order.order_id}.`
          : updates.action === 'cancel'
          ? `Order ${order.order_id} cancelled and stock restored.`
          : 'Order updated.'
      );
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Order action failed.');
    } finally {
      setOrderBusyId(null);
    }
  };

  const preOrderAction = async (
    preOrder: PreOrder,
    patch: { action?: 'cancel' | 'refund'; expected_collection_date?: string }
  ) => {
    try {
      await adminUpdatePreOrder(user, preOrder, patch);
      showToast('ok', 'Pre-order updated.');
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Pre-order update failed.');
    }
  };

  const toggleAccountStatus = async (type: 'customers' | 'shopkeepers', id: string, status: 'active' | 'inactive') => {
    try {
      await adminToggleAccountStatus(type, id, status);
      showToast('ok', `Account set to ${status}.`);
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Status update failed.');
    }
  };

  const createShopkeeper = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await adminCreateShopkeeperAccount(skForm);
      setSkForm({ full_name: '', email: '', mobile_number: '', password: '' });
      showToast('ok', 'Shopkeeper account created.');
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Failed to create shopkeeper.');
    }
  };

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await adminSaveStoreSettings(settingsDraft);
      showToast('ok', 'Store settings saved.');
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Failed to save settings.');
    }
  };

  const handleQrFile = async (file: File | undefined) => {
    if (!file || qrUploading) return;
    setQrUploadError(null);
    setQrUploadProgress(0);
    setQrUploading(true);
    try {
      const uploaded = await uploadImageToCloudinary(file, 'payment_qr', setQrUploadProgress);
      setStagedQrPublicIds((prev) => [...prev, uploaded.publicId]);
      setUpiSettingsDraft((prev) => ({
        ...prev,
        qr_image_url: uploaded.secureUrl,
        qr_public_id: uploaded.publicId,
      }));
      showToast('ok', 'QR code uploaded to Cloudinary. Click "Save Payment Settings" to publish it.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'QR upload failed.';
      setQrUploadError(message);
      showToast('err', message);
    } finally {
      setQrUploading(false);
    }
  };

  const removeQrImage = () => {
    setQrUploadError(null);
    setQrUploadProgress(0);
    setUpiSettingsDraft((prev) => ({
      ...prev,
      qr_image_url: '',
      qr_public_id: '',
    }));
  };

  const savePaymentSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (paymentSaving || qrUploading) return;
    setPaymentSaving(true);
    try {
      const finalQrUrl = upiSettingsDraft.qr_image_url || '';
      const finalQrPublicId = finalQrUrl ? (upiSettingsDraft.qr_public_id || '') : '';
      await adminSaveUpiSettings({
        enabled: Boolean(upiSettingsDraft.enabled),
        upi_id: upiSettingsDraft.upi_id || '',
        display_name: upiSettingsDraft.display_name || '',
        qr_image_url: finalQrUrl,
        qr_public_id: finalQrPublicId,
        instructions: upiSettingsDraft.instructions || '',
        updated_at: new Date().toISOString(),
      });

      // Safely delete previous / unused QR assets only after Firestore save succeeds
      const candidates = new Set<string>([...stagedQrPublicIds]);
      if (savedUpiPublicId && savedUpiPublicId !== finalQrPublicId) {
        candidates.add(savedUpiPublicId);
      }
      candidates.delete(finalQrPublicId);
      const deletes = Array.from(candidates).filter((pid) => isCloudinaryPublicId(pid));
      if (deletes.length > 0) {
        await Promise.allSettled(deletes.map((pid) => deleteCloudinaryImage(pid)));
      }

      setSavedUpiPublicId(finalQrPublicId);
      setStagedQrPublicIds([]);
      setQrUploadProgress(0);
      setQrUploadError(null);
      showToast('ok', 'Manual UPI payment settings saved.');
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Failed to save payment settings.');
    } finally {
      setPaymentSaving(false);
    }
  };

  const handleLegacyImport = async (file: File | undefined) => {
    if (!file) return;
    setMigrationBusy(true);
    setMigrationResult(null);
    try {
      const text = await file.text();
      const res = await adminImportLegacyBackupJson(text);
      const summary = `Imported ${res.categories} categories, ${res.products} products (with costs & price-free shopkeeper mirrors), and ${res.variants} variants.`;
      setMigrationResult(summary);
      showToast('ok', summary);
      loadAll();
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Legacy backup import failed.');
    } finally {
      setMigrationBusy(false);
    }
  };

  const exportSnapshotJson = () => {
    const payload = JSON.stringify(
      { categories, products, orders, preOrders, customers, shopkeepers, payments, paymentTransactions, settings },
      null,
      2
    );
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sri-fresh-cuts-firestore-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleResetAllProducts = async () => {
    if (resetBusy || resetConfirmText.trim() !== 'DELETE ALL PRODUCTS') return;
    setResetBusy(true);
    setResetResult(null);
    setResetProgress('Starting permanent product reset…');

    try {
      const { deletedCounts, cloudinaryProductPublicIds } = await adminResetAllProductData(
        (msg) => setResetProgress(msg)
      );

      const totalDocs =
        deletedCounts.products +
        deletedCounts.productVariants +
        deletedCounts.productCosts +
        deletedCounts.shopkeeperProducts +
        deletedCounts.shopkeeperVariants +
        deletedCounts.categories;

      const productAssetIds = cloudinaryProductPublicIds.filter(
        (pid) => isCloudinaryPublicId(pid) && pid.startsWith('fresh-harvest/products/')
      );

      let cloudDeleted = 0;
      let cloudFailed = 0;
      if (productAssetIds.length > 0) {
        setResetProgress(`Deleting ${productAssetIds.length} obsolete product image(s) from Cloudinary…`);
        const outcomes = await Promise.allSettled(
          productAssetIds.map((pid) => deleteCloudinaryImage(pid))
        );
        outcomes.forEach((o) => {
          if (o.status === 'fulfilled' && o.value.deleted) {
            cloudDeleted += 1;
          } else {
            cloudFailed += 1;
          }
        });
      }

      await loadAll();
      setResetModalOpen(false);
      setResetConfirmText('');

      if (cloudFailed > 0) {
        const msg = `Cleared ${totalDocs} Firestore record(s) (${deletedCounts.products} products, ${deletedCounts.productVariants} variants, ${deletedCounts.categories} categories). Cloudinary: ${cloudDeleted} deleted, ${cloudFailed} could not be deleted automatically — check server Cloudinary/Firebase Admin settings or remove remaining files in Cloudinary folder fresh-harvest/products.`;
        setResetResult({ kind: 'warn', text: msg });
        showToast('ok', `Cleared ${totalDocs} product record(s). Check Settings for Cloudinary note.`);
      } else {
        const msg = `Cleared ${totalDocs} Firestore record(s) (${deletedCounts.products} products, ${deletedCounts.productVariants} variants, ${deletedCounts.productCosts} costs, ${deletedCounts.shopkeeperProducts} shopkeeper products, ${deletedCounts.shopkeeperVariants} shopkeeper variants, ${deletedCounts.categories} categories) and ${cloudDeleted} Cloudinary product image(s).`;
        setResetResult({ kind: 'ok', text: msg });
        showToast('ok', 'All old product records permanently cleared.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to clear product records.';
      setResetResult({ kind: 'err', text: msg });
      showToast('err', msg);
    } finally {
      setResetBusy(false);
      setResetProgress('');
    }
  };

  const exportCurrentReportCsv = () => {
    if (reportView === 'daily' && dashboard) {
      downloadCsv('daily-sales.csv', ['Date', 'Normal Sales (INR)', 'Pre-Order Sales (INR)'], dashboard.daily_sales.map((d) => [d.date, d.normal, d.preorder]));
    } else if (reportView === 'normal') {
      downloadCsv('normal-orders.csv', ['Order ID', 'Customer ID', 'Customer', 'Method', 'Total (INR)', 'Payment', 'Status', 'Date'], orders.map((o) => [o.order_id, o.customer_id, o.customer_name, o.payment_method, o.total_amount, o.payment_status, o.order_status, o.created_at]));
    } else if (reportView === 'preorder') {
      downloadCsv('pre-orders.csv', ['Pre-Order ID', 'Customer ID', 'Product', 'Qty', 'Total (INR)', 'Collection Date', 'Payment', 'Status'], preOrders.map((p) => [p.pre_order_id || 'UNCONFIRMED', p.customer_id, p.product_name, p.quantity, p.total_amount, p.expected_collection_date, p.payment_status, p.pre_order_status]));
    } else if (reportView === 'product' && reportData) {
      downloadCsv('product-sales.csv', ['Product', 'Unit', 'Normal Qty', 'Pre-Order Qty', 'Revenue (INR)', 'Cost (INR)', 'Profit (INR)'], reportData.product_sales.map((r) => [r.product_name, r.unit, r.normal_qty, r.preorder_qty, r.revenue, r.cost, r.profit]));
    } else if (reportView === 'inventory') {
      downloadCsv('inventory-report.csv', ['Code', 'Product', 'Stock', 'Unit', 'Availability', 'Pre-Order Booked'], products.map((p) => [p.product_code, p.product_name, p.stock_quantity, p.unit, p.availability, p.pre_order_booked_qty]));
    } else if (reportView === 'payments') {
      downloadCsv('payments-report.csv', ['Transaction ID', 'Customer ID', 'Order/Pre-Order', 'Type', 'Amount (INR)', 'Status', 'Verified'], payments.map((p) => [p.transaction_id, p.customer_id, p.order_id || p.pre_order_id || '—', p.payment_type, p.amount, p.payment_status, p.verified]));
    } else {
      downloadCsv('customers-report.csv', ['Customer ID', 'Name', 'Email', 'Mobile', 'Status'], customers.map((c) => [c.customer_id, c.full_name, c.email, c.mobile_number, c.status]));
    }
  };

  const navItems: {
    id: AdminTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'daily_revenue', label: 'Daily Revenue', icon: IndianRupee },
    { id: 'products', label: 'Products', icon: ShoppingBasket },
    { id: 'inventory', label: 'Stock Management', icon: Boxes },
    { id: 'orders', label: 'Normal Orders', icon: ClipboardList },
    { id: 'preorders', label: 'Pre-Order Mgmt', icon: CalendarDays },
    { id: 'customers', label: 'Customers', icon: Users },
    { id: 'shopkeepers', label: 'Shopkeepers', icon: Store },
    { id: 'payments', label: 'Payments', icon: CreditCard },
    { id: 'payment_settings', label: 'Payment Settings', icon: QrCode },
    { id: 'reports', label: 'Reports', icon: BarChart3 },
    { id: 'categories', label: 'Categories', icon: FolderKanban },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Sidebar */}
      <aside
        className={`no-print fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-slate-200 bg-white transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
          <button type="button" onClick={onBackToStore} className="flex items-center gap-2 font-display text-lg font-bold text-slate-900">
            <Leaf className="h-5 w-5 text-emerald-700" />
            <span>Sri Fresh Cuts</span>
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
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                  tab === item.id ? 'bg-emerald-50 text-emerald-800' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="flex-1 text-left">{item.label}</span>
                {typeof item.count === 'number' && item.count > 0 && (
                  <span className="font-mono text-xs font-bold text-amber-700 tabular-nums">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4">
          <p className="text-xs font-semibold text-slate-900">{user.full_name}</p>
          <p className="text-[11px] text-slate-500">Administrator</p>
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

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 sm:px-6">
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
              className="rounded-lg border border-slate-200 p-2 lg:hidden shrink-0"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <p className="truncate text-sm font-medium text-slate-500">
              Admin <span className="text-slate-300">/</span>{' '}
              <span className="font-semibold text-slate-900 capitalize">{tab.replace('_', ' ')}</span>
            </p>
          </div>
          <NotificationCenter enabled={true} user={user} />
        </header>

        {toast && (
          <div className="no-print fixed bottom-5 right-5 z-50 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm shadow-lg">
            <span className={toast.kind === 'ok' ? 'text-emerald-800' : 'text-rose-700'}>{toast.text}</span>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8">
          {loading && !dashboard && (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
              Loading live store data from Firestore…
            </div>
          )}
          {/* 1. DASHBOARD */}
          {tab === 'dashboard' && dashboard && (
            <div className="space-y-6">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">Store Overview</h1>
                <p className="text-sm text-slate-500">All figures are calculated live from current store records.</p>
              </div>
              <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                {[
                  {
                    label: "Today's Total Sales (IST)",
                    value: formatINR(todayIstSummary.totalSales),
                    sub: `${todayIstSummary.totalOrders - todayIstSummary.cancelledCount} active orders`,
                    onClick: () => setTab('daily_revenue'),
                  },
                  {
                    label: "Today's Collected Revenue",
                    value: formatINR(todayIstSummary.collectedRevenue),
                    sub: 'Verified & received',
                    onClick: () => setTab('daily_revenue'),
                  },
                  {
                    label: 'Unverified UPI Payments',
                    value: formatINR(todayIstSummary.unverifiedUpiAmount),
                    sub: `${todayIstSummary.unverifiedUpiCount} UTR unverified`,
                    onClick: () => setTab('daily_revenue'),
                  },
                  {
                    label: 'Cash on Delivery (Pending)',
                    value: formatINR(todayIstSummary.codPendingAmount),
                    sub: `${todayIstSummary.codPendingCount} awaiting cash`,
                    onClick: () => setTab('daily_revenue'),
                  },
                ].map((k) => (
                  <button
                    type="button"
                    key={k.label}
                    onClick={k.onClick}
                    className="rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-emerald-600"
                  >
                    <p className="text-xs text-slate-500">{k.label}</p>
                    <p className="mt-1.5 font-display text-2xl font-bold text-slate-900 tabular-nums">{k.value}</p>
                    <p className="mt-0.5 text-[11px] text-slate-400">{k.sub}</p>
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
                {[
                  { label: 'Total Products', value: dashboard.metrics.total_products, onClick: () => setTab('products') },
                  { label: 'Available Packets', value: dashboard.metrics.available_stock, onClick: () => setTab('inventory') },
                  { label: 'Customers', value: dashboard.metrics.total_customers, onClick: () => setTab('customers') },
                  { label: 'Normal Orders', value: dashboard.metrics.total_normal_orders, onClick: () => setTab('orders') },
                  { label: 'Pending Orders', value: dashboard.metrics.pending_orders, onClick: () => setTab('orders') },
                  { label: 'Delivered Orders', value: dashboard.metrics.completed_orders, onClick: () => setTab('orders') },
                ].map((k) => (
                  <button
                    type="button"
                    key={k.label}
                    onClick={k.onClick}
                    className="rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-emerald-600"
                  >
                    <p className="text-xs text-slate-500">{k.label}</p>
                    <p className="mt-1 font-display text-xl font-bold text-slate-900 tabular-nums">{k.value}</p>
                  </button>
                ))}
              </div>

              <div className="grid gap-6 lg:grid-cols-3">
                <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2">
                  <h2 className="font-display text-lg font-semibold text-slate-900">Daily Sales Overview (Last 7 Days)</h2>
                  <p className="mb-4 text-xs text-slate-500">
                    Normal Revenue: {formatINR(dashboard.metrics.normal_revenue)} · Pre-Order Revenue: {formatINR(dashboard.metrics.preorder_revenue)}
                  </p>
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={dashboard.daily_sales}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                        <XAxis dataKey="date" tick={{ fontSize: 12, fill: '#64748b' }} />
                        <YAxis tick={{ fontSize: 12, fill: '#64748b' }} />
                        <Tooltip formatter={(val: unknown) => formatINR(Number(val))} />
                        <Bar dataKey="normal" name="Normal Orders" fill="#15803d" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="preorder" name="Pre-Orders" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="font-display text-lg font-semibold text-slate-900">Low-Stock Alerts</h2>
                    <AlertTriangle className="h-4 w-4 text-amber-600" />
                  </div>
                  <p className="mb-3 text-xs text-slate-500">Threshold: {threshold} units</p>
                  {dashboard.low_stock_products.length === 0 ? (
                    <p className="py-8 text-center text-xs text-slate-500">All vegetables are well stocked.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 text-sm">
                      {dashboard.low_stock_products.map((p) => (
                        <div key={p.id} className="flex items-center justify-between py-2.5">
                          <div>
                            <p className="font-medium text-slate-900">{p.product_name}</p>
                            <p className="font-mono text-[11px] text-slate-400">{p.product_code}</p>
                          </div>
                          <span className="font-mono text-xs font-semibold text-amber-700 tabular-nums">
                            {p.stock_quantity} {p.unit}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h2 className="mb-3 font-display text-lg font-semibold">Recent Normal Orders</h2>
                  {dashboard.recent_orders.length === 0 ? (
                    <p className="py-6 text-xs text-slate-500">No verified normal orders yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 text-sm">
                      {dashboard.recent_orders.map((o) => (
                        <div key={o.id} className="flex items-center justify-between py-2.5">
                          <div>
                            <span className="font-mono font-semibold">{o.order_id}</span>
                            <span className="ml-2 text-slate-600">{o.customer_name}</span>
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="font-mono text-xs tabular-nums">{formatINR(o.total_amount)}</span>
                            <StatusText status={o.order_status} />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <h2 className="mb-3 font-display text-lg font-semibold">Recent Pre-Orders</h2>
                  {dashboard.recent_preorders.length === 0 ? (
                    <p className="py-6 text-xs text-slate-500">No pre-order bookings yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 text-sm">
                      {dashboard.recent_preorders.map((p) => (
                        <div key={p.id} className="flex items-center justify-between py-2.5">
                          <div>
                            <span className="font-mono font-semibold">{p.pre_order_id || 'Unpaid'}</span>
                            <span className="ml-2 text-slate-600">{p.product_name}</span>
                          </div>
                          <StatusText status={p.pre_order_status} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* DAILY REVENUE (ASIA/KOLKATA) */}
          {tab === 'daily_revenue' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">Daily Revenue</h1>
                  <p className="text-sm text-slate-500">
                    All dates calculated in Asia/Kolkata (IST). Cancelled orders are excluded. Four totals are kept strictly separate.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <label className="text-xs font-medium text-slate-600" htmlFor="ist-date-picker">
                    Select Date (IST)
                  </label>
                  <input
                    id="ist-date-picker"
                    type="date"
                    value={selectedIstDate}
                    onChange={(e) => setSelectedIstDate(e.target.value || getTodayIstDateKey())}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm outline-none focus:border-emerald-700"
                  />
                  <button
                    type="button"
                    onClick={() => setSelectedIstDate(getTodayIstDateKey())}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Today
                  </button>
                </div>
              </div>

              {/* Four strictly separated financial values */}
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <p className="text-xs font-medium text-slate-500">1. Total Sales (Placed)</p>
                  <p className="mt-1.5 font-display text-2xl font-bold text-slate-900 tabular-nums">
                    {formatINR(selectedDaySummary.totalSales)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Non-cancelled orders placed on {selectedIstDate}
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-5">
                  <p className="text-xs font-medium text-emerald-800">2. Collected Revenue</p>
                  <p className="mt-1.5 font-display text-2xl font-bold text-emerald-900 tabular-nums">
                    {formatINR(selectedDaySummary.collectedRevenue)}
                  </p>
                  <p className="mt-1 text-[11px] text-emerald-700">
                    Received &amp; recorded on {selectedIstDate} (excludes unverified UPI &amp; uncollected COD)
                  </p>
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-5">
                  <p className="text-xs font-medium text-amber-800">3. Unverified UPI Payments</p>
                  <p className="mt-1.5 font-display text-2xl font-bold text-amber-900 tabular-nums">
                    {formatINR(selectedDaySummary.unverifiedUpiAmount)}
                  </p>
                  <p className="mt-1 text-[11px] text-amber-700">
                    {selectedDaySummary.unverifiedUpiCount} order(s) with UTR Submitted / Unverified
                  </p>
                </div>
                <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-5">
                  <p className="text-xs font-medium text-sky-800">4. Cash on Delivery (Pending)</p>
                  <p className="mt-1.5 font-display text-2xl font-bold text-sky-900 tabular-nums">
                    {formatINR(selectedDaySummary.codPendingAmount)}
                  </p>
                  <p className="mt-1 text-[11px] text-sky-700">
                    {selectedDaySummary.codPendingCount} COD order(s) pending cash collection
                  </p>
                </div>
              </div>

              {/* Order Counts & Payment Method Breakdown */}
              <div className="grid gap-4 md:grid-cols-2">
                <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-white p-5 sm:grid-cols-4">
                  <div>
                    <p className="text-[11px] text-slate-500">Order Count</p>
                    <p className="mt-1 font-display text-xl font-bold tabular-nums">{selectedDaySummary.totalOrders}</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Delivered</p>
                    <p className="mt-1 font-display text-xl font-bold text-emerald-700 tabular-nums">{selectedDaySummary.deliveredCount}</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Pending / Active</p>
                    <p className="mt-1 font-display text-xl font-bold text-amber-700 tabular-nums">{selectedDaySummary.pendingCount}</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Cancelled</p>
                    <p className="mt-1 font-display text-xl font-bold text-rose-700 tabular-nums">{selectedDaySummary.cancelledCount}</p>
                  </div>
                </div>
                <div className="flex flex-col justify-center gap-2 rounded-xl border border-slate-200 bg-white p-5 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600">UPI Orders Placed ({selectedIstDate})</span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">{formatINR(selectedDaySummary.upiSalesTotal)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600">COD Orders Placed ({selectedIstDate})</span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">{formatINR(selectedDaySummary.codSalesTotal)}</span>
                  </div>
                </div>
              </div>

              {/* Orders for selected IST date */}
              <div className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3.5">
                  <h2 className="font-display text-lg font-semibold text-slate-900">
                    Orders &amp; Transactions — {selectedIstDate}
                  </h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-100 bg-slate-50 text-xs text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5">Order ID</th>
                        <th className="px-4 py-2.5">Customer &amp; Fulfillment</th>
                        <th className="px-4 py-2.5">Items (Product ID)</th>
                        <th className="px-4 py-2.5">Method / UTR</th>
                        <th className="px-4 py-2.5 text-right">Amount</th>
                        <th className="px-4 py-2.5">Payment Status</th>
                        <th className="px-4 py-2.5">Order Status</th>
                        <th className="px-4 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {selectedDaySummary.orders.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="px-4 py-10 text-center text-sm text-slate-500">
                            No orders placed on {selectedIstDate} (IST).
                          </td>
                        </tr>
                      ) : (
                        selectedDaySummary.orders.map((o) => (
                          <tr key={o.id}>
                            <td className="px-4 py-3 font-mono text-xs font-bold whitespace-nowrap">{o.order_id}</td>
                            <td className="px-4 py-3 text-xs">
                              <p className="font-medium text-slate-900">{o.customer_name}</p>
                              <p className="text-[11px] font-medium text-slate-500">
                                {o.fulfillment_type === 'delivery' ? 'Delivery (Legacy)' : 'Pickup'}
                                {o.fulfillment_type === 'delivery' && o.delivery_address ? ` · ${o.delivery_address}` : ''}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-600">
                              {o.items
                                .map((i) => {
                                  const code = i.product_code ? `[${i.product_code}] ` : i.variant_code ? `[#${i.variant_code}] ` : '';
                                  return `${code}${i.product_name}${i.pack_size ? ` (${i.pack_size})` : ''} × ${i.quantity}`;
                                })
                                .join(', ')}
                            </td>
                            <td className="px-4 py-3 text-xs">
                              <span className="font-medium text-slate-700">
                                {isManualUpiMethod(o.payment_method) ? 'UPI QR' : 'COD (Legacy)'}
                              </span>
                              {o.utr_number && (
                                <p className="font-mono text-[11px] text-slate-500">UTR: {o.utr_number}</p>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(o.total_amount)}</td>
                            <td className="px-4 py-3"><StatusText status={o.payment_status} /></td>
                            <td className="px-4 py-3"><StatusText status={o.order_status} /></td>
                            <td className="px-4 py-3 text-right text-xs whitespace-nowrap">
                              {o.order_status !== 'Cancelled' && !isPaymentCollectedOrder(o) ? (
                                <button
                                  type="button"
                                  disabled={orderBusyId === o.id}
                                  onClick={() => orderAction(o, { action: 'mark_collected' })}
                                  className="rounded-md bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                                >
                                  {orderBusyId === o.id ? 'Saving…' : 'Mark Collected'}
                                </button>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Daily Revenue History Table */}
              <div className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3.5">
                  <h2 className="font-display text-lg font-semibold text-slate-900">Daily Revenue History (IST)</h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-100 bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5">Date (IST)</th>
                        <th className="px-4 py-2.5 text-right">Orders</th>
                        <th className="px-4 py-2.5 text-right">Total Sales</th>
                        <th className="px-4 py-2.5 text-right">Collected Revenue</th>
                        <th className="px-4 py-2.5 text-right">Unverified UPI</th>
                        <th className="px-4 py-2.5 text-right">COD Pending</th>
                        <th className="px-4 py-2.5 text-right">Cancelled</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {dailyRevenueHistory.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                            No revenue history recorded yet.
                          </td>
                        </tr>
                      ) : (
                        dailyRevenueHistory.map((row) => (
                          <tr
                            key={row.dateKey}
                            onClick={() => setSelectedIstDate(row.dateKey)}
                            className={`cursor-pointer hover:bg-slate-50 ${
                              row.dateKey === selectedIstDate ? 'bg-emerald-50/40' : ''
                            }`}
                          >
                            <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">{row.dateKey}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums">{row.totalOrders}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatINR(row.totalSales)}</td>
                            <td className="px-4 py-2.5 text-right font-mono font-semibold text-emerald-700 tabular-nums">
                              {formatINR(row.collectedRevenue)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-amber-700 tabular-nums">
                              {formatINR(row.unverifiedUpiAmount)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-sky-700 tabular-nums">
                              {formatINR(row.codPendingAmount)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-slate-500 tabular-nums">
                              {row.cancelledCount}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* 2. PRODUCTS */}
          {tab === 'products' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">Product Management</h1>
                  <p className="text-xs text-slate-500">Manage product IDs, selling unit weights, stock in packets, selling prices, and product images.</p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    openProductEditor({
                      product_code: '',
                      product_name: '',
                      selling_unit_qty: 500,
                      selling_unit_measurement: 'gram',
                      stock_quantity: 0,
                      price: 0,
                      availability: 'available',
                      image_url: '',
                      image_public_id: '',
                    })
                  }
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  <Plus className="h-4 w-4" />
                  Add Product
                </button>
              </div>

              <div className="flex flex-wrap gap-3">
                <input
                  type="search"
                  placeholder="Search product ID or name…"
                  value={prodSearch}
                  onChange={(e) => setProdSearch(e.target.value)}
                  className="w-full max-w-xs rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-700"
                />
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Product ID</th>
                      <th className="px-4 py-3 font-semibold">Product Name</th>
                      <th className="px-4 py-3 font-semibold">Selling Unit</th>
                      <th className="px-4 py-3 text-right font-semibold">Price / Packet</th>
                      <th className="px-4 py-3 text-right font-semibold">Stock (Packets)</th>
                      <th className="px-4 py-3 font-semibold">Status</th>
                      <th className="px-4 py-3 text-right font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredProducts.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-12 text-center text-sm text-slate-500">
                          {products.length === 0 ? (
                            <div className="mx-auto flex max-w-sm flex-col items-center gap-3">
                              <p className="font-semibold text-slate-800">No products available yet.</p>
                              <p className="text-xs text-slate-500">
                                Add your first Sri Fresh Cuts product to publish it to the customer shopping page.
                              </p>
                              <button
                                type="button"
                                onClick={() =>
                                  openProductEditor({
                                    product_code: '',
                                    product_name: '',
                                    selling_unit_qty: 500,
                                    selling_unit_measurement: 'gram',
                                    stock_quantity: 0,
                                    price: 0,
                                    availability: 'available',
                                    image_url: '',
                                    image_public_id: '',
                                  })
                                }
                                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                              >
                                <Plus className="h-3.5 w-3.5" />
                                Add Product
                              </button>
                            </div>
                          ) : (
                            'No products match your search.'
                          )}
                        </td>
                      </tr>
                    ) : (
                      filteredProducts.map((p) => (
                        <tr key={p.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-mono text-xs font-bold text-slate-700">{p.product_code}</td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-3">
                              <VegetableVisual src={p.image_url} name={p.product_name} className="h-10 w-12 shrink-0 rounded-md" />
                              <p className="font-semibold text-slate-900">{p.product_name}</p>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs font-medium text-slate-700">{formatSellingUnit(p)}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(p.price)}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{p.stock_quantity}</td>
                          <td className="px-4 py-3">
                            <StatusText status={p.availability === 'disabled' ? 'Disabled' : p.stock_quantity === 0 ? 'Out of Stock' : p.stock_quantity <= threshold ? 'Low Stock' : 'Available'} />
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button type="button" onClick={() => openProductEditor(p)} className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900" aria-label="Edit">
                                <Pencil className="h-4 w-4" />
                              </button>
                              <button type="button" onClick={() => deleteProduct(p.id)} className="rounded p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-700" aria-label="Delete">
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 3. CATEGORIES */}
          {tab === 'categories' && (
            <div className="grid gap-6 lg:grid-cols-3">
              <form onSubmit={saveCategory} className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="font-display text-lg font-semibold">
                  {editingCatId ? 'Edit Category' : 'Add Category'}
                </h2>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Category Name</label>
                  <input
                    required
                    value={catName}
                    onChange={(e) => setCatName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-700"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Description</label>
                  <textarea
                    rows={3}
                    value={catDesc}
                    onChange={(e) => setCatDesc(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-700"
                  />
                </div>
                <div className="flex gap-2">
                  <button type="submit" className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800">
                    {editingCatId ? 'Update' : 'Create Category'}
                  </button>
                  {editingCatId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCatId(null);
                        setCatName('');
                        setCatDesc('');
                      }}
                      className="rounded-lg border border-slate-200 px-4 py-2 text-xs"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </form>
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white lg:col-span-2">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Category</th>
                      <th className="px-4 py-3 font-semibold">Products</th>
                      <th className="px-4 py-3 text-right font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {categories.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="px-4 py-10 text-center text-sm text-slate-500">
                          No categories available yet. Add a category using the form.
                        </td>
                      </tr>
                    ) : categories.map((c) => (
                      <tr key={c.id}>
                        <td className="px-4 py-3">
                          <p className="font-semibold text-slate-900">{c.category_name}</p>
                          <p className="text-xs text-slate-500">{c.description}</p>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums">
                          {products.filter((p) => p.category_id === c.id).length}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingCatId(c.id);
                              setCatName(c.category_name);
                              setCatDesc(c.description);
                            }}
                            className="mr-1 rounded p-1.5 text-slate-500 hover:bg-slate-100"
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteCategory(c.id)}
                            className="rounded p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 4. OVERALL STOCK MANAGEMENT */}
          {tab === 'inventory' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">Overall Stock Management</h1>
                  <p className="text-sm text-slate-500">Stock is tracked in packets. Orders deduct stock once on placement and restore once on cancellation.</p>
                </div>
                <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
                  <label htmlFor="low-stock-threshold" className="font-medium text-slate-600">Low-Stock Threshold:</label>
                  <input
                    id="low-stock-threshold"
                    type="number"
                    min={1}
                    value={thresholdDraft}
                    onChange={(e) => setThresholdDraft(Number(e.target.value))}
                    className="w-16 rounded border border-slate-300 px-2 py-1 font-mono text-xs tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={saveLowStockThreshold}
                    className="rounded bg-emerald-700 px-2.5 py-1 font-semibold text-white hover:bg-emerald-800"
                  >
                    Save
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Total Products</p>
                  <p className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">{stockMetrics.totalProducts}</p>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
                  <p className="text-xs text-emerald-800">Total Available Packets</p>
                  <p className="mt-1 font-display text-2xl font-bold text-emerald-900 tabular-nums">{stockMetrics.totalPackets}</p>
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4">
                  <p className="text-xs text-amber-800">Low-Stock Products</p>
                  <p className="mt-1 font-display text-2xl font-bold text-amber-900 tabular-nums">{stockMetrics.lowStock}</p>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-4">
                  <p className="text-xs text-rose-800">Out-of-Stock Products</p>
                  <p className="mt-1 font-display text-2xl font-bold text-rose-900 tabular-nums">{stockMetrics.outOfStock}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <input
                  type="search"
                  placeholder="Search by Product ID or Name…"
                  value={stockSearch}
                  onChange={(e) => setStockSearch(e.target.value)}
                  className="w-full max-w-xs rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-700"
                />
                <div className="flex flex-wrap gap-1 rounded-lg bg-slate-200/70 p-1">
                  {([
                    ['all', 'All'],
                    ['available', 'Available'],
                    ['low', 'Low Stock'],
                    ['out', 'Out of Stock'],
                  ] as const).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setStockFilter(id)}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                        stockFilter === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Product ID</th>
                      <th className="px-4 py-3 font-semibold">Product Name</th>
                      <th className="px-4 py-3 font-semibold">Selling Unit</th>
                      <th className="px-4 py-3 text-right font-semibold">Available Stock (Packets)</th>
                      <th className="px-4 py-3 font-semibold">Stock Status</th>
                      <th className="px-4 py-3 text-right font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredStockProducts.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-sm text-slate-500">
                          No products match this stock filter.
                        </td>
                      </tr>
                    ) : (
                      filteredStockProducts.map((p) => (
                        <tr key={p.id}>
                          <td className="px-4 py-3 font-mono text-xs font-bold text-slate-700">{p.product_code}</td>
                          <td className="px-4 py-3 font-medium text-slate-900">{p.product_name}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">{formatSellingUnit(p)}</td>
                          <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums">{p.stock_quantity}</td>
                          <td className="px-4 py-3">
                            <StatusText status={p.stock_quantity === 0 ? 'Out of Stock' : p.stock_quantity <= threshold ? 'Low Stock' : 'Available'} />
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => {
                                setAdjustProd(p);
                                setAdjustMode('add');
                                setAdjustQty(10);
                                setAdjustNote('');
                              }}
                              className="mr-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                            >
                              + Add
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setAdjustProd(p);
                                setAdjustMode('deduct');
                                setAdjustQty(1);
                                setAdjustNote('');
                              }}
                              disabled={p.stock_quantity === 0}
                              className="rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-40"
                            >
                              − Reduce
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3.5">
                  <h2 className="font-display text-lg font-semibold">Stock Movement History</h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-100 bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-4 py-2.5">Date / Time</th>
                        <th className="px-4 py-2.5">Product ID</th>
                        <th className="px-4 py-2.5">Product Name</th>
                        <th className="px-4 py-2.5 text-right">Previous</th>
                        <th className="px-4 py-2.5 text-right">Change</th>
                        <th className="px-4 py-2.5 text-right">Updated</th>
                        <th className="px-4 py-2.5">Actor UID</th>
                        <th className="px-4 py-2.5">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {logs.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="px-4 py-8 text-center text-slate-500">No stock movements recorded yet.</td>
                        </tr>
                      ) : (
                        logs.slice(0, 50).map((l) => (
                          <tr key={l.id}>
                            <td className="px-4 py-2 text-slate-500 tabular-nums whitespace-nowrap">{formatDateTime(l.created_at)}</td>
                            <td className="px-4 py-2 font-mono font-semibold text-slate-700">{l.product_code || l.reference_id || '—'}</td>
                            <td className="px-4 py-2 font-medium text-slate-900">{l.product_name}</td>
                            <td className="px-4 py-2 text-right font-mono text-slate-500 tabular-nums">{l.previous_quantity}</td>
                            <td className={`px-4 py-2 text-right font-mono font-semibold tabular-nums ${l.quantity_changed >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                              {l.quantity_changed >= 0 ? `+${l.quantity_changed}` : l.quantity_changed}
                            </td>
                            <td className="px-4 py-2 text-right font-mono font-semibold tabular-nums">{l.new_quantity}</td>
                            <td className="px-4 py-2 font-mono text-[10px] text-slate-500">{l.actor_uid || '—'}</td>
                            <td className="px-4 py-2 text-slate-600">{l.reason || l.note || l.change_type}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* 5. NORMAL ORDERS */}
          {tab === 'orders' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">Normal Order Management</h1>
                  <p className="mt-1 text-xs text-slate-600">
                    Waiting for Pickup (Confirmed): <strong className="font-mono text-amber-800">{orderStatusCounts.waiting}</strong>
                    <span className="mx-2 text-slate-300">·</span>
                    Collected (Delivered): <strong className="font-mono text-emerald-800">{orderStatusCounts.collected}</strong>
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="search"
                    placeholder="Order ID or Customer ID…"
                    value={orderSearch}
                    onChange={(e) => setOrderSearch(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  />
                  <select
                    value={orderStatusFilter}
                    onChange={(e) => setOrderStatusFilter(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="all">All Statuses</option>
                    <option value="Confirmed">Confirmed</option>
                    <option value="Delivered">Delivered</option>
                  </select>
                </div>
              </div>
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-3">Order ID</th>
                      <th className="px-4 py-3">Customer</th>
                      <th className="px-4 py-3">Items</th>
                      <th className="px-4 py-3 text-right">Amount</th>
                      <th className="px-4 py-3">Payment</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Last Updated</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredOrders.length === 0 ? (
                      <tr><td colSpan={8} className="px-4 py-10 text-center text-sm text-slate-500">No normal orders found.</td></tr>
                    ) : (
                      filteredOrders.map((o) => (
                        <tr key={o.id}>
                          <td className="px-4 py-3 font-mono text-xs font-bold">{o.order_id || 'Unpaid'}</td>
                          <td className="px-4 py-3 text-xs">
                            <p className="font-medium text-slate-900">{o.customer_name}</p>
                            <p className="font-mono text-slate-500">{o.customer_id}</p>
                            <p className="mt-0.5 text-[11px] font-semibold text-slate-700">
                              {o.fulfillment_type === 'delivery' ? 'Delivery (Legacy)' : 'Pickup'}
                            </p>
                            {o.fulfillment_type === 'delivery' && o.delivery_address && (
                              <p className="max-w-[200px] truncate text-[11px] text-slate-500" title={o.delivery_address}>
                                {o.delivery_address}
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            {o.items
                              .map((i) => {
                                const code = i.product_code ? `[${i.product_code}] ` : i.variant_code ? `[#${i.variant_code}] ` : '';
                                return `${code}${i.product_name}${i.pack_size ? ` ${i.pack_size}` : ''} × ${i.quantity}`;
                              })
                              .join(', ')}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(o.total_amount)}</td>
                          <td className="px-4 py-3 text-xs">
                            <StatusText status={o.payment_status} />
                            <p className="mt-0.5 text-[11px] text-slate-500">
                              {isManualUpiMethod(o.payment_method) ? 'UPI QR' : 'COD (Legacy)'}
                            </p>
                            {o.utr_number && (
                              <p className="font-mono text-[11px] font-medium text-slate-700">
                                UTR: {o.utr_number}
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {(() => {
                              const normalized =
                                o.order_status === 'Delivered' || o.order_status === 'Completed'
                                  ? 'Delivered'
                                  : o.order_status === 'Cancelled'
                                  ? 'Cancelled'
                                  : 'Confirmed';
                              return (
                                <>
                                  <StatusText status={normalized} />
                                  {o.order_status !== normalized && (
                                    <p className="mt-0.5 text-[10px] text-slate-400">
                                      legacy: {o.order_status}
                                    </p>
                                  )}
                                </>
                              );
                            })()}
                          </td>
                          <td className="px-4 py-3 text-xs whitespace-nowrap">
                            <p className="text-slate-700">{formatDateTime(o.status_updated_at || o.updated_at)}</p>
                            {o.status_updated_by_role && (
                              <p className="text-[11px] text-slate-500 capitalize">
                                {o.status_updated_by_name ? `${o.status_updated_by_name} (${o.status_updated_by_role})` : o.status_updated_by_role}
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right text-xs whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() =>
                                setHistoryTarget({
                                  id: o.id,
                                  ref: o.order_id || o.id,
                                  kind: 'normal',
                                  currentStatus: o.order_status,
                                })
                              }
                              className="mr-2 inline-flex items-center gap-1 font-medium text-slate-700 hover:underline"
                            >
                              <History className="h-3.5 w-3.5" />
                              History
                            </button>
                            {o.order_status !== 'Completed' && o.order_status !== 'Delivered' && o.order_status !== 'Cancelled' && (
                              <button
                                type="button"
                                disabled={orderBusyId === o.id}
                                onClick={() => orderAction(o, { order_status: 'Delivered' })}
                                className="mr-2 font-semibold text-emerald-700 hover:underline disabled:opacity-50"
                              >
                                Mark Delivered
                              </button>
                            )}
                            {o.order_status !== 'Cancelled' && !isPaymentCollectedOrder(o) && (
                              <button
                                type="button"
                                disabled={orderBusyId === o.id}
                                onClick={() => orderAction(o, { action: 'mark_collected' })}
                                className="mr-2 font-semibold text-sky-700 hover:underline disabled:opacity-50"
                              >
                                Mark Collected
                              </button>
                            )}
                            {o.order_status !== 'Completed' && o.order_status !== 'Delivered' && o.order_status !== 'Cancelled' && (
                              <button
                                type="button"
                                disabled={orderBusyId === o.id}
                                onClick={() => orderAction(o, { action: 'cancel' })}
                                className="mr-2 font-medium text-rose-700 hover:underline disabled:opacity-50"
                              >
                                Cancel
                              </button>
                            )}
                            {isPaymentCollectedOrder(o) && (
                              <button
                                type="button"
                                disabled={orderBusyId === o.id}
                                onClick={() => orderAction(o, { action: 'refund' })}
                                className="font-medium text-sky-700 hover:underline disabled:opacity-50"
                              >
                                Refund
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 6. PRE-ORDER MANAGEMENT */}
          {tab === 'preorders' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-slate-900">Pre-Order Management</h1>
                  <p className="text-xs text-slate-500">Full-payment-only bookings · Independent from normal inventory.</p>
                </div>
                <div className="flex gap-1 rounded-lg bg-slate-200/70 p-1">
                  <button type="button" onClick={() => setPreOrderSubTab('bookings')} className={`rounded-md px-3.5 py-1.5 text-xs font-medium ${preOrderSubTab === 'bookings' ? 'bg-white shadow-sm' : 'text-slate-600'}`}>
                    All Pre-Order Bookings
                  </button>
                  <button type="button" onClick={() => setPreOrderSubTab('products')} className={`rounded-md px-3.5 py-1.5 text-xs font-medium ${preOrderSubTab === 'products' ? 'bg-white shadow-sm' : 'text-slate-600'}`}>
                    Pre-Order Product Rules
                  </button>
                </div>
              </div>

              {preOrderSubTab === 'bookings' ? (
                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                      <tr>
                        <th className="px-4 py-3">Pre-Order ID</th>
                        <th className="px-4 py-3">Customer</th>
                        <th className="px-4 py-3">Product &amp; Qty</th>
                        <th className="px-4 py-3">Collection Date</th>
                        <th className="px-4 py-3 text-right">Full Amount</th>
                        <th className="px-4 py-3">Payment</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Last Updated</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {preOrders.length === 0 ? (
                        <tr><td colSpan={9} className="px-4 py-10 text-center text-sm text-slate-500">No pre-orders yet.</td></tr>
                      ) : (
                        preOrders.map((p) => (
                          <tr key={p.id}>
                            <td className="px-4 py-3 font-mono text-xs font-bold">{p.pre_order_id || 'Unconfirmed'}</td>
                            <td className="px-4 py-3 text-xs">
                              <p className="font-medium text-slate-900">{p.customer_name}</p>
                              <p className="font-mono text-slate-500">{p.customer_id}</p>
                            </td>
                            <td className="px-4 py-3 text-xs">
                              {p.variant_code && (
                                <span className="mr-1 font-mono font-bold text-emerald-800">
                                  #{p.variant_code}
                                </span>
                              )}
                              {p.product_name} ({p.pack_size || p.unit} × {p.quantity})
                            </td>
                            <td className="px-4 py-3">
                              <input
                                type="date"
                                value={p.expected_collection_date}
                                onChange={(e) => preOrderAction(p, { expected_collection_date: e.target.value })}
                                className="rounded border border-slate-200 px-2 py-1 text-xs"
                              />
                            </td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(p.total_amount)}</td>
                            <td className="px-4 py-3"><StatusText status={p.payment_verified ? 'Verified' : p.payment_status} /></td>
                            <td className="px-4 py-3"><StatusText status={p.pre_order_status} /></td>
                            <td className="px-4 py-3 text-xs whitespace-nowrap">
                              <p className="text-slate-700">{formatDateTime(p.status_updated_at || p.updated_at)}</p>
                              {p.status_updated_by_role && (
                                <p className="text-[11px] text-slate-500 capitalize">
                                  {p.status_updated_by_name ? `${p.status_updated_by_name} (${p.status_updated_by_role})` : p.status_updated_by_role}
                                </p>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right text-xs whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() =>
                                  setHistoryTarget({
                                    id: p.id,
                                    ref: p.pre_order_id || p.request_ref || p.id,
                                    kind: 'preorder',
                                    currentStatus: p.pre_order_status,
                                  })
                                }
                                className="mr-2 inline-flex items-center gap-1 font-medium text-slate-700 hover:underline"
                              >
                                <History className="h-3.5 w-3.5" />
                                History
                              </button>
                              {p.pre_order_status !== 'Completed' && p.pre_order_status !== 'Delivered' && p.pre_order_status !== 'Cancelled' && (
                                <button type="button" onClick={() => preOrderAction(p, { action: 'cancel' })} className="mr-2 font-medium text-rose-700 hover:underline">
                                  Cancel
                                </button>
                              )}
                              {(p.payment_status === 'Successful' ||
                                p.payment_status === 'Paid' ||
                                p.payment_status === 'Approved') && (
                                <button type="button" onClick={() => preOrderAction(p, { action: 'refund' })} className="font-medium text-sky-700 hover:underline">
                                  Refund
                                </button>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                      <tr>
                        <th className="px-4 py-3">Vegetable</th>
                        <th className="px-4 py-3">Enabled</th>
                        <th className="px-4 py-3">Pre-Order Price</th>
                        <th className="px-4 py-3">Expected Date</th>
                        <th className="px-4 py-3">Limits (Min–Max)</th>
                        <th className="px-4 py-3 text-right">Booked Qty</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {products.map((p) => (
                        <tr key={p.id}>
                          <td className="px-4 py-3 font-medium">{p.product_name}</td>
                          <td className="px-4 py-3">
                            <input
                              type="checkbox"
                              checked={p.pre_order_enabled}
                              onChange={(e) => toggleProductField(p, { pre_order_enabled: e.target.checked })}
                              className="h-4 w-4 rounded border-slate-300 text-emerald-700"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="number"
                              defaultValue={p.pre_order_price || p.price}
                              onBlur={(e) => toggleProductField(p, { pre_order_price: Number(e.target.value) })}
                              className="w-20 rounded border border-slate-200 px-2 py-1 font-mono text-xs tabular-nums"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="date"
                              defaultValue={p.pre_order_expected_date}
                              onBlur={(e) => toggleProductField(p, { pre_order_expected_date: e.target.value })}
                              className="rounded border border-slate-200 px-2 py-1 text-xs"
                            />
                          </td>
                          <td className="px-4 py-3 font-mono text-xs tabular-nums">
                            {p.pre_order_min_qty} – {p.pre_order_max_qty} {p.unit}
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-semibold text-emerald-800 tabular-nums">
                            {p.pre_order_booked_qty} {p.unit}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* 7. CUSTOMERS */}
          {tab === 'customers' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="font-display text-2xl font-bold text-slate-900">Customer Management</h1>
                <input
                  type="search"
                  placeholder="Search by name, email, or USR ID…"
                  value={custSearch}
                  onChange={(e) => setCustSearch(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                />
              </div>
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-3">Customer ID</th>
                      <th className="px-4 py-3">Name</th>
                      <th className="px-4 py-3">Contact</th>
                      <th className="px-4 py-3 text-right">Orders</th>
                      <th className="px-4 py-3 text-right">Pre-Orders</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {customers
                      .filter((c) => {
                        const q = custSearch.trim().toLowerCase();
                        return !q || c.full_name.toLowerCase().includes(q) || c.customer_id.toLowerCase().includes(q) || c.email.toLowerCase().includes(q);
                      })
                      .map((c) => (
                        <tr key={c.id}>
                          <td className="px-4 py-3 font-mono text-xs font-bold">{c.customer_id}</td>
                          <td className="px-4 py-3 font-medium text-slate-900">{c.full_name}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">{c.email}<br />{c.mobile_number}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{c.orders.length}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{c.pre_orders.length}</td>
                          <td className="px-4 py-3"><StatusText status={c.status} /></td>
                          <td className="px-4 py-3 text-right text-xs">
                            <button type="button" onClick={() => setSelectedCustomer(c)} className="mr-3 font-medium text-emerald-700 hover:underline">
                              History
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleAccountStatus('customers', c.id, c.status === 'active' ? 'inactive' : 'active')}
                              className="font-medium text-slate-600 hover:underline"
                            >
                              {c.status === 'active' ? 'Deactivate' : 'Activate'}
                            </button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 8. SHOPKEEPERS */}
          {tab === 'shopkeepers' && (
            <div className="grid gap-6 lg:grid-cols-3">
              <form onSubmit={createShopkeeper} className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="font-display text-lg font-semibold">Create Shopkeeper Account</h2>
                <input required placeholder="Full Name" value={skForm.full_name} onChange={(e) => setSkForm({ ...skForm, full_name: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                <input required type="email" placeholder="Email Address" value={skForm.email} onChange={(e) => setSkForm({ ...skForm, email: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                <input placeholder="Mobile Number" value={skForm.mobile_number} onChange={(e) => setSkForm({ ...skForm, mobile_number: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                <input required type="password" minLength={6} placeholder="Initial Password (min 6 chars)" value={skForm.password} onChange={(e) => setSkForm({ ...skForm, password: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                <button type="submit" className="w-full rounded-lg bg-emerald-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-800">
                  Create Shopkeeper
                </button>
              </form>
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white lg:col-span-2">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-3">ID</th>
                      <th className="px-4 py-3">Name &amp; Email</th>
                      <th className="px-4 py-3 text-right">Processed</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {shopkeepers.length === 0 ? (
                      <tr><td colSpan={5} className="px-4 py-10 text-center text-sm text-slate-500">No shopkeepers added yet.</td></tr>
                    ) : (
                      shopkeepers.map((s) => (
                        <tr key={s.id}>
                          <td className="px-4 py-3 font-mono text-xs font-bold">{s.shopkeeper_id}</td>
                          <td className="px-4 py-3 text-xs">
                            <p className="font-semibold text-slate-900">{s.full_name}</p>
                            <p className="text-slate-500">{s.email}</p>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{s.orders_processed}</td>
                          <td className="px-4 py-3"><StatusText status={s.status} /></td>
                          <td className="px-4 py-3 text-right text-xs">
                            <button
                              type="button"
                              onClick={() => toggleAccountStatus('shopkeepers', s.id, s.status === 'active' ? 'inactive' : 'active')}
                              className="font-medium text-emerald-700 hover:underline"
                            >
                              {s.status === 'active' ? 'Deactivate' : 'Activate'}
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 9. PAYMENTS */}
          {tab === 'payments' && (
            <div className="space-y-6">
              <h1 className="font-display text-2xl font-bold text-slate-900">Payment Ledger</h1>
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                    <tr>
                      <th className="px-4 py-3">Transaction ID</th>
                      <th className="px-4 py-3">Customer</th>
                      <th className="px-4 py-3">Ref</th>
                      <th className="px-4 py-3">Method</th>
                      <th className="px-4 py-3">Type</th>
                      <th className="px-4 py-3 text-right">Amount</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {payments.length === 0 ? (
                      <tr><td colSpan={8} className="px-4 py-10 text-center text-sm text-slate-500">No payment records yet.</td></tr>
                    ) : (
                      payments.map((p) => (
                        <tr key={p.id}>
                          <td className="px-4 py-3 font-mono text-xs">{p.transaction_id || '—'}</td>
                          <td className="px-4 py-3 text-xs">{p.customer_name} ({p.customer_id})</td>
                          <td className="px-4 py-3 font-mono text-xs font-semibold">{p.order_id || p.pre_order_id || '—'}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">{p.payment_gateway}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            {p.payment_type === 'pre_order_full' ? 'Pre-Order (100% Full)' : 'Normal Order'}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{formatINR(p.amount)}</td>
                          <td className="px-4 py-3"><StatusText status={p.payment_status} /></td>
                          <td className="px-4 py-3 text-xs text-slate-500">{formatDateTime(p.created_at)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white">
                <div className="border-b border-slate-200 px-5 py-3.5">
                  <h2 className="font-display text-base font-semibold text-slate-900">Payment Transaction Audit Log</h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-100 bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-4 py-2.5">Timestamp</th>
                        <th className="px-4 py-2.5">Order Ref</th>
                        <th className="px-4 py-2.5">Event</th>
                        <th className="px-4 py-2.5">Transition</th>
                        <th className="px-4 py-2.5">Note</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paymentTransactions.length === 0 ? (
                        <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">No transaction events logged yet.</td></tr>
                      ) : (
                        paymentTransactions.slice(0, 50).map((tx) => (
                          <tr key={tx.id}>
                            <td className="px-4 py-2 text-slate-500 tabular-nums">{formatDateTime(tx.timestamp)}</td>
                            <td className="px-4 py-2 font-mono font-semibold">{tx.order_id}</td>
                            <td className="px-4 py-2 text-slate-700">{tx.event_type}</td>
                            <td className="px-4 py-2 text-slate-600">{tx.previous_status} → {tx.new_status}</td>
                            <td className="px-4 py-2 text-slate-500">{tx.note}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* PAYMENT SETTINGS (MANUAL UPI QR) */}
          {tab === 'payment_settings' && (
            <form onSubmit={savePaymentSettings} className="max-w-2xl space-y-6 rounded-xl border border-slate-200 bg-white p-6">
              <div>
                <h1 className="font-display text-2xl font-bold text-slate-900">Payment Settings</h1>
                <p className="mt-1 text-sm text-slate-500">
                  Configure your real shop UPI QR code and UPI ID displayed dynamically to customers during checkout. Never use a sample or fake QR code.
                </p>
              </div>

              <label className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-slate-900">Enable Manual UPI QR Code Payment</p>
                  <p className="text-xs text-slate-500">Active method for both regular orders and full-payment pre-orders.</p>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(upiSettingsDraft.enabled)}
                  onChange={(e) => setUpiSettingsDraft({ ...upiSettingsDraft, enabled: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-700"
                />
              </label>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Shop UPI ID</label>
                  <input
                    type="text"
                    placeholder="e.g. yourshop@okaxis"
                    value={upiSettingsDraft.upi_id || ''}
                    onChange={(e) => setUpiSettingsDraft({ ...upiSettingsDraft, upi_id: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm outline-none focus:border-emerald-700"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Account / Shop Display Name</label>
                  <input
                    type="text"
                    placeholder="e.g. Sri Fresh Cuts"
                    value={upiSettingsDraft.display_name || ''}
                    onChange={(e) => setUpiSettingsDraft({ ...upiSettingsDraft, display_name: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-700"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-700">Shop UPI QR Code Image (JPG, JPEG, PNG, or WEBP · max 5 MB)</label>
                <div className="flex flex-wrap items-center gap-5">
                  <div className="flex h-40 w-40 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50 p-2">
                    {upiSettingsDraft.qr_image_url ? (
                      <img
                        src={upiSettingsDraft.qr_image_url}
                        alt="Shop UPI QR Code Preview"
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-contain"
                      />
                    ) : (
                      <div className="text-center text-xs text-slate-400">
                        <QrCode className="mx-auto mb-1 h-8 w-8" />
                        No QR uploaded
                      </div>
                    )}
                  </div>
                  <div className="min-w-[200px] flex-1 space-y-2">
                    <label
                      className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border border-emerald-700 bg-white px-4 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 ${
                        qrUploading ? 'pointer-events-none opacity-60' : ''
                      }`}
                    >
                      <Upload className="h-4 w-4" />
                      <span>{qrUploading ? `Uploading QR (${qrUploadProgress}%)…` : upiSettingsDraft.qr_image_url ? 'Replace QR Image' : 'Upload QR Image'}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        disabled={qrUploading || paymentSaving}
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          handleQrFile(file);
                        }}
                      />
                    </label>
                    {qrUploading && (
                      <div className="max-w-xs space-y-1">
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                          <div
                            className="h-full rounded-full bg-emerald-600 transition-all duration-150"
                            style={{ width: `${qrUploadProgress}%` }}
                          />
                        </div>
                        <p className="text-[11px] text-slate-500">Uploading securely to Cloudinary… {qrUploadProgress}%</p>
                      </div>
                    )}
                    {qrUploadError && (
                      <p className="max-w-xs rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
                        {qrUploadError}
                      </p>
                    )}
                    {upiSettingsDraft.qr_image_url && !qrUploading && (
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          onClick={removeQrImage}
                          disabled={paymentSaving}
                          className="text-xs font-medium text-rose-700 hover:underline disabled:opacity-50"
                        >
                          Remove QR image
                        </button>
                        {upiSettingsDraft.qr_public_id && (
                          <span className="truncate font-mono text-[10px] text-slate-400">
                            Stored in Cloudinary
                          </span>
                        )}
                      </div>
                    )}
                    <p className="max-w-xs text-[11px] text-slate-500">
                      Preview updates immediately. Click &quot;Save Payment Settings&quot; to publish the QR code and safely remove any previous image.
                    </p>
                  </div>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Customer Payment Instructions</label>
                <textarea
                  rows={3}
                  value={upiSettingsDraft.instructions || ''}
                  onChange={(e) => setUpiSettingsDraft({ ...upiSettingsDraft, instructions: e.target.value })}
                  placeholder="Scan the QR code, pay the exact order total via GPay/PhonePe/Paytm, then enter your UTR transaction reference number to place your order."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-700"
                />
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
                <strong className="text-slate-900">Future Razorpay Integration:</strong>{' '}
                {settings?.razorpay_configured
                  ? 'Razorpay live keys are configured on the server.'
                  : 'Razorpay is currently inactive because no API keys are configured. Manual UPI QR payment is active and requires no Razorpay credentials.'}
              </div>

              <button
                type="submit"
                disabled={paymentSaving || qrUploading}
                className="rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {paymentSaving ? 'Saving…' : 'Save Payment Settings'}
              </button>
            </form>
          )}

          {/* 10. REPORTS */}
          {tab === 'reports' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="font-display text-2xl font-bold text-slate-900">Reports &amp; Analytics</h1>
                <div className="no-print flex gap-2">
                  <button
                    type="button"
                    onClick={exportCurrentReportCsv}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    Print / PDF
                  </button>
                </div>
              </div>

              <div className="no-print flex flex-wrap gap-1.5">
                {([
                  ['daily', 'Daily Sales'],
                  ['monthly', 'Monthly Sales'],
                  ['normal', 'Normal Orders'],
                  ['preorder', 'Pre-Orders'],
                  ['product', 'Product-wise'],
                  ['inventory', 'Inventory'],
                  ['payments', 'Payments'],
                  ['customers', 'Customers'],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setReportView(id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                      reportView === id ? 'bg-emerald-700 text-white' : 'bg-slate-200/70 text-slate-700'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-5">
                {reportView === 'daily' && dashboard && (
                  <div className="h-72">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={dashboard.daily_sales}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} />
                        <XAxis dataKey="date" />
                        <YAxis />
                        <Tooltip formatter={(val: unknown) => formatINR(Number(val))} />
                        <Bar dataKey="normal" name="Normal Orders" fill="#15803d" />
                        <Bar dataKey="preorder" name="Pre-Orders" fill="#0ea5e9" />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
                {reportView === 'monthly' && dashboard && (
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 text-xs text-slate-600">
                      <tr><th className="py-2">Month</th><th className="py-2 text-right">Normal</th><th className="py-2 text-right">Pre-Order</th></tr>
                    </thead>
                    <tbody>
                      {dashboard.monthly_sales.map((m) => (
                        <tr key={m.month} className="border-b border-slate-100">
                          <td className="py-2 font-mono">{m.month}</td>
                          <td className="py-2 text-right font-mono tabular-nums">{formatINR(m.normal)}</td>
                          <td className="py-2 text-right font-mono tabular-nums">{formatINR(m.preorder)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {reportView === 'product' && reportData && (
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="py-2">Product</th>
                        <th className="py-2 text-right">Normal Qty</th>
                        <th className="py-2 text-right">Pre-Order Qty</th>
                        <th className="py-2 text-right">Sales Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reportData.product_sales.map((r) => (
                        <tr key={r.product_name} className="border-b border-slate-100">
                          <td className="py-2 font-medium">{r.product_name}</td>
                          <td className="py-2 text-right font-mono tabular-nums">{r.normal_qty} {r.unit}</td>
                          <td className="py-2 text-right font-mono tabular-nums">{r.preorder_qty} {r.unit}</td>
                          <td className="py-2 text-right font-mono tabular-nums">{formatINR(r.revenue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {['normal', 'preorder', 'inventory', 'payments', 'customers'].includes(reportView) && (
                  <p className="py-8 text-center text-sm text-slate-600">
                    Ready to export <strong>{reportView}</strong> records via CSV or Print / PDF using the buttons above.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* 11. SETTINGS */}
          {tab === 'settings' && (
            <div className="max-w-2xl space-y-6">
              <form onSubmit={saveSettings} className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
                <h1 className="font-display text-2xl font-bold text-slate-900">Store Settings</h1>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">Store Name</label>
                    <input value={settingsDraft.store_name || ''} onChange={(e) => setSettingsDraft({ ...settingsDraft, store_name: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">Low-Stock Threshold</label>
                    <input type="number" min={1} value={settingsDraft.low_stock_threshold ?? 15} onChange={(e) => setSettingsDraft({ ...settingsDraft, low_stock_threshold: Number(e.target.value) })} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">Contact Phone</label>
                    <input value={settingsDraft.contact_phone || ''} onChange={(e) => setSettingsDraft({ ...settingsDraft, contact_phone: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">Contact Email</label>
                    <input value={settingsDraft.contact_email || ''} onChange={(e) => setSettingsDraft({ ...settingsDraft, contact_email: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Store Address</label>
                  <input value={settingsDraft.store_address || ''} onChange={(e) => setSettingsDraft({ ...settingsDraft, store_address: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Pickup Hours</label>
                  <input value={settingsDraft.pickup_hours || ''} onChange={(e) => setSettingsDraft({ ...settingsDraft, pickup_hours: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950">
                  <strong>Fulfillment Mode:</strong> Store Pickup Only (₹0 delivery fee). Customers collect their orders directly at Sri Fresh Cuts.
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-950">
                  <strong>Active Payment Method:</strong> UPI QR Code Payment with mandatory UTR number. Cash on Delivery has been disabled for new orders (existing historical COD records remain preserved in Orders and Daily Revenue).
                </div>
                <button type="submit" className="rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800">
                  Save Settings
                </button>
              </form>

              <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-900">Data Migration &amp; Backup</h2>
                  <p className="mt-1 text-xs text-slate-500">
                    Import an existing <code className="rounded bg-slate-100 px-1 py-0.5 font-mono">data/store.json</code> export into Cloud Firestore (populates categories, products, admin-only purchase costs, price-free shopkeeper mirrors, and product variants #101+), or export a JSON snapshot of live Firestore data.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-emerald-700 bg-white px-4 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50">
                    <Upload className="h-4 w-4" />
                    <span>{migrationBusy ? 'Importing…' : 'Import Legacy store.json'}</span>
                    <input
                      type="file"
                      accept="application/json,.json"
                      disabled={migrationBusy}
                      className="sr-only"
                      onChange={(e) => {
                        handleLegacyImport(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={exportSnapshotJson}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    <Download className="h-4 w-4" />
                    Export Firestore Backup
                  </button>
                </div>
                {migrationResult && (
                  <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
                    {migrationResult}
                  </p>
                )}
              </div>

              <div className="space-y-4 rounded-xl border border-rose-200 bg-rose-50/40 p-6">
                <div>
                  <h2 className="font-display text-lg font-semibold text-rose-900">Complete Product Reset</h2>
                  <p className="mt-1 text-xs leading-relaxed text-rose-900/80">
                    Permanently delete all old product records from Firestore (<code>products</code>, <code>productVariants</code>, <code>productCosts</code>, <code>shopkeeperProducts</code>, <code>shopkeeperVariants</code>, and <code>categories</code>) and remove obsolete product images in Cloudinary (<code>fresh-harvest/products</code>). User accounts, Admin/Shopkeeper access, store settings, and UPI QR assets are never deleted.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={resetBusy}
                    onClick={() => {
                      setResetConfirmText('');
                      setResetModalOpen(true);
                    }}
                    className="inline-flex items-center gap-2 rounded-lg bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" />
                    <span>Clear All Products &amp; Categories</span>
                  </button>
                </div>
                {resetResult && (
                  <p
                    className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${
                      resetResult.kind === 'ok'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                        : resetResult.kind === 'warn'
                        ? 'border-amber-200 bg-amber-50 text-amber-900'
                        : 'border-rose-200 bg-rose-50 text-rose-800'
                    }`}
                  >
                    {resetResult.text}
                  </p>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Product Editor Modal — strictly 6 core fields + Cloudinary product image */}
      {editingProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4">
          <form onSubmit={saveProduct} className="max-h-[90dvh] w-full max-w-xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-display text-xl font-bold">{editingProduct.id ? 'Edit Product' : 'Add Product'}</h2>
              <button type="button" onClick={closeProductEditor} disabled={productSaving}><X className="h-5 w-5 text-slate-500" /></button>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Product ID (Unique, e.g. SFC-001)</label>
                <input
                  required
                  placeholder="SFC-001"
                  value={editingProduct.product_code || ''}
                  onChange={(e) => setEditingProduct({ ...editingProduct, product_code: e.target.value.toUpperCase() })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase outline-none focus:border-emerald-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Product Name</label>
                <input
                  required
                  placeholder="e.g. Fresh Tomato"
                  value={editingProduct.product_name || ''}
                  onChange={(e) => setEditingProduct({ ...editingProduct, product_name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Selling Unit Quantity</label>
                <input
                  required
                  type="number"
                  min={0.01}
                  step="any"
                  placeholder="e.g. 250, 500, 1, 2"
                  value={editingProduct.selling_unit_qty ?? ''}
                  onChange={(e) =>
                    setEditingProduct({
                      ...editingProduct,
                      selling_unit_qty: e.target.value === '' ? undefined : Number(e.target.value),
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm outline-none focus:border-emerald-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Selling Unit Measurement</label>
                <select
                  required
                  value={editingProduct.selling_unit_measurement || 'kg'}
                  onChange={(e) =>
                    setEditingProduct({
                      ...editingProduct,
                      selling_unit_measurement: e.target.value as SellingUnitMeasurement,
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-700"
                >
                  {SELLING_UNIT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Available Stock (Packets)</label>
                <input
                  required
                  type="number"
                  min={0}
                  step={1}
                  value={editingProduct.stock_quantity ?? 0}
                  onChange={(e) => setEditingProduct({ ...editingProduct, stock_quantity: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm outline-none focus:border-emerald-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Selling Price per Packet (₹)</label>
                <input
                  required
                  type="number"
                  min={0}
                  step="0.5"
                  value={editingProduct.price ?? ''}
                  onChange={(e) => setEditingProduct({ ...editingProduct, price: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm outline-none focus:border-emerald-700"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1.5 block text-xs font-medium text-slate-700">
                  Product Image (JPG, JPEG, PNG, or WEBP · max 5 MB)
                </label>
                <div className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                  <div className="h-24 w-24 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white">
                    <VegetableVisual
                      src={editingProduct.image_url}
                      name={editingProduct.product_name || 'Product'}
                      className="h-full w-full"
                    />
                  </div>
                  <div className="min-w-[180px] flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <label
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-700 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 ${
                          imageUploading || productSaving ? 'pointer-events-none opacity-60' : ''
                        }`}
                      >
                        <Upload className="h-3.5 w-3.5" />
                        <span>
                          {imageUploading
                            ? `Uploading (${productUploadProgress}%)…`
                            : editingProduct.image_url
                            ? 'Replace Image'
                            : 'Upload Image'}
                        </span>
                        <input
                          type="file"
                          disabled={imageUploading || productSaving}
                          accept="image/png,image/jpeg,image/webp"
                          className="sr-only"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            handleImageFile(file);
                          }}
                        />
                      </label>
                      {editingProduct.image_url && !imageUploading && (
                        <button
                          type="button"
                          onClick={removeProductImage}
                          disabled={productSaving}
                          className="rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    {imageUploading && (
                      <div className="space-y-1">
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                          <div
                            className="h-full rounded-full bg-emerald-600 transition-all duration-150"
                            style={{ width: `${productUploadProgress}%` }}
                          />
                        </div>
                        <p className="text-[11px] text-slate-500">Uploading securely to Cloudinary… {productUploadProgress}%</p>
                      </div>
                    )}
                    {productUploadError && (
                      <p className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
                        {productUploadError}
                      </p>
                    )}
                    {editingProduct.image_url && !imageUploading && (
                      <p className="text-[11px] text-emerald-700">
                        {editingProduct.image_public_id
                          ? 'Cloudinary image ready. Save to apply changes.'
                          : 'Current product image linked.'}
                      </p>
                    )}
                    {!editingProduct.image_url && !imageUploading && (
                      <p className="text-[11px] text-slate-500">
                        Leave blank to show the illustrated vegetable card.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={closeProductEditor} disabled={productSaving} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={productSaving || imageUploading} className="rounded-lg bg-emerald-700 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50">
                {productSaving ? 'Saving…' : 'Save Product'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Inventory Adjust Modal */}
      {adjustProd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4">
          <form onSubmit={submitInventoryAdjust} className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 shadow-2xl">
            <h2 className="font-display text-lg font-bold">Adjust Stock: {adjustProd.product_name}</h2>
            <p className="text-xs text-slate-500">
              {adjustProd.product_code} · Current: <strong>{adjustProd.stock_quantity}</strong> packets ({formatSellingUnit(adjustProd)})
            </p>
            <select value={adjustMode} onChange={(e) => setAdjustMode(e.target.value as 'add' | 'deduct' | 'set')} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="add">Add Stock (+ packets)</option>
              <option value="deduct">Reduce Stock (− packets)</option>
              <option value="set">Set Exact Quantity (= packets)</option>
            </select>
            <input
              required
              type="number"
              min={0}
              max={adjustMode === 'deduct' ? adjustProd.stock_quantity : undefined}
              step={1}
              value={adjustQty}
              onChange={(e) => setAdjustQty(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            <input required placeholder="Reason (e.g. Fresh harvest received, Damaged)" value={adjustNote} onChange={(e) => setAdjustNote(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAdjustProd(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-xs">Cancel</button>
              <button type="submit" className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white">Apply</button>
            </div>
          </form>
        </div>
      )}

      {/* Customer History Modal */}
      {selectedCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="font-display text-xl font-bold">{selectedCustomer.full_name}</h2>
                <p className="font-mono text-xs text-slate-500">{selectedCustomer.customer_id} · {selectedCustomer.email}</p>
              </div>
              <button type="button" onClick={() => setSelectedCustomer(null)}><X className="h-5 w-5 text-slate-500" /></button>
            </div>
            <div className="mt-4 space-y-5 text-sm">
              <div>
                <h3 className="mb-2 text-xs font-semibold text-slate-500">Normal Orders ({selectedCustomer.orders.length})</h3>
                {selectedCustomer.orders.length === 0 ? <p className="text-xs text-slate-400">None.</p> : selectedCustomer.orders.map((o) => (
                  <div key={o.id} className="flex justify-between border-b border-slate-100 py-2 text-xs">
                    <span className="font-mono">{o.order_id || 'Unpaid'}</span>
                    <span>{formatINR(o.total_amount)}</span>
                    <StatusText status={o.order_status} />
                  </div>
                ))}
              </div>
              <div>
                <h3 className="mb-2 text-xs font-semibold text-slate-500">Pre-Orders ({selectedCustomer.pre_orders.length})</h3>
                {selectedCustomer.pre_orders.length === 0 ? <p className="text-xs text-slate-400">None.</p> : selectedCustomer.pre_orders.map((p) => (
                  <div key={p.id} className="flex justify-between border-b border-slate-100 py-2 text-xs">
                    <span className="font-mono">{p.pre_order_id || 'Unpaid'}</span>
                    <span>{p.product_name} ({p.quantity} {p.unit})</span>
                    <StatusText status={p.pre_order_status} />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manage Product Variants Modal */}
      {variantModalProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between border-b border-slate-100 pb-4">
              <div>
                <h2 className="font-display text-xl font-bold text-slate-900">
                  Manage Variants — {variantModalProduct.product_name}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Every pack size has a globally unique, permanent server-assigned Variant ID (e.g. #101, #102). Existing IDs cannot be overwritten.
                </p>
              </div>
              <button type="button" onClick={() => setVariantModalProduct(null)} className="text-slate-500 hover:text-slate-800">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-5 overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
                  <tr>
                    <th className="px-3 py-2.5">Variant ID</th>
                    <th className="px-3 py-2.5">Pack Size</th>
                    <th className="px-3 py-2.5">Unit</th>
                    <th className="px-3 py-2.5 text-right">Price (₹)</th>
                    <th className="px-3 py-2.5 text-right">Pre-Order (₹)</th>
                    <th className="px-3 py-2.5 text-right">Stock</th>
                    <th className="px-3 py-2.5">Availability</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {variantLoading ? (
                    <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-500">Loading variants…</td></tr>
                  ) : variantList.length === 0 ? (
                    <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-500">No variants configured yet.</td></tr>
                  ) : (
                    variantList.map((v) => {
                      const isEd = editingVariantId === v.id;
                      return (
                        <tr key={v.id} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2.5 font-mono font-bold text-emerald-800 tabular-nums whitespace-nowrap">
                            #{v.variant_code}
                          </td>
                          <td className="px-3 py-2.5">
                            {isEd ? (
                              <input
                                value={variantDraft.pack_size}
                                onChange={(e) => setVariantDraft({ ...variantDraft, pack_size: e.target.value })}
                                className="w-24 rounded border border-slate-300 px-2 py-1 text-xs"
                              />
                            ) : (
                              <span className="font-medium text-slate-900">{v.pack_size}</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            {isEd ? (
                              <select
                                value={variantDraft.unit}
                                onChange={(e) => setVariantDraft({ ...variantDraft, unit: e.target.value as SellingUnit })}
                                className="rounded border border-slate-300 px-1.5 py-1 text-xs"
                              >
                                {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                              </select>
                            ) : (
                              v.unit
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {isEd ? (
                              <input
                                type="number"
                                min={1}
                                step="0.5"
                                value={variantDraft.price}
                                onChange={(e) => setVariantDraft({ ...variantDraft, price: Number(e.target.value) })}
                                className="w-20 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs"
                              />
                            ) : (
                              formatINR(v.price)
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {isEd ? (
                              <input
                                type="number"
                                min={1}
                                step="0.5"
                                value={variantDraft.pre_order_price}
                                onChange={(e) => setVariantDraft({ ...variantDraft, pre_order_price: Number(e.target.value) })}
                                className="w-20 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs"
                              />
                            ) : (
                              formatINR(v.pre_order_price ?? v.price)
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            {isEd ? (
                              <input
                                type="number"
                                min={0}
                                value={variantDraft.stock_quantity}
                                onChange={(e) => setVariantDraft({ ...variantDraft, stock_quantity: Number(e.target.value) })}
                                className="w-20 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs"
                              />
                            ) : (
                              v.stock_quantity
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            {isEd ? (
                              <select
                                value={variantDraft.availability}
                                onChange={(e) =>
                                  setVariantDraft({
                                    ...variantDraft,
                                    availability: e.target.value as 'available' | 'out_of_stock' | 'disabled',
                                  })
                                }
                                className="rounded border border-slate-300 px-1.5 py-1 text-xs"
                              >
                                <option value="available">Available</option>
                                <option value="out_of_stock">Out of Stock</option>
                                <option value="disabled">Disabled</option>
                              </select>
                            ) : (
                              <StatusText
                                status={
                                  v.availability === 'disabled'
                                    ? 'Disabled'
                                    : v.stock_quantity === 0 || v.availability === 'out_of_stock'
                                    ? 'Out of Stock'
                                    : 'Available'
                                }
                              />
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap">
                            {isEd ? (
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={variantBusy}
                                  onClick={() => saveVariantEdit(v)}
                                  className="font-semibold text-emerald-700 hover:underline disabled:opacity-50"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingVariantId(null)}
                                  className="text-slate-500 hover:underline"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => startEditVariant(v)}
                                  className="font-medium text-emerald-700 hover:underline"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  disabled={variantBusy}
                                  onClick={() => removeOrDisableVariant(v)}
                                  className="font-medium text-rose-700 hover:underline disabled:opacity-50"
                                >
                                  Disable
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {editingVariantId && (
              <div className="mt-3 flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-xs">
                <span className="font-medium text-slate-700">Optional Variant Image:</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => handleVariantImage(e.target.files?.[0], 'edit')}
                  className="text-xs"
                />
              </div>
            )}

            <form onSubmit={createVariant} className="mt-6 space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">Add New Pack Size Variant</h3>
                <span className="font-mono text-[11px] font-medium text-emerald-800">
                  Variant ID: Auto-assigned by server on save
                </span>
              </div>
              <div className="grid gap-3 sm:grid-cols-6">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-700">Pack Size</label>
                  <input
                    required
                    placeholder="e.g. 2 kg"
                    value={newVariantForm.pack_size}
                    onChange={(e) => setNewVariantForm({ ...newVariantForm, pack_size: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-700">Unit</label>
                  <select
                    value={newVariantForm.unit}
                    onChange={(e) => setNewVariantForm({ ...newVariantForm, unit: e.target.value as SellingUnit })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                  >
                    {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-700">Price (₹)</label>
                  <input
                    required
                    type="number"
                    min={1}
                    step="0.5"
                    value={newVariantForm.price}
                    onChange={(e) => setNewVariantForm({ ...newVariantForm, price: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-700">Pre-Order (₹)</label>
                  <input
                    required
                    type="number"
                    min={1}
                    step="0.5"
                    value={newVariantForm.pre_order_price}
                    onChange={(e) => setNewVariantForm({ ...newVariantForm, pre_order_price: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-700">Stock Qty</label>
                  <input
                    required
                    type="number"
                    min={0}
                    value={newVariantForm.stock_quantity}
                    onChange={(e) => setNewVariantForm({ ...newVariantForm, stock_quantity: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div className="flex items-end">
                  <button
                    type="submit"
                    disabled={variantBusy}
                    className="w-full rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                  >
                    Add Variant
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                <span>{variantImgUploading ? 'Uploading image…' : 'Optional image:'}</span>
                <input
                  type="file"
                  disabled={variantImgUploading}
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => handleVariantImage(e.target.files?.[0], 'new')}
                  className="text-xs"
                />
              </div>
            </form>
          </div>
        </div>
      )}

      {historyTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-xs sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Order Status History"
          onClick={() => setHistoryTarget(null)}
        >
          <div
            className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4 sm:px-6">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-900">
                  Order Status History
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  <span className="font-mono font-semibold text-slate-800">{historyTarget.ref}</span>
                  {' · '}
                  {historyTarget.kind === 'preorder' ? 'Pre-Order' : 'Normal Order'}
                  {' · '}Current: <strong className="text-emerald-800">{historyTarget.currentStatus}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryTarget(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                aria-label="Close history modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="modal-scroll-area flex-1 px-5 py-4 sm:px-6">
              {selectedHistoryEntries.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-10 text-center text-xs text-slate-500">
                  No status history entries recorded for this order yet. Future updates from Admin or Shopkeeper will appear here automatically.
                </div>
              ) : (
                <ol className="space-y-3">
                  {selectedHistoryEntries.map((entry) => (
                    <li
                      key={entry.id}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {entry.previous_status ? (
                            <>
                              <span className="rounded bg-slate-200/80 px-2 py-0.5 font-medium text-slate-700">
                                {entry.previous_status}
                              </span>
                              <span className="text-slate-400">→</span>
                            </>
                          ) : null}
                          <StatusText status={entry.new_status} />
                        </div>
                        <span className="font-mono text-[11px] text-slate-500">
                          {formatDateTime(entry.timestamp)}
                        </span>
                      </div>
                      <p className="mt-2 text-[11px] text-slate-600">
                        Updated by <strong className="text-slate-900">{entry.updated_by_name || entry.updated_by_role}</strong>
                        {' · '}
                        <span className="capitalize">{entry.updated_by_role}</span>
                        {' · '}
                        <span className="font-mono text-slate-400">{entry.updated_by_uid}</span>
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </div>
            <div className="flex shrink-0 justify-end border-t border-slate-100 px-5 py-3 sm:px-6">
              <button
                type="button"
                onClick={() => setHistoryTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {resetModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold text-rose-900">
                  Permanently Clear All Products?
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  This permanently deletes every document in <strong>products</strong>, <strong>productVariants</strong>, <strong>productCosts</strong>, <strong>shopkeeperProducts</strong>, <strong>shopkeeperVariants</strong>, and <strong>categories</strong>, plus obsolete product image files in Cloudinary.
                </p>
              </div>
              <button
                type="button"
                disabled={resetBusy}
                onClick={() => setResetModalOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-[11px] text-emerald-900">
              Preserved: Auth users, Admin &amp; Shopkeeper accounts, store &amp; UPI QR settings, Cloudinary config, and Product Management tools.
            </p>
            <div className="mt-4">
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Type <span className="font-mono font-bold text-rose-700">DELETE ALL PRODUCTS</span> to confirm
              </label>
              <input
                type="text"
                autoComplete="off"
                disabled={resetBusy}
                value={resetConfirmText}
                onChange={(e) => setResetConfirmText(e.target.value)}
                placeholder="DELETE ALL PRODUCTS"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs outline-none focus:border-rose-600"
              />
            </div>
            {resetProgress && (
              <p className="mt-3 text-xs font-medium text-slate-600">{resetProgress}</p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={resetBusy}
                onClick={() => setResetModalOpen(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resetBusy || resetConfirmText.trim() !== 'DELETE ALL PRODUCTS'}
                onClick={handleResetAllProducts}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{resetBusy ? 'Clearing…' : 'Delete Permanently'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

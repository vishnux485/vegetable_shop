import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Leaf,
  Loader2,
  LogIn,
  LogOut,
  MapPin,
  Menu,
  Minus,
  Plus,
  Printer,
  QrCode,
  RotateCcw,
  Search,
  ShieldCheck,
  ShoppingBag,
  Store,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  formatDate,
  formatDateTime,
  formatINR,
  formatSellingUnit,
  normalizeAndValidateUtr,
} from '../lib/api';
import { extractFriendlyError } from '../lib/firebase';
import {
  clearUserCart,
  createCustomerPreOrder,
  fetchStoreSettings,
  fetchUpiSettings,
  fetchUserCart,
  placeOrderWithReservation,
  releaseStockReservation,
  reserveCartStockForCheckout,
  saveUserCart,
  StockReservationError,
  subscribeCustomerOrders,
  subscribeCustomerPreOrders,
  subscribePublicCatalog,
  updateMyProfile,
} from '../lib/firestoreService';
import { NotificationCenter } from './NotificationCenter';
import { RazorpayCheckoutModal, type RazorpaySessionPayload } from './RazorpayCheckoutModal';
import { StatusText } from './StatusText';
import { VegetableVisual } from './VegetableVisual';
import { isManualUpiMethod } from '../types';
import type {
  AuthSessionUser,
  CartItem,
  Category,
  ManualUpiSettings,
  Order,
  PersistedCartItem,
  PreOrder,
  Product,
  ProductVariant,
  StockReservationInfo,
  StoreSettings,
  UserRole,
} from '../types';

type CustomerTab = 'home' | 'vegetables' | 'preorder' | 'orders' | 'preorders' | 'profile';

interface CustomerPortalProps {
  user: AuthSessionUser | null;
  onUserUpdated: (user: AuthSessionUser) => void;
  onRequireAuth: (portal: UserRole, mode?: 'login' | 'register') => void;
  onLogout: () => void;
  onOpenPortal: (portal: UserRole) => void;
}

const ORDER_STEPS = ['Confirmed', 'Delivered'];

function getOrderStepIndex(status: string): number {
  switch (status) {
    case 'Pending':
    case 'Awaiting Payment':
    case 'Payment Verification Pending':
    case 'Confirmed':
    case 'Preparing':
    case 'Processing':
    case 'Ready for Delivery':
    case 'Ready for Pickup':
    case 'Out for Delivery':
      return 0;
    case 'Delivered':
    case 'Completed':
      return 1;
    default:
      return -1;
  }
}

function displayCustomerOrderStatus(status: string): string {
  if (status === 'Delivered' || status === 'Completed') return 'Delivered';
  if (status === 'Cancelled') return 'Cancelled';
  return 'Confirmed';
}

export const CustomerPortal: React.FC<CustomerPortalProps> = ({
  user,
  onUserUpdated,
  onRequireAuth,
  onLogout,
  onOpenPortal,
}) => {
  const [tab, setTab] = useState<CustomerTab>('vegetables');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [preOrderProducts, setPreOrderProducts] = useState<Product[]>([]);
  const [settings, setSettings] = useState<StoreSettings | null>(null);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [selectedCat, setSelectedCat] = useState<string>('all');
  const [sortBy, setSortBy] = useState<'featured' | 'price_asc' | 'price_desc'>('featured');
  const [cardQty, setCardQty] = useState<Record<string, number>>({});
  const [selectedVariantId, setSelectedVariantId] = useState<Record<string, string>>({});
  const [detailProduct, setDetailProduct] = useState<Product | null>(null);

  // Normal Shopping Cart (separate from pre-orders, persisted per customer UID in Firestore)
  const [cart, setCart] = useState<CartItem[]>([]);
  const [persistedCartRaw, setPersistedCartRaw] = useState<PersistedCartItem[] | null>(null);
  const [cartHydratedUid, setCartHydratedUid] = useState<string | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const clientOrderIdRef = useRef<string>('');
  const submitLockRef = useRef(false);

  // Pre-Order booking modal
  const [bookingProduct, setBookingProduct] = useState<Product | null>(null);
  const [bookingVariantId, setBookingVariantId] = useState<string>('');
  const [bookingQty, setBookingQty] = useState(1);
  const [collectionDate, setCollectionDate] = useState('');
  const [bookingNotes, setBookingNotes] = useState('');
  const [retryPreOrderId, setRetryPreOrderId] = useState<string | null>(null);

  // Payment & confirmation states
  const [upiSettings, setUpiSettings] = useState<ManualUpiSettings | null>(null);
  const [paymentSession, setPaymentSession] = useState<RazorpaySessionPayload | null>(null);
  const [confirmedOrder, setConfirmedOrder] = useState<Order | null>(null);
  const [confirmedPreOrder, setConfirmedPreOrder] = useState<PreOrder | null>(null);
  const [myOrders, setMyOrders] = useState<Order[]>([]);
  const [myPreOrders, setMyPreOrders] = useState<PreOrder[]>([]);

  // Feedback banner
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Profile form
  const [profName, setProfName] = useState(user?.full_name || '');
  const [profMobile, setProfMobile] = useState(user?.mobile_number || '');
  const [profAddress, setProfAddress] = useState(user?.address || '');
  const [checkoutUtr, setCheckoutUtr] = useState('');
  const [checkoutUtrError, setCheckoutUtrError] = useState<string | null>(null);
  const [upiCopied, setUpiCopied] = useState(false);
  const [activeReservation, setActiveReservation] = useState<StockReservationInfo | null>(null);
  const [reservationBusy, setReservationBusy] = useState(false);
  const [reservationError, setReservationError] = useState<{ message: string; items: string[] } | null>(null);
  const [reservationSecondsLeft, setReservationSecondsLeft] = useState<number>(0);
  const activeReservationRef = useRef<StockReservationInfo | null>(null);
  const checkoutSessionIdRef = useRef<string>(`chk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);

  useEffect(() => {
    activeReservationRef.current = activeReservation;
  }, [activeReservation]);

  // Countdown timer for active 10-minute checkout reservation
  useEffect(() => {
    if (!checkoutOpen || !activeReservation) {
      setReservationSecondsLeft(0);
      return;
    }
    const updateTick = () => {
      const msLeft = new Date(activeReservation.expiresAt).getTime() - Date.now();
      if (msLeft <= 0) {
        const expId = activeReservation.reservationId;
        setReservationSecondsLeft(0);
        setActiveReservation(null);
        setCheckoutOpen(false);
        void releaseStockReservation(expId);
        setToast({
          kind: 'err',
          text: 'Your 10-minute checkout reservation expired and the stock was released. Please proceed to checkout again.',
        });
        return;
      }
      setReservationSecondsLeft(Math.ceil(msLeft / 1000));
    };
    updateTick();
    const timer = window.setInterval(updateTick, 1000);
    return () => window.clearInterval(timer);
  }, [checkoutOpen, activeReservation]);

  // Release active reservation on unmount (e.g., sign out / navigation)
  useEffect(() => {
    return () => {
      if (activeReservationRef.current?.reservationId) {
        void releaseStockReservation(activeReservationRef.current.reservationId);
      }
    };
  }, []);

  const showToast = useCallback((kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast((prev) => (prev?.text === text ? null : prev)), 4500);
  }, []);

  const loadCatalog = useCallback(async () => {
    try {
      const [sets, upi] = await Promise.all([fetchStoreSettings(), fetchUpiSettings()]);
      setSettings(sets);
      setUpiSettings(upi);
    } catch {
      // Keep UI calm on transient fetch errors
    }
  }, []);

  const loadMyRecords = useCallback(async () => {
    // Live updates are handled by Firestore onSnapshot subscriptions below
  }, []);

  useEffect(() => {
    loadCatalog();
    const unsubCatalog = subscribePublicCatalog({
      onCategories: setCategories,
      onProducts: (all) => {
        setProducts(all);
        setPreOrderProducts(all.filter((p) => p.pre_order_enabled));
        setLoading(false);
      },
      onError: () => {
        setLoading(false);
      },
    });
    return () => unsubCatalog();
  }, [loadCatalog]);

  const reconcilePersistedCart = useCallback(
    (saved: PersistedCartItem[], liveProducts: Product[]): CartItem[] => {
      return saved.map((entry) => {
        const liveProd =
          liveProducts.find((p) => p.id === entry.product_id) ||
          (entry.product_code
            ? liveProducts.find((p) => p.product_code === entry.product_code)
            : undefined);

        if (!liveProd || liveProd.availability === 'disabled') {
          const fallbackProd: Product = {
            id: entry.product_id,
            product_code: entry.product_code,
            product_name: entry.product_name,
            category_id: '',
            price: entry.price,
            unit: entry.unit,
            selling_unit_qty: entry.selling_unit_qty,
            selling_unit_measurement: entry.selling_unit_measurement,
            stock_quantity: 0,
            description: '',
            image_url: entry.image_url,
            availability: 'disabled',
            featured: false,
            seasonal: false,
            offer_label: '',
            pre_order_enabled: false,
            pre_order_price: 0,
            pre_order_expected_date: '',
            pre_order_min_qty: 1,
            pre_order_max_qty: 1,
            pre_order_window_start: '',
            pre_order_window_end: '',
            pre_order_booked_qty: 0,
            created_at: '',
            updated_at: '',
          };
          const fallbackVar: ProductVariant = {
            id: entry.variant_id || `${entry.product_id}-saved`,
            variant_code: entry.variant_code || 101,
            product_id: entry.product_id,
            pack_size: entry.pack_size || formatSellingUnit(fallbackProd),
            unit: entry.unit,
            price: entry.price,
            stock_quantity: 0,
            availability: 'disabled',
            image_url: entry.image_url,
            created_at: '',
            updated_at: '',
          };
          return {
            product: fallbackProd,
            variant: fallbackVar,
            quantity: entry.quantity,
            unavailableReason: 'This product is currently unavailable. Please remove it from your cart.',
          };
        }

        const activeVars = (liveProd.variants || []).filter((v) => v.availability !== 'disabled');
        const liveVar =
          activeVars.find((v) => v.id === entry.variant_id) ||
          activeVars.find((v) => v.variant_code === entry.variant_code) ||
          activeVars[0];

        if (!liveVar) {
          const fallbackVar: ProductVariant = {
            id: entry.variant_id || `${liveProd.id}-saved`,
            variant_code: entry.variant_code || 101,
            product_id: liveProd.id,
            pack_size: entry.pack_size || formatSellingUnit(liveProd),
            unit: entry.unit,
            price: entry.price,
            stock_quantity: 0,
            availability: 'disabled',
            image_url: liveProd.image_url || entry.image_url,
            created_at: '',
            updated_at: '',
          };
          return {
            product: liveProd,
            variant: fallbackVar,
            quantity: entry.quantity,
            unavailableReason: 'Selected pack size is no longer available. Please remove it.',
          };
        }

        const availableStock = Math.min(liveProd.stock_quantity, liveVar.stock_quantity);
        let unavailableReason: string | undefined;
        if (liveVar.availability !== 'available' || availableStock <= 0) {
          unavailableReason = 'Currently out of stock. Remove it or wait for restock.';
        } else if (entry.quantity > availableStock) {
          unavailableReason = `Only ${availableStock} packet${availableStock === 1 ? '' : 's'} left in stock. Please reduce quantity.`;
        }

        return {
          product: liveProd,
          variant: liveVar,
          quantity: entry.quantity,
          unavailableReason,
        };
      });
    },
    []
  );

  // Per-user cart hydration & isolation (never share carts across customers; never delete saved cart on logout)
  useEffect(() => {
    let cancelled = false;
    if (user?.role === 'customer') {
      setProfName(user.full_name);
      setProfMobile(user.mobile_number);
      setProfAddress(user.address || '');
      setCheckoutUtr('');
      setCheckoutUtrError(null);
      clientOrderIdRef.current = '';

      // Clear any previous user's in-memory cart immediately before loading this UID's saved cart.
      setCart([]);
      setPersistedCartRaw(null);
      setCartHydratedUid(null);

      fetchUserCart(user.id).then((saved) => {
        if (cancelled) return;
        setPersistedCartRaw(saved);
        setCartHydratedUid(user.id);
      });

      const unsubOrders = subscribeCustomerOrders(user.id, setMyOrders);
      const unsubPre = subscribeCustomerPreOrders(user.id, setMyPreOrders);
      return () => {
        cancelled = true;
        unsubOrders();
        unsubPre();
      };
    } else {
      setMyOrders([]);
      setMyPreOrders([]);
      setCart([]);
      setPersistedCartRaw(null);
      setCartHydratedUid(null);
      clientOrderIdRef.current = '';
    }
    return () => {
      cancelled = true;
    };
  }, [user?.id, user?.role]);

  // Reconcile hydrated persisted cart once live catalog products load / update (without silently deleting items)
  useEffect(() => {
    if (!user || user.role !== 'customer' || cartHydratedUid !== user.id) return;
    if (loading) return;
    if (persistedCartRaw === null) return;
    setCart(reconcilePersistedCart(persistedCartRaw, products));
  }, [user, cartHydratedUid, persistedCartRaw, products, loading, reconcilePersistedCart]);

  const serializeToPersisted = useCallback((items: CartItem[]): PersistedCartItem[] => {
    return items.map((c) => ({
      product_id: c.product.id,
      product_code: c.product.product_code || '',
      product_name: c.product.product_name,
      variant_id: c.variant.id,
      variant_code: c.variant.variant_code,
      pack_size: c.variant.pack_size,
      unit: c.variant.unit,
      selling_unit_qty: c.product.selling_unit_qty,
      selling_unit_measurement: c.product.selling_unit_measurement,
      price: c.variant.price,
      image_url: c.variant.image_url || c.product.image_url || '',
      quantity: c.quantity,
    }));
  }, []);

  const persistCartItems = useCallback(
    (next: CartItem[]) => {
      clientOrderIdRef.current = '';
      setCart(next);
      setPersistedCartRaw(serializeToPersisted(next));
      if (user?.role === 'customer') {
        saveUserCart(user.id, next).catch(() => {
          showToast('err', 'Could not sync your cart to the cloud right now.');
        });
      }
    },
    [user, serializeToPersisted, showToast]
  );

  const anyModalOpen = Boolean(
    cartOpen ||
      checkoutOpen ||
      bookingProduct ||
      detailProduct ||
      paymentSession ||
      confirmedOrder ||
      confirmedPreOrder
  );

  useEffect(() => {
    if (!anyModalOpen) return;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    const prevBodyOverscroll = document.body.style.overscrollBehavior;
    const prevBodyPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'none';
    document.body.style.overscrollBehavior = 'none';
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }

    const blockOutsideScroll = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (!target || !target.closest('.modal-scroll-area, .overflow-y-auto')) {
        if (e.cancelable) e.preventDefault();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !actionBusy) {
        if (checkoutOpen) closeCheckoutAndRelease();
        else if (bookingProduct) setBookingProduct(null);
      }
    };

    document.addEventListener('touchmove', blockOutsideScroll, { passive: false });
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('touchmove', blockOutsideScroll);
      window.removeEventListener('keydown', handleKeyDown);
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overscrollBehavior = prevHtmlOverscroll;
      document.body.style.overscrollBehavior = prevBodyOverscroll;
      document.body.style.paddingRight = prevBodyPaddingRight;
    };
  }, [anyModalOpen, actionBusy, checkoutOpen, bookingProduct]);

  const catNameMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c.category_name])),
    [categories]
  );

  // Keep both in-stock AND out-of-stock products visible to customers (exclude disabled only)
  const visibleProducts = useMemo(
    () => products.filter((p) => p.availability !== 'disabled'),
    [products]
  );
  const availableProducts = visibleProducts;

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = availableProducts.filter((p) => {
      if (selectedCat !== 'all' && p.category_id !== selectedCat) return false;
      if (
        q &&
        !p.product_name.toLowerCase().includes(q) &&
        !p.description.toLowerCase().includes(q) &&
        !(p.product_code || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
    if (sortBy === 'price_asc') return [...list].sort((a, b) => a.price - b.price);
    if (sortBy === 'price_desc') return [...list].sort((a, b) => b.price - a.price);
    return [...list].sort((a, b) => Number(b.featured) - Number(a.featured));
  }, [availableProducts, search, selectedCat, sortBy]);

  const getActiveVariants = (product: Product): ProductVariant[] =>
    (product.variants || []).filter((v) => v.availability !== 'disabled');

  const getSelectedVariant = (product: Product): ProductVariant | undefined => {
    const active = getActiveVariants(product);
    if (active.length === 0) return undefined;
    const chosenId = selectedVariantId[product.id];
    return (
      active.find((v) => v.id === chosenId) ||
      active.find((v) => v.availability === 'available' && v.stock_quantity > 0) ||
      active[0]
    );
  };

  const cartCount = cart.reduce((acc, item) => acc + item.quantity, 0);
  const cartTotal = cart.reduce((acc, item) => acc + item.variant.price * item.quantity, 0);
  const hasCartIssues = cart.some((item) => Boolean(item.unavailableReason));
  const checkoutPayableTotal = cartTotal;

  const isSameProduct = (a: Product, b: Product): boolean =>
    a.id === b.id ||
    (Boolean(a.product_code) &&
      Boolean(b.product_code) &&
      a.product_code.trim().toLowerCase() === b.product_code.trim().toLowerCase());

  const addToCart = (product: Product, variant: ProductVariant | undefined, qty = 1) => {
    if (!variant) {
      showToast('err', `No purchasable pack size available for ${product.product_name}.`);
      return;
    }
    const maxStock = Math.min(product.stock_quantity, variant.stock_quantity);
    if (maxStock <= 0 || variant.availability !== 'available' || product.availability === 'out_of_stock') {
      showToast('err', `${product.product_name} (${product.product_code || variant.pack_size}) is currently out of stock.`);
      return;
    }
    const existing = cart.find((i) => isSameProduct(i.product, product));
    let next: CartItem[];
    if (existing) {
      const nextQty = Math.min(maxStock, existing.quantity + qty);
      next = cart.map((i) =>
        isSameProduct(i.product, product)
          ? { product, variant, quantity: nextQty, unavailableReason: undefined }
          : i
      );
      if (existing.quantity + qty > maxStock) {
        showToast('ok', `Updated ${product.product_name} (${product.product_code}) to maximum available stock (${maxStock} packets).`);
      } else {
        showToast('ok', `Updated ${product.product_name} (${product.product_code}) to ${nextQty} pack${nextQty === 1 ? '' : 's'}.`);
      }
    } else {
      const initialQty = Math.min(maxStock, qty);
      next = [...cart, { product, variant, quantity: initialQty }];
      showToast('ok', `Added ${initialQty} pack${initialQty === 1 ? '' : 's'} of ${product.product_name} (${product.product_code || `#${variant.variant_code}`}).`);
    }
    persistCartItems(next);
  };

  const updateCartQty = (productId: string, nextQty: number) => {
    if (nextQty <= 0) {
      const next = cart.filter((i) => i.product.id !== productId);
      persistCartItems(next);
      return;
    }
    const next = cart.map((i) => {
      if (i.product.id !== productId) return i;
      const maxStock = Math.min(i.product.stock_quantity, i.variant.stock_quantity);
      const clampedQty = maxStock > 0 ? Math.min(maxStock, nextQty) : nextQty;
      const updatedReason =
        i.product.availability === 'disabled' || i.variant.availability !== 'available' || maxStock <= 0
          ? i.unavailableReason
          : clampedQty > maxStock
          ? `Only ${maxStock} packet${maxStock === 1 ? '' : 's'} left in stock.`
          : undefined;
      return { ...i, quantity: clampedQty, unavailableReason: updatedReason };
    });
    persistCartItems(next);
  };

  const closeCheckoutAndRelease = useCallback(() => {
    const resId = activeReservationRef.current?.reservationId;
    setCheckoutOpen(false);
    setActiveReservation(null);
    if (resId) {
      void releaseStockReservation(resId);
    }
  }, []);

  const openCheckoutModal = async () => {
    if (reservationBusy || actionBusy) return;
    if (!user || user.role !== 'customer') {
      setCartOpen(false);
      onRequireAuth('customer', 'login');
      return;
    }
    if (cart.length === 0) {
      showToast('err', 'Your cart is empty.');
      return;
    }
    const hasOutOfStock = cart.some(
      (i) =>
        i.product.availability === 'out_of_stock' ||
        i.product.availability === 'disabled' ||
        i.variant.availability !== 'available' ||
        Math.min(i.product.stock_quantity, i.variant.stock_quantity) <= 0
    );
    if (hasCartIssues || hasOutOfStock) {
      showToast('err', 'Please remove or adjust out-of-stock items in your cart before checkout.');
      return;
    }

    setReservationError(null);
    setReservationBusy(true);
    try {
      const reservation = await reserveCartStockForCheckout({
        cart,
        sessionId: checkoutSessionIdRef.current,
        previousReservationId: activeReservationRef.current?.reservationId,
      });
      if (!clientOrderIdRef.current) {
        const rand = Math.random().toString(36).slice(2, 10);
        clientOrderIdRef.current = `ord_${Date.now()}_${rand}`;
      }
      setActiveReservation(reservation);
      setCheckoutUtrError(null);
      setCheckoutOpen(true);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Sorry, this product is now out of stock. Another customer has purchased or reserved the remaining stock.';
      const items = err instanceof StockReservationError ? err.unavailableProducts : [];
      setReservationError({ message: msg, items });
      showToast('err', msg);
    } finally {
      setReservationBusy(false);
    }
  };

  const startNormalCheckout = async () => {
    if (submitLockRef.current || actionBusy) return;
    if (!user || user.role !== 'customer') {
      setCartOpen(false);
      onRequireAuth('customer', 'login');
      return;
    }
    if (cart.length === 0) {
      showToast('err', 'Your cart is empty.');
      return;
    }
    if (hasCartIssues) {
      showToast('err', 'Please fix unavailable or out-of-stock items in your cart before placing the order.');
      return;
    }

    setCheckoutUtrError(null);
    const check = normalizeAndValidateUtr(checkoutUtr);
    if (!check.valid) {
      setCheckoutUtrError(check.error || 'Please enter a valid UTR number.');
      return;
    }
    const cleanedUtr = check.value;

    if (!clientOrderIdRef.current) {
      const rand = Math.random().toString(36).slice(2, 10);
      clientOrderIdRef.current = `ord_${Date.now()}_${rand}`;
    }

    submitLockRef.current = true;
    setActionBusy(true);
    try {
      const { order } = await placeOrderWithReservation({
        cart,
        utrNumber: cleanedUtr,
        reservationId: activeReservationRef.current?.reservationId,
        clientOrderId: clientOrderIdRef.current,
      });

      setActiveReservation(null);
      setCheckoutOpen(false);
      setCartOpen(false);
      setCheckoutUtr('');
      setCheckoutUtrError(null);
      setReservationError(null);
      clientOrderIdRef.current = '';
      setCart([]);
      setPersistedCartRaw([]);
      await clearUserCart(user.id).catch(() => {});
      setConfirmedOrder(order);
      setTab('orders');

      showToast('ok', `Order ${order.order_id} confirmed! UTR recorded (Unverified until checked by store).`);
    } catch (err) {
      const msg = extractFriendlyError(err, 'Unable to place order.');
      if (/utr/i.test(msg)) {
        setCheckoutUtrError(msg);
      }
      if (/expired|released|out of stock/i.test(msg)) {
        setActiveReservation(null);
        setCheckoutOpen(false);
        setReservationError({ message: msg, items: [] });
      }
      showToast('err', msg);
    } finally {
      submitLockRef.current = false;
      setActionBusy(false);
    }
  };

  const handleCopyUpiId = async () => {
    if (!upiSettings?.upi_id) return;
    try {
      await navigator.clipboard.writeText(upiSettings.upi_id);
      setUpiCopied(true);
      window.setTimeout(() => setUpiCopied(false), 2000);
    } catch {
      showToast('err', 'Could not copy UPI ID. Please copy it manually.');
    }
  };

  const openPreOrderBooking = (product: Product, retry?: PreOrder) => {
    if (!user || user.role !== 'customer') {
      onRequireAuth('customer', 'login');
      return;
    }
    const active = getActiveVariants(product);
    const defaultVariant =
      (retry?.variant_id && active.find((v) => v.id === retry.variant_id)) ||
      active.find((v) => v.availability === 'available') ||
      active[0];
    setBookingProduct(product);
    setBookingVariantId(defaultVariant?.id || '');
    setBookingQty(retry ? retry.quantity : product.pre_order_min_qty);
    setCollectionDate(retry ? retry.expected_collection_date : product.pre_order_expected_date);
    setBookingNotes(retry ? retry.notes : '');
    setRetryPreOrderId(retry ? retry.id : null);
  };

  const startPreOrderPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bookingProduct || !user) return;
    const chosenVariant = getActiveVariants(bookingProduct).find((v) => v.id === bookingVariantId);
    if (!chosenVariant) {
      showToast('err', 'Please select a valid pack size.');
      return;
    }
    setActionBusy(true);
    try {
      const pre = await createCustomerPreOrder({
        user,
        product: bookingProduct,
        variant: chosenVariant,
        quantity: bookingQty,
        expectedCollectionDate: collectionDate,
        notes: bookingNotes,
      });
      setBookingProduct(null);
      setRetryPreOrderId(null);
      setTab('preorders');
      showToast('ok', `Pre-order request ${pre.request_ref || pre.id} created.`);
    } catch (err) {
      showToast('err', extractFriendlyError(err, 'Unable to submit pre-order request.'));
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setActionBusy(true);
    try {
      await updateMyProfile(user.id, {
        full_name: profName,
        mobile_number: profMobile,
        address: profAddress,
      });
      onUserUpdated({
        ...user,
        full_name: profName.trim(),
        mobile_number: profMobile.trim(),
        address: profAddress.trim(),
      });
      showToast('ok', 'Profile & delivery address updated.');
    } catch (err) {
      showToast('err', extractFriendlyError(err, 'Could not update profile.'));
    } finally {
      setActionBusy(false);
    }
  };

  const navItems: { id: CustomerTab; label: string }[] = [
    { id: 'home', label: 'Home' },
    { id: 'vegetables', label: 'Vegetables' },
    { id: 'preorder', label: 'Pre-Order' },
    { id: 'orders', label: 'My Orders' },
    { id: 'preorders', label: 'My Pre-Orders' },
  ];

  const handleNav = (next: CustomerTab) => {
    if ((next === 'orders' || next === 'preorders' || next === 'profile') && (!user || user.role !== 'customer')) {
      onRequireAuth('customer', 'login');
      return;
    }
    setTab(next);
    setMobileMenu(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const featuredProducts = availableProducts.filter((p) => p.featured).slice(0, 4);
  const displayFeatured = featuredProducts.length > 0 ? featuredProducts : availableProducts.slice(0, 4);

  return (
    <div className="min-h-screen bg-white text-slate-900">
      {/* 3-Zone Top Bar Contract with Top-Left Auth Action */}
      <header className="no-print sticky top-0 z-30 border-b border-slate-200/80 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:gap-8 lg:px-8">
          {/* Zone 1: Top-left Sign Out / Login + Brand wordmark */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => handleNav('vegetables')}
              className="flex items-center gap-1.5 font-display text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
            >
              <Leaf className="h-5 w-5 text-emerald-700 shrink-0" />
              <span className="hidden sm:inline">Sree Fresh Cuts</span>
            </button>
          </div>

          {/* Zone 2: Concise single-line nav links */}
          <nav className="hidden items-center gap-7 text-sm font-medium text-slate-600 md:flex">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                className={`relative py-1 whitespace-nowrap shrink-0 transition-colors hover:text-emerald-800 ${
                  tab === item.id ? 'text-emerald-800 after:absolute after:inset-x-0 after:-bottom-[19px] after:h-0.5 after:bg-emerald-700' : ''
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: Cart, Account & Top-Right Sign Out / Login */}
          <div className="flex items-center gap-2 shrink-0">
            <NotificationCenter enabled={Boolean(user && user.role === 'customer')} user={user} />
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="relative inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
              aria-label="Open shopping cart"
            >
              <ShoppingBag className="h-4 w-4 text-emerald-700" />
              <span className="hidden sm:inline">Cart</span>
              <span className="font-mono text-xs text-emerald-800 tabular-nums">{cartCount}</span>
            </button>
            {user && user.role === 'customer' && (
              <button
                type="button"
                onClick={() => handleNav('profile')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                aria-label="Open customer profile"
              >
                <User className="h-3.5 w-3.5 text-emerald-700" />
                <span className="hidden max-w-[96px] truncate sm:inline">{user.full_name.split(' ')[0]}</span>
              </button>
            )}
            {user ? (
              <button
                type="button"
                onClick={() => {
                  if (activeReservationRef.current?.reservationId) {
                    void releaseStockReservation(activeReservationRef.current.reservationId);
                  }
                  onLogout();
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-100 whitespace-nowrap shrink-0"
                aria-label="Sign out"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onRequireAuth('customer', 'login')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 whitespace-nowrap shrink-0"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>Login</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileMenu((v) => !v)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 md:hidden"
              aria-label="Toggle menu"
            >
              {mobileMenu ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {mobileMenu && (
          <div className="border-t border-slate-100 bg-white px-4 py-3 md:hidden">
            <div className="flex flex-col gap-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNav(item.id)}
                  className={`rounded-lg px-3 py-2 text-left text-sm font-medium ${
                    tab === item.id ? 'bg-emerald-50 text-emerald-800' : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </header>

      {/* Toast Feedback */}
      {toast && (
        <div className="no-print fixed bottom-5 right-5 z-50 max-w-sm rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-lg">
          <div className="flex items-start gap-2.5 text-sm">
            {toast.kind === 'ok' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 text-emerald-700 shrink-0" />
            ) : (
              <X className="mt-0.5 h-4 w-4 text-rose-600 shrink-0" />
            )}
            <span className="text-slate-800">{toast.text}</span>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="no-print">
        {tab === 'home' && (
          <>
            {/* Editorial Split Hero */}
            <section className="mx-auto max-w-7xl px-4 pb-12 pt-8 sm:px-6 lg:px-8 lg:pt-12">
              <div className="grid items-stretch gap-8 lg:grid-cols-12">
                <div className="flex flex-col justify-center lg:col-span-5">
                  {user && user.role === 'customer' ? (
                    <p className="text-sm font-medium text-emerald-800">
                      Welcome back, {user.full_name} · <span className="font-mono text-xs">{user.customer_id}</span>
                    </p>
                  ) : (
                    <p className="text-sm font-medium text-emerald-800">
                      Daily farm harvest · Ready for pickup
                    </p>
                  )}
                  <h1 className="mt-3 font-display text-[clamp(2.25rem,4vw,3.5rem)] font-bold leading-[1.08] tracking-tight text-slate-900 text-balance">
                    Fresh vegetables, picked daily for your kitchen.
                  </h1>
                  <p className="mt-4 max-w-lg text-base leading-relaxed text-slate-600">
                    Shop ready-to-collect staples or reserve upcoming seasonal harvests in advance through our dedicated full-payment pre-order system.
                  </p>
                  <div className="mt-7 flex flex-wrap items-center gap-4">
                    <button
                      type="button"
                      onClick={() => handleNav('vegetables')}
                      className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-emerald-800 whitespace-nowrap"
                    >
                      <span>Shop Vegetables</span>
                      <ArrowRight className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNav('preorder')}
                      className="text-sm font-semibold text-emerald-800 underline underline-offset-4 transition-colors hover:text-emerald-950 whitespace-nowrap"
                    >
                      Explore Pre-Orders
                    </button>
                  </div>
                </div>
                <div className="lg:col-span-7">
                  <div className="aspect-[16/10] overflow-hidden rounded-2xl bg-slate-100 lg:h-full lg:aspect-auto lg:min-h-[380px]">
                    <img
                      src="/src/assets/images/hero_fresh_harvest_1797689245519.jpg"
                      alt="Farm-fresh organic tomatoes, spinach, carrots, onions, and broccoli on a limestone counter"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  </div>
                </div>
              </div>

              {/* 4-Column Highlights Strip below the split */}
              <div className="mt-10 grid grid-cols-2 gap-6 border-y border-slate-200 py-6 lg:grid-cols-4">
                {categories.slice(0, 4).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setSelectedCat(cat.id);
                      handleNav('vegetables');
                    }}
                    className="group text-left transition-colors"
                  >
                    <p className="font-display text-base font-semibold text-slate-900 group-hover:text-emerald-700">
                      {cat.category_name}
                    </p>
                    <p className="mt-1 line-clamp-1 text-xs text-slate-500">{cat.description}</p>
                  </button>
                ))}
              </div>
            </section>

            {/* Featured Harvest Grid */}
            <section className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
                    Featured Harvest
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Popular daily picks weighed and packed directly from our morning counter.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCat('all');
                    handleNav('vegetables');
                  }}
                  className="text-sm font-medium text-emerald-800 hover:underline whitespace-nowrap shrink-0"
                >
                  View all ({availableProducts.length})
                </button>
              </div>

              {loading ? (
                <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
                  {[1, 2, 3, 4].map((i) => (
                    <div key={i} className="h-80 animate-pulse rounded-xl bg-slate-100" />
                  ))}
                </div>
              ) : displayFeatured.length === 0 ? (
                <div className="mt-8 rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-6 py-14 text-center">
                  <Leaf className="mx-auto mb-3 h-8 w-8 text-emerald-700/70" />
                  <h3 className="font-display text-lg font-semibold text-slate-900">
                    No products available yet.
                  </h3>
                  <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
                    Our store administrator has not published any vegetables yet. Once added in the Admin Console, they will appear live here.
                  </p>
                </div>
              ) : (
                <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
                  {displayFeatured.map((p) => {
                    const activeVariants = getActiveVariants(p);
                    const variant = getSelectedVariant(p);
                    const maxStock = variant ? variant.stock_quantity : p.stock_quantity;
                    const qtyKey = variant ? variant.id : p.id;
                    const qty = Math.min(Math.max(1, cardQty[qtyKey] || 1), Math.max(1, maxStock));
                    const isOut =
                      !variant ||
                      variant.availability !== 'available' ||
                      p.availability === 'out_of_stock' ||
                      maxStock <= 0;
                    return (
                      <article key={p.id} className="group flex flex-col">
                        <button
                          type="button"
                          onClick={() => setDetailProduct(p)}
                          className="relative aspect-[4/3] w-full overflow-hidden rounded-xl border border-slate-200/70 text-left"
                        >
                          <VegetableVisual
                            src={variant?.image_url || p.image_url}
                            name={p.product_name}
                            className={`h-full w-full ${isOut ? 'opacity-60 grayscale-[35%]' : ''}`}
                          />
                          {isOut && (
                            <span className="absolute left-2.5 top-2.5 rounded bg-rose-600 px-2.5 py-1 text-[11px] font-bold tracking-wide text-white shadow-sm">
                              OUT OF STOCK
                            </span>
                          )}
                        </button>
                        <div className="mt-3 flex flex-1 flex-col">
                          <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                            <span className="truncate">
                              {catNameMap.get(p.category_id) || 'Vegetables'}
                              {p.offer_label ? ` · ${p.offer_label}` : ''}
                            </span>
                            {(p.product_code || variant) && (
                              <span className="font-mono text-[11px] font-semibold text-emerald-800 shrink-0">
                                {p.product_code ? `ID: ${p.product_code}` : `ID #${variant?.variant_code}`}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex items-baseline justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => setDetailProduct(p)}
                              className="text-left text-base font-semibold text-slate-900 hover:text-emerald-700"
                            >
                              {p.product_name}
                            </button>
                            <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums shrink-0">
                              {formatINR(variant ? variant.price : p.price)}
                              <span className="font-sans text-xs font-normal text-slate-500">
                                {' '}/ {variant ? variant.pack_size : formatSellingUnit(p)}
                              </span>
                            </span>
                          </div>
                          {activeVariants.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {activeVariants.map((v) => {
                                const selected = variant?.id === v.id;
                                return (
                                  <button
                                    key={v.id}
                                    type="button"
                                    onClick={() => setSelectedVariantId((prev) => ({ ...prev, [p.id]: v.id }))}
                                    className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                                      selected
                                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                                    } ${v.stock_quantity <= 0 ? 'opacity-50' : ''}`}
                                  >
                                    {v.pack_size}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                          <p className={`mt-1.5 text-xs font-medium tabular-nums ${isOut ? 'text-rose-600' : 'text-slate-500'}`}>
                            {isOut ? 'Currently Out of Stock' : `${maxStock} pack${maxStock === 1 ? '' : 's'} available`}
                          </p>
                          <div className="mt-auto flex items-center gap-2 pt-3">
                            <div className={`flex items-center rounded-lg border border-slate-200 ${isOut ? 'opacity-45' : ''}`}>
                              <button
                                type="button"
                                disabled={isOut}
                                onClick={() =>
                                  setCardQty((prev) => ({ ...prev, [qtyKey]: Math.max(1, qty - 1) }))
                                }
                                className="px-2 py-1.5 text-slate-600 hover:text-slate-900 disabled:cursor-not-allowed"
                                aria-label="Decrease quantity"
                              >
                                <Minus className="h-3.5 w-3.5" />
                              </button>
                              <span className="w-7 text-center font-mono text-xs tabular-nums">{isOut ? 0 : qty}</span>
                              <button
                                type="button"
                                disabled={isOut}
                                onClick={() =>
                                  setCardQty((prev) => ({
                                    ...prev,
                                    [qtyKey]: Math.min(maxStock, qty + 1),
                                  }))
                                }
                                className="px-2 py-1.5 text-slate-600 hover:text-slate-900 disabled:cursor-not-allowed"
                                aria-label="Increase quantity"
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </button>
                            </div>
                            <button
                              type="button"
                              disabled={isOut}
                              onClick={() => addToCart(p, variant, qty)}
                              className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                                isOut
                                  ? 'cursor-not-allowed bg-rose-50 text-rose-700 border border-rose-200'
                                  : 'bg-emerald-700 text-white hover:bg-emerald-800'
                              }`}
                            >
                              {isOut ? 'OUT OF STOCK' : 'Add to Cart'}
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Separate Pre-Order Spotlight */}
            <section className="bg-emerald-50/60 py-14">
              <div className="mx-auto grid max-w-7xl items-stretch gap-8 px-4 sm:px-6 lg:grid-cols-12 lg:px-8">
                <div className="lg:col-span-6">
                  <div className="aspect-[16/10] overflow-hidden rounded-2xl bg-slate-100 lg:h-full lg:aspect-auto">
                    <img
                      src="/src/assets/images/veg_preorder_basket_1797689247697.jpg"
                      alt="Curated seasonal harvest basket with purple cauliflower, sweet corn, and peas"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  </div>
                </div>
                <div className="flex flex-col justify-center lg:col-span-6">
                  <p className="text-xs font-semibold text-emerald-800">
                    Separate Advance Booking · 100% Full Payment
                  </p>
                  <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-slate-900 text-balance">
                    Reserve seasonal harvests before they hit the counter.
                  </h2>
                  <p className="mt-3 text-sm leading-relaxed text-slate-600">
                    Pre-orders run independently from your normal shopping cart so our farm team allocates the exact quantity for your pickup date. Every booking is confirmed instantly only after backend-verified full payment.
                  </p>
                  <div className="mt-6 flex flex-wrap items-center gap-4">
                    <button
                      type="button"
                      onClick={() => handleNav('preorder')}
                      className="inline-flex items-center gap-2 rounded-lg bg-emerald-800 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-900 whitespace-nowrap"
                    >
                      <CalendarDays className="h-4 w-4" />
                      <span>Browse Pre-Order Harvests ({preOrderProducts.length})</span>
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </>
        )}

        {tab === 'vegetables' && (
          <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
            <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-6 md:flex-row md:items-end">
              <div>
                <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900">
                  Fresh Vegetables
                </h1>
                <p className="mt-1 text-sm text-slate-600">
                  Showing available produce ready for same-day packing and pickup.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search vegetables…"
                    className="h-10 rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm outline-none focus:border-emerald-700"
                  />
                </div>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as 'featured' | 'price_asc' | 'price_desc')}
                  className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-700 outline-none focus:border-emerald-700"
                >
                  <option value="featured">Sort: Featured</option>
                  <option value="price_asc">Price: Low to High</option>
                  <option value="price_desc">Price: High to Low</option>
                </select>
              </div>
            </div>

            {/* Interactive Category Filter Buttons */}
            {categories.length > 0 && (
              <div className="mt-5 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedCat('all')}
                  className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                    selectedCat === 'all'
                      ? 'bg-emerald-700 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  All Categories
                </button>
                {categories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCat(cat.id)}
                    className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                      selectedCat === cat.id
                        ? 'bg-emerald-700 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {cat.category_name}
                  </button>
                ))}
              </div>
            )}

            {loading ? (
              <div className="mt-8 grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-80 animate-pulse rounded-xl bg-slate-100" />
                ))}
              </div>
            ) : availableProducts.length === 0 ? (
              <div className="mt-10 rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-6 py-20 text-center">
                <Leaf className="mx-auto mb-3 h-8 w-8 text-emerald-700/70" />
                <h3 className="font-display text-lg font-semibold text-slate-900">
                  No products available yet.
                </h3>
                <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
                  New vegetables added by the store administrator will appear here automatically.
                </p>
              </div>
            ) : filteredProducts.length === 0 ? (
              <div className="py-20 text-center">
                <p className="text-sm text-slate-500">No vegetables match your current search or filter.</p>
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setSelectedCat('all');
                  }}
                  className="mt-3 text-sm font-medium text-emerald-700 hover:underline"
                >
                  Reset filters
                </button>
              </div>
            ) : (
              <div className="mt-8 grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {filteredProducts.map((p) => {
                  const activeVariants = getActiveVariants(p);
                  const variant = getSelectedVariant(p);
                  const maxStock = variant ? variant.stock_quantity : p.stock_quantity;
                  const qtyKey = variant ? variant.id : p.id;
                  const qty = Math.min(Math.max(1, cardQty[qtyKey] || 1), Math.max(1, maxStock));
                  const isOut =
                    !variant ||
                    variant.availability !== 'available' ||
                    p.availability === 'out_of_stock' ||
                    maxStock <= 0;
                  return (
                    <article key={p.id} className="group flex flex-col">
                      <button
                        type="button"
                        onClick={() => setDetailProduct(p)}
                        className="relative aspect-[4/3] w-full overflow-hidden rounded-xl border border-slate-200/70"
                      >
                        <VegetableVisual
                          src={variant?.image_url || p.image_url}
                          name={p.product_name}
                          className={`h-full w-full ${isOut ? 'opacity-60 grayscale-[35%]' : ''}`}
                        />
                        {isOut && (
                          <span className="absolute left-2.5 top-2.5 rounded bg-rose-600 px-2.5 py-1 text-[11px] font-bold tracking-wide text-white shadow-sm">
                            OUT OF STOCK
                          </span>
                        )}
                      </button>
                      <div className="mt-3 flex flex-1 flex-col">
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                          <span className="truncate">
                            {catNameMap.get(p.category_id) || 'Vegetables'}
                            {p.offer_label ? ` · ${p.offer_label}` : ''}
                          </span>
                          {(p.product_code || variant) && (
                            <span className="font-mono text-[11px] font-semibold text-emerald-800 shrink-0">
                              {p.product_code ? `ID: ${p.product_code}` : `ID #${variant?.variant_code}`}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex items-baseline justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setDetailProduct(p)}
                            className="text-left text-base font-semibold text-slate-900 hover:text-emerald-700"
                          >
                            {p.product_name}
                          </button>
                          <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums shrink-0">
                            {formatINR(variant ? variant.price : p.price)}
                            <span className="font-sans text-xs font-normal text-slate-500">
                              {' '}/ {variant ? variant.pack_size : formatSellingUnit(p)}
                            </span>
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-slate-500">{p.description}</p>
                        {activeVariants.length > 0 && (
                          <div className="mt-2.5 flex flex-wrap gap-1.5">
                            {activeVariants.map((v) => {
                              const selected = variant?.id === v.id;
                              return (
                                <button
                                  key={v.id}
                                  type="button"
                                  onClick={() => setSelectedVariantId((prev) => ({ ...prev, [p.id]: v.id }))}
                                  className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                                    selected
                                      ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                                  } ${v.stock_quantity <= 0 ? 'opacity-50' : ''}`}
                                >
                                  {v.pack_size} · {formatINR(v.price)}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        <p className={`mt-2 text-xs font-medium tabular-nums ${isOut ? 'text-rose-600' : 'text-emerald-700'}`}>
                          {isOut ? 'Currently Out of Stock' : `Available stock: ${maxStock} pack${maxStock === 1 ? '' : 's'}`}
                        </p>
                        <div className="mt-auto flex items-center gap-2 pt-3">
                          <div className={`flex items-center rounded-lg border border-slate-200 ${isOut ? 'opacity-45' : ''}`}>
                            <button
                              type="button"
                              disabled={isOut}
                              onClick={() =>
                                setCardQty((prev) => ({ ...prev, [qtyKey]: Math.max(1, qty - 1) }))
                              }
                              className="px-2 py-1.5 text-slate-600 disabled:cursor-not-allowed"
                              aria-label="Decrease quantity"
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="w-7 text-center font-mono text-xs tabular-nums">{isOut ? 0 : qty}</span>
                            <button
                              type="button"
                              disabled={isOut}
                              onClick={() =>
                                setCardQty((prev) => ({
                                  ...prev,
                                  [qtyKey]: Math.min(maxStock, qty + 1),
                                }))
                              }
                              className="px-2 py-1.5 text-slate-600 disabled:cursor-not-allowed"
                              aria-label="Increase quantity"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <button
                            type="button"
                            disabled={isOut}
                            onClick={() => addToCart(p, variant, qty)}
                            className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                              isOut
                                ? 'cursor-not-allowed border border-rose-200 bg-rose-50 text-rose-700'
                                : 'bg-emerald-700 text-white hover:bg-emerald-800'
                            }`}
                          >
                            {isOut ? 'OUT OF STOCK' : 'Add to Cart'}
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {tab === 'preorder' && (
          <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-6 sm:p-8">
              <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
                <div>
                  <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                    <ShieldCheck className="h-4 w-4" />
                    Full Payment Only · Separate from Normal Cart
                  </p>
                  <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-slate-900">
                    Advance Harvest Pre-Order
                  </h1>
                  <p className="mt-1.5 max-w-2xl text-sm text-slate-700">
                    Book upcoming farm vegetables directly. Every pre-order requires 100% full online payment at booking. Partial advance payment, pay-at-pickup, and COD are not available.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleNav('preorders')}
                  className="inline-flex items-center justify-center rounded-lg border border-emerald-700 bg-white px-4 py-2.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 whitespace-nowrap shrink-0"
                >
                  View My Pre-Orders
                </button>
              </div>
            </div>

            {preOrderProducts.length === 0 ? (
              <div className="py-20 text-center text-sm text-slate-500">
                No vegetables are currently enabled for pre-order by the administrator.
              </div>
            ) : (
              <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                {preOrderProducts.map((p) => (
                  <article
                    key={p.id}
                    className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white"
                  >
                    <div className="aspect-[4/3] w-full overflow-hidden border-b border-slate-100">
                      <VegetableVisual src={p.image_url} name={p.product_name} className="h-full w-full" />
                    </div>
                    <div className="flex flex-1 flex-col p-5">
                      <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                        <span>{catNameMap.get(p.category_id) || 'Seasonal'}</span>
                        <span className="text-emerald-700 font-medium">Open for booking</span>
                      </div>
                      <div className="mt-1.5 flex items-baseline justify-between gap-2">
                        <h3 className="font-display text-lg font-semibold text-slate-900">{p.product_name}</h3>
                        <span className="font-mono text-base font-bold text-slate-900 tabular-nums shrink-0">
                          {formatINR(p.pre_order_price || p.price)}
                          <span className="font-sans text-xs font-normal text-slate-500">/{p.unit}</span>
                        </span>
                      </div>
                      <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-600">{p.description}</p>
                      <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 text-xs">
                        <div>
                          <dt className="text-slate-500">Expected harvest</dt>
                          <dd className="mt-0.5 font-medium text-slate-900 tabular-nums">
                            {formatDate(p.pre_order_expected_date)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-500">Booking limit</dt>
                          <dd className="mt-0.5 font-medium text-slate-900 tabular-nums">
                            {p.pre_order_min_qty} – {p.pre_order_max_qty} {p.unit}
                          </dd>
                        </div>
                      </dl>
                      <button
                        type="button"
                        onClick={() => openPreOrderBooking(p)}
                        className="mt-5 w-full rounded-lg bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-900"
                      >
                        Pre-Order Now
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}

        {tab === 'orders' && (
          <section className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8">
            <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900">My Normal Orders</h1>
            <p className="mt-1 text-sm text-slate-600">
              Track your regular vegetable purchases and print order receipts.
            </p>
            {myOrders.length === 0 ? (
              <div className="mt-10 rounded-xl border border-slate-200 bg-slate-50/50 py-14 text-center">
                <p className="text-sm text-slate-600">You have not placed any normal orders yet.</p>
                <button
                  type="button"
                  onClick={() => handleNav('vegetables')}
                  className="mt-4 rounded-lg bg-emerald-700 px-5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  Browse Vegetables
                </button>
              </div>
            ) : (
              <div className="mt-8 space-y-5">
                {myOrders.map((ord) => {
                  const stageIdx = getOrderStepIndex(ord.order_status);
                  const isPaid =
                    ord.payment_verified &&
                    (ord.payment_status === 'Paid' ||
                      ord.payment_status === 'Approved' ||
                      ord.payment_status === 'Collected' ||
                      ord.payment_status === 'Successful');
                  return (
                    <article key={ord.id} className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
                      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                        <div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                              {ord.order_id || 'Order'}
                            </span>
                            <span className="text-xs text-slate-400">·</span>
                            <span className="text-xs text-slate-500">{formatDate(ord.created_at)}</span>
                            <span className="text-xs text-slate-400">·</span>
                            <span className="text-xs font-medium text-emerald-800">
                              {isManualUpiMethod(ord.payment_method) ? 'UPI QR' : 'COD (Legacy)'}
                            </span>
                            <span className="text-xs text-slate-400">·</span>
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700">
                              {ord.fulfillment_type === 'delivery' ? (
                                <>
                                  <MapPin className="h-3.5 w-3.5 text-slate-500" />
                                  Delivery (Legacy)
                                </>
                              ) : (
                                <>
                                  <Store className="h-3.5 w-3.5 text-amber-700" />
                                  Pickup
                                </>
                              )}
                            </span>
                          </div>
                          {ord.fulfillment_type === 'delivery' && ord.delivery_address ? (
                            <p className="mt-1 text-[11px] text-slate-500">
                              Deliver to: <span className="font-medium text-slate-700">{ord.delivery_address}</span>
                            </p>
                          ) : (
                            <p className="mt-1 text-[11px] text-slate-500">
                              Collect your order at Sree Fresh Cuts.
                            </p>
                          )}
                          <div className="mt-1.5 flex flex-wrap items-center gap-4">
                            <StatusText status={ord.payment_status} />
                            <StatusText status={displayCustomerOrderStatus(ord.order_status)} />
                          </div>
                          {(ord.status_updated_at || ord.updated_at) && (
                            <p className="mt-1 text-[11px] text-slate-500">
                              Last updated {formatDateTime(ord.status_updated_at || ord.updated_at)}
                              {ord.status_updated_by_role === 'shopkeeper'
                                ? ' · by Shopkeeper'
                                : ord.status_updated_by_role === 'admin'
                                ? ' · by Admin'
                                : ''}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="font-display text-xl font-bold text-slate-900 tabular-nums">
                            {formatINR(ord.total_amount)}
                          </span>
                          <button
                            type="button"
                            onClick={() => setConfirmedOrder(ord)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Printer className="h-3.5 w-3.5" />
                            Receipt
                          </button>
                        </div>
                      </div>

                      {isPaid && (
                        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/80 p-4">
                          <div className="flex flex-wrap items-start gap-3">
                            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
                            <div className="min-w-0 flex-1">
                              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                                PAYMENT RECORDED
                              </p>
                              <p className="mt-0.5 font-display text-base font-bold text-emerald-950">
                                {formatINR(ord.total_amount)} ({ord.payment_status.toUpperCase()})
                              </p>
                            </div>
                          </div>
                        </div>
                      )}

                      {ord.utr_number && (
                        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 border-b border-slate-100 pb-3 text-xs text-slate-600">
                          <span>
                            UTR: <strong className="font-mono text-slate-900">{ord.utr_number}</strong>
                          </span>
                          <span>
                            Payment Status: <strong className="text-slate-900">{ord.payment_status}</strong>
                          </span>
                          <span>
                            Amount: <strong className="font-mono text-slate-900 tabular-nums">{formatINR(ord.total_amount)}</strong>
                          </span>
                        </div>
                      )}

                      <div className="mt-4 overflow-x-auto rounded-lg border border-slate-100">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-slate-100 bg-slate-50 text-[11px] font-semibold text-slate-500">
                            <tr>
                              <th className="px-3 py-2">Product ID</th>
                              <th className="px-3 py-2">Product</th>
                              <th className="px-3 py-2">Pack Size</th>
                              <th className="px-3 py-2 text-right">Qty</th>
                              <th className="px-3 py-2 text-right">Subtotal</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {ord.items.map((item) => (
                              <tr key={item.id}>
                                <td className="px-3 py-2 font-mono font-semibold text-emerald-800 tabular-nums whitespace-nowrap">
                                  {item.product_code || (item.variant_code ? `#${item.variant_code}` : '—')}
                                </td>
                                <td className="px-3 py-2 font-medium text-slate-800">{item.product_name}</td>
                                <td className="px-3 py-2 text-slate-600">{item.pack_size || item.unit}</td>
                                <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                                  {item.quantity} {item.pack_size ? (item.quantity === 1 ? 'pack' : 'packs') : item.unit}
                                </td>
                                <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900 tabular-nums">
                                  {formatINR(item.subtotal)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {stageIdx >= 0 && (
                        <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4">
                          {ORDER_STEPS.map((step, i) => (
                            <div key={step} className="text-center">
                              <div
                                className={`mx-auto mb-1.5 h-1.5 w-full rounded-full ${
                                  i <= stageIdx ? 'bg-emerald-700' : 'bg-slate-200'
                                }`}
                              />
                              <span
                                className={`text-[11px] leading-tight ${
                                  i <= stageIdx ? 'font-semibold text-emerald-800' : 'text-slate-400'
                                }`}
                              >
                                {step}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {tab === 'preorders' && (
          <section className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8">
            <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900">My Pre-Orders</h1>
            <p className="mt-1 text-sm text-slate-600">
              All confirmed pre-orders are 100% paid in full during booking. Unpaid attempts are never sent for preparation.
            </p>
            {myPreOrders.length === 0 ? (
              <div className="mt-10 rounded-xl border border-slate-200 bg-slate-50/50 py-14 text-center">
                <p className="text-sm text-slate-600">You have not placed any advance pre-orders yet.</p>
                <button
                  type="button"
                  onClick={() => handleNav('preorder')}
                  className="mt-4 rounded-lg bg-emerald-800 px-5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-900"
                >
                  Explore Pre-Order Harvests
                </button>
              </div>
            ) : (
              <div className="mt-8 space-y-5">
                {myPreOrders.map((pre) => {
                  const stageIdx = getOrderStepIndex(pre.pre_order_status);
                  const isRejected =
                    pre.payment_status === 'Rejected' || pre.pre_order_status === 'Payment Rejected';
                  const needsManualProof =
                    !pre.payment_verified &&
                    isManualUpiMethod(pre.payment_method) &&
                    pre.pre_order_status === 'Awaiting Payment';
                  const canRetry =
                    !pre.payment_verified &&
                    !isManualUpiMethod(pre.payment_method) &&
                    (pre.pre_order_status === 'Payment Failed' ||
                      pre.pre_order_status === 'Payment Cancelled' ||
                      pre.pre_order_status === 'Awaiting Payment');
                  const sourceProd = preOrderProducts.find((p) => p.id === pre.product_id);
                  const displayRef = pre.pre_order_id || pre.request_ref || 'Pending Admin Verification';
                  return (
                    <article key={pre.id} className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
                      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                        <div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                              {displayRef}
                            </span>
                            <span className="text-xs text-slate-400">·</span>
                            <span className="text-xs text-slate-500">
                              Booked {formatDate(pre.created_at)}
                            </span>
                            {isManualUpiMethod(pre.payment_method) && (
                              <>
                                <span className="text-xs text-slate-400">·</span>
                                <span className="text-xs font-medium text-emerald-800">Manual UPI QR</span>
                              </>
                            )}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-4">
                            <StatusText
                              status={
                                pre.payment_status === 'Approved' || pre.payment_status === 'Paid'
                                  ? 'Payment Approved'
                                  : pre.payment_status === 'Rejected'
                                  ? 'Payment Rejected'
                                  : pre.payment_status
                              }
                            />
                            <StatusText status={pre.pre_order_status} />
                          </div>
                          {(pre.status_updated_at || pre.updated_at) && (
                            <p className="mt-1 text-[11px] text-slate-500">
                              Last updated {formatDateTime(pre.status_updated_at || pre.updated_at)}
                              {pre.status_updated_by_role === 'shopkeeper'
                                ? ' · by Shopkeeper'
                                : pre.status_updated_by_role === 'admin'
                                ? ' · by Admin'
                                : ''}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <div className="text-right">
                            <p className="text-[11px] text-slate-500">
                              {pre.payment_verified ? 'Total Paid (100%)' : 'Full Amount Due (100%)'}
                            </p>
                            <p className="font-display text-xl font-bold text-slate-900 tabular-nums">
                              {formatINR(pre.total_amount)}
                            </p>
                          </div>
                          {pre.payment_verified && pre.pre_order_id && (
                            <button
                              type="button"
                              onClick={() => setConfirmedPreOrder(pre)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              <Printer className="h-3.5 w-3.5" />
                              Receipt
                            </button>
                          )}
                          {canRetry && sourceProd && (
                            <button
                              type="button"
                              onClick={() => openPreOrderBooking(sourceProd, pre)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-900"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              Retry Full Payment
                            </button>
                          )}
                        </div>
                      </div>

                      {pre.payment_verified &&
                        (pre.payment_status === 'Paid' ||
                          pre.payment_status === 'Approved' ||
                          pre.payment_status === 'Successful') && (
                          <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/80 p-4">
                            <div className="flex flex-wrap items-start gap-3">
                              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
                              <div className="min-w-0 flex-1">
                                <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                                  PAYMENT APPROVED
                                </p>
                                <p className="mt-0.5 font-display text-base font-bold text-emerald-950">
                                  YOUR ORDER IS CONFIRMED!
                                </p>
                                <p className="mt-1 text-xs leading-relaxed text-emerald-900">
                                  Your payment has been successfully verified by our admin. Your order is now confirmed and will be prepared shortly.
                                </p>
                                <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-emerald-900">
                                  <span>
                                    Pre-Order ID: <strong className="font-mono">{displayRef}</strong>
                                  </span>
                                  <span>
                                    Payment: <strong className="font-mono">{formatINR(pre.total_amount)} (PAID / APPROVED)</strong>
                                  </span>
                                  <span>
                                    Status: <strong>{pre.pre_order_status.toUpperCase()}</strong>
                                  </span>
                                  {pre.approved_at && (
                                    <span>
                                      Verified: <strong>{formatDateTime(pre.approved_at)}</strong>
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        )}

                      {(pre.utr_number || pre.payment_submitted_at || isRejected) && (
                        <div className="mt-3 space-y-2 border-b border-slate-100 pb-3 text-xs">
                          <div className="flex flex-wrap gap-x-6 gap-y-1 text-slate-600">
                            {pre.utr_number && (
                              <span>
                                UTR: <strong className="font-mono text-slate-900">{pre.utr_number}</strong>
                              </span>
                            )}
                            {pre.payment_submitted_at && (
                              <span>
                                Proof Submitted: <strong className="text-slate-900">{formatDateTime(pre.payment_submitted_at)}</strong>
                              </span>
                            )}
                            <span>
                              Full Amount: <strong className="font-mono text-slate-900 tabular-nums">{formatINR(pre.total_amount)}</strong>
                            </span>
                          </div>
                          {isRejected && pre.payment_rejection_reason && (
                            <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">
                              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              <span>
                                <strong>Rejection reason:</strong> {pre.payment_rejection_reason}
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      <div className="mt-4 grid gap-3 text-sm sm:grid-cols-4">
                        <div>
                          <p className="text-xs text-slate-500">Variant ID</p>
                          <p className="mt-0.5 font-mono font-bold text-emerald-800 tabular-nums">
                            {pre.variant_code ? `#${pre.variant_code}` : '—'}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-slate-500">Vegetable &amp; Pack</p>
                          <p className="mt-0.5 font-medium text-slate-900">
                            {pre.product_name} · {pre.pack_size || pre.unit} × {pre.quantity}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-slate-500">Expected Collection Date</p>
                          <p className="mt-0.5 font-medium text-slate-900 tabular-nums">
                            {formatDate(pre.expected_collection_date)}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-slate-500">Payment Rule</p>
                          <p className="mt-0.5 font-medium text-emerald-800">100% Full Payment Only</p>
                        </div>
                      </div>

                      {stageIdx >= 0 && pre.payment_verified && (
                        <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4">
                          {ORDER_STEPS.map((step, i) => (
                            <div key={step} className="text-center">
                              <div
                                className={`mx-auto mb-1.5 h-1.5 w-full rounded-full ${
                                  i <= stageIdx ? 'bg-emerald-800' : 'bg-slate-200'
                                }`}
                              />
                              <span
                                className={`text-[11px] leading-tight ${
                                  i <= stageIdx ? 'font-semibold text-emerald-900' : 'text-slate-400'
                                }`}
                              >
                                {step}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {tab === 'profile' && user && (
          <section className="mx-auto max-w-2xl px-4 py-10 sm:px-6 lg:px-8">
            <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900">My Profile</h1>
            <p className="mt-1 text-sm text-slate-600">
              Customer ID: <span className="font-mono font-semibold text-slate-900">{user.customer_id}</span>
            </p>
            <form onSubmit={handleSaveProfile} className="mt-8 space-y-5 rounded-xl border border-slate-200 p-6">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Full Name</label>
                <input
                  type="text"
                  required
                  value={profName}
                  onChange={(e) => setProfName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-emerald-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Mobile Number</label>
                <input
                  type="tel"
                  required
                  value={profMobile}
                  onChange={(e) => setProfMobile(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-emerald-700"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Email Address</label>
                <input
                  type="email"
                  disabled
                  value={user.email}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Delivery Address</label>
                <textarea
                  rows={2}
                  value={profAddress}
                  onChange={(e) => setProfAddress(e.target.value)}
                  placeholder="House/Flat no., Street, Area, PIN code"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-emerald-700"
                />
              </div>
              <div className="flex items-center justify-between pt-2">
                <button
                  type="submit"
                  disabled={actionBusy}
                  className="rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  Save Changes
                </button>
                <button
                  type="button"
                  onClick={onLogout}
                  className="text-sm font-medium text-rose-700 hover:underline"
                >
                  Sign Out
                </button>
              </div>
            </form>
          </section>
        )}
      </main>

      {/* Footer */}
      <footer className="no-print mt-16 border-t border-slate-200 bg-slate-50/70">
        <div className="mx-auto grid max-w-7xl gap-8 px-4 py-12 text-sm text-slate-600 sm:grid-cols-2 sm:px-6 lg:px-8">
          <div>
            <div className="flex items-center gap-2 font-display text-lg font-bold text-slate-900">
              <Leaf className="h-5 w-5 text-emerald-700" />
              <span>Sree Fresh Cuts</span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              {settings?.store_address || 'Puloor, Kariapatti'}
            </p>
          </div>
          <div className="sm:text-right">
            <p className="text-xs font-semibold text-slate-900">Contact &amp; Pickup</p>
            <p className="mt-2 text-xs">
              <a
                href={`tel:${(settings?.contact_phone || '9843954267').replace(/\s+/g, '')}`}
                className="font-medium text-emerald-800 hover:underline"
              >
                {settings?.contact_phone || '9843954267'}
              </a>
            </p>
            <p className="mt-1 text-xs">{settings?.contact_email || 'support @sethuinstituteoftechnology'}</p>
            <p className="mt-1 text-xs text-slate-500">{settings?.pickup_hours || 'Mon – Sun, 6:30 AM – 8:30 PM'}</p>
          </div>
        </div>
        <div className="border-t border-slate-200/80 py-4 text-center text-xs text-slate-500">
          © {new Date().getFullYear()} {settings?.store_name || 'Sree Fresh Cuts'}. All rights reserved.
        </div>
      </footer>

      {/* Shopping Cart Drawer */}
      {cartOpen && (
        <div className="no-print fixed inset-0 z-40 flex justify-end">
          <div className="fixed inset-0 bg-slate-950/35" onClick={() => setCartOpen(false)} />
          <div className="relative z-10 flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-900">Shopping Cart</h2>
                <p className="text-xs text-slate-500">Normal orders · Separate from pre-orders</p>
              </div>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
                aria-label="Close cart"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="modal-scroll-area flex-1 px-6 py-4">
              {cart.length === 0 ? (
                <div className="py-16 text-center text-sm text-slate-500">
                  Your shopping cart is empty.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {hasCartIssues && (
                    <div className="mb-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                      <span>
                        Some saved items in your cart have changed stock or availability. Please remove or adjust them before checkout.
                      </span>
                    </div>
                  )}
                  {cart.map((item) => (
                    <div key={item.product.id} className="flex items-start gap-4 py-4">
                      <VegetableVisual
                        src={item.variant.image_url || item.product.image_url}
                        name={item.product.product_name}
                        className="h-16 w-20 shrink-0 rounded-lg border border-slate-200/70"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-slate-900">{item.product.product_name}</p>
                        <p className="font-mono text-[11px] font-semibold text-emerald-800">
                          {item.product.product_code ? `Product ID: ${item.product.product_code}` : `ID #${item.variant.variant_code}`} · {item.variant.pack_size}
                        </p>
                        <p className="font-mono text-xs text-slate-500 tabular-nums">
                          {formatINR(item.variant.price)} / pack
                        </p>
                        {(() => {
                          const liveStock = Math.min(item.product.stock_quantity, item.variant.stock_quantity);
                          const isItemOut =
                            item.product.availability === 'out_of_stock' ||
                            item.product.availability === 'disabled' ||
                            item.variant.availability !== 'available' ||
                            liveStock <= 0;
                          return (
                            <p className={`mt-0.5 text-[11px] font-medium ${isItemOut ? 'text-rose-600' : 'text-emerald-700'}`}>
                              {isItemOut ? 'Currently Out of Stock' : `${liveStock} available in stock`}
                            </p>
                          );
                        })()}
                        {item.unavailableReason && (
                          <p className="mt-1 rounded bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-700">
                            {item.unavailableReason}
                          </p>
                        )}
                        <div className="mt-2 flex items-center gap-2">
                          <div className="flex items-center rounded border border-slate-200">
                            <button
                              type="button"
                              onClick={() => updateCartQty(item.product.id, item.quantity - 1)}
                              className="px-2 py-1 text-slate-600"
                            >
                              <Minus className="h-3 w-3" />
                            </button>
                            <span className="w-6 text-center font-mono text-xs tabular-nums">{item.quantity}</span>
                            <button
                              type="button"
                              disabled={
                                item.quantity >= Math.min(item.product.stock_quantity, item.variant.stock_quantity)
                              }
                              onClick={() => updateCartQty(item.product.id, item.quantity + 1)}
                              className="px-2 py-1 text-slate-600 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => updateCartQty(item.product.id, 0)}
                            className="text-slate-400 hover:text-rose-600"
                            aria-label="Remove item"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                      <p className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {formatINR(item.variant.price * item.quantity)}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
            {cart.length > 0 && (
              <div className="border-t border-slate-200 bg-slate-50 px-6 py-5">
                {reservationError && (
                  <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-800">
                    <p className="font-semibold">{reservationError.message}</p>
                    {reservationError.items.length > 0 && (
                      <p className="mt-1 text-[11px]">
                        Unavailable: {reservationError.items.join(', ')}
                      </p>
                    )}
                  </div>
                )}
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-600">Total Amount</span>
                  <span className="font-display text-xl font-bold text-slate-900 tabular-nums">
                    {formatINR(cartTotal)}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={hasCartIssues || reservationBusy}
                  onClick={openCheckoutModal}
                  className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {reservationBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>
                    {reservationBusy
                      ? 'Reserving Stock…'
                      : hasCartIssues
                      ? 'Resolve Cart Items to Continue'
                      : 'Proceed to Checkout'}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Normal Checkout Review Modal */}
      {checkoutOpen && user && (
        <div
          className="no-print fixed inset-0 z-50 flex items-center justify-center overflow-hidden overscroll-contain bg-slate-950/45 p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="checkout-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !actionBusy) closeCheckoutAndRelease();
          }}
        >
          <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4 sm:px-6">
              <div>
                <h2 id="checkout-modal-title" className="font-display text-lg font-bold text-slate-900 sm:text-xl">
                  Confirm Order Details
                </h2>
                {activeReservation && reservationSecondsLeft > 0 && (
                  <p className="mt-0.5 inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 tabular-nums">
                    <Clock className="h-3.5 w-3.5" />
                    <span>
                      Stock reserved for {Math.floor(reservationSecondsLeft / 60)}:
                      {String(reservationSecondsLeft % 60).padStart(2, '0')}
                    </span>
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={actionBusy}
                onClick={closeCheckoutAndRelease}
                aria-label="Close checkout"
                className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="modal-scroll-area flex-1 space-y-5 px-5 py-4 sm:px-6 sm:py-5">
              <dl className="grid grid-cols-1 gap-3 rounded-xl bg-slate-50 p-4 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-slate-500">Customer Name</dt>
                  <dd className="mt-0.5 font-semibold text-slate-900">{user.full_name}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Customer ID</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-slate-900">{user.customer_id}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Mobile</dt>
                  <dd className="mt-0.5 font-medium text-slate-800">{user.mobile_number}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Email</dt>
                  <dd className="mt-0.5 truncate font-medium text-slate-800">{user.email}</dd>
                </div>
              </dl>
              <div className="divide-y divide-slate-100 text-sm">
                {cart.map((c) => (
                  <div key={c.product.id} className="flex items-start justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <span className="mr-1.5 font-mono text-[11px] font-bold text-emerald-800">
                        {c.product.product_code ? `[${c.product.product_code}]` : `#${c.variant.variant_code}`}
                      </span>
                      {c.product.product_name} ({c.variant.pack_size}) × {c.quantity} pack{c.quantity === 1 ? '' : 's'}
                    </span>
                    <span className="shrink-0 font-mono tabular-nums">{formatINR(c.variant.price * c.quantity)}</span>
                  </div>
                ))}
              </div>
              <div className="space-y-4 border-t border-slate-100 pt-3">
                {/* Store Pickup Only */}
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950">
                  <div className="flex items-start gap-2.5">
                    <Store className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                    <div>
                      <p className="font-semibold">Pickup Only</p>
                      <p className="mt-0.5 text-amber-900">
                        Collect your order at Sree Fresh Cuts.
                      </p>
                      <p className="mt-1 text-[11px] text-amber-900/90">
                        {settings?.store_address || 'Puloor, Kariapatti'}
                        {settings?.pickup_hours ? ` · ${settings.pickup_hours}` : ''}
                      </p>
                    </div>
                  </div>
                </div>

                {/* UPI QR Payment (Only active payment method) */}
                <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-emerald-950">Payment Method: UPI QR</p>
                    <span className="font-mono text-xs font-bold text-emerald-900 tabular-nums">
                      Pay {formatINR(checkoutPayableTotal)}
                    </span>
                  </div>
                  <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
                    <div className="flex h-36 w-36 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-white p-2">
                      {upiSettings?.qr_image_url ? (
                        <img
                          src={upiSettings.qr_image_url}
                          alt="Shop UPI QR Code"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <div className="text-center text-[11px] text-slate-400">
                          <QrCode className="mx-auto mb-1 h-8 w-8" />
                          QR not uploaded yet
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-2 text-xs">
                      <p className="font-semibold text-emerald-950">
                        {upiSettings?.display_name || settings?.store_name || 'Sree Fresh Cuts'}
                      </p>
                      {upiSettings?.upi_id && (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5">
                          <span className="truncate font-mono text-[11px] font-semibold text-slate-800">
                            {upiSettings.upi_id}
                          </span>
                          <button
                            type="button"
                            onClick={handleCopyUpiId}
                            className="ml-auto inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
                          >
                            {upiCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                            {upiCopied ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      )}
                      <p className="text-[11px] leading-relaxed text-emerald-900">
                        {upiSettings?.instructions ||
                          `Scan the QR code and pay ${formatINR(checkoutPayableTotal)} using GPay, PhonePe, or Paytm, then enter your UTR number below. No screenshot upload needed.`}
                      </p>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="checkout-utr-input" className="mb-1 block text-xs font-semibold text-slate-800">
                      UTR / Transaction Reference Number <span className="text-rose-600">*</span>
                    </label>
                    <input
                      id="checkout-utr-input"
                      type="text"
                      required
                      value={checkoutUtr}
                      onChange={(e) => {
                        setCheckoutUtr(e.target.value);
                        if (checkoutUtrError) setCheckoutUtrError(null);
                      }}
                      placeholder="e.g. 423198765432"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm uppercase tracking-wide outline-none focus:border-emerald-700"
                    />
                    {checkoutUtrError && (
                      <p className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{checkoutUtrError}</span>
                      </p>
                    )}
                    <p className="mt-1 text-[11px] text-slate-500">
                      Your order will be confirmed immediately with payment marked <strong>UTR Submitted / Unverified</strong>.
                    </p>
                  </div>
                </div>
              </div>
            </div>
            <div className="shrink-0 space-y-2.5 border-t border-slate-200 bg-white px-5 py-4 sm:px-6">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-slate-700">
                  Payable Total (Pickup)
                </span>
                <span className="font-display text-2xl font-bold text-slate-900 tabular-nums">
                  {formatINR(checkoutPayableTotal)}
                </span>
              </div>
              <button
                type="button"
                disabled={actionBusy || hasCartIssues}
                onClick={startNormalCheckout}
                className="w-full rounded-lg bg-emerald-700 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                {actionBusy
                  ? 'Placing order…'
                  : `Confirm Order with UTR (${formatINR(checkoutPayableTotal)})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pre-Order Booking Modal (100% Full Payment Only) */}
      {bookingProduct && user && (() => {
        const bpVariants = getActiveVariants(bookingProduct);
        const bpVariant = bpVariants.find((v) => v.id === bookingVariantId) || bpVariants[0];
        const bpUnitPrice = bpVariant ? (bpVariant.pre_order_price ?? bpVariant.price) : (bookingProduct.pre_order_price || bookingProduct.price);
        const bpTotal = bookingQty * bpUnitPrice;
        return (
          <div
            className="no-print fixed inset-0 z-50 flex items-center justify-center overflow-hidden overscroll-contain bg-slate-950/45 p-3 sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="preorder-modal-title"
            onClick={(e) => {
              if (e.target === e.currentTarget && !actionBusy) setBookingProduct(null);
            }}
          >
            <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
              <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4 sm:px-6">
                <div className="min-w-0 pr-3">
                  <h2 id="preorder-modal-title" className="font-display text-lg font-bold text-slate-900 sm:text-xl">
                    Pre-Order: {bookingProduct.product_name}
                  </h2>
                  <p className="text-xs text-slate-500">
                    100% full online payment required to confirm booking
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setBookingProduct(null)}
                  aria-label="Close pre-order booking"
                  className="shrink-0 rounded-lg p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <form onSubmit={startPreOrderPayment} className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <div className="modal-scroll-area flex-1 space-y-4 px-5 py-4 sm:px-6 sm:py-5">
                  <dl className="grid grid-cols-1 gap-3 rounded-xl bg-slate-50 p-3.5 text-xs sm:grid-cols-2">
                    <div>
                      <dt className="text-slate-500">Customer</dt>
                      <dd className="font-semibold text-slate-900">{user.full_name} ({user.customer_id})</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Mobile</dt>
                      <dd className="font-medium text-slate-800">{user.mobile_number}</dd>
                    </div>
                  </dl>
                  {bpVariants.length > 0 && (
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700">
                        Select Pack Size &amp; Variant ID
                      </label>
                      <div className="flex flex-wrap gap-2">
                        {bpVariants.map((v) => {
                          const sel = bpVariant?.id === v.id;
                          const vp = v.pre_order_price ?? v.price;
                          return (
                            <button
                              key={v.id}
                              type="button"
                              onClick={() => setBookingVariantId(v.id)}
                              className={`rounded-lg border px-3 py-1.5 text-left text-xs transition-colors ${
                                sel
                                  ? 'border-emerald-700 bg-emerald-50 font-semibold text-emerald-950'
                                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                              }`}
                            >
                              <span className="font-mono text-[11px] font-bold text-emerald-800">#{v.variant_code}</span>{' '}
                              {v.pack_size} · <span className="font-mono">{formatINR(vp)}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">
                        Quantity ({bpVariant ? 'packs' : bookingProduct.unit})
                      </label>
                      <input
                        type="number"
                        required
                        min={bookingProduct.pre_order_min_qty}
                        max={bookingProduct.pre_order_max_qty}
                        value={bookingQty}
                        onChange={(e) => setBookingQty(Number(e.target.value))}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums outline-none focus:border-emerald-700"
                      />
                      <p className="mt-1 text-[11px] text-slate-500">
                        Limit: {bookingProduct.pre_order_min_qty}–{bookingProduct.pre_order_max_qty} {bpVariant ? 'packs' : bookingProduct.unit}
                      </p>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">
                        Expected Collection Date
                      </label>
                      <input
                        type="date"
                        required
                        min={new Date().toISOString().slice(0, 10)}
                        value={collectionDate}
                        onChange={(e) => setCollectionDate(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-700"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">Additional Notes (Optional)</label>
                    <textarea
                      rows={2}
                      value={bookingNotes}
                      onChange={(e) => setBookingNotes(e.target.value)}
                      placeholder="Preferred ripeness, packing preference, or pickup time…"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-emerald-700"
                    />
                  </div>
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-xs font-medium text-emerald-900">
                        Complete Booking Total ({bookingQty} × {formatINR(bpUnitPrice)}{bpVariant ? ` · #${bpVariant.variant_code}` : ''})
                      </span>
                      <span className="shrink-0 font-display text-2xl font-bold text-emerald-950 tabular-nums">
                        {formatINR(bpTotal)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11px] text-emerald-800">
                      Only 100% full payment is accepted. No partial advance, no balance at pickup, and no COD.
                    </p>
                  </div>
                </div>
                <div className="shrink-0 border-t border-slate-200 bg-white px-5 py-4 sm:px-6">
                  <button
                    type="submit"
                    disabled={actionBusy}
                    className="w-full rounded-lg bg-emerald-800 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-900 disabled:opacity-50"
                  >
                    {actionBusy
                      ? 'Preparing payment…'
                      : settings?.razorpay_configured
                      ? `Proceed to Full Payment (${formatINR(bpTotal)})`
                      : `Pay Full ${formatINR(bpTotal)} via UPI QR`}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* Product Detail Modal */}
      {detailProduct && (() => {
        const dpVariants = getActiveVariants(detailProduct);
        const dpVariant = getSelectedVariant(detailProduct);
        const dpStock = dpVariant ? dpVariant.stock_quantity : detailProduct.stock_quantity;
        const dpOut = !dpVariant || dpVariant.availability !== 'available' || dpStock <= 0;
        const dpQtyKey = dpVariant ? dpVariant.id : detailProduct.id;
        return (
          <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4">
            <div className="grid w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl sm:grid-cols-2">
              <VegetableVisual
                src={dpVariant?.image_url || detailProduct.image_url}
                name={detailProduct.product_name}
                className="aspect-[4/3] w-full sm:h-full sm:aspect-auto"
              />
              <div className="flex flex-col p-6">
                <div className="flex items-start justify-between">
                  <p className="text-xs text-slate-500">
                    {catNameMap.get(detailProduct.category_id)}
                  </p>
                  <button type="button" onClick={() => setDetailProduct(null)} className="text-slate-400 hover:text-slate-700">
                    <X className="h-5 w-5" />
                  </button>
                </div>
                <h2 className="mt-2 font-display text-2xl font-bold text-slate-900">{detailProduct.product_name}</h2>
                {detailProduct.product_code && (
                  <p className="mt-1 font-mono text-xs font-semibold text-emerald-800">
                    Product ID: {detailProduct.product_code}
                  </p>
                )}
                <p className="mt-1 font-mono text-lg font-bold text-emerald-800 tabular-nums">
                  {formatINR(dpVariant ? dpVariant.price : detailProduct.price)}{' '}
                  <span className="font-sans text-xs font-normal text-slate-500">
                    per {dpVariant ? dpVariant.pack_size : formatSellingUnit(detailProduct)}
                  </span>
                </p>
                <p className="mt-3 text-sm leading-relaxed text-slate-600">{detailProduct.description}</p>
                {dpVariants.length > 0 && (
                  <div className="mt-4">
                    <p className="mb-1.5 text-xs font-semibold text-slate-700">Choose Pack Size</p>
                    <div className="flex flex-wrap gap-1.5">
                      {dpVariants.map((v) => {
                        const sel = dpVariant?.id === v.id;
                        return (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() => setSelectedVariantId((prev) => ({ ...prev, [detailProduct.id]: v.id }))}
                            className={`rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                              sel
                                ? 'border-emerald-700 bg-emerald-50 font-semibold text-emerald-950'
                                : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                            }`}
                          >
                            <span className="font-mono text-[11px] text-emerald-800">#{v.variant_code}</span>{' '}
                            {v.pack_size} · {formatINR(v.price)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <p className={`mt-4 text-xs font-medium tabular-nums ${dpOut ? 'text-rose-600' : 'text-emerald-700'}`}>
                  {dpOut ? 'Currently Out of Stock' : `Available stock: ${dpStock} pack${dpStock === 1 ? '' : 's'}`}
                </p>
                <button
                  type="button"
                  disabled={dpOut}
                  onClick={() => {
                    addToCart(detailProduct, dpVariant, cardQty[dpQtyKey] || 1);
                    setDetailProduct(null);
                  }}
                  className={`mt-4 w-full rounded-lg px-4 py-2.5 text-sm font-semibold ${
                    dpOut
                      ? 'cursor-not-allowed border border-rose-200 bg-rose-50 text-rose-700'
                      : 'bg-emerald-700 text-white hover:bg-emerald-800'
                  }`}
                >
                  {dpOut ? 'OUT OF STOCK' : 'Add to Cart'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}



      {/* Razorpay Payment Modal (ready for future live keys) */}
      {paymentSession && (
        <RazorpayCheckoutModal
          session={paymentSession}
          onVerified={(result) => {
            const kind = paymentSession.kind;
            setPaymentSession(null);
            if (kind === 'normal') {
              const ord = (result as { order: Order }).order;
              setCart([]);
              setConfirmedOrder(ord);
              showToast('ok', `Order ${ord.order_id} confirmed!`);
            } else {
              const pre = (result as { pre_order: PreOrder }).pre_order;
              setConfirmedPreOrder(pre);
              showToast('ok', `Pre-order ${pre.pre_order_id} confirmed after full payment verification.`);
            }
            loadCatalog();
            loadMyRecords();
          }}
          onFailedOrCancelled={(reason, message) => {
            setPaymentSession(null);
            showToast('err', message);
            loadMyRecords();
            if (reason === 'failed' || reason === 'cancelled') {
              setTab((prev) => (prev === 'preorder' ? 'preorders' : prev));
            }
          }}
          onClose={() => setPaymentSession(null)}
        />
      )}

      {/* Order Confirmation / Printable Receipt */}
      {confirmedOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl sm:p-8">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2 text-emerald-700">
                <Check className="h-6 w-6" />
                <span className="text-xs font-semibold uppercase tracking-wide">Order Receipt</span>
              </div>
              <button
                type="button"
                onClick={() => setConfirmedOrder(null)}
                className="no-print text-slate-400 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <h2 className="mt-2 font-display text-2xl font-bold text-slate-900">
              Order {confirmedOrder.order_id}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {confirmedOrder.customer_name} ({confirmedOrder.customer_id}) · {formatDate(confirmedOrder.created_at)}
            </p>
            <p className="mt-1.5 text-xs font-medium text-slate-700">
              Fulfillment:{' '}
              <strong>
                {confirmedOrder.fulfillment_type === 'delivery' ? 'Delivery (Legacy)' : 'Pickup'}
              </strong>
              {confirmedOrder.fulfillment_type === 'delivery' && confirmedOrder.delivery_address
                ? ` — ${confirmedOrder.delivery_address}`
                : ' — Collect your order at Sree Fresh Cuts.'}
            </p>
            <div className="mt-5 divide-y divide-slate-100 border-y border-slate-200 text-sm">
              {confirmedOrder.items.map((item) => (
                <div key={item.id} className="flex justify-between py-2.5">
                  <span>
                    {(item.product_code || item.variant_code) && (
                      <span className="mr-1.5 font-mono text-xs font-bold text-emerald-800">
                        {item.product_code ? `[${item.product_code}]` : `#${item.variant_code}`}
                      </span>
                    )}
                    {item.product_name} ({item.pack_size || item.unit}) × {item.quantity}
                  </span>
                  <span className="font-mono tabular-nums">{formatINR(item.subtotal)}</span>
                </div>
              ))}
            </div>
            <div className="mt-4 flex items-center justify-between">
              <span className="text-sm font-medium text-slate-700">Order Total</span>
              <span className="font-display text-xl font-bold text-slate-900 tabular-nums">
                {formatINR(confirmedOrder.total_amount)}
              </span>
            </div>
            {confirmedOrder.utr_number && (
              <p className="mt-2 text-xs text-slate-600">
                UTR: <strong className="font-mono text-slate-900">{confirmedOrder.utr_number}</strong>
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-4 text-xs">
              <StatusText status={confirmedOrder.payment_status} />
              <StatusText status={confirmedOrder.order_status} />
            </div>
            <div className="no-print mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50"
              >
                <Printer className="h-4 w-4" />
                Print Receipt
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmedOrder(null);
                  setTab('orders');
                }}
                className="flex-1 rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
              >
                Track Order
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pre-Order Confirmation / Printable Receipt */}
      {confirmedPreOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl sm:p-8">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2 text-emerald-800">
                <ShieldCheck className="h-6 w-6" />
                <span className="text-xs font-semibold uppercase tracking-wide">Pre-Order Booking Receipt</span>
              </div>
              <button
                type="button"
                onClick={() => setConfirmedPreOrder(null)}
                className="no-print text-slate-400 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <h2 className="mt-2 font-display text-2xl font-bold text-slate-900">
              Pre-Order {confirmedPreOrder.pre_order_id}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {confirmedPreOrder.customer_name} ({confirmedPreOrder.customer_id}) · 100% Full Payment Verified
            </p>
            <dl className="mt-5 space-y-2.5 border-y border-slate-200 py-4 text-sm">
              <div className="flex justify-between">
                <dt className="text-slate-500">Variant ID</dt>
                <dd className="font-mono font-bold text-emerald-800 tabular-nums">
                  {confirmedPreOrder.variant_code ? `#${confirmedPreOrder.variant_code}` : '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Vegetable &amp; Pack</dt>
                <dd className="font-medium text-slate-900">
                  {confirmedPreOrder.product_name} ({confirmedPreOrder.pack_size || confirmedPreOrder.unit})
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Booked Quantity</dt>
                <dd className="font-mono tabular-nums text-slate-900">
                  {confirmedPreOrder.quantity} {confirmedPreOrder.pack_size ? (confirmedPreOrder.quantity === 1 ? 'pack' : 'packs') : confirmedPreOrder.unit}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Expected Collection Date</dt>
                <dd className="font-medium text-slate-900 tabular-nums">
                  {formatDate(confirmedPreOrder.expected_collection_date)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Total Amount Paid (100%)</dt>
                <dd className="font-display text-lg font-bold text-emerald-800 tabular-nums">
                  {formatINR(confirmedPreOrder.total_amount)}
                </dd>
              </div>
            </dl>
            <div className="mt-3 flex flex-wrap gap-4 text-xs">
              <StatusText status={confirmedPreOrder.payment_status} />
              <StatusText status={confirmedPreOrder.pre_order_status} />
            </div>
            <div className="no-print mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50"
              >
                <Printer className="h-4 w-4" />
                Print Receipt
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmedPreOrder(null);
                  setTab('preorders');
                }}
                className="flex-1 rounded-lg bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900"
              >
                View My Pre-Orders
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

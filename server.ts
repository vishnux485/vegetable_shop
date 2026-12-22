import 'dotenv/config';
import crypto from 'crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  attachVariants,
  getRazorpayKeyId,
  getStore,
  hashPassword,
  isRazorpayLiveConfigured,
  isSafeImageUrl,
  publicProfile,
  pushNotification,
  resolvePaymentProofPath,
  savePaymentProofFile,
  saveStore,
  signGatewayPayment,
  signSessionToken,
  syncProductStockFromVariants,
  verifyGatewaySignature,
  verifyPassword,
  verifySessionToken,
  type StoredProfile,
} from './server/store.ts';
import {
  handleAdminRegistration,
  handleCheckAdminUsernameAvailability,
} from './server/adminRegistration.ts';
import {
  handleAdminCreateShopkeeper,
  handleForgotPasswordUsername,
  handleLoginWithUsername,
  handleRegisterCustomer,
  handleSetUsername,
} from './server/usernameAuth.ts';
import {
  handlePlaceOrder,
  handleReleaseStock,
  handleReserveStock,
} from './server/stockReservation.ts';
import {
  handleCloudinaryDelete,
  handleCloudinaryPaymentProofUrl,
  handleCloudinarySign,
  handleCloudinarySignPaymentProof,
} from './server/cloudinary.ts';
import type {
  NormalOrderStatus,
  OrderItem,
  PaymentStatus,
  PreOrderStatus,
  ProductVariant,
  SellingUnit,
  UserRole,
} from './src/types.ts';

const isPaidStatus = (status: PaymentStatus): boolean =>
  status === 'Successful' || status === 'Paid' || status === 'Approved';

interface AuthRequest extends Request {
  user?: StoredProfile;
}

const VALID_UNITS: SellingUnit[] = ['KG', 'Gram', 'Piece', 'Bunch', 'Packet'];

const isValidEmail = (email: unknown): email is string =>
  typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

const isNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

const parsePositiveNumber = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
};

const roundMoney = (n: number): number => Math.round(n * 100) / 100;

// In-memory store for Razorpay live order creation helper
async function createRazorpayOrderRecord(amountRupees: number, receipt: string): Promise<{
  razorpayOrderId: string;
  gatewayMode: 'live' | 'test_simulator';
  keyId: string | null;
  simulatorSignatureToken?: string;
}> {
  if (isRazorpayLiveConfigured()) {
    const keyId = process.env.RAZORPAY_KEY_ID!.trim();
    const keySecret = process.env.RAZORPAY_KEY_SECRET!.trim();
    const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const resp = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: Math.round(amountRupees * 100),
        currency: 'INR',
        receipt: receipt.slice(0, 40),
      }),
    });
    if (!resp.ok) {
      throw new Error('Payment gateway order creation failed. Please verify Razorpay credentials.');
    }
    const data = (await resp.json()) as { id: string };
    return {
      razorpayOrderId: data.id,
      gatewayMode: 'live',
      keyId,
    };
  }

  return {
    razorpayOrderId: `order_test_${crypto.randomBytes(8).toString('hex')}`,
    gatewayMode: 'test_simulator',
    keyId: null,
  };
}

// Auth middleware
const requireAuth = (req: AuthRequest, res: Response, next: NextFunction): void => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const token = header.slice(7).trim();
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }
  const store = getStore();
  const user = store.profiles.find((p) => p.id === payload.sub);
  if (!user || user.status !== 'active') {
    res.status(403).json({ error: 'Account is inactive or unavailable.' });
    return;
  }
  req.user = user;
  next();
};

const requireRole =
  (...roles: UserRole[]) =>
  (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(403).json({ error: 'You do not have permission to access this resource.' });
      return;
    }
    next();
  };

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // =========================================================================
  // AUTH & SETUP
  // =========================================================================
  app.get('/api/auth/status', (_req, res) => {
    const store = getStore();
    const hasAdmin = store.profiles.some((p) => p.role === 'admin');
    res.json({
      hasAdmin,
      adminSetupRequired: !hasAdmin && !process.env.ADMIN_INITIAL_PASSWORD?.trim(),
      razorpayConfigured: isRazorpayLiveConfigured(),
    });
  });

  // Trusted Firebase Admin SDK registration (same shared handler as Netlify Function)
  app.post('/api/admin/register', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const forwarded = req.headers['x-forwarded-for'];
    const clientIp =
      (typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '') ||
      req.socket?.remoteAddress ||
      'unknown';
    const result = await handleAdminRegistration(req.body, clientIp);
    res.status(result.status).json(result.body);
  });

  app.post('/api/admin/check-username', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const forwarded = req.headers['x-forwarded-for'];
    const clientIp =
      (typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '') ||
      req.socket?.remoteAddress ||
      'unknown';
    const result = await handleCheckAdminUsernameAvailability(req.body, clientIp);
    res.status(result.status).json(result.body);
  });

  // Trusted Username Auth & Atomic Account Management (shared with Netlify Functions)
  const extractClientIp = (req: Request): string => {
    const forwarded = req.headers['x-forwarded-for'];
    return (
      (typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '') ||
      req.socket?.remoteAddress ||
      'unknown'
    );
  };

  app.post('/api/auth/login-username', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handleLoginWithUsername(req.body, extractClientIp(req));
    res.status(result.status).json(result.body);
  });

  app.post('/api/auth/register-customer', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handleRegisterCustomer(req.body, extractClientIp(req));
    res.status(result.status).json(result.body);
  });

  app.post('/api/auth/set-username', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handleSetUsername(req.headers.authorization, req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/auth/forgot-password-username', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handleForgotPasswordUsername(req.body, extractClientIp(req));
    res.status(result.status).json(result.body);
  });

  app.post('/api/admin/create-shopkeeper', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handleAdminCreateShopkeeper(req.headers.authorization, req.body);
    res.status(result.status).json(result.body);
  });

  // Trusted Atomic Stock Reservation & Reservation-Consuming Order Placement
  app.post('/api/stock/reserve', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handleReserveStock(req.headers.authorization, req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/stock/release', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handleReleaseStock(req.headers.authorization, req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/orders/place', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handlePlaceOrder(req.headers.authorization, req.body);
    res.status(result.status).json(result.body);
  });

  // Trusted Cloudinary signed upload & safe delete routes (same shared handlers as Netlify Functions)
  app.post('/api/cloudinary/sign-product', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handleCloudinarySign('product', req.headers.authorization, req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/cloudinary/sign-payment-qr', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handleCloudinarySign('payment_qr', req.headers.authorization, req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/cloudinary/delete', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handleCloudinaryDelete(req.headers.authorization, req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/cloudinary/sign-payment-proof', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handleCloudinarySignPaymentProof(req.headers.authorization, req.body);
    res.status(result.status).json(result.body);
  });

  app.post('/api/cloudinary/payment-proof-url', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const result = await handleCloudinaryPaymentProofUrl(req.headers.authorization, req.body);
    res.status(result.status).json(result.body);
  });

  // One-time Admin bootstrap setup (locks itself permanently once an admin exists)
  app.post('/api/auth/admin-setup', (req, res) => {
    const store = getStore();
    if (store.profiles.some((p) => p.role === 'admin')) {
      res.status(409).json({ error: 'Admin account is already configured. Please use Admin Login.' });
      return;
    }
    const { full_name, email, mobile_number, password } = req.body ?? {};
    if (!isNonEmpty(full_name) || !isValidEmail(email) || typeof password !== 'string' || password.length < 8) {
      res.status(400).json({ error: 'Provide full name, valid email, and a password of at least 8 characters.' });
      return;
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (store.profiles.some((p) => p.email === normalizedEmail)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    const admin: StoredProfile = {
      id: `prof-admin-${crypto.randomUUID().slice(0, 8)}`,
      full_name: full_name.trim(),
      email: normalizedEmail,
      mobile_number: typeof mobile_number === 'string' && mobile_number.trim() ? mobile_number.trim() : '+91 90000 00000',
      role: 'admin',
      status: 'active',
      password_hash: hashPassword(password),
      created_at: new Date().toISOString(),
    };
    store.profiles.push(admin);
    saveStore(store);
    const token = signSessionToken(admin.id, admin.role);
    res.status(201).json({ token, user: publicProfile(admin, store) });
  });

  // Public registration: Customers ONLY (Admin & Shopkeeper cannot publicly register)
  app.post('/api/auth/register', (req, res) => {
    const { full_name, mobile_number, email, password } = req.body ?? {};
    if (!isNonEmpty(full_name)) {
      res.status(400).json({ error: 'Full name is required.' });
      return;
    }
    if (typeof mobile_number !== 'string' || !/^[0-9+\-\s]{10,15}$/.test(mobile_number.trim())) {
      res.status(400).json({ error: 'Enter a valid 10-digit mobile number.' });
      return;
    }
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    if (typeof password !== 'string' || password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters long.' });
      return;
    }

    const store = getStore();
    const normalizedEmail = email.trim().toLowerCase();
    if (store.profiles.some((p) => p.email === normalizedEmail)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const now = new Date().toISOString();
    const profileId = `prof-cust-${crypto.randomUUID().slice(0, 8)}`;
    const customerCode = `USR${store.sequences.customer++}`;

    const profile: StoredProfile = {
      id: profileId,
      full_name: full_name.trim(),
      email: normalizedEmail,
      mobile_number: mobile_number.trim(),
      role: 'customer',
      status: 'active',
      password_hash: hashPassword(password),
      created_at: now,
    };
    store.profiles.push(profile);
    store.customers.push({
      id: `cust-${crypto.randomUUID().slice(0, 8)}`,
      profile_id: profileId,
      customer_id: customerCode,
      full_name: profile.full_name,
      mobile_number: profile.mobile_number,
      email: profile.email,
      status: 'active',
      created_at: now,
    });
    pushNotification(store, {
      recipient_role: 'customer',
      recipient_profile_id: profileId,
      title: 'Welcome to Sree Fresh Cuts',
      message: `Your customer account ${customerCode} is ready. Explore fresh vegetables and advance pre-orders.`,
      type: 'system',
      reference_id: customerCode,
    });
    saveStore(store);

    const token = signSessionToken(profile.id, profile.role);
    res.status(201).json({ token, user: publicProfile(profile, store) });
  });

  app.post('/api/auth/login', (req, res) => {
    const { email, password, portal } = req.body ?? {};
    if (!isValidEmail(email) || typeof password !== 'string' || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }
    const store = getStore();
    const user = store.profiles.find((p) => p.email === email.trim().toLowerCase());
    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: 'Invalid email address or password.' });
      return;
    }
    if (user.status !== 'active') {
      res.status(403).json({ error: 'This account has been deactivated. Contact the administrator.' });
      return;
    }
    if (portal && ['admin', 'shopkeeper', 'customer'].includes(portal) && user.role !== portal) {
      res.status(403).json({
        error: `This account belongs to the ${user.role} portal. Please use the ${user.role} sign-in page.`,
      });
      return;
    }
    const token = signSessionToken(user.id, user.role);
    res.json({ token, user: publicProfile(user, store) });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthRequest, res) => {
    const store = getStore();
    res.json({ user: publicProfile(req.user!, store) });
  });

  app.patch('/api/auth/profile', requireAuth, (req: AuthRequest, res) => {
    const { full_name, mobile_number } = req.body ?? {};
    const store = getStore();
    const profile = store.profiles.find((p) => p.id === req.user!.id);
    if (!profile) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    if (isNonEmpty(full_name)) profile.full_name = full_name.trim();
    if (typeof mobile_number === 'string' && /^[0-9+\-\s]{10,15}$/.test(mobile_number.trim())) {
      profile.mobile_number = mobile_number.trim();
    }
    if (profile.role === 'customer') {
      const cust = store.customers.find((c) => c.profile_id === profile.id);
      if (cust) {
        cust.full_name = profile.full_name;
        cust.mobile_number = profile.mobile_number;
      }
    } else if (profile.role === 'shopkeeper') {
      const shop = store.shopkeepers.find((s) => s.profile_id === profile.id);
      if (shop) {
        shop.full_name = profile.full_name;
        shop.mobile_number = profile.mobile_number;
      }
    }
    saveStore(store);
    res.json({ user: publicProfile(profile, store) });
  });

  app.post('/api/auth/forgot-password', (req, res) => {
    const { email } = req.body ?? {};
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    res.json({
      message:
        'Password reset email delivery is not configured in this environment. Contact your store administrator to reset access credentials.',
    });
  });

  // =========================================================================
  // PUBLIC CATALOG
  // =========================================================================
  app.get('/api/catalog/settings', (_req, res) => {
    const store = getStore();
    res.json({
      ...store.settings,
      razorpay_configured: isRazorpayLiveConfigured(),
      manual_upi_enabled: store.upi_settings.enabled,
    });
  });

  app.get('/api/catalog/upi-settings', (_req, res) => {
    const store = getStore();
    res.json({
      ...store.upi_settings,
      razorpay_configured: isRazorpayLiveConfigured(),
    });
  });

  app.get('/api/catalog/categories', (_req, res) => {
    const store = getStore();
    res.json(store.categories.filter((c) => c.status === 'active'));
  });

  app.get('/api/catalog/products', (_req, res) => {
    const store = getStore();
    const list = store.products
      .filter((p) => p.availability === 'available')
      .map((p) => {
        const enriched = attachVariants(store, p);
        enriched.variants = (enriched.variants || []).filter((v) => v.availability !== 'disabled');
        return enriched;
      })
      .filter(
        (p) =>
          p.stock_quantity > 0 || (p.variants || []).some((v) => v.availability === 'available' && v.stock_quantity > 0)
      );
    res.json(list);
  });

  app.get('/api/catalog/preorder-products', (_req, res) => {
    const store = getStore();
    const list = store.products
      .filter((p) => p.pre_order_enabled && p.availability !== 'disabled')
      .map((p) => {
        const enriched = attachVariants(store, p);
        enriched.variants = (enriched.variants || []).filter((v) => v.availability !== 'disabled');
        return enriched;
      });
    res.json(list);
  });

  // =========================================================================
  // NOTIFICATIONS
  // =========================================================================
  app.get('/api/notifications', requireAuth, (req: AuthRequest, res) => {
    const store = getStore();
    const user = req.user!;
    const list = store.notifications.filter((n) => {
      if (user.role === 'admin') return n.recipient_role === 'admin';
      if (user.role === 'shopkeeper') return n.recipient_role === 'shopkeeper';
      return n.recipient_role === 'customer' && n.recipient_profile_id === user.id;
    });
    res.json(list.slice(0, 50));
  });

  app.post('/api/notifications/:id/read', requireAuth, (req: AuthRequest, res) => {
    const store = getStore();
    const user = req.user!;
    const notif = store.notifications.find((n) => n.id === req.params.id);
    if (!notif) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }
    if (notif.recipient_role !== user.role || (user.role === 'customer' && notif.recipient_profile_id !== user.id)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    notif.read = true;
    saveStore(store);
    res.json({ ok: true });
  });

  app.post('/api/notifications/read-all', requireAuth, (req: AuthRequest, res) => {
    const store = getStore();
    const user = req.user!;
    for (const n of store.notifications) {
      if (n.recipient_role === user.role && (user.role !== 'customer' || n.recipient_profile_id === user.id)) {
        n.read = true;
      }
    }
    saveStore(store);
    res.json({ ok: true });
  });

  // =========================================================================
  // CUSTOMER NORMAL ORDERS & PAYMENTS
  // =========================================================================
  app.post('/api/orders/create-payment-order', requireAuth, requireRole('customer'), async (req: AuthRequest, res) => {
    try {
      const { items } = req.body ?? {};
      if (!Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'Your shopping cart is empty.' });
        return;
      }
      const store = getStore();
      const customer = store.customers.find((c) => c.profile_id === req.user!.id);
      if (!customer) {
        res.status(404).json({ error: 'Customer record not found.' });
        return;
      }

      let serverTotal = 0;
      const orderItems: OrderItem[] = [];
      const orderInternalId = `ord-${crypto.randomUUID().slice(0, 8)}`;

      for (const rawItem of items) {
        const productId = rawItem?.product_id;
        const variantId = typeof rawItem?.variant_id === 'string' ? rawItem.variant_id : undefined;
        const qty = parsePositiveNumber(rawItem?.quantity);
        if (typeof productId !== 'string' || !qty || !Number.isInteger(qty)) {
          res.status(400).json({ error: 'Invalid product or quantity in cart.' });
          return;
        }
        const product = store.products.find((p) => p.id === productId);
        if (!product || product.availability === 'disabled') {
          res.status(400).json({ error: 'One or more products are no longer available.' });
          return;
        }
        const variant = variantId
          ? store.variants.find((v) => v.id === variantId && v.product_id === product.id)
          : store.variants
              .filter((v) => v.product_id === product.id && v.availability === 'available')
              .sort((a, b) => a.variant_code - b.variant_code)[0];
        if (!variant || variant.availability === 'disabled') {
          res.status(400).json({ error: `Selected pack size for ${product.product_name} is unavailable.` });
          return;
        }
        if (qty > variant.stock_quantity) {
          res.status(409).json({
            error: `Insufficient stock for ${product.product_name} (${variant.pack_size}, Variant #${variant.variant_code}). Only ${variant.stock_quantity} left.`,
          });
          return;
        }
        const subtotal = roundMoney(variant.price * qty);
        serverTotal = roundMoney(serverTotal + subtotal);
        orderItems.push({
          id: `oi-${crypto.randomUUID().slice(0, 8)}`,
          order_id: orderInternalId,
          product_id: product.id,
          variant_id: variant.id,
          variant_code: variant.variant_code,
          pack_size: variant.pack_size,
          product_name: product.product_name,
          unit: variant.unit,
          quantity: qty,
          unit_price: variant.price,
          subtotal,
        });
      }

      const gatewayOrder = await createRazorpayOrderRecord(serverTotal, orderInternalId);
      const now = new Date().toISOString();

      const pendingOrder = {
        id: orderInternalId,
        order_id: '', // Assigned ONLY after verified payment
        customer_id: customer.customer_id,
        customer_name: customer.full_name,
        customer_mobile: customer.mobile_number,
        customer_email: customer.email,
        items: orderItems,
        total_amount: serverTotal,
        payment_status: 'Awaiting Payment' as const,
        payment_verified: false,
        order_status: 'Awaiting Payment' as NormalOrderStatus,
        razorpay_order_id: gatewayOrder.razorpayOrderId,
        razorpay_payment_id: '',
        processed_by_shopkeeper_id: null,
        created_at: now,
        updated_at: now,
      };
      store.orders.unshift(pendingOrder);
      saveStore(store);

      res.status(201).json({
        order_internal_id: pendingOrder.id,
        amount: serverTotal,
        amount_paise: Math.round(serverTotal * 100),
        currency: 'INR',
        razorpay_order_id: gatewayOrder.razorpayOrderId,
        key_id: gatewayOrder.keyId,
        gateway_mode: gatewayOrder.gatewayMode,
        customer: {
          name: customer.full_name,
          email: customer.email,
          contact: customer.mobile_number,
        },
      });
    } catch (err) {
      console.error('Order creation failed:', err);
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to start payment.' });
    }
  });

  // Helper endpoint for the explicitly-labeled Test Mode Simulator to sign a payment server-side
  // (never available when live Razorpay keys are configured)
  app.post('/api/payments/test-simulate-outcome', requireAuth, requireRole('customer'), (req: AuthRequest, res) => {
    if (isRazorpayLiveConfigured()) {
      res.status(403).json({ error: 'Test simulator is disabled when live Razorpay credentials are configured.' });
      return;
    }
    const { razorpay_order_id, amount, outcome } = req.body ?? {};
    if (typeof razorpay_order_id !== 'string' || !razorpay_order_id.startsWith('order_test_')) {
      res.status(400).json({ error: 'Invalid test order reference.' });
      return;
    }
    if (outcome !== 'success' && outcome !== 'failed' && outcome !== 'cancelled') {
      res.status(400).json({ error: 'Invalid simulation outcome.' });
      return;
    }
    const store = getStore();
    const customer = store.customers.find((c) => c.profile_id === req.user!.id);
    if (!customer) {
      res.status(403).json({ error: 'Customer not found.' });
      return;
    }
    const matchedOrder = store.orders.find(
      (o) => o.razorpay_order_id === razorpay_order_id && o.customer_id === customer.customer_id
    );
    const matchedPre = store.pre_orders.find(
      (p) => p.razorpay_order_id === razorpay_order_id && p.customer_id === customer.customer_id
    );
    if (!matchedOrder && !matchedPre) {
      res.status(404).json({ error: 'Payment session not found.' });
      return;
    }
    if (outcome !== 'success') {
      res.json({ outcome });
      return;
    }
    const razorpay_payment_id = `pay_test_${crypto.randomBytes(8).toString('hex')}`;
    const expectedAmount = matchedOrder ? matchedOrder.total_amount : matchedPre!.total_amount;
    if (typeof amount === 'number' && Math.abs(amount - expectedAmount) > 0.01) {
      res.status(400).json({ error: 'Simulated amount must match the exact full payable amount.' });
      return;
    }
    const razorpay_signature = signGatewayPayment(razorpay_order_id, razorpay_payment_id, 'test_simulator');
    res.json({
      outcome: 'success',
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      paid_amount: expectedAmount,
    });
  });

  app.post('/api/orders/verify-payment', requireAuth, requireRole('customer'), (req: AuthRequest, res) => {
    const { order_internal_id, razorpay_order_id, razorpay_payment_id, razorpay_signature, paid_amount } =
      req.body ?? {};
    const store = getStore();
    const customer = store.customers.find((c) => c.profile_id === req.user!.id);
    if (!customer) {
      res.status(403).json({ error: 'Customer profile not found.' });
      return;
    }
    const order = store.orders.find((o) => o.id === order_internal_id && o.customer_id === customer.customer_id);
    if (!order) {
      res.status(404).json({ error: 'Order attempt not found.' });
      return;
    }
    // Idempotency: prevent duplicate confirmation or double stock deduction
    if (order.payment_verified && order.payment_status === 'Successful') {
      res.json({ order, duplicate_prevented: true });
      return;
    }
    if (order.razorpay_order_id !== razorpay_order_id) {
      res.status(400).json({ error: 'Payment order mismatch.' });
      return;
    }
    // Prevent duplicate use of the same transaction ID
    if (
      store.payments.some(
        (p) => p.transaction_id === razorpay_payment_id && p.payment_status === 'Successful'
      )
    ) {
      res.status(409).json({ error: 'This payment transaction has already been applied to another order.' });
      return;
    }

    const gatewayMode = isRazorpayLiveConfigured() ? 'live' : 'test_simulator';
    if (!verifyGatewaySignature(razorpay_order_id, razorpay_payment_id, razorpay_signature, gatewayMode)) {
      order.payment_status = 'Failed';
      order.order_status = 'Payment Failed';
      order.updated_at = new Date().toISOString();
      saveStore(store);
      res.status(400).json({ error: 'Payment signature verification failed. Order was not confirmed.' });
      return;
    }

    if (typeof paid_amount === 'number' && Math.abs(paid_amount - order.total_amount) > 0.01) {
      res.status(400).json({ error: 'Verified payment amount does not match order total.' });
      return;
    }

    // Re-check stock atomically before deducting
    for (const item of order.items) {
      if (item.variant_id) {
        const v = store.variants.find((vr) => vr.id === item.variant_id);
        if (!v || v.stock_quantity < item.quantity) {
          res.status(409).json({
            error: `Stock changed for ${item.product_name} (${item.pack_size || ''}). Please contact support for a refund on ${razorpay_payment_id}.`,
          });
          return;
        }
      } else {
        const prod = store.products.find((p) => p.id === item.product_id);
        if (!prod || prod.stock_quantity < item.quantity) {
          res.status(409).json({
            error: `Stock changed for ${item.product_name}. Please contact support for a refund on ${razorpay_payment_id}.`,
          });
          return;
        }
      }
    }

    const now = new Date().toISOString();
    const orderCode = `ORD${store.sequences.order++}`;
    order.order_id = orderCode;
    order.payment_status = 'Successful';
    order.payment_verified = true;
    order.order_status = 'Confirmed';
    order.razorpay_payment_id = razorpay_payment_id;
    order.approved_at = now;
    order.updated_at = now;

    // Deduct variant stock and record inventory logs
    for (const item of order.items) {
      const prod = store.products.find((p) => p.id === item.product_id)!;
      const v = item.variant_id ? store.variants.find((vr) => vr.id === item.variant_id) : undefined;
      const prev = v ? v.stock_quantity : prod.stock_quantity;
      if (v) {
        v.stock_quantity = Math.max(0, v.stock_quantity - item.quantity);
        if (v.stock_quantity === 0 && v.availability !== 'disabled') v.availability = 'out_of_stock';
        v.updated_at = now;
        syncProductStockFromVariants(store, prod.id);
      } else {
        prod.stock_quantity = Math.max(0, prod.stock_quantity - item.quantity);
        if (prod.stock_quantity === 0) prod.availability = 'out_of_stock';
        prod.updated_at = now;
      }
      store.inventory_logs.unshift({
        id: `log-${crypto.randomUUID().slice(0, 8)}`,
        product_id: prod.id,
        product_name: item.variant_code
          ? `${prod.product_name} (${item.pack_size}, Variant #${item.variant_code})`
          : prod.product_name,
        change_type: 'order_deduct',
        quantity_changed: -item.quantity,
        previous_quantity: prev,
        new_quantity: v ? v.stock_quantity : prod.stock_quantity,
        reference_id: orderCode,
        note: `Deducted for verified order ${orderCode}`,
        created_at: now,
      });
      if (prod.stock_quantity <= store.settings.low_stock_threshold) {
        pushNotification(store, {
          recipient_role: 'admin',
          recipient_profile_id: null,
          title: 'Low Stock Alert',
          message: `${prod.product_name} is down to ${prod.stock_quantity} ${prod.unit}.`,
          type: 'stock',
          reference_id: prod.product_code,
        });
      }
    }

    store.payments.unshift({
      id: `pay-${crypto.randomUUID().slice(0, 8)}`,
      customer_id: customer.customer_id,
      customer_name: customer.full_name,
      order_id: orderCode,
      pre_order_id: null,
      payment_gateway: 'Razorpay',
      gateway_mode: gatewayMode,
      razorpay_order_id,
      transaction_id: razorpay_payment_id,
      amount: order.total_amount,
      payment_type: 'normal_order',
      payment_status: 'Successful',
      verified: true,
      created_at: now,
    });

    pushNotification(store, {
      recipient_role: 'customer',
      recipient_profile_id: req.user!.id,
      title: 'Order Confirmed',
      message: `Payment verified. Order ${orderCode} (₹${order.total_amount.toFixed(2)}) is now confirmed.`,
      type: 'order',
      reference_id: orderCode,
    });
    pushNotification(store, {
      recipient_role: 'admin',
      recipient_profile_id: null,
      title: 'New Normal Order',
      message: `${customer.full_name} placed order ${orderCode} for ₹${order.total_amount.toFixed(2)}.`,
      type: 'order',
      reference_id: orderCode,
    });
    pushNotification(store, {
      recipient_role: 'shopkeeper',
      recipient_profile_id: null,
      title: 'New Normal Order Ready',
      message: `Order ${orderCode} (${order.items.length} items) is verified and ready to prepare.`,
      type: 'order',
      reference_id: orderCode,
    });

    saveStore(store);
    res.json({ order });
  });

  app.post('/api/orders/payment-failed', requireAuth, requireRole('customer'), (req: AuthRequest, res) => {
    const { order_internal_id, reason } = req.body ?? {};
    const store = getStore();
    const customer = store.customers.find((c) => c.profile_id === req.user!.id);
    const order = store.orders.find((o) => o.id === order_internal_id && o.customer_id === customer?.customer_id);
    if (!order || order.payment_verified) {
      res.status(400).json({ error: 'Order attempt cannot be updated.' });
      return;
    }
    const status = reason === 'cancelled' ? 'Cancelled' : 'Failed';
    order.payment_status = status;
    order.order_status = status === 'Cancelled' ? 'Payment Cancelled' : 'Payment Failed';
    order.updated_at = new Date().toISOString();

    store.payments.unshift({
      id: `pay-${crypto.randomUUID().slice(0, 8)}`,
      customer_id: customer!.customer_id,
      customer_name: customer!.full_name,
      order_id: null,
      pre_order_id: null,
      payment_gateway: 'Razorpay',
      gateway_mode: isRazorpayLiveConfigured() ? 'live' : 'test_simulator',
      razorpay_order_id: order.razorpay_order_id,
      transaction_id: `unpaid_${order.razorpay_order_id}`,
      amount: order.total_amount,
      payment_type: 'normal_order',
      payment_status: status,
      verified: false,
      created_at: new Date().toISOString(),
    });
    pushNotification(store, {
      recipient_role: 'admin',
      recipient_profile_id: null,
      title: 'Payment Failure',
      message: `Normal order payment ${status.toLowerCase()} for ${customer!.full_name} (₹${order.total_amount.toFixed(2)}).`,
      type: 'payment',
      reference_id: order.razorpay_order_id,
    });
    saveStore(store);
    res.json({ order });
  });

  app.get('/api/orders/my', requireAuth, requireRole('customer'), (req: AuthRequest, res) => {
    const store = getStore();
    const customer = store.customers.find((c) => c.profile_id === req.user!.id);
    if (!customer) {
      res.json([]);
      return;
    }
    res.json(store.orders.filter((o) => o.customer_id === customer.customer_id));
  });

  // =========================================================================
  // CUSTOMER PRE-ORDERS (100% FULL PAYMENT ONLY — NO PARTIAL / NO COD)
  // =========================================================================
  app.post(
    '/api/preorders/create-payment-order',
    requireAuth,
    requireRole('customer'),
    async (req: AuthRequest, res) => {
      try {
        const body = req.body ?? {};
        // Strictly reject any attempt to send partial, advance, remaining, or COD parameters
        if (
          'advance_amount' in body ||
          'remaining_amount' in body ||
          'payment_mode' in body ||
          body.partial === true ||
          body.cod === true ||
          body.pay_at_pickup === true
        ) {
          res.status(400).json({
            error:
              'Pre-orders accept 100% full online payment only. Partial advance, pay-at-pickup, and COD options are not supported.',
          });
          return;
        }

        const { product_id, variant_id, quantity, expected_collection_date, notes, retry_id } = body;
        const qty = parsePositiveNumber(quantity);
        if (typeof product_id !== 'string' || !qty || !Number.isInteger(qty)) {
          res.status(400).json({ error: 'Select a valid pre-order vegetable and whole quantity.' });
          return;
        }
        if (typeof expected_collection_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(expected_collection_date)) {
          res.status(400).json({ error: 'Select a valid expected collection date.' });
          return;
        }

        const store = getStore();
        const customer = store.customers.find((c) => c.profile_id === req.user!.id);
        if (!customer) {
          res.status(404).json({ error: 'Customer profile not found.' });
          return;
        }
        const product = store.products.find((p) => p.id === product_id);
        if (!product || !product.pre_order_enabled || product.availability === 'disabled') {
          res.status(400).json({ error: 'This vegetable is not currently enabled for pre-order.' });
          return;
        }
        const variant =
          typeof variant_id === 'string' && variant_id
            ? store.variants.find((v) => v.id === variant_id && v.product_id === product.id && v.availability !== 'disabled')
            : store.variants
                .filter((v) => v.product_id === product.id && v.availability !== 'disabled')
                .sort((a, b) => a.variant_code - b.variant_code)[0];
        if (!variant) {
          res.status(400).json({ error: 'Selected pack size variant is not available for pre-order.' });
          return;
        }
        if (qty < product.pre_order_min_qty || qty > product.pre_order_max_qty) {
          res.status(400).json({
            error: `Quantity must be between ${product.pre_order_min_qty} and ${product.pre_order_max_qty} packs.`,
          });
          return;
        }

        const unitPrice = variant.pre_order_price || variant.price;
        const fullTotal = roundMoney(unitPrice * qty);
        const now = new Date().toISOString();

        // Reuse existing unpaid attempt on retry to prevent duplicate booking records
        let attempt =
          typeof retry_id === 'string'
            ? store.pre_orders.find(
                (p) =>
                  p.id === retry_id &&
                  p.customer_id === customer.customer_id &&
                  !p.payment_verified &&
                  p.pre_order_status !== 'Confirmed'
              )
            : undefined;

        const internalId = attempt ? attempt.id : `pre-${crypto.randomUUID().slice(0, 8)}`;
        const gatewayOrder = await createRazorpayOrderRecord(fullTotal, internalId);

        if (attempt) {
          attempt.variant_id = variant.id;
          attempt.variant_code = variant.variant_code;
          attempt.pack_size = variant.pack_size;
          attempt.unit = variant.unit;
          attempt.quantity = qty;
          attempt.unit_price = unitPrice;
          attempt.total_amount = fullTotal;
          attempt.expected_collection_date = expected_collection_date;
          attempt.notes = typeof notes === 'string' ? notes.trim().slice(0, 300) : '';
          attempt.razorpay_order_id = gatewayOrder.razorpayOrderId;
          attempt.payment_status = 'Awaiting Payment';
          attempt.pre_order_status = 'Awaiting Payment';
          attempt.updated_at = now;
        } else {
          attempt = {
            id: internalId,
            pre_order_id: null, // NEVER assigned until backend verifies 100% full payment
            customer_id: customer.customer_id,
            customer_name: customer.full_name,
            customer_mobile: customer.mobile_number,
            customer_email: customer.email,
            product_id: product.id,
            variant_id: variant.id,
            variant_code: variant.variant_code,
            pack_size: variant.pack_size,
            product_name: product.product_name,
            product_image: variant.image_url || product.image_url,
            unit: variant.unit,
            quantity: qty,
            unit_price: unitPrice,
            total_amount: fullTotal,
            payment_status: 'Awaiting Payment',
            payment_verified: false,
            pre_order_status: 'Awaiting Payment',
            expected_collection_date,
            notes: typeof notes === 'string' ? notes.trim().slice(0, 300) : '',
            razorpay_order_id: gatewayOrder.razorpayOrderId,
            razorpay_payment_id: '',
            processed_by_shopkeeper_id: null,
            created_at: now,
            updated_at: now,
          };
          store.pre_orders.unshift(attempt);
        }
        saveStore(store);

        res.status(201).json({
          pre_order_internal_id: attempt.id,
          amount: fullTotal,
          amount_paise: Math.round(fullTotal * 100),
          currency: 'INR',
          razorpay_order_id: gatewayOrder.razorpayOrderId,
          key_id: gatewayOrder.keyId,
          gateway_mode: gatewayOrder.gatewayMode,
          payment_rule: 'FULL_PAYMENT_ONLY',
          customer: {
            name: customer.full_name,
            email: customer.email,
            contact: customer.mobile_number,
          },
        });
      } catch (err) {
        console.error('Pre-order creation failed:', err);
        res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to start pre-order payment.' });
      }
    }
  );

  app.post('/api/preorders/verify-payment', requireAuth, requireRole('customer'), (req: AuthRequest, res) => {
    const { pre_order_internal_id, razorpay_order_id, razorpay_payment_id, razorpay_signature, paid_amount } =
      req.body ?? {};
    const store = getStore();
    const customer = store.customers.find((c) => c.profile_id === req.user!.id);
    if (!customer) {
      res.status(403).json({ error: 'Customer not found.' });
      return;
    }

    const preOrder = store.pre_orders.find(
      (p) => p.id === pre_order_internal_id && p.customer_id === customer.customer_id
    );
    if (!preOrder) {
      res.status(404).json({ error: 'Pre-order booking attempt not found.' });
      return;
    }

    // Idempotency check: duplicate verify calls return the already-confirmed booking
    if (preOrder.payment_verified && preOrder.pre_order_id && preOrder.payment_status === 'Successful') {
      res.json({ pre_order: preOrder, duplicate_prevented: true });
      return;
    }

    if (preOrder.razorpay_order_id !== razorpay_order_id) {
      res.status(400).json({ error: 'Razorpay order ID does not match this booking.' });
      return;
    }

    if (
      store.payments.some(
        (p) => p.transaction_id === razorpay_payment_id && p.payment_status === 'Successful'
      )
    ) {
      res.status(409).json({ error: 'Duplicate payment transaction rejected.' });
      return;
    }

    const gatewayMode = isRazorpayLiveConfigured() ? 'live' : 'test_simulator';
    if (!verifyGatewaySignature(razorpay_order_id, razorpay_payment_id, razorpay_signature, gatewayMode)) {
      preOrder.payment_status = 'Failed';
      preOrder.pre_order_status = 'Payment Failed';
      preOrder.payment_verified = false;
      preOrder.pre_order_id = null;
      preOrder.updated_at = new Date().toISOString();
      saveStore(store);
      res.status(400).json({
        error: 'Payment signature verification failed. Pre-order was NOT confirmed and cannot be prepared.',
      });
      return;
    }

    // STRICT FULL PAYMENT AMOUNT VERIFICATION
    if (typeof paid_amount !== 'number' || Math.abs(paid_amount - preOrder.total_amount) > 0.01) {
      preOrder.payment_status = 'Failed';
      preOrder.pre_order_status = 'Payment Failed';
      preOrder.payment_verified = false;
      preOrder.pre_order_id = null;
      preOrder.updated_at = new Date().toISOString();
      saveStore(store);
      res.status(400).json({
        error:
          'Pre-order requires 100% full payment matching the exact booking total. Partial payments are rejected.',
      });
      return;
    }

    const now = new Date().toISOString();
    const preCode = `PRE${store.sequences.pre_order++}`;
    preOrder.pre_order_id = preCode;
    preOrder.payment_status = 'Successful';
    preOrder.payment_verified = true;
    preOrder.pre_order_status = 'Confirmed';
    preOrder.razorpay_payment_id = razorpay_payment_id;
    preOrder.updated_at = now;

    // Update separate pre-order booked count — NEVER reduce normal stock_quantity
    const prod = store.products.find((p) => p.id === preOrder.product_id);
    if (prod) {
      prod.pre_order_booked_qty = (prod.pre_order_booked_qty || 0) + preOrder.quantity;
      prod.updated_at = now;
    }

    store.payments.unshift({
      id: `pay-${crypto.randomUUID().slice(0, 8)}`,
      customer_id: customer.customer_id,
      customer_name: customer.full_name,
      order_id: null,
      pre_order_id: preCode,
      payment_gateway: 'Razorpay',
      gateway_mode: gatewayMode,
      razorpay_order_id,
      transaction_id: razorpay_payment_id,
      amount: preOrder.total_amount,
      payment_type: 'pre_order_full',
      payment_status: 'Successful',
      verified: true,
      created_at: now,
    });

    pushNotification(store, {
      recipient_role: 'customer',
      recipient_profile_id: req.user!.id,
      title: 'Pre-Order Confirmed',
      message: `Full payment (₹${preOrder.total_amount.toFixed(2)}) verified for ${preCode}. Collection date: ${preOrder.expected_collection_date}.`,
      type: 'preorder',
      reference_id: preCode,
    });
    pushNotification(store, {
      recipient_role: 'admin',
      recipient_profile_id: null,
      title: 'Confirmed Pre-Order (Full Payment)',
      message: `${customer.full_name} booked ${preCode}: ${preOrder.quantity} ${preOrder.unit} ${preOrder.product_name} (₹${preOrder.total_amount.toFixed(2)} paid in full).`,
      type: 'preorder',
      reference_id: preCode,
    });
    pushNotification(store, {
      recipient_role: 'shopkeeper',
      recipient_profile_id: null,
      title: 'Verified Pre-Order Added',
      message: `${preCode} (${preOrder.product_name}, ${preOrder.quantity} ${preOrder.unit}) is fully paid and ready for collection prep on ${preOrder.expected_collection_date}.`,
      type: 'preorder',
      reference_id: preCode,
    });

    saveStore(store);
    res.json({ pre_order: preOrder });
  });

  app.post('/api/preorders/payment-failed', requireAuth, requireRole('customer'), (req: AuthRequest, res) => {
    const { pre_order_internal_id, reason } = req.body ?? {};
    const store = getStore();
    const customer = store.customers.find((c) => c.profile_id === req.user!.id);
    const pre = store.pre_orders.find(
      (p) => p.id === pre_order_internal_id && p.customer_id === customer?.customer_id
    );
    if (!pre || pre.payment_verified) {
      res.status(400).json({ error: 'Pre-order attempt cannot be modified.' });
      return;
    }
    const isCancel = reason === 'cancelled';
    pre.payment_status = isCancel ? 'Cancelled' : 'Failed';
    pre.pre_order_status = isCancel ? 'Payment Cancelled' : 'Payment Failed';
    pre.pre_order_id = null;
    pre.payment_verified = false;
    pre.updated_at = new Date().toISOString();

    store.payments.unshift({
      id: `pay-${crypto.randomUUID().slice(0, 8)}`,
      customer_id: customer!.customer_id,
      customer_name: customer!.full_name,
      order_id: null,
      pre_order_id: null,
      payment_gateway: 'Razorpay',
      gateway_mode: isRazorpayLiveConfigured() ? 'live' : 'test_simulator',
      razorpay_order_id: pre.razorpay_order_id,
      transaction_id: `unpaid_${pre.razorpay_order_id}`,
      amount: pre.total_amount,
      payment_type: 'pre_order_full',
      payment_status: isCancel ? 'Cancelled' : 'Failed',
      verified: false,
      created_at: new Date().toISOString(),
    });
    pushNotification(store, {
      recipient_role: 'admin',
      recipient_profile_id: null,
      title: 'Pre-Order Payment Failure',
      message: `Unpaid pre-order attempt (${isCancel ? 'cancelled' : 'failed'}) for ${customer!.full_name} — ${pre.product_name}. Not confirmed.`,
      type: 'payment',
      reference_id: pre.razorpay_order_id,
    });
    saveStore(store);
    res.json({ pre_order: pre });
  });

  app.get('/api/preorders/my', requireAuth, requireRole('customer'), (req: AuthRequest, res) => {
    const store = getStore();
    const customer = store.customers.find((c) => c.profile_id === req.user!.id);
    if (!customer) {
      res.json([]);
      return;
    }
    res.json(store.pre_orders.filter((p) => p.customer_id === customer.customer_id));
  });

  // =========================================================================
  // SHOPKEEPER PORTAL (NO ACCESS TO ADMIN MANAGEMENT)
  // =========================================================================
  app.get('/api/shopkeeper/dashboard', requireAuth, requireRole('shopkeeper', 'admin'), (_req, res) => {
    const store = getStore();
    const verifiedOrders = store.orders.filter((o) => o.payment_verified);
    const verifiedPreOrders = store.pre_orders.filter(
      (p) => p.payment_verified && isPaidStatus(p.payment_status)
    );
    const today = new Date().toISOString().slice(0, 10);
    res.json({
      total_orders: verifiedOrders.length,
      new_orders: verifiedOrders.filter((o) => o.order_status === 'Confirmed').length,
      pending_orders: verifiedOrders.filter(
        (o) => o.order_status === 'Confirmed' || o.order_status === 'Preparing'
      ).length,
      preparing_orders: verifiedOrders.filter((o) => o.order_status === 'Preparing').length,
      ready_orders: verifiedOrders.filter((o) => o.order_status === 'Ready for Pickup').length,
      completed_orders: verifiedOrders.filter((o) => o.order_status === 'Completed').length,
      total_preorders: verifiedPreOrders.length,
      upcoming_collections: verifiedPreOrders.filter(
        (p) => p.pre_order_status !== 'Completed' && p.pre_order_status !== 'Cancelled' && p.expected_collection_date >= today
      ).length,
      today_collections: verifiedPreOrders.filter(
        (p) => p.expected_collection_date === today && p.pre_order_status !== 'Completed' && p.pre_order_status !== 'Cancelled'
      ).length,
    });
  });

  app.get('/api/shopkeeper/orders', requireAuth, requireRole('shopkeeper', 'admin'), (_req, res) => {
    const store = getStore();
    res.json(store.orders.filter((o) => o.payment_verified && o.order_id));
  });

  app.get('/api/shopkeeper/orders/search/:code', requireAuth, requireRole('shopkeeper', 'admin'), (req, res) => {
    const code = req.params.code.trim().toUpperCase();
    const store = getStore();
    if (code.startsWith('ORD')) {
      const order = store.orders.find((o) => o.order_id.toUpperCase() === code && o.payment_verified);
      res.json({ type: 'order', results: order ? [order] : [] });
      return;
    }
    if (code.startsWith('PRE')) {
      const pre = store.pre_orders.find((p) => p.pre_order_id?.toUpperCase() === code);
      res.json({ type: 'preorder', results: pre ? [pre] : [] });
      return;
    }
    if (code.startsWith('USR')) {
      const orders = store.orders.filter((o) => o.customer_id.toUpperCase() === code && o.payment_verified);
      const preOrders = store.pre_orders.filter((p) => p.customer_id.toUpperCase() === code && p.pre_order_id);
      res.json({ type: 'customer', orders, pre_orders: preOrders });
      return;
    }
    const orders = store.orders.filter(
      (o) =>
        o.payment_verified &&
        (o.order_id.toUpperCase().includes(code) ||
          o.customer_id.toUpperCase().includes(code) ||
          o.customer_name.toUpperCase().includes(code))
    );
    const preOrders = store.pre_orders.filter(
      (p) =>
        p.pre_order_id &&
        (p.pre_order_id.toUpperCase().includes(code) ||
          p.customer_id.toUpperCase().includes(code) ||
          p.customer_name.toUpperCase().includes(code))
    );
    res.json({ type: 'mixed', orders, pre_orders: preOrders });
  });

  app.patch('/api/shopkeeper/orders/:id/status', requireAuth, requireRole('shopkeeper', 'admin'), (req: AuthRequest, res) => {
    const { status } = req.body ?? {};
    const allowed: NormalOrderStatus[] = ['Preparing', 'Ready for Pickup', 'Completed'];
    if (!allowed.includes(status)) {
      res.status(400).json({ error: 'Invalid order status update.' });
      return;
    }
    const store = getStore();
    const order = store.orders.find((o) => o.id === req.params.id);
    if (!order || !order.payment_verified || !isPaidStatus(order.payment_status)) {
      res.status(403).json({ error: 'Only admin-approved and verified orders can be prepared or handed over.' });
      return;
    }
    const shopkeeper = store.shopkeepers.find((s) => s.profile_id === req.user!.id);
    order.order_status = status;
    order.updated_at = new Date().toISOString();
    if (shopkeeper) {
      order.processed_by_shopkeeper_id = shopkeeper.shopkeeper_id;
      if (status === 'Completed') shopkeeper.orders_processed += 1;
    }

    const custProfile = store.customers.find((c) => c.customer_id === order.customer_id)?.profile_id;
    if (custProfile) {
      pushNotification(store, {
        recipient_role: 'customer',
        recipient_profile_id: custProfile,
        title: `Order ${status}`,
        message: `Order ${order.order_id} status is now "${status}".`,
        type: 'order',
        reference_id: order.order_id,
      });
    }
    saveStore(store);
    res.json({ order });
  });

  app.get('/api/shopkeeper/preorders', requireAuth, requireRole('shopkeeper', 'admin'), (_req, res) => {
    const store = getStore();
    // Return only actionable verified pre-orders separately from unverified records
    const actionable = store.pre_orders
      .filter(
        (p) =>
          isPaidStatus(p.payment_status) &&
          p.payment_verified === true &&
          p.pre_order_id !== null &&
          ['Confirmed', 'Preparing', 'Ready for Pickup', 'Completed'].includes(p.pre_order_status)
      )
      .sort((a, b) => a.expected_collection_date.localeCompare(b.expected_collection_date));

    res.json(actionable);
  });

  app.patch(
    '/api/shopkeeper/preorders/:id/status',
    requireAuth,
    requireRole('shopkeeper', 'admin'),
    (req: AuthRequest, res) => {
      const { status } = req.body ?? {};
      const allowed: PreOrderStatus[] = ['Preparing', 'Ready for Pickup', 'Completed'];
      if (!allowed.includes(status)) {
        res.status(400).json({ error: 'Invalid pre-order status update.' });
        return;
      }
      const store = getStore();
      const pre = store.pre_orders.find((p) => p.id === req.params.id);
      if (!pre) {
        res.status(404).json({ error: 'Pre-order not found.' });
        return;
      }
      // MANDATORY BACKEND PREPARATION RESTRICTION
      if (pre.pre_order_status === 'Cancelled' || pre.payment_status === 'Refunded' || pre.payment_status === 'Rejected') {
        res.status(403).json({ error: 'Cancelled, rejected, or refunded pre-orders cannot be prepared.' });
        return;
      }
      if (!isPaidStatus(pre.payment_status) || pre.payment_verified !== true || !pre.pre_order_id) {
        res.status(403).json({
          error:
            'Preparation blocked: this pre-order does not have an approved 100% full payment.',
        });
        return;
      }
      if (status === 'Preparing' && pre.pre_order_status !== 'Confirmed') {
        res.status(400).json({ error: 'Only Confirmed pre-orders can begin preparation.' });
        return;
      }

      const shopkeeper = store.shopkeepers.find((s) => s.profile_id === req.user!.id);
      pre.pre_order_status = status;
      pre.updated_at = new Date().toISOString();
      if (shopkeeper) {
        pre.processed_by_shopkeeper_id = shopkeeper.shopkeeper_id;
        if (status === 'Completed') shopkeeper.orders_processed += 1;
      }

      const custProfile = store.customers.find((c) => c.customer_id === pre.customer_id)?.profile_id;
      if (custProfile) {
        pushNotification(store, {
          recipient_role: 'customer',
          recipient_profile_id: custProfile,
          title: `Pre-Order ${status}`,
          message: `Pre-order ${pre.pre_order_id} (${pre.product_name}) is now "${status}".`,
          type: 'preorder',
          reference_id: pre.pre_order_id,
        });
      }
      saveStore(store);
      res.json({ pre_order: pre });
    }
  );

  // =========================================================================
  // ADMIN PORTAL (STRICT ROLE === 'admin')
  // =========================================================================
  const adminOnly = [requireAuth, requireRole('admin')];

  app.get('/api/admin/dashboard', ...adminOnly, (_req, res) => {
    const store = getStore();
    const verifiedOrders = store.orders.filter((o) => o.payment_verified);
    const verifiedPreOrders = store.pre_orders.filter((p) => p.payment_verified && p.pre_order_id);
    const normalRevenue = verifiedOrders
      .filter((o) => isPaidStatus(o.payment_status))
      .reduce((acc, o) => acc + o.total_amount, 0);
    const preOrderRevenue = verifiedPreOrders
      .filter((p) => isPaidStatus(p.payment_status))
      .reduce((acc, p) => acc + p.total_amount, 0);

    const availableStock = store.products.reduce((acc, p) => acc + p.stock_quantity, 0);
    const pendingOrders =
      verifiedOrders.filter((o) => ['Confirmed', 'Preparing', 'Ready for Pickup'].includes(o.order_status)).length +
      verifiedPreOrders.filter((p) => ['Confirmed', 'Preparing', 'Ready for Pickup'].includes(p.pre_order_status)).length;
    const completedOrders =
      verifiedOrders.filter((o) => o.order_status === 'Completed').length +
      verifiedPreOrders.filter((p) => p.pre_order_status === 'Completed').length;
    const pendingVerifications = store.payment_verifications.filter(
      (v) => v.status === 'Verification Pending'
    ).length;

    // Aggregate daily sales over the last 7 days
    const dailyMap = new Map<string, { date: string; normal: number; preorder: number }>();
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      dailyMap.set(key, { date: key.slice(5), normal: 0, preorder: 0 });
    }
    for (const o of verifiedOrders) {
      if (!isPaidStatus(o.payment_status)) continue;
      const key = o.created_at.slice(0, 10);
      const entry = dailyMap.get(key);
      if (entry) entry.normal = roundMoney(entry.normal + o.total_amount);
    }
    for (const p of verifiedPreOrders) {
      if (!isPaidStatus(p.payment_status)) continue;
      const key = p.created_at.slice(0, 10);
      const entry = dailyMap.get(key);
      if (entry) entry.preorder = roundMoney(entry.preorder + p.total_amount);
    }

    // Monthly sales summary
    const monthMap = new Map<string, { month: string; normal: number; preorder: number }>();
    for (const o of verifiedOrders) {
      if (!isPaidStatus(o.payment_status)) continue;
      const m = o.created_at.slice(0, 7);
      const cur = monthMap.get(m) || { month: m, normal: 0, preorder: 0 };
      cur.normal = roundMoney(cur.normal + o.total_amount);
      monthMap.set(m, cur);
    }
    for (const p of verifiedPreOrders) {
      if (!isPaidStatus(p.payment_status)) continue;
      const m = p.created_at.slice(0, 7);
      const cur = monthMap.get(m) || { month: m, normal: 0, preorder: 0 };
      cur.preorder = roundMoney(cur.preorder + p.total_amount);
      monthMap.set(m, cur);
    }

    // Popular vegetables
    const popMap = new Map<string, { name: string; sold: number; revenue: number }>();
    for (const o of verifiedOrders) {
      for (const item of o.items) {
        const cur = popMap.get(item.product_id) || { name: item.product_name, sold: 0, revenue: 0 };
        cur.sold += item.quantity;
        cur.revenue = roundMoney(cur.revenue + item.subtotal);
        popMap.set(item.product_id, cur);
      }
    }
    for (const p of verifiedPreOrders) {
      const cur = popMap.get(p.product_id) || { name: p.product_name, sold: 0, revenue: 0 };
      cur.sold += p.quantity;
      cur.revenue = roundMoney(cur.revenue + p.total_amount);
      popMap.set(p.product_id, cur);
    }

    const lowStockProducts = store.products.filter(
      (p) => p.stock_quantity <= store.settings.low_stock_threshold && p.availability !== 'disabled'
    );

    res.json({
      metrics: {
        total_products: store.products.length,
        total_categories: store.categories.length,
        total_customers: store.customers.length,
        total_shopkeepers: store.shopkeepers.length,
        total_normal_orders: verifiedOrders.length,
        total_pre_orders: verifiedPreOrders.length,
        total_revenue: roundMoney(normalRevenue + preOrderRevenue),
        normal_revenue: roundMoney(normalRevenue),
        preorder_revenue: roundMoney(preOrderRevenue),
        available_stock: availableStock,
        pending_orders: pendingOrders,
        completed_orders: completedOrders,
        pending_verifications: pendingVerifications,
      },
      daily_sales: Array.from(dailyMap.values()),
      monthly_sales: Array.from(monthMap.values()),
      recent_orders: verifiedOrders.slice(0, 6),
      recent_preorders: store.pre_orders.slice(0, 6),
      low_stock_products: lowStockProducts,
      popular_vegetables: Array.from(popMap.values()).sort((a, b) => b.sold - a.sold).slice(0, 6),
    });
  });

  // =========================================================================
  // MANUAL UPI QR CODE PAYMENT & ADMIN VERIFICATION SYSTEM
  // =========================================================================

  // Customer: Initialize a normal order for Manual UPI payment
  app.post('/api/orders/manual-upi/init', requireAuth, requireRole('customer'), (req: AuthRequest, res) => {
    const { items } = req.body ?? {};
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Your shopping cart is empty.' });
      return;
    }
    const store = getStore();
    if (!store.upi_settings.enabled) {
      res.status(400).json({ error: 'Manual UPI payments are currently disabled.' });
      return;
    }
    const customer = store.customers.find((c) => c.profile_id === req.user!.id);
    if (!customer) {
      res.status(404).json({ error: 'Customer profile not found.' });
      return;
    }

    let serverTotal = 0;
    const orderItems: OrderItem[] = [];
    const orderInternalId = `ord-${crypto.randomUUID().slice(0, 8)}`;

    for (const rawItem of items) {
      const productId = rawItem?.product_id;
      const variantId = typeof rawItem?.variant_id === 'string' ? rawItem.variant_id : undefined;
      const qty = parsePositiveNumber(rawItem?.quantity);
      if (typeof productId !== 'string' || !qty || !Number.isInteger(qty)) {
        res.status(400).json({ error: 'Invalid product or quantity in cart.' });
        return;
      }
      const product = store.products.find((p) => p.id === productId);
      if (!product || product.availability === 'disabled') {
        res.status(400).json({ error: 'One or more products are no longer available.' });
        return;
      }
      const variant = variantId
        ? store.variants.find((v) => v.id === variantId && v.product_id === product.id)
        : store.variants
            .filter((v) => v.product_id === product.id && v.availability === 'available')
            .sort((a, b) => a.variant_code - b.variant_code)[0];
      if (!variant || variant.availability === 'disabled') {
        res.status(400).json({ error: `Selected pack size for ${product.product_name} is unavailable.` });
        return;
      }
      if (qty > variant.stock_quantity) {
        res.status(409).json({
          error: `Insufficient stock for ${product.product_name} (${variant.pack_size}, Variant #${variant.variant_code}). Only ${variant.stock_quantity} left.`,
        });
        return;
      }
      const subtotal = roundMoney(variant.price * qty);
      serverTotal = roundMoney(serverTotal + subtotal);
      orderItems.push({
        id: `oi-${crypto.randomUUID().slice(0, 8)}`,
        order_id: orderInternalId,
        product_id: product.id,
        variant_id: variant.id,
        variant_code: variant.variant_code,
        pack_size: variant.pack_size,
        product_name: product.product_name,
        unit: variant.unit,
        quantity: qty,
        unit_price: variant.price,
        subtotal,
      });
    }

    const now = new Date().toISOString();
    const orderCode = `ORD${store.sequences.order++}`;
    const order = {
      id: orderInternalId,
      order_id: orderCode,
      customer_id: customer.customer_id,
      customer_name: customer.full_name,
      customer_mobile: customer.mobile_number,
      customer_email: customer.email,
      items: orderItems,
      total_amount: serverTotal,
      payment_method: 'manual_upi' as const,
      payment_status: 'Awaiting Payment' as PaymentStatus,
      payment_verified: false,
      order_status: 'Awaiting Payment' as NormalOrderStatus,
      razorpay_order_id: '',
      razorpay_payment_id: '',
      processed_by_shopkeeper_id: null,
      created_at: now,
      updated_at: now,
    };
    store.orders.unshift(order);
    saveStore(store);

    res.status(201).json({
      order_internal_id: order.id,
      order_ref: order.order_id,
      amount: serverTotal,
      upi_settings: store.upi_settings,
    });
  });

  // Customer: Initialize a pre-order for Manual UPI 100% FULL payment
  app.post('/api/preorders/manual-upi/init', requireAuth, requireRole('customer'), (req: AuthRequest, res) => {
    const body = req.body ?? {};
    if (
      'advance_amount' in body ||
      'remaining_amount' in body ||
      'payment_mode' in body ||
      body.partial === true ||
      body.cod === true ||
      body.pay_at_pickup === true
    ) {
      res.status(400).json({
        error:
          'Pre-orders accept 100% full payment only. Partial payment, pay-at-pickup, and COD are not supported.',
      });
      return;
    }

    const { product_id, variant_id, quantity, expected_collection_date, notes, retry_id } = body;
    const qty = parsePositiveNumber(quantity);
    if (typeof product_id !== 'string' || !qty || !Number.isInteger(qty)) {
      res.status(400).json({ error: 'Select a valid pre-order vegetable and whole quantity.' });
      return;
    }
    if (typeof expected_collection_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(expected_collection_date)) {
      res.status(400).json({ error: 'Select a valid expected collection date.' });
      return;
    }

    const store = getStore();
    if (!store.upi_settings.enabled) {
      res.status(400).json({ error: 'Manual UPI payments are currently disabled.' });
      return;
    }
    const customer = store.customers.find((c) => c.profile_id === req.user!.id);
    if (!customer) {
      res.status(404).json({ error: 'Customer profile not found.' });
      return;
    }
    const product = store.products.find((p) => p.id === product_id);
    if (!product || !product.pre_order_enabled || product.availability === 'disabled') {
      res.status(400).json({ error: 'This vegetable is not currently enabled for pre-order.' });
      return;
    }
    const variant =
      typeof variant_id === 'string' && variant_id
        ? store.variants.find((v) => v.id === variant_id && v.product_id === product.id && v.availability !== 'disabled')
        : store.variants
            .filter((v) => v.product_id === product.id && v.availability !== 'disabled')
            .sort((a, b) => a.variant_code - b.variant_code)[0];
    if (!variant) {
      res.status(400).json({ error: 'Selected pack size variant is not available for pre-order.' });
      return;
    }
    if (qty < product.pre_order_min_qty || qty > product.pre_order_max_qty) {
      res.status(400).json({
        error: `Quantity must be between ${product.pre_order_min_qty} and ${product.pre_order_max_qty} packs.`,
      });
      return;
    }

    const unitPrice = variant.pre_order_price || variant.price;
    const fullTotal = roundMoney(unitPrice * qty);
    const now = new Date().toISOString();

    let attempt =
      typeof retry_id === 'string'
        ? store.pre_orders.find(
            (p) =>
              p.id === retry_id &&
              p.customer_id === customer.customer_id &&
              !p.payment_verified &&
              p.pre_order_status !== 'Confirmed'
          )
        : undefined;

    if (attempt) {
      attempt.variant_id = variant.id;
      attempt.variant_code = variant.variant_code;
      attempt.pack_size = variant.pack_size;
      attempt.unit = variant.unit;
      attempt.quantity = qty;
      attempt.unit_price = unitPrice;
      attempt.total_amount = fullTotal;
      attempt.expected_collection_date = expected_collection_date;
      attempt.notes = typeof notes === 'string' ? notes.trim().slice(0, 300) : '';
      attempt.payment_method = 'manual_upi';
      attempt.updated_at = now;
    } else {
      const reqRef = `REQ-PRE-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      attempt = {
        id: `pre-${crypto.randomUUID().slice(0, 8)}`,
        pre_order_id: null, // Official PRE1001 ID generated ONLY after Admin approves full payment
        request_ref: reqRef,
        customer_id: customer.customer_id,
        customer_name: customer.full_name,
        customer_mobile: customer.mobile_number,
        customer_email: customer.email,
        product_id: product.id,
        variant_id: variant.id,
        variant_code: variant.variant_code,
        pack_size: variant.pack_size,
        product_name: product.product_name,
        product_image: variant.image_url || product.image_url,
        unit: variant.unit,
        quantity: qty,
        unit_price: unitPrice,
        total_amount: fullTotal,
        payment_method: 'manual_upi',
        payment_status: 'Awaiting Payment',
        payment_verified: false,
        pre_order_status: 'Awaiting Payment',
        expected_collection_date,
        notes: typeof notes === 'string' ? notes.trim().slice(0, 300) : '',
        razorpay_order_id: '',
        razorpay_payment_id: '',
        processed_by_shopkeeper_id: null,
        created_at: now,
        updated_at: now,
      };
      store.pre_orders.unshift(attempt);
    }
    saveStore(store);

    res.status(201).json({
      pre_order_internal_id: attempt.id,
      order_ref: attempt.pre_order_id || attempt.request_ref || attempt.id,
      amount: fullTotal,
      expected_collection_date: attempt.expected_collection_date,
      upi_settings: store.upi_settings,
    });
  });

  // Customer: Submit Manual UPI UTR + Private Proof Screenshot
  app.post('/api/manual-upi/submit-proof', requireAuth, requireRole('customer'), (req: AuthRequest, res) => {
    const {
      order_type,
      order_internal_id,
      utr_number,
      amount,
      proof_file_name,
      proof_mime_type,
      proof_data_url,
    } = req.body ?? {};

    if (order_type !== 'normal_order' && order_type !== 'pre_order_full') {
      res.status(400).json({ error: 'Invalid order type.' });
      return;
    }
    if (typeof order_internal_id !== 'string' || !order_internal_id) {
      res.status(400).json({ error: 'Missing order reference.' });
      return;
    }
    const cleanUtr = typeof utr_number === 'string' ? utr_number.trim().replace(/\s+/g, '').toUpperCase() : '';
    if (cleanUtr.length < 6 || cleanUtr.length > 32 || !/^[A-Z0-9\-_]+$/.test(cleanUtr)) {
      res.status(400).json({ error: 'Enter a valid UPI Transaction Reference / UTR number (6–32 characters).' });
      return;
    }
    if (typeof proof_data_url !== 'string' || !proof_data_url) {
      res.status(400).json({ error: 'Payment confirmation screenshot or PDF is required.' });
      return;
    }

    const store = getStore();
    if (!store.upi_settings.enabled || !store.upi_settings.upi_id.trim() || !store.upi_settings.qr_image_url.trim()) {
      res.status(400).json({ error: 'Manual UPI payment settings are not configured by the admin yet.' });
      return;
    }
    const customer = store.customers.find((c) => c.profile_id === req.user!.id);
    if (!customer) {
      res.status(403).json({ error: 'Customer profile not found.' });
      return;
    }

    // Duplicate UTR protection across pending and approved submissions
    const duplicateUtr = store.payment_verifications.find(
      (v) => v.utr_number.toUpperCase() === cleanUtr && v.status !== 'Rejected'
    );
    if (duplicateUtr) {
      res.status(409).json({
        error: 'This UTR transaction reference has already been submitted. Please check your receipt or enter a unique UTR.',
      });
      return;
    }

    let orderRef = '';
    let expectedAmount = 0;
    let itemsSummary = '';
    let itemsDetail: {
      variant_code?: number;
      product_name: string;
      pack_size?: string;
      quantity: number;
      unit: string;
      unit_price: number;
      subtotal: number;
    }[] = [];
    let expectedCollectionDate: string | undefined;
    let isResubmit = false;

    const normalOrder =
      order_type === 'normal_order'
        ? store.orders.find((o) => o.id === order_internal_id && o.customer_id === customer.customer_id)
        : undefined;
    const preOrder =
      order_type === 'pre_order_full'
        ? store.pre_orders.find((p) => p.id === order_internal_id && p.customer_id === customer.customer_id)
        : undefined;

    if (order_type === 'normal_order') {
      if (!normalOrder) {
        res.status(404).json({ error: 'Normal order not found.' });
        return;
      }
      if (normalOrder.payment_verified || isPaidStatus(normalOrder.payment_status)) {
        res.status(409).json({ error: 'This order is already paid and verified.' });
        return;
      }
      if (normalOrder.payment_status === 'Verification Pending') {
        res.status(409).json({ error: 'Payment proof is already pending admin verification.' });
        return;
      }
      isResubmit = normalOrder.payment_status === 'Rejected';
      orderRef = normalOrder.order_id;
      expectedAmount = normalOrder.total_amount;
      itemsSummary = normalOrder.items
        .map((i) =>
          i.variant_code
            ? `[#${i.variant_code}] ${i.product_name} ${i.pack_size || ''} × ${i.quantity}`
            : `${i.product_name} (${i.quantity} ${i.unit})`
        )
        .join(', ');
      itemsDetail = normalOrder.items.map((i) => ({
        variant_code: i.variant_code,
        product_name: i.product_name,
        pack_size: i.pack_size,
        quantity: i.quantity,
        unit: i.unit,
        unit_price: i.unit_price,
        subtotal: i.subtotal,
      }));
    } else {
      if (!preOrder) {
        res.status(404).json({ error: 'Pre-order not found.' });
        return;
      }
      if (preOrder.payment_verified || isPaidStatus(preOrder.payment_status)) {
        res.status(409).json({ error: 'This pre-order is already paid and approved.' });
        return;
      }
      if (preOrder.payment_status === 'Verification Pending') {
        res.status(409).json({ error: 'Pre-order payment proof is already pending admin verification.' });
        return;
      }
      isResubmit = preOrder.payment_status === 'Rejected';
      orderRef = preOrder.pre_order_id || preOrder.request_ref || preOrder.id;
      expectedAmount = preOrder.total_amount;
      itemsSummary = preOrder.variant_code
        ? `[#${preOrder.variant_code}] ${preOrder.product_name} ${preOrder.pack_size || ''} × ${preOrder.quantity}`
        : `${preOrder.product_name} (${preOrder.quantity} ${preOrder.unit})`;
      itemsDetail = [
        {
          variant_code: preOrder.variant_code,
          product_name: preOrder.product_name,
          pack_size: preOrder.pack_size,
          quantity: preOrder.quantity,
          unit: preOrder.unit,
          unit_price: preOrder.unit_price,
          subtotal: preOrder.total_amount,
        },
      ];
      expectedCollectionDate = preOrder.expected_collection_date;
    }

    if (typeof amount !== 'number' || Math.abs(amount - expectedAmount) > 0.01) {
      res.status(400).json({ error: 'Submitted payment amount must exactly match the complete order total.' });
      return;
    }

    let savedFile: { storageKey: string; sizeBytes: number; normalizedMime: string };
    try {
      savedFile = savePaymentProofFile(proof_data_url, proof_mime_type);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid proof file.' });
      return;
    }

    const now = new Date().toISOString();
    const submissionId = `pv-${crypto.randomUUID().slice(0, 8)}`;
    const safeFileName =
      typeof proof_file_name === 'string' && proof_file_name.trim()
        ? proof_file_name.trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80)
        : `payment_proof${savedFile.normalizedMime === 'application/pdf' ? '.pdf' : '.jpg'}`;

    const submission = {
      id: submissionId,
      order_type,
      order_internal_id,
      order_ref: orderRef,
      customer_profile_id: req.user!.id,
      customer_id: customer.customer_id,
      customer_name: customer.full_name,
      customer_mobile: customer.mobile_number,
      items_summary: itemsSummary,
      items_detail: itemsDetail,
      expected_collection_date: expectedCollectionDate,
      amount: expectedAmount,
      utr_number: cleanUtr,
      proof_file_name: safeFileName,
      proof_storage_key: savedFile.storageKey,
      proof_mime_type: savedFile.normalizedMime,
      proof_size_bytes: savedFile.sizeBytes,
      status: 'Verification Pending' as const,
      rejection_reason: '',
      submitted_at: now,
      reviewed_by_admin_id: null,
      reviewed_by_admin_name: null,
      reviewed_at: null,
      history: [
        {
          action: isResubmit ? ('resubmitted' as const) : ('submitted' as const),
          actor_id: req.user!.id,
          actor_role: 'customer' as const,
          actor_name: customer.full_name,
          note: isResubmit
            ? `Corrected payment proof resubmitted with UTR ${cleanUtr}`
            : `Payment proof submitted with UTR ${cleanUtr}`,
          timestamp: now,
        },
      ],
    };
    store.payment_verifications.unshift(submission);

    if (normalOrder) {
      normalOrder.payment_method = 'manual_upi';
      normalOrder.payment_status = 'Verification Pending';
      normalOrder.order_status = 'Payment Verification Pending';
      normalOrder.payment_verified = false;
      normalOrder.utr_number = cleanUtr;
      normalOrder.payment_proof_id = submissionId;
      normalOrder.payment_submitted_at = now;
      normalOrder.payment_rejection_reason = '';
      normalOrder.updated_at = now;
    } else if (preOrder) {
      preOrder.payment_method = 'manual_upi';
      preOrder.payment_status = 'Verification Pending';
      preOrder.pre_order_status = 'Payment Verification Pending';
      preOrder.payment_verified = false;
      preOrder.utr_number = cleanUtr;
      preOrder.payment_proof_id = submissionId;
      preOrder.payment_submitted_at = now;
      preOrder.payment_rejection_reason = '';
      preOrder.updated_at = now;
    }

    store.payments.unshift({
      id: `pay-${crypto.randomUUID().slice(0, 8)}`,
      customer_id: customer.customer_id,
      customer_name: customer.full_name,
      order_id: order_type === 'normal_order' ? orderRef : null,
      pre_order_id: order_type === 'pre_order_full' ? preOrder?.pre_order_id ?? null : null,
      payment_gateway: 'Manual UPI',
      gateway_mode: 'manual_upi',
      razorpay_order_id: '',
      transaction_id: cleanUtr,
      amount: expectedAmount,
      payment_type: order_type,
      payment_status: 'Verification Pending',
      verified: false,
      created_at: now,
    });

    pushNotification(store, {
      recipient_role: 'customer',
      recipient_profile_id: req.user!.id,
      title: 'Payment Proof Submitted',
      message: `Your payment proof (UTR: ${cleanUtr}) for ${orderRef} is awaiting admin verification.`,
      type: 'payment',
      reference_id: orderRef,
    });
    pushNotification(store, {
      recipient_role: 'admin',
      recipient_profile_id: null,
      title: 'New Payment Verification Request',
      message: `${customer.full_name} uploaded a payment screenshot for ${orderRef} (${order_type === 'pre_order_full' ? 'Pre-Order' : 'Regular Order'} · ₹${expectedAmount.toFixed(2)} · UTR: ${cleanUtr}).`,
      type: 'payment',
      reference_id: orderRef,
    });

    saveStore(store);
    res.status(201).json({
      submission_id: submissionId,
      order_ref: orderRef,
      status: 'Verification Pending',
      message:
        'Your payment proof has been submitted successfully. Our admin will verify your payment and approve your order shortly.',
    });
  });

  // Private payment proof file access (Admin: any, Customer: own only, Shopkeeper: denied)
  app.get('/api/payment-proofs/:submissionId', requireAuth, (req: AuthRequest, res) => {
    const store = getStore();
    const submission = store.payment_verifications.find((v) => v.id === req.params.submissionId);
    if (!submission) {
      res.status(404).json({ error: 'Payment proof not found.' });
      return;
    }
    const user = req.user!;
    if (user.role === 'shopkeeper') {
      res.status(403).json({ error: 'Shopkeepers cannot access customer payment screenshots.' });
      return;
    }
    if (user.role === 'customer' && submission.customer_profile_id !== user.id) {
      res.status(403).json({ error: 'You can only view your own payment proof.' });
      return;
    }
    const filePath = resolvePaymentProofPath(submission.proof_storage_key);
    if (!filePath) {
      res.status(404).json({ error: 'Stored payment proof file not found.' });
      return;
    }
    res.setHeader('Content-Type', submission.proof_mime_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename="${submission.proof_file_name}"`);
    res.sendFile(filePath);
  });

  // Admin: Payment Settings (UPI QR Code, UPI ID, Display Name, Toggle, Instructions)
  app.get('/api/admin/payment-settings', ...adminOnly, (_req, res) => {
    const store = getStore();
    res.json({
      ...store.upi_settings,
      razorpay_configured: isRazorpayLiveConfigured(),
    });
  });

  app.patch('/api/admin/payment-settings', ...adminOnly, (req, res) => {
    const { enabled, upi_id, display_name, qr_image_url, instructions } = req.body ?? {};
    const store = getStore();
    if (typeof enabled === 'boolean') store.upi_settings.enabled = enabled;
    if (typeof upi_id === 'string') {
      const cleaned = upi_id.trim();
      if (cleaned && !/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(cleaned)) {
        res.status(400).json({ error: 'Enter a valid UPI ID format (for example: shopname@upi or name@okaxis).' });
        return;
      }
      store.upi_settings.upi_id = cleaned;
    }
    if (typeof display_name === 'string' && display_name.trim()) {
      store.upi_settings.display_name = display_name.trim().slice(0, 80);
    }
    if (typeof qr_image_url === 'string') {
      const trimmed = qr_image_url.trim();
      if (trimmed && !isSafeImageUrl(trimmed)) {
        res.status(400).json({ error: 'Upload a valid PNG, JPG, or WEBP QR code image.' });
        return;
      }
      store.upi_settings.qr_image_url = trimmed;
    }
    if (typeof instructions === 'string') {
      store.upi_settings.instructions = instructions.trim().slice(0, 500);
    }
    store.upi_settings.updated_at = new Date().toISOString();
    saveStore(store);
    res.json({
      ...store.upi_settings,
      razorpay_configured: isRazorpayLiveConfigured(),
    });
  });

  // Admin: List payment verification submissions
  app.get('/api/admin/payment-verifications', ...adminOnly, (req, res) => {
    const store = getStore();
    const filter = String(req.query.status || 'all').toLowerCase();
    const all = store.payment_verifications;
    const filtered = all.filter((v) => {
      if (filter === 'pending') return v.status === 'Verification Pending';
      if (filter === 'approved') return v.status === 'Approved';
      if (filter === 'rejected') return v.status === 'Rejected';
      return true;
    });
    res.json({
      submissions: filtered,
      counts: {
        all: all.length,
        pending: all.filter((v) => v.status === 'Verification Pending').length,
        approved: all.filter((v) => v.status === 'Approved').length,
        rejected: all.filter((v) => v.status === 'Rejected').length,
      },
    });
  });

  // Admin: Approve Manual UPI Payment
  app.post('/api/admin/payment-verifications/:id/approve', ...adminOnly, (req: AuthRequest, res) => {
    const store = getStore();
    const submission = store.payment_verifications.find((v) => v.id === req.params.id);
    if (!submission) {
      res.status(404).json({ error: 'Payment submission not found.' });
      return;
    }
    if (submission.status === 'Approved') {
      res.status(409).json({ error: 'This payment has already been approved.' });
      return;
    }
    if (submission.status === 'Rejected') {
      res.status(400).json({ error: 'Rejected submissions cannot be approved. Ask the customer to upload new proof.' });
      return;
    }

    const now = new Date().toISOString();
    const admin = req.user!;

    if (submission.order_type === 'normal_order') {
      const order = store.orders.find((o) => o.id === submission.order_internal_id);
      if (!order) {
        res.status(404).json({ error: 'Linked normal order not found.' });
        return;
      }
      if (order.payment_verified) {
        res.status(409).json({ error: 'This order is already verified and paid.' });
        return;
      }
      // Verify live variant stock before confirming normal order
      for (const item of order.items) {
        if (item.variant_id) {
          const v = store.variants.find((vr) => vr.id === item.variant_id);
          if (!v || v.stock_quantity < item.quantity) {
            res.status(409).json({
              error: `Insufficient stock for ${item.product_name} (${item.pack_size || ''}, Variant #${item.variant_code}). Only ${v?.stock_quantity ?? 0} left.`,
            });
            return;
          }
        } else {
          const prod = store.products.find((p) => p.id === item.product_id);
          if (!prod || prod.stock_quantity < item.quantity) {
            res.status(409).json({
              error: `Insufficient stock for ${item.product_name} (${prod?.stock_quantity ?? 0} available). Restock or reject this payment.`,
            });
            return;
          }
        }
      }
      for (const item of order.items) {
        const prod = store.products.find((p) => p.id === item.product_id)!;
        const v = item.variant_id ? store.variants.find((vr) => vr.id === item.variant_id) : undefined;
        const prev = v ? v.stock_quantity : prod.stock_quantity;
        if (v) {
          v.stock_quantity = Math.max(0, v.stock_quantity - item.quantity);
          if (v.stock_quantity === 0 && v.availability !== 'disabled') v.availability = 'out_of_stock';
          v.updated_at = now;
          syncProductStockFromVariants(store, prod.id);
        } else {
          prod.stock_quantity = Math.max(0, prev - item.quantity);
          if (prod.stock_quantity === 0) prod.availability = 'out_of_stock';
          prod.updated_at = now;
        }
        store.inventory_logs.unshift({
          id: `log-${crypto.randomUUID().slice(0, 8)}`,
          product_id: prod.id,
          product_name: item.variant_code
            ? `${prod.product_name} (${item.pack_size}, Variant #${item.variant_code})`
            : prod.product_name,
          change_type: 'order_deduct',
          quantity_changed: -item.quantity,
          previous_quantity: prev,
          new_quantity: v ? v.stock_quantity : prod.stock_quantity,
          reference_id: order.order_id,
          note: `Deducted after admin approved UPI payment (UTR: ${submission.utr_number})`,
          created_at: now,
        });
        if (prod.stock_quantity <= store.settings.low_stock_threshold) {
          pushNotification(store, {
            recipient_role: 'admin',
            recipient_profile_id: null,
            title: 'Low Stock Alert',
            message: `${prod.product_name} is down to ${prod.stock_quantity} ${prod.unit}.`,
            type: 'stock',
            reference_id: prod.product_code,
          });
        }
      }
      order.payment_status = 'Paid';
      order.payment_verified = true;
      order.order_status = 'Confirmed';
      order.approved_by_admin_id = admin.id;
      order.approved_at = now;
      order.updated_at = now;

      const payRow = store.payments.find(
        (p) => p.transaction_id === submission.utr_number && p.payment_type === 'normal_order'
      );
      if (payRow) {
        payRow.payment_status = 'Approved';
        payRow.verified = true;
        payRow.order_id = order.order_id;
      }

      pushNotification(store, {
        recipient_role: 'customer',
        recipient_profile_id: submission.customer_profile_id,
        title: 'PAYMENT APPROVED — Order Confirmed!',
        message: `Your payment has been successfully verified by our admin. Your order ${order.order_id} is now confirmed and will be prepared shortly.`,
        type: 'order',
        reference_id: order.order_id,
      });
      pushNotification(store, {
        recipient_role: 'shopkeeper',
        recipient_profile_id: null,
        title: 'New Admin-Approved Order',
        message: `Order ${order.order_id} (${order.items.length} item${order.items.length === 1 ? '' : 's'}) is payment-verified and ready for preparation.`,
        type: 'order',
        reference_id: order.order_id,
      });
    } else {
      const pre = store.pre_orders.find((p) => p.id === submission.order_internal_id);
      if (!pre) {
        res.status(404).json({ error: 'Linked pre-order not found.' });
        return;
      }
      if (pre.payment_verified && pre.pre_order_id) {
        res.status(409).json({ error: 'This pre-order is already approved.' });
        return;
      }
      const preCode = pre.pre_order_id || `PRE${store.sequences.pre_order++}`;
      pre.pre_order_id = preCode;
      pre.payment_status = 'Paid';
      pre.payment_verified = true;
      pre.pre_order_status = 'Confirmed';
      pre.approved_by_admin_id = admin.id;
      pre.approved_at = now;
      pre.updated_at = now;
      submission.order_ref = preCode;

      const prod = store.products.find((p) => p.id === pre.product_id);
      if (prod) {
        prod.pre_order_booked_qty = (prod.pre_order_booked_qty || 0) + pre.quantity;
        prod.updated_at = now;
      }

      const payRow = store.payments.find(
        (p) => p.transaction_id === submission.utr_number && p.payment_type === 'pre_order_full'
      );
      if (payRow) {
        payRow.payment_status = 'Approved';
        payRow.verified = true;
        payRow.pre_order_id = preCode;
      }

      pushNotification(store, {
        recipient_role: 'customer',
        recipient_profile_id: submission.customer_profile_id,
        title: 'PAYMENT APPROVED — Order Confirmed!',
        message: `Your payment has been successfully verified by our admin. Your pre-order ${preCode} is now confirmed and will be prepared shortly. Collection date: ${pre.expected_collection_date}.`,
        type: 'preorder',
        reference_id: preCode,
      });
      pushNotification(store, {
        recipient_role: 'shopkeeper',
        recipient_profile_id: null,
        title: 'New Admin-Approved Pre-Order',
        message: `Pre-order ${preCode} (${pre.variant_code ? `Variant #${pre.variant_code} ` : ''}${pre.product_name} ${pre.pack_size || ''} × ${pre.quantity}) is fully paid and approved for preparation.`,
        type: 'preorder',
        reference_id: preCode,
      });
    }

    submission.status = 'Approved';
    submission.reviewed_by_admin_id = admin.id;
    submission.reviewed_by_admin_name = admin.full_name;
    submission.reviewed_at = now;
    submission.history.push({
      action: 'approved',
      actor_id: admin.id,
      actor_role: 'admin',
      actor_name: admin.full_name,
      note: 'Payment verified against bank/UPI account and approved.',
      timestamp: now,
    });

    saveStore(store);
    res.json({ submission });
  });

  // Admin: Reject Manual UPI Payment
  app.post('/api/admin/payment-verifications/:id/reject', ...adminOnly, (req: AuthRequest, res) => {
    const { rejection_reason } = req.body ?? {};
    if (!isNonEmpty(rejection_reason)) {
      res.status(400).json({ error: 'Please provide a rejection reason for the customer.' });
      return;
    }
    const store = getStore();
    const submission = store.payment_verifications.find((v) => v.id === req.params.id);
    if (!submission) {
      res.status(404).json({ error: 'Payment submission not found.' });
      return;
    }
    if (submission.status === 'Approved') {
      res.status(409).json({ error: 'Approved payments cannot be rejected. Use refund if needed.' });
      return;
    }
    if (submission.status === 'Rejected') {
      res.status(409).json({ error: 'This submission has already been rejected.' });
      return;
    }

    const now = new Date().toISOString();
    const admin = req.user!;
    const reason = rejection_reason.trim().slice(0, 300);

    submission.status = 'Rejected';
    submission.rejection_reason = reason;
    submission.reviewed_by_admin_id = admin.id;
    submission.reviewed_by_admin_name = admin.full_name;
    submission.reviewed_at = now;
    submission.history.push({
      action: 'rejected',
      actor_id: admin.id,
      actor_role: 'admin',
      actor_name: admin.full_name,
      note: `Rejected: ${reason}`,
      timestamp: now,
    });

    if (submission.order_type === 'normal_order') {
      const order = store.orders.find((o) => o.id === submission.order_internal_id);
      if (order) {
        order.payment_status = 'Rejected';
        order.order_status = 'Payment Rejected';
        order.payment_verified = false;
        order.payment_rejection_reason = reason;
        order.updated_at = now;
      }
      const payRow = store.payments.find(
        (p) => p.transaction_id === submission.utr_number && p.payment_type === 'normal_order'
      );
      if (payRow) payRow.payment_status = 'Rejected';
    } else {
      const pre = store.pre_orders.find((p) => p.id === submission.order_internal_id);
      if (pre) {
        pre.payment_status = 'Rejected';
        pre.pre_order_status = 'Payment Rejected';
        pre.payment_verified = false;
        pre.pre_order_id = null;
        pre.payment_rejection_reason = reason;
        pre.updated_at = now;
      }
      const payRow = store.payments.find(
        (p) => p.transaction_id === submission.utr_number && p.payment_type === 'pre_order_full'
      );
      if (payRow) payRow.payment_status = 'Rejected';
    }

    pushNotification(store, {
      recipient_role: 'customer',
      recipient_profile_id: submission.customer_profile_id,
      title: 'Payment Rejected',
      message: `Your payment proof for ${submission.order_ref} (UTR: ${submission.utr_number}) was rejected. Reason: ${reason}. You may upload corrected proof.`,
      type: 'payment',
      reference_id: submission.order_ref,
    });

    saveStore(store);
    res.json({ submission });
  });

  // Categories CRUD
  app.get('/api/admin/categories', ...adminOnly, (_req, res) => {
    res.json(getStore().categories);
  });

  app.post('/api/admin/categories', ...adminOnly, (req, res) => {
    const { category_name, description, status } = req.body ?? {};
    if (!isNonEmpty(category_name)) {
      res.status(400).json({ error: 'Category name is required.' });
      return;
    }
    const store = getStore();
    if (store.categories.some((c) => c.category_name.toLowerCase() === category_name.trim().toLowerCase())) {
      res.status(409).json({ error: 'Category already exists.' });
      return;
    }
    const cat = {
      id: `cat-${store.sequences.category++}`,
      category_name: category_name.trim(),
      description: typeof description === 'string' ? description.trim() : '',
      status: status === 'inactive' ? ('inactive' as const) : ('active' as const),
      created_at: new Date().toISOString(),
    };
    store.categories.push(cat);
    saveStore(store);
    res.status(201).json(cat);
  });

  app.patch('/api/admin/categories/:id', ...adminOnly, (req, res) => {
    const store = getStore();
    const cat = store.categories.find((c) => c.id === req.params.id);
    if (!cat) {
      res.status(404).json({ error: 'Category not found.' });
      return;
    }
    const { category_name, description, status } = req.body ?? {};
    if (isNonEmpty(category_name)) cat.category_name = category_name.trim();
    if (typeof description === 'string') cat.description = description.trim();
    if (status === 'active' || status === 'inactive') cat.status = status;
    saveStore(store);
    res.json(cat);
  });

  app.delete('/api/admin/categories/:id', ...adminOnly, (req, res) => {
    const store = getStore();
    if (store.products.some((p) => p.category_id === req.params.id)) {
      res.status(409).json({ error: 'Cannot delete a category that still has products assigned.' });
      return;
    }
    store.categories = store.categories.filter((c) => c.id !== req.params.id);
    saveStore(store);
    res.json({ ok: true });
  });

  // Products CRUD
  app.get('/api/admin/products', ...adminOnly, (_req, res) => {
    const store = getStore();
    res.json(store.products.map((p) => attachVariants(store, p)));
  });

  // Admin: Product Variant CRUD (Permanent unique server-generated Variant IDs)
  app.get('/api/admin/products/:productId/variants', ...adminOnly, (req, res) => {
    const store = getStore();
    const product = store.products.find((p) => p.id === req.params.productId);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    res.json(
      store.variants
        .filter((v) => v.product_id === product.id)
        .sort((a, b) => a.variant_code - b.variant_code)
    );
  });

  app.post('/api/admin/products/:productId/variants', ...adminOnly, (req, res) => {
    const store = getStore();
    const product = store.products.find((p) => p.id === req.params.productId);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const body = req.body ?? {};
    if (!isNonEmpty(body.pack_size)) {
      res.status(400).json({ error: 'Pack size label is required (e.g., 100 g, 250 g, 500 g, 1 kg).' });
      return;
    }
    const packSize = body.pack_size.trim().slice(0, 40);
    const dupPack = store.variants.find(
      (v) =>
        v.product_id === product.id &&
        v.pack_size.trim().toLowerCase() === packSize.toLowerCase()
    );
    if (dupPack) {
      res.status(409).json({
        error: `A "${packSize}" variant already exists for ${product.product_name} (Variant #${dupPack.variant_code}).`,
      });
      return;
    }
    const price = parsePositiveNumber(body.price);
    const stock = Number(body.stock_quantity);
    if (!price || !Number.isFinite(stock) || stock < 0) {
      res.status(400).json({ error: 'Provide a valid positive price and non-negative stock quantity.' });
      return;
    }
    const unit: SellingUnit = VALID_UNITS.includes(body.unit) ? body.unit : product.unit;
    const imageUrl = typeof body.image_url === 'string' ? body.image_url.trim() : product.image_url || '';
    if (!isSafeImageUrl(imageUrl)) {
      res.status(400).json({ error: 'Unsupported variant image URL format.' });
      return;
    }
    // Always generate globally unique sequential Variant ID strictly server-side
    const variantCode = store.sequences.variant++;
    const now = new Date().toISOString();
    const cleanStock = Math.floor(stock);
    const variant: ProductVariant = {
      id: `var-${variantCode}`,
      variant_code: variantCode,
      product_id: product.id,
      pack_size: packSize,
      unit,
      price: roundMoney(price),
      pre_order_price: roundMoney(parsePositiveNumber(body.pre_order_price) ?? price),
      stock_quantity: cleanStock,
      availability:
        body.availability === 'disabled'
          ? 'disabled'
          : cleanStock > 0
          ? 'available'
          : 'out_of_stock',
      image_url: imageUrl,
      created_at: now,
      updated_at: now,
    };
    store.variants.push(variant);
    syncProductStockFromVariants(store, product.id);
    saveStore(store);
    res.status(201).json(variant);
  });

  app.patch('/api/admin/variants/:variantId', ...adminOnly, (req, res) => {
    const store = getStore();
    const variant = store.variants.find((v) => v.id === req.params.variantId);
    if (!variant) {
      res.status(404).json({ error: 'Product variant not found.' });
      return;
    }
    const body = req.body ?? {};
    // Strictly never allow modifying id, variant_code, or product_id
    if (isNonEmpty(body.pack_size)) {
      const nextPack = body.pack_size.trim().slice(0, 40);
      const dupPack = store.variants.find(
        (v) =>
          v.id !== variant.id &&
          v.product_id === variant.product_id &&
          v.pack_size.trim().toLowerCase() === nextPack.toLowerCase()
      );
      if (dupPack) {
        res.status(409).json({
          error: `Pack size "${nextPack}" already exists on Variant #${dupPack.variant_code}.`,
        });
        return;
      }
      variant.pack_size = nextPack;
    }
    if (VALID_UNITS.includes(body.unit)) variant.unit = body.unit;
    if (body.price !== undefined) {
      const p = parsePositiveNumber(body.price);
      if (!p) {
        res.status(400).json({ error: 'Price must be greater than zero.' });
        return;
      }
      variant.price = roundMoney(p);
    }
    if (body.pre_order_price !== undefined) {
      const pp = parsePositiveNumber(body.pre_order_price);
      if (pp) variant.pre_order_price = roundMoney(pp);
    }
    if (body.stock_quantity !== undefined) {
      const s = Number(body.stock_quantity);
      if (!Number.isFinite(s) || s < 0) {
        res.status(400).json({ error: 'Stock quantity cannot be negative.' });
        return;
      }
      variant.stock_quantity = Math.floor(s);
    }
    if (typeof body.image_url === 'string') {
      if (!isSafeImageUrl(body.image_url)) {
        res.status(400).json({ error: 'Unsupported image URL.' });
        return;
      }
      variant.image_url = body.image_url.trim();
    }
    if (['available', 'out_of_stock', 'disabled'].includes(body.availability)) {
      variant.availability = body.availability;
    } else if (variant.availability !== 'disabled') {
      variant.availability = variant.stock_quantity > 0 ? 'available' : 'out_of_stock';
    }
    variant.updated_at = new Date().toISOString();
    syncProductStockFromVariants(store, variant.product_id);
    saveStore(store);
    res.json(variant);
  });

  app.delete('/api/admin/variants/:variantId', ...adminOnly, (req, res) => {
    const store = getStore();
    const variant = store.variants.find((v) => v.id === req.params.variantId);
    if (!variant) {
      res.status(404).json({ error: 'Product variant not found.' });
      return;
    }
    const usedInHistory =
      store.orders.some((o) => o.items.some((i) => i.variant_id === variant.id)) ||
      store.pre_orders.some((p) => p.variant_id === variant.id);
    if (usedInHistory) {
      // Preserve historical order references by disabling instead of deleting
      variant.availability = 'disabled';
      variant.updated_at = new Date().toISOString();
      syncProductStockFromVariants(store, variant.product_id);
      saveStore(store);
      res.json({ ok: true, disabled: true });
      return;
    }
    store.variants = store.variants.filter((v) => v.id !== variant.id);
    syncProductStockFromVariants(store, variant.product_id);
    saveStore(store);
    res.json({ ok: true, deleted: true });
  });

  app.post('/api/admin/products', ...adminOnly, (req, res) => {
    const body = req.body ?? {};
    if (!isNonEmpty(body.product_name) || !isNonEmpty(body.category_id)) {
      res.status(400).json({ error: 'Product name and category are required.' });
      return;
    }
    const price = parsePositiveNumber(body.price);
    const stock = Number(body.stock_quantity);
    if (!price || !Number.isFinite(stock) || stock < 0) {
      res.status(400).json({ error: 'Provide a valid price and non-negative stock quantity.' });
      return;
    }
    if (!VALID_UNITS.includes(body.unit)) {
      res.status(400).json({ error: 'Select a valid selling unit.' });
      return;
    }
    const imageUrl = typeof body.image_url === 'string' ? body.image_url.trim() : '';
    if (!isSafeImageUrl(imageUrl)) {
      res.status(400).json({ error: 'Unsupported image URL format.' });
      return;
    }
    const store = getStore();
    const num = store.sequences.product++;
    const now = new Date().toISOString();
    const product = {
      id: `prd-${num}`,
      product_code: `PRD${num}`,
      product_name: body.product_name.trim(),
      category_id: body.category_id,
      image_url: imageUrl,
      description: typeof body.description === 'string' ? body.description.trim() : '',
      price: roundMoney(price),
      unit: body.unit as SellingUnit,
      stock_quantity: Math.floor(stock),
      availability:
        body.availability === 'disabled'
          ? ('disabled' as const)
          : Math.floor(stock) > 0
          ? ('available' as const)
          : ('out_of_stock' as const),
      featured: Boolean(body.featured),
      seasonal: Boolean(body.seasonal),
      offer_label: typeof body.offer_label === 'string' ? body.offer_label.trim().slice(0, 40) : '',
      pre_order_enabled: Boolean(body.pre_order_enabled),
      pre_order_price: roundMoney(parsePositiveNumber(body.pre_order_price) ?? price),
      pre_order_expected_date:
        typeof body.pre_order_expected_date === 'string' && body.pre_order_expected_date
          ? body.pre_order_expected_date
          : new Date(Date.now() + 86400000 * 3).toISOString().slice(0, 10),
      pre_order_min_qty: Math.max(1, Math.floor(Number(body.pre_order_min_qty) || 1)),
      pre_order_max_qty: Math.max(1, Math.floor(Number(body.pre_order_max_qty) || 20)),
      pre_order_window_start:
        typeof body.pre_order_window_start === 'string' && body.pre_order_window_start
          ? body.pre_order_window_start
          : new Date().toISOString().slice(0, 10),
      pre_order_window_end:
        typeof body.pre_order_window_end === 'string' && body.pre_order_window_end
          ? body.pre_order_window_end
          : new Date(Date.now() + 86400000 * 14).toISOString().slice(0, 10),
      pre_order_booked_qty: 0,
      created_at: now,
      updated_at: now,
    };
    store.products.unshift(product);
    // Automatically create the initial permanent variant for every new vegetable
    const initialVariantCode = store.sequences.variant++;
    store.variants.push({
      id: `var-${initialVariantCode}`,
      variant_code: initialVariantCode,
      product_id: product.id,
      pack_size: product.unit === 'KG' ? '1 kg' : `1 ${product.unit}`,
      unit: product.unit,
      price: product.price,
      pre_order_price: product.pre_order_price,
      stock_quantity: product.stock_quantity,
      availability: product.availability,
      image_url: product.image_url,
      created_at: now,
      updated_at: now,
    });
    store.inventory_logs.unshift({
      id: `log-${crypto.randomUUID().slice(0, 8)}`,
      product_id: product.id,
      product_name: `${product.product_name} (Variant #${initialVariantCode})`,
      change_type: 'manual_set',
      quantity_changed: product.stock_quantity,
      previous_quantity: 0,
      new_quantity: product.stock_quantity,
      reference_id: product.product_code,
      note: 'Initial product creation stock',
      created_at: now,
    });
    saveStore(store);
    res.status(201).json(attachVariants(store, product));
  });

  app.patch('/api/admin/products/:id', ...adminOnly, (req, res) => {
    const store = getStore();
    const product = store.products.find((p) => p.id === req.params.id);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const body = req.body ?? {};
    const prevStock = product.stock_quantity;
    if (isNonEmpty(body.product_name)) product.product_name = body.product_name.trim();
    if (isNonEmpty(body.category_id)) product.category_id = body.category_id;
    if (typeof body.description === 'string') product.description = body.description.trim();
    if (typeof body.image_url === 'string') {
      if (!isSafeImageUrl(body.image_url)) {
        res.status(400).json({ error: 'Unsupported image URL.' });
        return;
      }
      product.image_url = body.image_url.trim();
    }
    if (body.price !== undefined) {
      const p = parsePositiveNumber(body.price);
      if (p) product.price = roundMoney(p);
    }
    if (VALID_UNITS.includes(body.unit)) product.unit = body.unit;
    if (body.stock_quantity !== undefined) {
      const s = Math.max(0, Math.floor(Number(body.stock_quantity)));
      if (Number.isFinite(s)) product.stock_quantity = s;
    }
    if (['available', 'out_of_stock', 'disabled'].includes(body.availability)) {
      product.availability = body.availability;
    } else if (product.availability !== 'disabled') {
      product.availability = product.stock_quantity > 0 ? 'available' : 'out_of_stock';
    }
    if (typeof body.featured === 'boolean') product.featured = body.featured;
    if (typeof body.seasonal === 'boolean') product.seasonal = body.seasonal;
    if (typeof body.offer_label === 'string') product.offer_label = body.offer_label.trim().slice(0, 40);
    if (typeof body.pre_order_enabled === 'boolean') product.pre_order_enabled = body.pre_order_enabled;
    if (body.pre_order_price !== undefined) {
      const pp = parsePositiveNumber(body.pre_order_price);
      if (pp) product.pre_order_price = roundMoney(pp);
    }
    if (typeof body.pre_order_expected_date === 'string') product.pre_order_expected_date = body.pre_order_expected_date;
    if (body.pre_order_min_qty !== undefined) product.pre_order_min_qty = Math.max(1, Math.floor(Number(body.pre_order_min_qty) || 1));
    if (body.pre_order_max_qty !== undefined) product.pre_order_max_qty = Math.max(product.pre_order_min_qty, Math.floor(Number(body.pre_order_max_qty) || 1));
    if (typeof body.pre_order_window_start === 'string') product.pre_order_window_start = body.pre_order_window_start;
    if (typeof body.pre_order_window_end === 'string') product.pre_order_window_end = body.pre_order_window_end;

    product.updated_at = new Date().toISOString();
    if (product.stock_quantity !== prevStock) {
      store.inventory_logs.unshift({
        id: `log-${crypto.randomUUID().slice(0, 8)}`,
        product_id: product.id,
        product_name: product.product_name,
        change_type: 'manual_set',
        quantity_changed: product.stock_quantity - prevStock,
        previous_quantity: prevStock,
        new_quantity: product.stock_quantity,
        reference_id: 'ADMIN-EDIT',
        note: 'Stock adjusted via product editor',
        created_at: product.updated_at,
      });
    }
    saveStore(store);
    res.json(product);
  });

  app.delete('/api/admin/products/:id', ...adminOnly, (req, res) => {
    const store = getStore();
    store.products = store.products.filter((p) => p.id !== req.params.id);
    saveStore(store);
    res.json({ ok: true });
  });

  // Inventory logs & manual adjustment
  app.get('/api/admin/inventory', ...adminOnly, (_req, res) => {
    const store = getStore();
    res.json({
      products: store.products,
      logs: store.inventory_logs.slice(0, 200),
      low_stock_threshold: store.settings.low_stock_threshold,
    });
  });

  app.post('/api/admin/inventory/adjust', ...adminOnly, (req, res) => {
    const { product_id, mode, quantity, note } = req.body ?? {};
    const qty = Number(quantity);
    if (!isNonEmpty(product_id) || !Number.isFinite(qty) || qty < 0) {
      res.status(400).json({ error: 'Provide a valid product and quantity.' });
      return;
    }
    const store = getStore();
    const product = store.products.find((p) => p.id === product_id);
    if (!product) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }
    const prev = product.stock_quantity;
    let nextQty = prev;
    let changeType: 'manual_add' | 'manual_deduct' | 'manual_set' = 'manual_set';
    if (mode === 'add') {
      nextQty = prev + Math.floor(qty);
      changeType = 'manual_add';
    } else if (mode === 'deduct') {
      nextQty = Math.max(0, prev - Math.floor(qty));
      changeType = 'manual_deduct';
    } else {
      nextQty = Math.floor(qty);
      changeType = 'manual_set';
    }
    product.stock_quantity = nextQty;
    if (product.availability !== 'disabled') {
      product.availability = nextQty > 0 ? 'available' : 'out_of_stock';
    }
    product.updated_at = new Date().toISOString();
    const log = {
      id: `log-${crypto.randomUUID().slice(0, 8)}`,
      product_id: product.id,
      product_name: product.product_name,
      change_type: changeType,
      quantity_changed: nextQty - prev,
      previous_quantity: prev,
      new_quantity: nextQty,
      reference_id: 'MANUAL-STOCK',
      note: typeof note === 'string' && note.trim() ? note.trim() : 'Manual inventory adjustment',
      created_at: product.updated_at,
    };
    store.inventory_logs.unshift(log);
    saveStore(store);
    res.json({ product, log });
  });

  // Admin Orders
  app.get('/api/admin/orders', ...adminOnly, (_req, res) => {
    res.json(getStore().orders);
  });

  app.patch('/api/admin/orders/:id', ...adminOnly, (req, res) => {
    const { action } = req.body ?? {};
    const store = getStore();
    const order = store.orders.find((o) => o.id === req.params.id);
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }
    const now = new Date().toISOString();
    if (action === 'cancel' && order.order_status !== 'Completed') {
      order.order_status = 'Cancelled';
      // Restock items if order had been verified/deducted
      if (order.payment_verified) {
        for (const item of order.items) {
          const prod = store.products.find((p) => p.id === item.product_id);
          const v = item.variant_id ? store.variants.find((vr) => vr.id === item.variant_id) : undefined;
          if (prod) {
            const prev = v ? v.stock_quantity : prod.stock_quantity;
            if (v) {
              v.stock_quantity += item.quantity;
              if (v.availability === 'out_of_stock') v.availability = 'available';
              v.updated_at = now;
              syncProductStockFromVariants(store, prod.id);
            } else {
              prod.stock_quantity += item.quantity;
              if (prod.availability === 'out_of_stock') prod.availability = 'available';
            }
            store.inventory_logs.unshift({
              id: `log-${crypto.randomUUID().slice(0, 8)}`,
              product_id: prod.id,
              product_name: item.variant_code
                ? `${prod.product_name} (${item.pack_size}, Variant #${item.variant_code})`
                : prod.product_name,
              change_type: 'order_restock',
              quantity_changed: item.quantity,
              previous_quantity: prev,
              new_quantity: v ? v.stock_quantity : prod.stock_quantity,
              reference_id: order.order_id || order.id,
              note: `Restocked from cancelled order ${order.order_id}`,
              created_at: now,
            });
          }
        }
      }
      pushNotification(store, {
        recipient_role: 'shopkeeper',
        recipient_profile_id: null,
        title: 'Order Cancelled',
        message: `Order ${order.order_id || order.razorpay_order_id} was cancelled by Admin.`,
        type: 'order',
        reference_id: order.order_id || order.id,
      });
    } else if (action === 'refund' && isPaidStatus(order.payment_status)) {
      order.payment_status = 'Refunded';
      order.order_status = 'Cancelled';
      const pay = store.payments.find((p) => p.order_id === order.order_id);
      if (pay) pay.payment_status = 'Refunded';
    } else {
      res.status(400).json({ error: 'Unsupported action for current order state.' });
      return;
    }
    order.updated_at = now;
    saveStore(store);
    res.json({ order });
  });

  // Admin Pre-Orders
  app.get('/api/admin/preorders', ...adminOnly, (_req, res) => {
    res.json(getStore().pre_orders);
  });

  app.patch('/api/admin/preorders/:id', ...adminOnly, (req, res) => {
    const { action, expected_collection_date, status } = req.body ?? {};
    const store = getStore();
    const pre = store.pre_orders.find((p) => p.id === req.params.id);
    if (!pre) {
      res.status(404).json({ error: 'Pre-order not found.' });
      return;
    }
    const now = new Date().toISOString();
    if (typeof expected_collection_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(expected_collection_date)) {
      pre.expected_collection_date = expected_collection_date;
    }
    if (action === 'cancel' && pre.pre_order_status !== 'Completed') {
      pre.pre_order_status = 'Cancelled';
      const prod = store.products.find((p) => p.id === pre.product_id);
      if (prod && pre.payment_verified) {
        prod.pre_order_booked_qty = Math.max(0, (prod.pre_order_booked_qty || 0) - pre.quantity);
      }
    } else if (action === 'refund' && isPaidStatus(pre.payment_status)) {
      pre.payment_status = 'Refunded';
      pre.pre_order_status = 'Cancelled';
      const pay = store.payments.find((p) => p.pre_order_id === pre.pre_order_id);
      if (pay) pay.payment_status = 'Refunded';
    } else if (status) {
      if (
        ['Confirmed', 'Preparing', 'Ready for Pickup', 'Completed'].includes(status) &&
        (!pre.payment_verified || !isPaidStatus(pre.payment_status) || !pre.pre_order_id)
      ) {
        res.status(403).json({
          error: 'Only fully paid, admin-approved pre-orders can be confirmed or prepared.',
        });
        return;
      }
      pre.pre_order_status = status as PreOrderStatus;
    }
    pre.updated_at = now;
    saveStore(store);
    res.json({ pre_order: pre });
  });

  // Customers Management
  app.get('/api/admin/customers', ...adminOnly, (_req, res) => {
    const store = getStore();
    const list = store.customers.map((c) => {
      const profile = store.profiles.find((p) => p.id === c.profile_id);
      return {
        ...c,
        status: profile?.status ?? c.status,
        orders: store.orders.filter((o) => o.customer_id === c.customer_id),
        pre_orders: store.pre_orders.filter((p) => p.customer_id === c.customer_id),
      };
    });
    res.json(list);
  });

  app.patch('/api/admin/customers/:id/status', ...adminOnly, (req, res) => {
    const { status } = req.body ?? {};
    if (status !== 'active' && status !== 'inactive') {
      res.status(400).json({ error: 'Invalid status.' });
      return;
    }
    const store = getStore();
    const cust = store.customers.find((c) => c.id === req.params.id);
    if (!cust) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }
    cust.status = status;
    const profile = store.profiles.find((p) => p.id === cust.profile_id);
    if (profile) profile.status = status;
    saveStore(store);
    res.json({ customer: cust });
  });

  // Shopkeepers Management
  app.get('/api/admin/shopkeepers', ...adminOnly, (_req, res) => {
    const store = getStore();
    const list = store.shopkeepers.map((s) => {
      const profile = store.profiles.find((p) => p.id === s.profile_id);
      const ordersProcessed =
        store.orders.filter((o) => o.processed_by_shopkeeper_id === s.shopkeeper_id).length +
        store.pre_orders.filter((p) => p.processed_by_shopkeeper_id === s.shopkeeper_id).length;
      return { ...s, status: profile?.status ?? s.status, orders_processed: ordersProcessed };
    });
    res.json(list);
  });

  app.post('/api/admin/shopkeepers', ...adminOnly, (req, res) => {
    const { full_name, email, mobile_number, password } = req.body ?? {};
    if (!isNonEmpty(full_name) || !isValidEmail(email) || typeof password !== 'string' || password.length < 6) {
      res.status(400).json({ error: 'Name, valid email, and password (min 6 chars) are required.' });
      return;
    }
    const store = getStore();
    const normalizedEmail = email.trim().toLowerCase();
    if (store.profiles.some((p) => p.email === normalizedEmail)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    const now = new Date().toISOString();
    const profileId = `prof-shop-${crypto.randomUUID().slice(0, 8)}`;
    const code = `SHP${store.sequences.shopkeeper++}`;
    store.profiles.push({
      id: profileId,
      full_name: full_name.trim(),
      email: normalizedEmail,
      mobile_number: typeof mobile_number === 'string' && mobile_number.trim() ? mobile_number.trim() : '',
      role: 'shopkeeper',
      status: 'active',
      password_hash: hashPassword(password),
      created_at: now,
    });
    const record = {
      id: `shop-${crypto.randomUUID().slice(0, 8)}`,
      profile_id: profileId,
      shopkeeper_id: code,
      full_name: full_name.trim(),
      email: normalizedEmail,
      mobile_number: typeof mobile_number === 'string' && mobile_number.trim() ? mobile_number.trim() : '',
      status: 'active' as const,
      orders_processed: 0,
      created_at: now,
    };
    store.shopkeepers.unshift(record);
    saveStore(store);
    res.status(201).json(record);
  });

  app.patch('/api/admin/shopkeepers/:id/status', ...adminOnly, (req, res) => {
    const { status } = req.body ?? {};
    if (status !== 'active' && status !== 'inactive') {
      res.status(400).json({ error: 'Invalid status.' });
      return;
    }
    const store = getStore();
    const shop = store.shopkeepers.find((s) => s.id === req.params.id);
    if (!shop) {
      res.status(404).json({ error: 'Shopkeeper not found.' });
      return;
    }
    shop.status = status;
    const profile = store.profiles.find((p) => p.id === shop.profile_id);
    if (profile) profile.status = status;
    saveStore(store);
    res.json({ shopkeeper: shop });
  });

  // Payments & Reports & Settings
  app.get('/api/admin/payments', ...adminOnly, (_req, res) => {
    res.json(getStore().payments);
  });

  app.get('/api/admin/reports', ...adminOnly, (_req, res) => {
    const store = getStore();
    const normalOrders = store.orders.filter((o) => o.payment_verified);
    const preOrders = store.pre_orders.filter((p) => p.payment_verified && p.pre_order_id);

    const productSalesMap = new Map<string, { product_name: string; unit: string; normal_qty: number; preorder_qty: number; revenue: number }>();
    for (const p of store.products) {
      productSalesMap.set(p.id, {
        product_name: p.product_name,
        unit: p.unit,
        normal_qty: 0,
        preorder_qty: 0,
        revenue: 0,
      });
    }
    for (const o of normalOrders) {
      if (!isPaidStatus(o.payment_status)) continue;
      for (const item of o.items) {
        const entry = productSalesMap.get(item.product_id) || {
          product_name: item.product_name,
          unit: item.unit,
          normal_qty: 0,
          preorder_qty: 0,
          revenue: 0,
        };
        entry.normal_qty += item.quantity;
        entry.revenue = roundMoney(entry.revenue + item.subtotal);
        productSalesMap.set(item.product_id, entry);
      }
    }
    for (const p of preOrders) {
      if (!isPaidStatus(p.payment_status)) continue;
      const entry = productSalesMap.get(p.product_id) || {
        product_name: p.product_name,
        unit: p.unit,
        normal_qty: 0,
        preorder_qty: 0,
        revenue: 0,
      };
      entry.preorder_qty += p.quantity;
      entry.revenue = roundMoney(entry.revenue + p.total_amount);
      productSalesMap.set(p.product_id, entry);
    }

    res.json({
      normal_orders: normalOrders,
      pre_orders: preOrders,
      product_sales: Array.from(productSalesMap.values()),
      inventory: store.products,
      payments: store.payments,
      customers: store.customers,
    });
  });

  app.get('/api/admin/settings', ...adminOnly, (_req, res) => {
    const store = getStore();
    res.json({
      ...store.settings,
      razorpay_configured: isRazorpayLiveConfigured(),
      razorpay_key_id_present: Boolean(getRazorpayKeyId()),
    });
  });

  app.patch('/api/admin/settings', ...adminOnly, (req, res) => {
    const store = getStore();
    const { store_name, contact_phone, contact_email, store_address, pickup_hours, low_stock_threshold } =
      req.body ?? {};
    if (isNonEmpty(store_name)) store.settings.store_name = store_name.trim();
    if (typeof contact_phone === 'string') store.settings.contact_phone = contact_phone.trim();
    if (typeof contact_email === 'string') store.settings.contact_email = contact_email.trim();
    if (typeof store_address === 'string') store.settings.store_address = store_address.trim();
    if (typeof pickup_hours === 'string') store.settings.pickup_hours = pickup_hours.trim();
    if (low_stock_threshold !== undefined) {
      const th = Math.max(1, Math.floor(Number(low_stock_threshold) || 15));
      store.settings.low_stock_threshold = th;
    }
    saveStore(store);
    res.json({
      ...store.settings,
      razorpay_configured: isRazorpayLiveConfigured(),
    });
  });

  // =========================================================================
  // VITE / STATIC SERVING
  // =========================================================================
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (req, res) => {
        if (req.path.startsWith('/api/')) {
          res.status(404).json({ error: 'API route not found.' });
          return;
        }
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Sree Fresh Cuts server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

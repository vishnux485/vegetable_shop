import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  Category,
  CustomerRecord,
  InventoryLog,
  ManualUpiSettings,
  NotificationItem,
  Order,
  PaymentRecord,
  PaymentVerificationSubmission,
  PreOrder,
  Product,
  ProductVariant,
  Profile,
  SellingUnit,
  ShopkeeperRecord,
  StoreSettings,
  UserRole,
} from '../src/types.ts';

export interface StoredProfile extends Profile {
  password_hash: string;
}

export interface StoreSchema {
  profiles: StoredProfile[];
  customers: CustomerRecord[];
  shopkeepers: ShopkeeperRecord[];
  categories: Category[];
  products: Product[];
  variants: ProductVariant[];
  orders: Order[];
  pre_orders: PreOrder[];
  payments: PaymentRecord[];
  payment_verifications: PaymentVerificationSubmission[];
  inventory_logs: InventoryLog[];
  notifications: NotificationItem[];
  settings: Omit<StoreSettings, 'razorpay_configured'>;
  upi_settings: ManualUpiSettings;
  sequences: {
    customer: number;
    shopkeeper: number;
    order: number;
    pre_order: number;
    product: number;
    variant: number;
    category: number;
  };
}

const IS_SERVERLESS = Boolean(
  process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.LAMBDA_TASK_ROOT
);
const BUNDLED_DATA_DIR = path.resolve(process.cwd(), 'data');
const BUNDLED_DATA_FILE = path.join(BUNDLED_DATA_DIR, 'store.json');
const DATA_DIR = IS_SERVERLESS ? path.join('/tmp', 'freshharvest-data') : BUNDLED_DATA_DIR;
const DATA_FILE = path.join(DATA_DIR, 'store.json');
const PROOFS_DIR = path.join(DATA_DIR, 'payment-proofs');

export const defaultUpiSettings = (): ManualUpiSettings => ({
  enabled: true,
  upi_id: '',
  display_name: 'FreshHarvest Market',
  qr_image_url: '',
  instructions:
    'Scan the QR code using Google Pay, PhonePe, Paytm, or any UPI app. Pay the exact order amount, then enter your 12-digit UTR number and upload the confirmation screenshot.',
  updated_at: new Date().toISOString(),
});

const ALLOWED_PROOF_MIMES: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'application/pdf': '.pdf',
};

export const savePaymentProofFile = (
  dataUrl: string,
  mimeType: string
): { storageKey: string; sizeBytes: number; normalizedMime: string } => {
  const mime = (mimeType || '').toLowerCase().trim();
  const ext = ALLOWED_PROOF_MIMES[mime];
  if (!ext) {
    throw new Error('Only JPG, JPEG, PNG, and PDF payment proofs are allowed.');
  }
  const match = dataUrl.match(/^data:([a-zA-Z0-9/+.-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    throw new Error('Invalid payment proof file encoding.');
  }
  const declaredMime = match[1].toLowerCase();
  if (!ALLOWED_PROOF_MIMES[declaredMime]) {
    throw new Error('Unsupported file content type for payment proof.');
  }
  const buf = Buffer.from(match[2], 'base64');
  if (buf.length === 0 || buf.length > 5 * 1024 * 1024) {
    throw new Error('Payment proof file must be between 1 byte and 5 MB.');
  }
  if (!fs.existsSync(PROOFS_DIR)) {
    fs.mkdirSync(PROOFS_DIR, { recursive: true });
  }
  const storageKey = `proof_${crypto.randomUUID()}${ext}`;
  const target = path.resolve(PROOFS_DIR, storageKey);
  if (!target.startsWith(PROOFS_DIR + path.sep)) {
    throw new Error('Invalid storage path.');
  }
  fs.writeFileSync(target, buf);
  return {
    storageKey,
    sizeBytes: buf.length,
    normalizedMime: declaredMime === 'image/jpg' ? 'image/jpeg' : declaredMime,
  };
};

export const resolvePaymentProofPath = (storageKey: string): string | null => {
  if (!storageKey || !/^proof_[a-f0-9-]+\.(jpg|png|pdf)$/i.test(storageKey)) {
    return null;
  }
  const resolved = path.resolve(PROOFS_DIR, storageKey);
  if (!resolved.startsWith(PROOFS_DIR + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolved)) {
    return null;
  }
  return resolved;
};

// Session signing secret: uses env var when present, ephemeral in-memory key otherwise
const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
// Ephemeral secret used ONLY for HMAC-SHA256 verification of the server-side Test Mode simulator
const TEST_GATEWAY_SECRET = crypto.randomBytes(32).toString('hex');

export const isRazorpayLiveConfigured = (): boolean => {
  return Boolean(process.env.RAZORPAY_KEY_ID?.trim() && process.env.RAZORPAY_KEY_SECRET?.trim());
};

export const getRazorpayKeyId = (): string | null => {
  return process.env.RAZORPAY_KEY_ID?.trim() || null;
};

export const hashPassword = (password: string): string => {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
};

export const verifyPassword = (password: string, storedHash: string): boolean => {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const stored = Buffer.from(keyHex, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
};

export interface TokenPayload {
  sub: string;
  role: UserRole;
  exp: number;
}

export const signSessionToken = (profileId: string, role: UserRole): string => {
  const payload: TokenPayload = {
    sub: profileId,
    role,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7, // 7 days
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
};

export const verifySessionToken = (token: string): TokenPayload | null => {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload;
    if (!parsed.sub || !parsed.role || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
};

export const signGatewayPayment = (
  razorpayOrderId: string,
  razorpayPaymentId: string,
  gatewayMode: 'live' | 'test_simulator'
): string => {
  const secret =
    gatewayMode === 'live'
      ? process.env.RAZORPAY_KEY_SECRET?.trim() || ''
      : TEST_GATEWAY_SECRET;
  return crypto
    .createHmac('sha256', secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
};

export const verifyGatewaySignature = (
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string,
  gatewayMode: 'live' | 'test_simulator'
): boolean => {
  if (!razorpayOrderId || !razorpayPaymentId || !signature) return false;
  const expected = signGatewayPayment(razorpayOrderId, razorpayPaymentId, gatewayMode);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

export const isSafeImageUrl = (url: string): boolean => {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (trimmed === '') return true;
  if (trimmed.startsWith('/src/assets/')) return true;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) return true;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    return trimmed.length <= 4 * 1024 * 1024;
  }
  return false;
};

const addDaysIsoDate = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

const roundPrice = (n: number): number => Math.max(1, Math.round(n * 100) / 100);

/**
 * Generates standard pack-size variants for a vegetable product using a
 * monotonic server-side sequence so every variant gets a globally unique,
 * permanent integer ID (Tomato 101-104, Onion 105-108, etc.).
 */
const buildDefaultVariantsForProduct = (
  product: Product,
  nextCode: () => number,
  now: string
): ProductVariant[] => {
  const base = Math.max(1, product.price || 10);
  const preBase = Math.max(1, product.pre_order_price || base);
  const totalStock = Math.max(0, Math.floor(product.stock_quantity || 0));

  let specs: { pack_size: string; unit: SellingUnit; mult: number; stockShare: number }[];
  if (product.unit === 'KG') {
    specs = [
      { pack_size: '100 g', unit: 'Gram', mult: 0.1, stockShare: 0.25 },
      { pack_size: '250 g', unit: 'Gram', mult: 0.25, stockShare: 0.25 },
      { pack_size: '500 g', unit: 'Gram', mult: 0.5, stockShare: 0.25 },
      { pack_size: '1 kg', unit: 'KG', mult: 1, stockShare: 0.25 },
    ];
  } else if (product.unit === 'Gram') {
    specs = [
      { pack_size: '100 g', unit: 'Gram', mult: 0.4, stockShare: 0.3 },
      { pack_size: '250 g', unit: 'Gram', mult: 1, stockShare: 0.4 },
      { pack_size: '500 g', unit: 'Gram', mult: 1.9, stockShare: 0.3 },
    ];
  } else if (product.unit === 'Bunch') {
    specs = [
      { pack_size: '1 Bunch', unit: 'Bunch', mult: 1, stockShare: 0.65 },
      { pack_size: '2 Bunches', unit: 'Bunch', mult: 1.95, stockShare: 0.35 },
    ];
  } else if (product.unit === 'Packet') {
    specs = [
      { pack_size: '250 g Packet', unit: 'Packet', mult: 0.55, stockShare: 0.5 },
      { pack_size: '500 g Packet', unit: 'Packet', mult: 1, stockShare: 0.5 },
    ];
  } else {
    specs = [
      { pack_size: '1 Piece', unit: 'Piece', mult: 1, stockShare: 0.65 },
      { pack_size: '2 Pieces', unit: 'Piece', mult: 1.95, stockShare: 0.35 },
    ];
  }

  let remaining = totalStock;
  return specs.map((spec, idx) => {
    const code = nextCode();
    const qty =
      idx === specs.length - 1
        ? remaining
        : Math.min(remaining, Math.max(totalStock > 0 ? 1 : 0, Math.round(totalStock * spec.stockShare)));
    remaining = Math.max(0, remaining - qty);
    return {
      id: `var-${code}`,
      variant_code: code,
      product_id: product.id,
      pack_size: spec.pack_size,
      unit: spec.unit,
      price: roundPrice(base * spec.mult),
      pre_order_price: roundPrice(preBase * spec.mult),
      stock_quantity: qty,
      availability:
        product.availability === 'disabled'
          ? 'disabled'
          : qty > 0
          ? 'available'
          : 'out_of_stock',
      image_url: product.image_url || '',
      created_at: now,
      updated_at: now,
    };
  });
};

const orderProductsForVariantSeeding = (products: Product[]): Product[] => {
  const rank = (p: Product) => {
    const n = p.product_name.toLowerCase();
    if (n.includes('tomato')) return 0; // 101-104
    if (n.includes('onion')) return 1; // 105-108
    return 2;
  };
  return [...products].sort((a, b) => rank(a) - rank(b));
};

const buildSeedStore = (): StoreSchema => {
  const now = new Date().toISOString();

  const categories: Category[] = [
    {
      id: 'cat-101',
      category_name: 'Leafy Vegetables',
      description: 'Crisp morning-picked greens, herbs, and nutrient-rich leafy bundles.',
      status: 'active',
      created_at: now,
    },
    {
      id: 'cat-102',
      category_name: 'Root Vegetables',
      description: 'Earth-fresh carrots, potatoes, beetroot, onions, and radishes.',
      status: 'active',
      created_at: now,
    },
    {
      id: 'cat-103',
      category_name: 'Common Vegetables',
      description: 'Everyday kitchen staples harvested daily from local partner farms.',
      status: 'active',
      created_at: now,
    },
    {
      id: 'cat-104',
      category_name: 'Seasonal Vegetables',
      description: 'Limited harvest varieties available for advance pre-order and seasonal sale.',
      status: 'active',
      created_at: now,
    },
    {
      id: 'cat-105',
      category_name: 'Other Vegetables',
      description: 'Specialty pods, gourds, peppers, and heirloom kitchen produce.',
      status: 'active',
      created_at: now,
    },
  ];

  const makeProduct = (
    num: number,
    name: string,
    catId: string,
    imageUrl: string,
    description: string,
    price: number,
    unit: SellingUnit,
    stock: number,
    opts?: {
      featured?: boolean;
      seasonal?: boolean;
      offer?: string;
      preOrder?: boolean;
      preOrderPrice?: number;
      expectedDays?: number;
      minQty?: number;
      maxQty?: number;
    }
  ): Product => ({
    id: `prd-${num}`,
    product_code: `PRD${num}`,
    product_name: name,
    category_id: catId,
    image_url: imageUrl,
    description,
    price,
    unit,
    stock_quantity: stock,
    availability: stock > 0 ? 'available' : 'out_of_stock',
    featured: Boolean(opts?.featured),
    seasonal: Boolean(opts?.seasonal),
    offer_label: opts?.offer || '',
    pre_order_enabled: Boolean(opts?.preOrder),
    pre_order_price: opts?.preOrderPrice ?? price,
    pre_order_expected_date: addDaysIsoDate(opts?.expectedDays ?? 3),
    pre_order_min_qty: opts?.minQty ?? 1,
    pre_order_max_qty: opts?.maxQty ?? 20,
    pre_order_window_start: addDaysIsoDate(0),
    pre_order_window_end: addDaysIsoDate(14),
    pre_order_booked_qty: 0,
    created_at: now,
    updated_at: now,
  });

  const products: Product[] = [
    makeProduct(
      1001,
      'Vine Tomato',
      'cat-103',
      '/src/assets/images/veg_tomato_1797689246865.jpg',
      'Sun-ripened red farm tomatoes on the vine with balanced sweetness for curries, salads, and sauces.',
      40,
      'KG',
      100,
      { featured: true, offer: 'Harvest fresh', preOrder: true, preOrderPrice: 38, expectedDays: 2, minQty: 2, maxQty: 25 }
    ),
    makeProduct(
      1002,
      'Baby Spinach',
      'cat-101',
      '/src/assets/images/veg_spinach_1797689245814.jpg',
      'Tender, pesticide-free dark green spinach leaves rinsed and hand-tied at dawn.',
      30,
      'Bunch',
      48,
      { featured: true, offer: 'Morning pick' }
    ),
    makeProduct(
      1003,
      'Farm Carrot',
      'cat-102',
      '/src/assets/images/veg_carrot_1797689245227.jpg',
      'Sweet, crisp orange carrots with leafy green tops, ideal for roasting, juicing, and everyday cooking.',
      55,
      'KG',
      62,
      { featured: true, seasonal: true }
    ),
    makeProduct(
      1004,
      'Emerald Broccoli',
      'cat-104',
      '/src/assets/images/veg_broccoli_1797689246018.jpg',
      'Dense, vibrant green broccoli crowns harvested cool from hillside partner farms.',
      75,
      'Piece',
      12, // intentionally below default threshold (15) to demonstrate real low-stock alert
      { featured: true, seasonal: true, preOrder: true, preOrderPrice: 70, expectedDays: 3, minQty: 1, maxQty: 15 }
    ),
    makeProduct(
      1005,
      'Red Onion',
      'cat-102',
      '',
      'Dry-cured aromatic red onions with crisp layers and rich everyday kitchen flavor.',
      45,
      'KG',
      120,
      { featured: true }
    ),
    makeProduct(
      1006,
      'Farm Potato',
      'cat-102',
      '',
      'Clean, firm golden potatoes suited for curries, mashing, and crisp roasting.',
      35,
      'KG',
      140,
      {}
    ),
    makeProduct(
      1007,
      'Coriander Bundle',
      'cat-101',
      '',
      'Fragrant fresh cilantro stems tied in generous kitchen bunches.',
      15,
      'Bunch',
      38,
      { offer: 'Freshly tied' }
    ),
    makeProduct(
      1008,
      'Green Bell Pepper',
      'cat-105',
      '',
      'Thick-walled crunchy capsicum with bright garden aroma for stir-fries and salads.',
      60,
      'KG',
      34,
      {}
    ),
    makeProduct(
      1009,
      'Purple Cauliflower',
      'cat-104',
      '/src/assets/images/veg_preorder_basket_1797689247697.jpg',
      'Rare antioxidant-rich heirloom purple cauliflower grown in limited weekly batches.',
      95,
      'Piece',
      8, // low stock
      { seasonal: true, offer: 'Limited batch', preOrder: true, preOrderPrice: 88, expectedDays: 4, minQty: 1, maxQty: 10 }
    ),
    makeProduct(
      1010,
      'Sweet Golden Corn',
      'cat-104',
      '',
      'Plump milk-sweet corn cobs picked right before peak sugar conversion.',
      25,
      'Piece',
      50,
      { seasonal: true, preOrder: true, preOrderPrice: 22, expectedDays: 2, minQty: 2, maxQty: 30 }
    ),
    makeProduct(
      1011,
      'Tender Green Peas',
      'cat-105',
      '',
      'Freshly shelled garden pea pods bursting with natural sweetness.',
      80,
      'Packet',
      28,
      { seasonal: true, preOrder: true, preOrderPrice: 75, expectedDays: 3, minQty: 1, maxQty: 12 }
    ),
    makeProduct(
      1012,
      'Organic Beetroot',
      'cat-102',
      '',
      'Deep ruby roots harvested with earthy sweetness for juices and hearty stews.',
      48,
      'KG',
      44,
      {}
    ),
    makeProduct(
      1013,
      'Fresh Okra (Bhindi)',
      'cat-105',
      '',
      'Young, snap-tender green okra pods graded by hand for uniform cooking.',
      50,
      'KG',
      11, // low stock
      { offer: 'Hand-graded' }
    ),
    makeProduct(
      1014,
      'Green Chilli',
      'cat-103',
      '',
      'Bright, aromatic spicy chillies harvested fresh in 250g packs.',
      20,
      'Gram',
      55,
      {}
    ),
  ];

  const inventory_logs: InventoryLog[] = products.map((p) => ({
    id: `log-seed-${p.product_code}`,
    product_id: p.id,
    product_name: p.product_name,
    change_type: 'initial_seed',
    quantity_changed: p.stock_quantity,
    previous_quantity: 0,
    new_quantity: p.stock_quantity,
    reference_id: 'OPENING-STOCK',
    note: 'Opening market stock recorded',
    created_at: now,
  }));

  const notifications: NotificationItem[] = [
    {
      id: 'notif-seed-1',
      recipient_role: 'admin',
      recipient_profile_id: null,
      title: 'Low Stock Alert',
      message: 'Emerald Broccoli (12), Purple Cauliflower (8), and Fresh Okra (11) are below the threshold of 15.',
      type: 'stock',
      reference_id: 'INVENTORY',
      read: false,
      created_at: now,
    },
  ];

  const profiles: StoredProfile[] = [];

  // Optional environment-configured Admin account (never hardcoded plaintext)
  const envAdminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const envAdminPassword = process.env.ADMIN_INITIAL_PASSWORD?.trim();
  if (envAdminEmail && envAdminPassword) {
    profiles.push({
      id: 'prof-admin-env',
      full_name: 'Store Administrator',
      email: envAdminEmail,
      mobile_number: '+91 90000 00000',
      role: 'admin',
      status: 'active',
      password_hash: hashPassword(envAdminPassword),
      created_at: now,
    });
  }

  let variantSeq = 101;
  const variants: ProductVariant[] = [];
  for (const prod of orderProductsForVariantSeeding(products)) {
    variants.push(...buildDefaultVariantsForProduct(prod, () => variantSeq++, now));
  }

  return {
    profiles,
    customers: [],
    shopkeepers: [],
    categories,
    products,
    variants,
    orders: [],
    pre_orders: [],
    payments: [],
    payment_verifications: [],
    inventory_logs,
    notifications,
    settings: {
      store_name: 'FreshHarvest Market',
      contact_phone: '+91 98400 12345',
      contact_email: 'support@freshharvest.local',
      store_address: '42 Green Market Road, Koramangala, Bengaluru 560034',
      pickup_hours: 'Mon – Sun, 6:30 AM – 8:30 PM',
      low_stock_threshold: 15,
    },
    upi_settings: defaultUpiSettings(),
    sequences: {
      customer: 1001,
      shopkeeper: 1001,
      order: 1001,
      pre_order: 1001,
      product: 1015,
      variant: variantSeq,
      category: 106,
    },
  };
};

let cache: StoreSchema | null = null;

const ensureLoaded = (): StoreSchema => {
  if (cache) return cache;
  try {
    const sourceFile = fs.existsSync(DATA_FILE)
      ? DATA_FILE
      : IS_SERVERLESS && fs.existsSync(BUNDLED_DATA_FILE)
      ? BUNDLED_DATA_FILE
      : null;
    if (sourceFile) {
      const raw = fs.readFileSync(sourceFile, 'utf8');
      cache = JSON.parse(raw) as StoreSchema;
      const seededFromBundle = sourceFile === BUNDLED_DATA_FILE && !fs.existsSync(DATA_FILE);
      // Safe non-destructive migration for Manual UPI fields
      let migrated = seededFromBundle;
      if (!Array.isArray(cache.payment_verifications)) {
        cache.payment_verifications = [];
        migrated = true;
      }
      if (!cache.upi_settings) {
        cache.upi_settings = defaultUpiSettings();
        migrated = true;
      }
      // Safe non-destructive migration for permanent Product Variant IDs
      if (!Array.isArray(cache.variants)) {
        cache.variants = [];
        migrated = true;
      }
      const maxExistingVariantCode = cache.variants.reduce(
        (max, v) => Math.max(max, Number(v.variant_code) || 0),
        100
      );
      if (
        typeof cache.sequences.variant !== 'number' ||
        cache.sequences.variant <= maxExistingVariantCode
      ) {
        cache.sequences.variant = maxExistingVariantCode + 1;
        migrated = true;
      }
      const nowIso = new Date().toISOString();
      for (const prod of orderProductsForVariantSeeding(cache.products)) {
        const hasVariant = cache.variants.some((v) => v.product_id === prod.id);
        if (!hasVariant) {
          cache.variants.push(
            ...buildDefaultVariantsForProduct(prod, () => cache!.sequences.variant++, nowIso)
          );
          migrated = true;
        }
      }
      // Ensure env-configured admin is synced if provided via Secrets
      const envAdminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
      const envAdminPassword = process.env.ADMIN_INITIAL_PASSWORD?.trim();
      if (envAdminEmail && envAdminPassword && cache) {
        const existing = cache.profiles.find((p) => p.role === 'admin' && p.email === envAdminEmail);
        if (!existing) {
          cache.profiles.push({
            id: `prof-admin-${Date.now()}`,
            full_name: 'Store Administrator',
            email: envAdminEmail,
            mobile_number: '+91 90000 00000',
            role: 'admin',
            status: 'active',
            password_hash: hashPassword(envAdminPassword),
            created_at: new Date().toISOString(),
          });
          migrated = true;
        }
      }
      if (migrated) {
        persist(cache);
      }
      return cache;
    }
  } catch {
    // Recreate cleanly if corrupt
  }
  cache = buildSeedStore();
  persist(cache);
  return cache;
};

const persist = (data: StoreSchema): void => {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpFile = `${DATA_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
};

export const getStore = (): StoreSchema => ensureLoaded();

export const saveStore = (store: StoreSchema): void => {
  cache = store;
  persist(store);
};

export const pushNotification = (
  store: StoreSchema,
  notification: Omit<NotificationItem, 'id' | 'read' | 'created_at'>
): void => {
  store.notifications.unshift({
    ...notification,
    id: `notif-${crypto.randomUUID().slice(0, 8)}`,
    read: false,
    created_at: new Date().toISOString(),
  });
  if (store.notifications.length > 250) {
    store.notifications = store.notifications.slice(0, 250);
  }
};

export const attachVariants = (store: StoreSchema, product: Product): Product => ({
  ...product,
  variants: store.variants
    .filter((v) => v.product_id === product.id)
    .sort((a, b) => a.variant_code - b.variant_code),
});

export const syncProductStockFromVariants = (store: StoreSchema, productId: string): void => {
  const prod = store.products.find((p) => p.id === productId);
  if (!prod) return;
  const activeVariants = store.variants.filter(
    (v) => v.product_id === productId && v.availability !== 'disabled'
  );
  if (activeVariants.length === 0) return;
  const totalStock = activeVariants.reduce((sum, v) => sum + Math.max(0, v.stock_quantity), 0);
  prod.stock_quantity = totalStock;
  if (prod.availability !== 'disabled') {
    prod.availability = totalStock > 0 ? 'available' : 'out_of_stock';
  }
  prod.updated_at = new Date().toISOString();
};

export const publicProfile = (p: StoredProfile, store: StoreSchema) => {
  const customer = p.role === 'customer' ? store.customers.find((c) => c.profile_id === p.id) : undefined;
  const shopkeeper =
    p.role === 'shopkeeper' ? store.shopkeepers.find((s) => s.profile_id === p.id) : undefined;
  return {
    id: p.id,
    full_name: p.full_name,
    email: p.email,
    mobile_number: p.mobile_number,
    role: p.role,
    status: p.status,
    customer_id: customer?.customer_id,
    shopkeeper_id: shopkeeper?.shopkeeper_id,
  };
};

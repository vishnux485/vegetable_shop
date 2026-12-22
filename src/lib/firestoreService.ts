import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signInWithCustomToken,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  auth,
  db,
  extractFriendlyError,
  firebaseConfigSummary,
  handleFirestoreError,
  OperationType,
  withSecondaryAuth,
} from './firebase';
import {
  fetchSignedPaymentProofUrl,
  uploadPaymentProofToCloudinary,
} from './cloudinaryUpload';
import {
  formatSellingUnitMeasurement,
  normalizeAndValidateUtr,
  normalizeSellingUnitMeasurement,
  sellingUnitMeasurementToUnit,
} from './api';
import type {
  AuthSessionUser,
  CartItem,
  Category,
  CustomerRecord,
  FulfillmentType,
  InventoryLog,
  ManualUpiSettings,
  NormalOrderStatus,
  NotificationItem,
  Order,
  OrderItem,
  OrderStatusHistoryEntry,
  PaymentProofStatus,
  PaymentProviderMethod,
  PaymentRecord,
  PaymentStatus,
  PaymentTransactionRecord,
  PaymentVerificationSubmission,
  PersistedCartItem,
  PreOrder,
  PreOrderStatus,
  Product,
  ProductVariant,
  SellingUnit,
  SellingUnitMeasurement,
  ShopkeeperOrder,
  ShopkeeperPreOrder,
  ShopkeeperProduct,
  ShopkeeperRecord,
  ShopkeeperVariant,
  StockReservationInfo,
  StoreSettings,
  UserRole,
} from '../types';

// ---------------------------------------------------------------------------
// Constants & Helpers
// ---------------------------------------------------------------------------
export const DEFAULT_ADMIN_EMAIL = 'admin@mail.com';
export const BOOTSTRAPPED_ADMIN_EMAIL = 'vishnux485@gmail.com';

const DEFAULT_STORE_SETTINGS: StoreSettings = {
  store_name: 'Sree Fresh Cuts',
  contact_phone: '9843954267',
  contact_email: 'support @sethuinstituteoftechnology',
  store_address: 'Puloor, Kariapatti',
  pickup_hours: 'Mon – Sun, 6:30 AM – 8:30 PM',
  low_stock_threshold: 15,
  delivery_charge: 0,
  free_delivery_threshold: 0,
  cod_enabled: false,
  razorpay_configured: false,
  manual_upi_enabled: true,
};

const LEGACY_STORE_PATTERN = /fresh\s*harvest/i;
const LEGACY_CONTACT_EMAIL_PATTERN = /freshharvest\.local/i;
const LEGACY_PHONE_PATTERN = /98400\s*12345/;
const LEGACY_ADDRESS_PATTERN = /koramangala|42\s*green\s*market/i;

function normalizeStoreName(value: unknown): string {
  const raw = String(value || '').trim();
  if (!raw || LEGACY_STORE_PATTERN.test(raw)) return DEFAULT_STORE_SETTINGS.store_name;
  return raw;
}

function normalizeContactPhone(value: unknown): string {
  const raw = String(value || '').trim();
  if (!raw || LEGACY_PHONE_PATTERN.test(raw)) return DEFAULT_STORE_SETTINGS.contact_phone;
  return raw;
}

function normalizeContactEmail(value: unknown): string {
  const raw = String(value || '').trim();
  if (!raw || LEGACY_CONTACT_EMAIL_PATTERN.test(raw)) return DEFAULT_STORE_SETTINGS.contact_email;
  return raw;
}

function normalizeStoreAddress(value: unknown): string {
  const raw = String(value || '').trim();
  if (!raw || LEGACY_ADDRESS_PATTERN.test(raw)) return DEFAULT_STORE_SETTINGS.store_address;
  return raw;
}

const DEFAULT_UPI_SETTINGS: ManualUpiSettings = {
  enabled: true,
  upi_id: '',
  display_name: 'Sree Fresh Cuts',
  qr_image_url: '',
  instructions:
    'Scan the QR code using Google Pay, PhonePe, Paytm, or any UPI app. Pay the exact order amount, then enter your 12-digit UTR number.',
  updated_at: new Date().toISOString(),
};

export function toIso(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object' && value !== null && 'seconds' in value) {
    const secs = Number((value as { seconds: number }).seconds);
    if (Number.isFinite(secs)) return new Date(secs * 1000).toISOString();
  }
  return String(value);
}

function makeDocId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now()}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

function safeUrl(url?: string): string {
  if (!url) return '';
  const t = url.trim();
  if (t.startsWith('https://') || t.startsWith('http://') || t.startsWith('/src/assets/')) {
    return t.slice(0, 2048);
  }
  return '';
}

function roundMoney(n: number): number {
  return Math.max(0, Math.round(n * 100) / 100);
}

// ---------------------------------------------------------------------------
// Counter Sequences (Atomic Transactions)
// ---------------------------------------------------------------------------
type SequenceKey = 'customer' | 'shopkeeper' | 'order' | 'preOrder' | 'product' | 'variant' | 'category';

async function nextSequenceNumber(key: SequenceKey): Promise<number> {
  const counterRef = doc(db, 'counters', 'sequences');
  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(counterRef);
      if (!snap.exists()) {
        // Only admin can initialize counters; fallback gracefully if missing
        const init = {
          customer: 1001,
          shopkeeper: 1001,
          order: 1001,
          preOrder: 1001,
          product: 1001,
          variant: 101,
          category: 101,
        };
        const value = init[key];
        tx.set(counterRef, { ...init, [key]: value + 1 });
        return value;
      }
      const data = snap.data() as Record<string, number>;
      const current = Number(data[key] ?? (key === 'variant' ? 101 : 1001));
      tx.update(counterRef, { [key]: current + 1 });
      return current;
    });
  } catch {
    // Non-admin fallback if counter doc hasn't been initialized by Admin yet
    return Math.floor(100000 + Math.random() * 899999);
  }
}

export async function ensureCountersInitialized(): Promise<void> {
  const counterRef = doc(db, 'counters', 'sequences');
  const snap = await getDoc(counterRef);
  if (!snap.exists()) {
    await setDoc(counterRef, {
      customer: 1001,
      shopkeeper: 1001,
      order: 1001,
      preOrder: 1001,
      product: 1001,
      variant: 101,
      category: 101,
    });
  }
}

// ---------------------------------------------------------------------------
// Auth & Role Resolution
// ---------------------------------------------------------------------------
interface RoleResolutionDiagnostics {
  projectId: string;
  firestoreDatabaseId: string;
  uid: string;
  email: string;
  emailVerified: boolean;
  forceRefreshToken: boolean;
  checkedAdminPath: string;
  hasAdminClaim?: boolean;
  claimRole?: string | null;
  claimError?: string;
  isVerifiedAdminEmail?: boolean;
  adminDocExists?: boolean;
  adminAccountInactive?: boolean;
  adminLookupError?: string | null;
  resolvedRole?: UserRole;
}

async function fetchDocFresh(ref: ReturnType<typeof doc>, forceServer: boolean) {
  if (!forceServer) {
    return getDoc(ref);
  }
  try {
    return await getDocFromServer(ref);
  } catch (serverErr) {
    const code =
      typeof serverErr === 'object' && serverErr !== null && 'code' in serverErr
        ? String((serverErr as { code: unknown }).code)
        : '';
    // On a fresh sign-in, Firestore can briefly race the newly refreshed ID token
    if (code === 'permission-denied') {
      await new Promise((resolve) => setTimeout(resolve, 350));
      return getDocFromServer(ref);
    }
    console.warn(
      `[Sree Fresh Cuts Auth] getDocFromServer failed for ${ref.path}; falling back to getDoc:`,
      serverErr
    );
    return getDoc(ref);
  }
}

async function resolveSessionUserWithDiagnostics(
  firebaseUser: User,
  forceRefreshToken = false
): Promise<{ session: AuthSessionUser; diagnostics: RoleResolutionDiagnostics }> {
  const uid = firebaseUser.uid;
  const emailLower = (firebaseUser.email || '').toLowerCase();
  let role: UserRole = 'customer';
  let adminDoc: Record<string, unknown> | null = null;
  let shopkeeperDoc: Record<string, unknown> | null = null;
  let userDoc: Record<string, unknown> | null = null;

  const diagnostics: RoleResolutionDiagnostics = {
    projectId: firebaseConfigSummary.projectId,
    firestoreDatabaseId: firebaseConfigSummary.firestoreDatabaseId,
    uid,
    email: firebaseUser.email || '',
    emailVerified: firebaseUser.emailVerified,
    forceRefreshToken,
    checkedAdminPath: `admins/${uid}`,
  };

  // 1. Check trusted Firebase Custom Claims (set server-side via Admin SDK)
  let claimRole: string | undefined;
  let hasAdminClaim = false;
  try {
    const tokenResult = await firebaseUser.getIdTokenResult(forceRefreshToken);
    if (tokenResult.claims.role === 'admin' || tokenResult.claims.admin === true) {
      hasAdminClaim = true;
      claimRole = 'admin';
    } else if (typeof tokenResult.claims.role === 'string') {
      claimRole = tokenResult.claims.role;
    }
    diagnostics.hasAdminClaim = hasAdminClaim;
    diagnostics.claimRole = claimRole || null;
  } catch (err) {
    claimRole = undefined;
    diagnostics.claimError = err instanceof Error ? err.message : String(err);
    console.warn('[Sree Fresh Cuts Auth] Failed to read ID token claims:', err);
  }

  // 2. Check verified reserved admin emails (ONLY trusted when emailVerified === true)
  const isVerifiedAdminEmail =
    firebaseUser.emailVerified &&
    (emailLower === DEFAULT_ADMIN_EMAIL.toLowerCase() ||
      emailLower === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase());
  diagnostics.isVerifiedAdminEmail = isVerifiedAdminEmail;

  // 3. Check trusted /admins/{uid} registry doc (writable only by existing admins / console / Admin SDK)
  let isRegisteredAdmin = false;
  if (!hasAdminClaim && !isVerifiedAdminEmail) {
    const adminRef = doc(db, 'admins', uid);
    try {
      const adminSnap = await fetchDocFresh(adminRef, forceRefreshToken);
      if (adminSnap.exists()) {
        const adminData = adminSnap.data() as Record<string, unknown>;
        adminDoc = adminData;
        const accountStatus =
          typeof adminData.accountStatus === 'string'
            ? adminData.accountStatus.toLowerCase()
            : 'active';
        if (accountStatus === 'active') {
          isRegisteredAdmin = true;
        } else {
          diagnostics.adminAccountInactive = true;
          console.warn(
            `[Sree Fresh Cuts Auth] Document ${diagnostics.checkedAdminPath} exists but accountStatus is "${accountStatus}".`
          );
        }
      } else {
        console.warn(
          `[Sree Fresh Cuts Auth] No document found at ${diagnostics.checkedAdminPath} in database "${firebaseConfigSummary.firestoreDatabaseId}".`
        );
      }
      diagnostics.adminDocExists = adminSnap.exists();
    } catch (err) {
      isRegisteredAdmin = false;
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code: unknown }).code)
          : '';
      const msg = err instanceof Error ? err.message : String(err);
      const adminLookupError = code ? `${code}: ${msg}` : msg;
      diagnostics.adminLookupError = adminLookupError;
      console.error(
        `[Sree Fresh Cuts Auth] Failed reading ${diagnostics.checkedAdminPath} from database "${firebaseConfigSummary.firestoreDatabaseId}":`,
        { code, message: msg, uid, email: firebaseUser.email }
      );
    }
  }

  if (hasAdminClaim || isVerifiedAdminEmail || isRegisteredAdmin) {
    role = 'admin';
  } else {
    // 4. Check trusted /shopkeepers/{uid} registry (must be active; revokes immediately if deactivated)
    try {
      const shpRef = doc(db, 'shopkeepers', uid);
      const shpSnap = await fetchDocFresh(shpRef, forceRefreshToken);
      if (shpSnap.exists() && shpSnap.data().status === 'active') {
        role = 'shopkeeper';
        shopkeeperDoc = shpSnap.data();
      } else if (claimRole === 'shopkeeper') {
        // Custom claim exists but registry missing/inactive — do not grant shopkeeper access
        role = 'customer';
      }
    } catch (err) {
      console.warn('[Sree Fresh Cuts Auth] Failed reading shopkeepers registry:', err);
      role = 'customer';
    }
  }

  diagnostics.resolvedRole = role;
  console.info('[Sree Fresh Cuts Auth] Role resolved:', diagnostics);

  // 5. Read user profile
  try {
    const profileSnap = await getDoc(doc(db, 'users', uid));
    if (profileSnap.exists()) {
      userDoc = profileSnap.data();
    }
  } catch (err) {
    console.warn('[Sree Fresh Cuts Auth] Could not read users profile doc:', err);
    userDoc = null;
  }

  const session: AuthSessionUser = {
    id: uid,
    username:
      (userDoc?.username as string) ||
      (adminDoc?.username as string) ||
      (shopkeeperDoc?.username as string) ||
      undefined,
    full_name:
      (userDoc?.fullName as string) ||
      (shopkeeperDoc?.fullName as string) ||
      firebaseUser.displayName ||
      firebaseUser.email?.split('@')[0] ||
      'User',
    email: firebaseUser.email || (userDoc?.email as string) || '',
    mobile_number:
      (userDoc?.mobileNumber as string) ||
      (shopkeeperDoc?.mobileNumber as string) ||
      '',
    address: (userDoc?.address as string) || '',
    role,
    status:
      (userDoc?.status as 'active' | 'inactive') ||
      (shopkeeperDoc?.status as 'active' | 'inactive') ||
      'active',
    customer_id: (userDoc?.customerId as string) || undefined,
    shopkeeper_id:
      (shopkeeperDoc?.shopkeeperId as string) ||
      (userDoc?.shopkeeperId as string) ||
      undefined,
  };

  return { session, diagnostics };
}

export async function resolveSessionUser(
  firebaseUser: User,
  forceRefreshToken = false
): Promise<AuthSessionUser> {
  const { session } = await resolveSessionUserWithDiagnostics(firebaseUser, forceRefreshToken);
  return session;
}

export async function loginWithPortal(
  email: string,
  password: string,
  portal: UserRole
): Promise<AuthSessionUser> {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  // Ensure auth state has settled before force-refreshing token and reading server role doc
  await cred.user.getIdToken(true);
  const { session, diagnostics } = await resolveSessionUserWithDiagnostics(cred.user, true);

  if (session.status === 'inactive') {
    await signOut(auth);
    throw new Error('This account has been deactivated by the administrator.');
  }

  if (portal === 'admin' && session.role !== 'admin') {
    console.warn('[Sree Fresh Cuts Auth] Admin login denied after role check:', diagnostics);
    await signOut(auth);

    if (diagnostics.adminAccountInactive) {
      throw new Error(
        `This Administrator account is inactive (accountStatus is not "active" at ${diagnostics.checkedAdminPath}).`
      );
    }
    if (diagnostics.adminLookupError) {
      throw new Error(
        `Could not verify Administrator access at "${diagnostics.checkedAdminPath}" in database "${firebaseConfigSummary.firestoreDatabaseId}".\nReason: ${diagnostics.adminLookupError}`
      );
    }
    const verifiedNote = cred.user.emailVerified
      ? ''
      : '\nNote: This email is not verified, so access requires a Firestore admin record or an admin Custom Claim.';
    throw new Error(
      `This account does not have Administrator access.\nNo document was found at "${diagnostics.checkedAdminPath}" in Firestore database "${firebaseConfigSummary.firestoreDatabaseId}".\nMake sure you selected that exact database (not "(default)") in Firebase Console, used collection "admins", and set the document ID to "${cred.user.uid}".${verifiedNote}`
    );
  }
  if (portal === 'shopkeeper' && session.role !== 'shopkeeper' && session.role !== 'admin') {
    console.warn('[Sree Fresh Cuts Auth] Shopkeeper login denied after role check:', {
      uid: cred.user.uid,
      email: cred.user.email,
      resolvedRole: session.role,
      expectedPath: `shopkeepers/${cred.user.uid}`,
      firestoreDatabaseId: firebaseConfigSummary.firestoreDatabaseId,
    });
    await signOut(auth);
    throw new Error('This account does not have Shopkeeper access. Ask the Admin to create your shopkeeper account.');
  }

  // Ensure bootstrapped admin has a profile & registry doc so rules and lists see them
  if (session.role === 'admin') {
    try {
      const adminRef = doc(db, 'admins', cred.user.uid);
      const adminSnap = await getDoc(adminRef);
      if (!adminSnap.exists()) {
        await setDoc(adminRef, {
          uid: cred.user.uid,
          email: cred.user.email || email.trim().toLowerCase(),
          fullName: session.full_name,
          createdAt: serverTimestamp(),
        });
      }
      const userRef = doc(db, 'users', cred.user.uid);
      const userSnap = await getDoc(userRef);
      if (!userSnap.exists()) {
        await setDoc(userRef, {
          uid: cred.user.uid,
          fullName: session.full_name,
          email: cred.user.email || email.trim().toLowerCase(),
          mobileNumber: session.mobile_number || '',
          address: '',
          role: 'admin',
          status: 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Non-fatal if rules deny duplicate write
    }
  }

  return session;
}

export async function registerCustomerAccount(input: {
  fullName: string;
  mobileNumber: string;
  email: string;
  password: string;
  address?: string;
}): Promise<AuthSessionUser> {
  const email = input.email.trim().toLowerCase();
  const fullName = input.fullName.trim();
  const mobileNumber = input.mobileNumber.trim();
  if (!fullName || !mobileNumber || !email || input.password.length < 6) {
    throw new Error('Please fill all required fields (password minimum 6 characters).');
  }
  if (email === DEFAULT_ADMIN_EMAIL.toLowerCase()) {
    throw new Error('This email is reserved for the store administrator and cannot be registered as a customer.');
  }

  const cred = await createUserWithEmailAndPassword(auth, email, input.password);
  await updateProfile(cred.user, { displayName: fullName });
  const seq = await nextSequenceNumber('customer');
  const customerId = `USR${seq}`;

  try {
    await setDoc(doc(db, 'users', cred.user.uid), {
      uid: cred.user.uid,
      fullName: fullName.slice(0, 120),
      email: email.slice(0, 200),
      mobileNumber: mobileNumber.slice(0, 32),
      address: (input.address || '').trim().slice(0, 500),
      role: 'customer',
      status: 'active',
      customerId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${cred.user.uid}`);
  }

  return {
    id: cred.user.uid,
    full_name: fullName,
    email,
    mobile_number: mobileNumber,
    address: input.address || '',
    role: 'customer',
    status: 'active',
    customer_id: customerId,
  };
}

export class AdminRegistrationError extends Error {
  code?: string;
  status?: number;
  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = 'AdminRegistrationError';
    this.code = code;
    this.status = status;
  }
}

export async function checkAdminUsernameAvailability(
  username: string,
  adminRegistrationCode: string
): Promise<{ available: boolean; username: string; message: string }> {
  const cleanedUsername = username.trim().toLowerCase();
  const res = await fetch('/api/admin/check-username', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: cleanedUsername,
      adminRegistrationCode: adminRegistrationCode.trim(),
    }),
  });

  let data: {
    available?: boolean;
    username?: string;
    message?: string;
    error?: string;
    code?: string;
  } = {};
  try {
    data = (await res.json()) as typeof data;
  } catch {
    data = {};
  }

  if (!res.ok) {
    throw new AdminRegistrationError(
      data.error || `Unable to check username availability (HTTP ${res.status}).`,
      data.code,
      res.status
    );
  }

  return {
    available: Boolean(data.available),
    username: data.username || cleanedUsername,
    message:
      data.message ||
      (data.available
        ? `Username "@${cleanedUsername}" is available.`
        : `Username "@${cleanedUsername}" is already taken.`),
  };
}

export async function registerAdminAccount(input: {
  fullName: string;
  username: string;
  email: string;
  phoneNumber: string;
  password: string;
  confirmPassword: string;
  adminRegistrationCode: string;
}): Promise<AuthSessionUser> {
  const username = input.username.trim().toLowerCase();
  const email = input.email.trim().toLowerCase();
  const fullName = input.fullName.trim();
  const phoneNumber = input.phoneNumber.trim();
  const adminRegistrationCode = input.adminRegistrationCode.trim();

  const res = await fetch('/api/admin/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName,
      username,
      email,
      phoneNumber,
      password: input.password,
      confirmPassword: input.confirmPassword,
      adminRegistrationCode,
    }),
  });

  let data: { error?: string; code?: string; ok?: boolean; username?: string } = {};
  try {
    data = (await res.json()) as { error?: string; code?: string; ok?: boolean; username?: string };
  } catch {
    data = {};
  }

  if (!res.ok) {
    throw new AdminRegistrationError(
      data.error || `Admin registration failed (HTTP ${res.status}).`,
      data.code,
      res.status
    );
  }

  // Sign in via Username + Password flow so the new admin username index is verified end-to-end
  const session = await loginWithUsername(data.username || username, input.password, 'admin');

  if (session.role !== 'admin') {
    await signOut(auth);
    throw new Error(
      'Admin account was created, but administrator claims have not propagated yet. Please sign in again on the Admin Login page.'
    );
  }

  return session;
}

export async function sendResetPassword(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export async function updateMyProfile(
  uid: string,
  updates: { full_name: string; mobile_number: string; address?: string }
): Promise<void> {
  try {
    await updateDoc(doc(db, 'users', uid), {
      fullName: updates.full_name.trim().slice(0, 120),
      mobileNumber: updates.mobile_number.trim().slice(0, 32),
      address: (updates.address || '').trim().slice(0, 500),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
  }
}

// ---------------------------------------------------------------------------
// Document Mappers (Firestore -> UI Types)
// ---------------------------------------------------------------------------
function mapCategory(id: string, d: Record<string, unknown>): Category {
  return {
    id,
    category_name: String(d.categoryName || ''),
    description: String(d.description || ''),
    status: (d.status === 'inactive' ? 'inactive' : 'active'),
    created_at: toIso(d.createdAt),
  };
}

function mapVariant(id: string, d: Record<string, unknown>): ProductVariant {
  return {
    id,
    variant_code: Number(d.variantCode || 0),
    product_id: String(d.productId || ''),
    pack_size: String(d.packSize || ''),
    unit: (d.unit as SellingUnit) || 'KG',
    price: Number(d.price || 0),
    pre_order_price: d.preOrderPrice !== undefined ? Number(d.preOrderPrice) : undefined,
    stock_quantity: Number(d.stockQuantity || 0),
    availability: (d.availability as ProductVariant['availability']) || 'available',
    image_url: String(d.imageUrl || ''),
    image_public_id: String(d.imagePublicId || ''),
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapProduct(
  id: string,
  d: Record<string, unknown>,
  variants: ProductVariant[],
  purchaseCost?: number
): Product {
  return {
    id,
    product_code: String(d.productCode || ''),
    product_name: String(d.productName || ''),
    category_id: String(d.categoryId || ''),
    image_url: String(d.imageUrl || ''),
    image_public_id: String(d.imagePublicId || ''),
    description: String(d.description || ''),
    price: Number(d.price || 0),
    purchase_cost: purchaseCost,
    unit: (d.unit as SellingUnit) || 'KG',
    selling_unit_qty: typeof d.sellingUnitQty === 'number' && d.sellingUnitQty > 0 ? d.sellingUnitQty : undefined,
    selling_unit_measurement: normalizeSellingUnitMeasurement(d.sellingUnitMeasurement),
    stock_quantity: Number(d.stockQuantity || 0),
    availability: (d.availability as Product['availability']) || 'available',
    featured: Boolean(d.featured),
    seasonal: Boolean(d.seasonal),
    offer_label: String(d.offerLabel || ''),
    pre_order_enabled: Boolean(d.preOrderEnabled),
    pre_order_price: Number(d.preOrderPrice ?? d.price ?? 0),
    pre_order_expected_date: String(d.preOrderExpectedDate || ''),
    pre_order_min_qty: Number(d.preOrderMinQty || 1),
    pre_order_max_qty: Number(d.preOrderMaxQty || 20),
    pre_order_window_start: String(d.preOrderWindowStart || ''),
    pre_order_window_end: String(d.preOrderWindowEnd || ''),
    pre_order_booked_qty: Number(d.preOrderBookedQty || 0),
    variants: variants
      .filter((v) => v.product_id === id)
      .sort((a, b) => a.variant_code - b.variant_code),
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapShopkeeperVariant(id: string, d: Record<string, unknown>): ShopkeeperVariant {
  return {
    id,
    variant_code: Number(d.variantCode || 0),
    product_id: String(d.productId || ''),
    pack_size: String(d.packSize || ''),
    unit: (d.unit as SellingUnit) || 'KG',
    stock_quantity: Number(d.stockQuantity || 0),
    availability: (d.availability as ShopkeeperVariant['availability']) || 'available',
    image_url: String(d.imageUrl || ''),
    updated_at: toIso(d.updatedAt),
  };
}

function mapShopkeeperProduct(
  id: string,
  d: Record<string, unknown>,
  variants: ShopkeeperVariant[]
): ShopkeeperProduct {
  return {
    id,
    product_code: String(d.productCode || ''),
    product_name: String(d.productName || ''),
    category_id: String(d.categoryId || ''),
    description: String(d.description || ''),
    image_url: String(d.imageUrl || ''),
    unit: (d.unit as SellingUnit) || 'KG',
    selling_unit_qty: typeof d.sellingUnitQty === 'number' && d.sellingUnitQty > 0 ? d.sellingUnitQty : undefined,
    selling_unit_measurement: normalizeSellingUnitMeasurement(d.sellingUnitMeasurement),
    stock_quantity: Number(d.stockQuantity || 0),
    availability: (d.availability as ShopkeeperProduct['availability']) || 'available',
    updated_at: toIso(d.updatedAt),
    variants: variants
      .filter((v) => v.product_id === id)
      .sort((a, b) => a.variant_code - b.variant_code),
  };
}

function mapOrder(id: string, d: Record<string, unknown>): Order {
  const rawItems = Array.isArray(d.items) ? (d.items as Record<string, unknown>[]) : [];
  return {
    id,
    order_id: String(d.orderId || id),
    customer_uid: String(d.customerUid || ''),
    customer_id: String(d.customerId || ''),
    customer_name: String(d.customerName || ''),
    customer_mobile: String(d.customerMobile || ''),
    customer_email: String(d.customerEmail || ''),
    fulfillment_type: d.fulfillmentType === 'delivery' ? 'delivery' : 'pickup',
    delivery_address: d.deliveryAddress ? String(d.deliveryAddress) : '',
    delivery_instructions: d.deliveryInstructions ? String(d.deliveryInstructions) : '',
    items: rawItems.map((it, idx) => ({
      id: String(it.id || `${id}-item-${idx}`),
      order_id: id,
      product_id: String(it.productId || ''),
      product_code: it.productCode ? String(it.productCode) : undefined,
      variant_id: it.variantId ? String(it.variantId) : undefined,
      variant_code: it.variantCode ? Number(it.variantCode) : undefined,
      pack_size: it.packSize ? String(it.packSize) : undefined,
      product_name: String(it.productName || ''),
      unit: (it.unit as SellingUnit) || 'KG',
      quantity: Number(it.quantity || 1),
      unit_price: Number(it.unitPrice || 0),
      subtotal: Number(it.subtotal || 0),
    })),
    subtotal: Number(d.subtotal ?? d.totalAmount ?? 0),
    delivery_charge: Number(d.deliveryCharge || 0),
    discount: Number(d.discount || 0),
    total_amount: Number(d.totalAmount || 0),
    payment_method: (d.paymentMethod as PaymentProviderMethod) || 'manual_upi',
    payment_status: (d.paymentStatus as PaymentStatus) || 'Pending',
    payment_verified: Boolean(d.paymentVerified),
    order_status: (d.orderStatus as NormalOrderStatus) || 'Pending',
    razorpay_order_id: String(d.razorpayOrderId || ''),
    razorpay_payment_id: String(d.razorpayPaymentId || ''),
    utr_number: d.utrNumber ? String(d.utrNumber) : undefined,
    payment_proof_id: d.paymentProofId ? String(d.paymentProofId) : undefined,
    payment_proof_public_id: d.paymentProofPublicId ? String(d.paymentProofPublicId) : undefined,
    payment_proof_resource_type: d.paymentProofResourceType === 'image' ? 'image' : undefined,
    payment_proof_uploaded_at: d.paymentProofUploadedAt ? toIso(d.paymentProofUploadedAt) : undefined,
    payment_proof_status: d.paymentProofStatus ? (String(d.paymentProofStatus) as PaymentProofStatus) : undefined,
    payment_submitted_at: d.paymentSubmittedAt ? toIso(d.paymentSubmittedAt) : undefined,
    payment_rejection_reason: d.paymentRejectionReason ? String(d.paymentRejectionReason) : undefined,
    approved_by_admin_id: d.approvedByAdminId ? String(d.approvedByAdminId) : null,
    approved_at: d.approvedAt ? toIso(d.approvedAt) : null,
    processed_by_shopkeeper_id: d.processedByShopkeeperId ? String(d.processedByShopkeeperId) : null,
    stock_deducted: Boolean(d.stockDeducted),
    stock_restored: Boolean(d.stockRestored),
    collected_at: d.collectedAt ? toIso(d.collectedAt) : null,
    delivered_at: d.deliveredAt ? toIso(d.deliveredAt) : null,
    status_updated_at: d.statusUpdatedAt ? toIso(d.statusUpdatedAt) : undefined,
    status_updated_by_uid: d.statusUpdatedByUid ? String(d.statusUpdatedByUid) : undefined,
    status_updated_by_role:
      d.statusUpdatedByRole === 'admin' || d.statusUpdatedByRole === 'shopkeeper' || d.statusUpdatedByRole === 'customer'
        ? d.statusUpdatedByRole
        : undefined,
    status_updated_by_name: d.statusUpdatedByName ? String(d.statusUpdatedByName) : undefined,
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapShopkeeperOrder(id: string, d: Record<string, unknown>): ShopkeeperOrder {
  const rawItems = Array.isArray(d.items) ? (d.items as Record<string, unknown>[]) : [];
  return {
    id,
    order_id: String(d.orderId || id),
    customer_id: String(d.customerId || ''),
    customer_name: String(d.customerName || ''),
    customer_mobile: String(d.customerMobile || ''),
    fulfillment_type: d.fulfillmentType === 'delivery' ? 'delivery' : 'pickup',
    delivery_address: d.deliveryAddress ? String(d.deliveryAddress) : undefined,
    delivery_instructions: d.deliveryInstructions ? String(d.deliveryInstructions) : undefined,
    items: rawItems.map((it) => ({
      variant_code: it.variantCode ? Number(it.variantCode) : undefined,
      product_id: String(it.productId || ''),
      product_code: it.productCode ? String(it.productCode) : undefined,
      product_name: String(it.productName || ''),
      pack_size: it.packSize ? String(it.packSize) : undefined,
      unit: (it.unit as SellingUnit) || 'KG',
      quantity: Number(it.quantity || 1),
    })),
    order_status: (d.orderStatus as NormalOrderStatus) || 'Confirmed',
    processed_by_shopkeeper_id: d.processedByShopkeeperId ? String(d.processedByShopkeeperId) : null,
    delivered_at: d.deliveredAt ? toIso(d.deliveredAt) : null,
    status_updated_at: d.statusUpdatedAt ? toIso(d.statusUpdatedAt) : undefined,
    status_updated_by_uid: d.statusUpdatedByUid ? String(d.statusUpdatedByUid) : undefined,
    status_updated_by_role:
      d.statusUpdatedByRole === 'admin' || d.statusUpdatedByRole === 'shopkeeper' || d.statusUpdatedByRole === 'customer'
        ? d.statusUpdatedByRole
        : undefined,
    status_updated_by_name: d.statusUpdatedByName ? String(d.statusUpdatedByName) : undefined,
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapPreOrder(id: string, d: Record<string, unknown>): PreOrder {
  return {
    id,
    pre_order_id: d.preOrderId ? String(d.preOrderId) : null,
    request_ref: d.requestRef ? String(d.requestRef) : undefined,
    customer_uid: String(d.customerUid || ''),
    customer_id: String(d.customerId || ''),
    customer_name: String(d.customerName || ''),
    customer_mobile: String(d.customerMobile || ''),
    customer_email: String(d.customerEmail || ''),
    delivery_address: String(d.deliveryAddress || ''),
    product_id: String(d.productId || ''),
    variant_id: d.variantId ? String(d.variantId) : undefined,
    variant_code: d.variantCode ? Number(d.variantCode) : undefined,
    pack_size: d.packSize ? String(d.packSize) : undefined,
    product_name: String(d.productName || ''),
    product_image: String(d.productImage || ''),
    unit: (d.unit as SellingUnit) || 'KG',
    quantity: Number(d.quantity || 1),
    unit_price: Number(d.unitPrice || 0),
    total_amount: Number(d.totalAmount || 0),
    payment_method: (d.paymentMethod as PaymentProviderMethod) || 'manual_upi',
    payment_status: (d.paymentStatus as PaymentStatus) || 'Pending',
    payment_verified: Boolean(d.paymentVerified),
    pre_order_status: (d.preOrderStatus as PreOrderStatus) || 'Pending',
    expected_collection_date: String(d.expectedCollectionDate || ''),
    notes: String(d.notes || ''),
    razorpay_order_id: String(d.razorpayOrderId || ''),
    razorpay_payment_id: String(d.razorpayPaymentId || ''),
    utr_number: d.utrNumber ? String(d.utrNumber) : undefined,
    payment_proof_id: d.paymentProofId ? String(d.paymentProofId) : undefined,
    payment_proof_public_id: d.paymentProofPublicId ? String(d.paymentProofPublicId) : undefined,
    payment_proof_resource_type: d.paymentProofResourceType === 'image' ? 'image' : undefined,
    payment_proof_uploaded_at: d.paymentProofUploadedAt ? toIso(d.paymentProofUploadedAt) : undefined,
    payment_proof_status: d.paymentProofStatus ? (String(d.paymentProofStatus) as PaymentProofStatus) : undefined,
    payment_submitted_at: d.paymentSubmittedAt ? toIso(d.paymentSubmittedAt) : undefined,
    payment_rejection_reason: d.paymentRejectionReason ? String(d.paymentRejectionReason) : undefined,
    approved_by_admin_id: d.approvedByAdminId ? String(d.approvedByAdminId) : null,
    approved_at: d.approvedAt ? toIso(d.approvedAt) : null,
    processed_by_shopkeeper_id: d.processedByShopkeeperId ? String(d.processedByShopkeeperId) : null,
    status_updated_at: d.statusUpdatedAt ? toIso(d.statusUpdatedAt) : undefined,
    status_updated_by_uid: d.statusUpdatedByUid ? String(d.statusUpdatedByUid) : undefined,
    status_updated_by_role:
      d.statusUpdatedByRole === 'admin' || d.statusUpdatedByRole === 'shopkeeper' || d.statusUpdatedByRole === 'customer'
        ? d.statusUpdatedByRole
        : undefined,
    status_updated_by_name: d.statusUpdatedByName ? String(d.statusUpdatedByName) : undefined,
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapShopkeeperPreOrder(id: string, d: Record<string, unknown>): ShopkeeperPreOrder {
  return {
    id,
    pre_order_id: String(d.preOrderId || id),
    customer_id: String(d.customerId || ''),
    customer_name: String(d.customerName || ''),
    customer_mobile: String(d.customerMobile || ''),
    variant_code: d.variantCode ? Number(d.variantCode) : undefined,
    product_name: String(d.productName || ''),
    pack_size: d.packSize ? String(d.packSize) : undefined,
    unit: (d.unit as SellingUnit) || 'KG',
    quantity: Number(d.quantity || 1),
    product_image: String(d.productImage || ''),
    expected_collection_date: String(d.expectedCollectionDate || ''),
    notes: String(d.notes || ''),
    pre_order_status: (d.preOrderStatus as PreOrderStatus) || 'Confirmed',
    processed_by_shopkeeper_id: d.processedByShopkeeperId ? String(d.processedByShopkeeperId) : null,
    status_updated_at: d.statusUpdatedAt ? toIso(d.statusUpdatedAt) : undefined,
    status_updated_by_uid: d.statusUpdatedByUid ? String(d.statusUpdatedByUid) : undefined,
    status_updated_by_role:
      d.statusUpdatedByRole === 'admin' || d.statusUpdatedByRole === 'shopkeeper' || d.statusUpdatedByRole === 'customer'
        ? d.statusUpdatedByRole
        : undefined,
    status_updated_by_name: d.statusUpdatedByName ? String(d.statusUpdatedByName) : undefined,
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapOrderStatusHistory(id: string, d: Record<string, unknown>): OrderStatusHistoryEntry {
  const roleRaw = String(d.updatedByRole || 'admin');
  const updatedByRole: UserRole =
    roleRaw === 'shopkeeper' || roleRaw === 'customer' ? roleRaw : 'admin';
  return {
    id,
    order_internal_id: String(d.orderInternalId || ''),
    order_ref: String(d.orderRef || ''),
    order_kind: d.orderKind === 'preorder' ? 'preorder' : 'normal',
    previous_status: String(d.previousStatus || ''),
    new_status: String(d.newStatus || ''),
    updated_by_uid: String(d.updatedByUid || ''),
    updated_by_role: updatedByRole,
    updated_by_name: String(d.updatedByName || ''),
    timestamp: toIso(d.timestamp),
  };
}

function appendOrderStatusHistory(
  batch: ReturnType<typeof writeBatch>,
  entry: {
    orderInternalId: string;
    orderRef: string;
    orderKind: 'normal' | 'preorder';
    previousStatus: string;
    newStatus: string;
    actor: AuthSessionUser;
    role: UserRole;
  }
): void {
  const histId = makeDocId('osh');
  batch.set(doc(db, 'orderStatusHistory', histId), {
    id: histId,
    orderInternalId: entry.orderInternalId,
    orderRef: entry.orderRef.slice(0, 64),
    orderKind: entry.orderKind,
    previousStatus: entry.previousStatus.slice(0, 64),
    newStatus: entry.newStatus.slice(0, 64),
    updatedByUid: entry.actor.id,
    updatedByRole: entry.role,
    updatedByName: (entry.actor.full_name || entry.actor.email || entry.role).slice(0, 120),
    timestamp: serverTimestamp(),
  });
}

function mapPayment(id: string, d: Record<string, unknown>): PaymentRecord {
  const method = String(d.paymentMethod || 'manual_upi');
  return {
    id,
    customer_uid: String(d.customerUid || ''),
    customer_id: String(d.customerId || ''),
    customer_name: String(d.customerName || ''),
    order_id: d.orderId ? String(d.orderId) : null,
    pre_order_id: d.preOrderId ? String(d.preOrderId) : null,
    payment_gateway:
      (d.paymentGateway as PaymentRecord['payment_gateway']) ||
      (method === 'cod' ? 'Cash on Delivery' : method === 'razorpay' ? 'Razorpay' : 'Manual UPI'),
    gateway_mode:
      (d.gatewayMode as PaymentRecord['gateway_mode']) ||
      (method === 'cod' ? 'cod' : method === 'razorpay' ? 'live' : 'manual_upi'),
    razorpay_order_id: String(d.razorpayOrderId || ''),
    transaction_id: String(d.transactionId || ''),
    amount: Number(d.amount || 0),
    currency: String(d.currency || 'INR'),
    payment_type: (d.paymentType as PaymentRecord['payment_type']) || 'normal_order',
    payment_status: (d.status as PaymentStatus) || 'Pending',
    verified: Boolean(d.verified),
    created_at: toIso(d.createdAt),
    updated_at: toIso(d.updatedAt),
  };
}

function mapVerification(id: string, d: Record<string, unknown>): PaymentVerificationSubmission {
  const rawDetail = Array.isArray(d.itemsDetail) ? (d.itemsDetail as PaymentVerificationSubmission['items_detail']) : undefined;
  const rawHist = Array.isArray(d.history) ? (d.history as PaymentVerificationSubmission['history']) : [];
  return {
    id,
    order_type: (d.orderType as PaymentVerificationSubmission['order_type']) || 'normal_order',
    order_internal_id: String(d.orderInternalId || ''),
    order_ref: String(d.orderRef || ''),
    customer_profile_id: String(d.customerUid || ''),
    customer_id: String(d.customerId || ''),
    customer_name: String(d.customerName || ''),
    customer_mobile: String(d.customerMobile || ''),
    items_summary: String(d.itemsSummary || ''),
    items_detail: rawDetail,
    expected_collection_date: d.expectedCollectionDate ? String(d.expectedCollectionDate) : undefined,
    amount: Number(d.amount || 0),
    utr_number: String(d.utrNumber || ''),
    proof_file_name: String(d.proofFileName || ''),
    proof_storage_key: String(d.proofStorageKey || ''),
    proof_download_url: d.proofDownloadUrl ? String(d.proofDownloadUrl) : undefined,
    proof_mime_type: String(d.proofMimeType || ''),
    proof_size_bytes: Number(d.proofSizeBytes || 0),
    payment_method: d.paymentMethod ? (String(d.paymentMethod) as PaymentProviderMethod) : undefined,
    payment_proof_public_id: d.paymentProofPublicId ? String(d.paymentProofPublicId) : undefined,
    payment_proof_resource_type: d.paymentProofResourceType === 'image' ? 'image' : undefined,
    payment_proof_format: d.paymentProofFormat ? String(d.paymentProofFormat) : undefined,
    payment_proof_uploaded_at: d.paymentProofUploadedAt ? toIso(d.paymentProofUploadedAt) : undefined,
    payment_proof_status: d.paymentProofStatus ? (String(d.paymentProofStatus) as PaymentProofStatus) : undefined,
    status: (d.status as PaymentVerificationSubmission['status']) || 'Verification Pending',
    rejection_reason: String(d.rejectionReason || ''),
    submitted_at: toIso(d.submittedAt || d.createdAt),
    reviewed_by_admin_id: d.reviewedByAdminId ? String(d.reviewedByAdminId) : null,
    reviewed_by_admin_name: d.reviewedByAdminName ? String(d.reviewedByAdminName) : null,
    reviewed_at: d.reviewedAt ? toIso(d.reviewedAt) : null,
    history: rawHist,
  };
}

// ---------------------------------------------------------------------------
// Public & Customer Catalog (Real-time Firestore listeners!)
// ---------------------------------------------------------------------------
export async function fetchStoreSettings(): Promise<StoreSettings> {
  try {
    const snap = await getDoc(doc(db, 'settings', 'store'));
    if (!snap.exists()) return DEFAULT_STORE_SETTINGS;
    const d = snap.data();
    return {
      store_name: normalizeStoreName(d.storeName),
      contact_phone: normalizeContactPhone(d.contactPhone),
      contact_email: normalizeContactEmail(d.contactEmail),
      store_address: normalizeStoreAddress(d.storeAddress),
      pickup_hours: String(d.pickupHours || DEFAULT_STORE_SETTINGS.pickup_hours),
      low_stock_threshold: Number(d.lowStockThreshold ?? 15),
      delivery_charge: Number(d.deliveryCharge ?? 0),
      free_delivery_threshold: Number(d.freeDeliveryThreshold ?? 0),
      cod_enabled: false,
      razorpay_configured: false,
      manual_upi_enabled: d.manualUpiEnabled !== false,
    };
  } catch {
    return DEFAULT_STORE_SETTINGS;
  }
}

export async function fetchUpiSettings(): Promise<ManualUpiSettings> {
  try {
    const snap = await getDoc(doc(db, 'settings', 'upi'));
    if (!snap.exists()) return DEFAULT_UPI_SETTINGS;
    const d = snap.data();
    return {
      enabled: d.enabled !== false,
      upi_id: String(d.upiId || ''),
      display_name: normalizeStoreName(d.displayName),
      qr_image_url: String(d.qrImageUrl || ''),
      qr_public_id: String(d.qrPublicId || ''),
      instructions: String(d.instructions || DEFAULT_UPI_SETTINGS.instructions),
      updated_at: toIso(d.updatedAt),
    };
  } catch {
    return DEFAULT_UPI_SETTINGS;
  }
}

export function subscribePublicCatalog(callbacks: {
  onCategories: (cats: Category[]) => void;
  onProducts: (products: Product[]) => void;
  onError?: (err: Error) => void;
}): Unsubscribe {
  let latestProds: { id: string; data: Record<string, unknown> }[] = [];
  let latestVars: ProductVariant[] = [];

  const emitProducts = () => {
    const list = latestProds
      .map((p) => mapProduct(p.id, p.data, latestVars))
      .sort((a, b) => a.product_name.localeCompare(b.product_name));
    callbacks.onProducts(list);
  };

  const unsubCats = onSnapshot(
    query(collection(db, 'categories'), where('status', '==', 'active'), limit(100)),
    (snap) => {
      const cats = snap.docs
        .map((d) => mapCategory(d.id, d.data()))
        .sort((a, b) => a.category_name.localeCompare(b.category_name));
      callbacks.onCategories(cats);
    },
    (err) => {
      callbacks.onError?.(new Error(extractFriendlyError(err)));
    }
  );

  const unsubVars = onSnapshot(
    query(
      collection(db, 'productVariants'),
      where('availability', 'in', ['available', 'out_of_stock']),
      limit(300)
    ),
    (snap) => {
      latestVars = snap.docs.map((d) => mapVariant(d.id, d.data()));
      emitProducts();
    },
    (err) => {
      callbacks.onError?.(new Error(extractFriendlyError(err)));
    }
  );

  const unsubProds = onSnapshot(
    query(
      collection(db, 'products'),
      where('availability', 'in', ['available', 'out_of_stock']),
      limit(200)
    ),
    (snap) => {
      latestProds = snap.docs.map((d) => ({ id: d.id, data: d.data() }));
      emitProducts();
    },
    (err) => {
      callbacks.onError?.(new Error(extractFriendlyError(err)));
    }
  );

  return () => {
    unsubCats();
    unsubVars();
    unsubProds();
  };
}

// ---------------------------------------------------------------------------
// Customer Orders, Pre-Orders & Payments
// ---------------------------------------------------------------------------
export function subscribeCustomerOrders(
  customerUid: string,
  onData: (orders: Order[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  return onSnapshot(
    query(collection(db, 'orders'), where('customerUid', '==', customerUid), limit(100)),
    (snap) => {
      const list = snap.docs
        .map((d) => mapOrder(d.id, d.data()))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      onData(list);
    },
    (err) => onError?.(new Error(extractFriendlyError(err)))
  );
}

export function subscribeCustomerPreOrders(
  customerUid: string,
  onData: (preOrders: PreOrder[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  return onSnapshot(
    query(collection(db, 'preOrders'), where('customerUid', '==', customerUid), limit(100)),
    (snap) => {
      const list = snap.docs
        .map((d) => mapPreOrder(d.id, d.data()))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      onData(list);
    },
    (err) => onError?.(new Error(extractFriendlyError(err)))
  );
}

// ---------------------------------------------------------------------------
// Per-User Persisted Shopping Cart (/carts/{uid})
// ---------------------------------------------------------------------------
export async function fetchUserCart(uid: string): Promise<PersistedCartItem[]> {
  if (!uid) return [];
  try {
    const snap = await getDoc(doc(db, 'carts', uid));
    if (!snap.exists()) return [];
    const data = snap.data() as Record<string, unknown>;
    const rawItems = Array.isArray(data.items) ? (data.items as Record<string, unknown>[]) : [];
    return rawItems
      .filter((it) => it && typeof it.productId === 'string' && it.productId.trim().length > 0)
      .slice(0, 50)
      .map((it) => ({
        product_id: String(it.productId),
        product_code: String(it.productCode || ''),
        product_name: String(it.productName || ''),
        variant_id: String(it.variantId || ''),
        variant_code: Number(it.variantCode || 101),
        pack_size: String(it.packSize || ''),
        unit: ((it.unit as SellingUnit) || 'Packet'),
        selling_unit_qty: typeof it.sellingUnitQty === 'number' ? it.sellingUnitQty : undefined,
        selling_unit_measurement: normalizeSellingUnitMeasurement(it.sellingUnitMeasurement),
        price: Number(it.price || 0),
        image_url: String(it.imageUrl || ''),
        quantity: Math.max(1, Math.floor(Number(it.quantity || 1))),
      }));
  } catch {
    return [];
  }
}

export async function saveUserCart(uid: string, items: CartItem[]): Promise<void> {
  if (!uid) return;
  const serialized = items.slice(0, 50).map((c) => {
    const entry: Record<string, unknown> = {
      productId: c.product.id,
      productCode: c.product.product_code || '',
      productName: c.product.product_name.slice(0, 140),
      variantId: c.variant.id,
      variantCode: c.variant.variant_code,
      packSize: (c.variant.pack_size || '').slice(0, 60),
      unit: c.variant.unit,
      price: roundMoney(c.variant.price),
      imageUrl: (c.variant.image_url || c.product.image_url || '').slice(0, 2048),
      quantity: Math.max(1, Math.floor(c.quantity)),
    };
    if (typeof c.product.selling_unit_qty === 'number') {
      entry.sellingUnitQty = c.product.selling_unit_qty;
    }
    if (c.product.selling_unit_measurement) {
      entry.sellingUnitMeasurement = c.product.selling_unit_measurement;
    }
    return entry;
  });
  await setDoc(doc(db, 'carts', uid), {
    uid,
    items: serialized,
    updatedAt: serverTimestamp(),
  });
}

export async function clearUserCart(uid: string): Promise<void> {
  if (!uid) return;
  await setDoc(doc(db, 'carts', uid), {
    uid,
    items: [],
    updatedAt: serverTimestamp(),
  });
}

export async function createCustomerOrder(input: {
  user: AuthSessionUser;
  cart: CartItem[];
  paymentMethod: 'manual_upi' | 'manual_upi_qr';
  utrNumber: string;
  fulfillmentType?: FulfillmentType;
  deliveryAddress?: string;
  clientOrderId?: string;
  settings: StoreSettings;
}): Promise<{ order: Order; paymentId: string; deduplicated?: boolean }> {
  if (input.cart.length === 0) throw new Error('Your cart is empty.');

  const invalidMethod =
    input.paymentMethod !== 'manual_upi' && input.paymentMethod !== 'manual_upi_qr';
  if (invalidMethod) {
    throw new Error('Cash on Delivery is no longer available. Please pay via UPI QR and enter your UTR number.');
  }

  const normalizedMethod: PaymentProviderMethod = 'manual_upi_qr';
  const check = normalizeAndValidateUtr(input.utrNumber || '');
  if (!check.valid) throw new Error(check.error || 'Please enter a valid UTR number.');
  const cleanedUtr = check.value;

  if (input.fulfillmentType === 'delivery') {
    throw new Error('Delivery is not available. Orders are Store Pickup only.');
  }
  const fulfillmentType: FulfillmentType = 'pickup';

  // Use a deterministic client-supplied order doc ID when provided so double-clicks / retries are 100% idempotent.
  const sanitizedClientOrderId =
    input.clientOrderId && /^[a-zA-Z0-9_-]{8,80}$/.test(input.clientOrderId)
      ? input.clientOrderId
      : '';
  const docId = sanitizedClientOrderId || makeDocId('ord');

  // Pre-flight idempotency check (avoids consuming a sequence number on duplicate retries)
  if (sanitizedClientOrderId) {
    const existingSnap = await getDoc(doc(db, 'orders', docId));
    if (existingSnap.exists()) {
      const existingData = existingSnap.data() as Record<string, unknown>;
      return {
        order: mapOrder(docId, existingData),
        paymentId: String(existingData.utrNumber || cleanedUtr),
        deduplicated: true,
      };
    }
  }

  const seq = await nextSequenceNumber('order');
  const orderRef = `ORD${seq}`;
  const paymentDocId = makeDocId('pay');

  const itemsPayload = input.cart.map((c, idx) => {
    const unitPrice = roundMoney(c.variant.price);
    const qty = Math.max(1, Math.floor(c.quantity));
    return {
      id: `${docId}-i${idx + 1}`,
      productId: c.product.id,
      productCode: (c.product.product_code || '').trim().slice(0, 32),
      variantId: c.variant.id,
      variantCode: c.variant.variant_code,
      packSize: c.variant.pack_size,
      productName: c.product.product_name,
      unit: c.variant.unit,
      quantity: qty,
      unitPrice,
      subtotal: roundMoney(unitPrice * qty),
    };
  });

  // Aggregate requested quantities per product & variant so stock deduction is always exact
  const prodTotals = new Map<string, number>();
  const varTotals = new Map<string, number>();
  for (const it of itemsPayload) {
    prodTotals.set(it.productId, (prodTotals.get(it.productId) || 0) + it.quantity);
    if (it.variantId) {
      varTotals.set(it.variantId, (varTotals.get(it.variantId) || 0) + it.quantity);
    }
  }

  const subtotal = roundMoney(itemsPayload.reduce((sum, it) => sum + it.subtotal, 0));
  const deliveryCharge = 0;
  const totalAmount = subtotal;

  const paymentStatus: PaymentStatus = 'UTR Submitted / Unverified';
  const orderStatus: NormalOrderStatus = 'Confirmed';
  const actorName = (input.user.full_name || input.user.email || 'Customer').slice(0, 120);

  let existingOrderResult: Order | null = null;
  let finalizedItems = itemsPayload;

  try {
    await runTransaction(db, async (tx) => {
      // 1. ALL READS FIRST (Firestore transaction requirement)
      const orderRefDoc = doc(db, 'orders', docId);
      const existingOrderSnap = await tx.get(orderRefDoc);
      if (existingOrderSnap.exists()) {
        existingOrderResult = mapOrder(docId, existingOrderSnap.data() as Record<string, unknown>);
        return;
      }

      const prodSnaps = new Map<string, Awaited<ReturnType<typeof tx.get>>>();
      for (const pid of prodTotals.keys()) {
        prodSnaps.set(pid, await tx.get(doc(db, 'products', pid)));
      }
      const varSnaps = new Map<string, Awaited<ReturnType<typeof tx.get>>>();
      for (const vid of varTotals.keys()) {
        varSnaps.set(vid, await tx.get(doc(db, 'productVariants', vid)));
      }

      // 2. VALIDATE STOCK & AVAILABILITY
      for (const [pid, qtyNeeded] of prodTotals.entries()) {
        const snap = prodSnaps.get(pid);
        if (!snap || !snap.exists()) {
          throw new Error('One of the products in your cart is no longer available.');
        }
        const pd = snap.data() as Record<string, unknown>;
        if (pd.availability === 'disabled') {
          throw new Error(`${String(pd.productName || 'Product')} is currently unavailable.`);
        }
        const currentStock = Math.max(0, Math.floor(Number(pd.stockQuantity || 0)));
        if (currentStock < qtyNeeded) {
          throw new Error(
            `Only ${currentStock} packet${currentStock === 1 ? '' : 's'} of ${String(pd.productName || 'this item')} available in stock.`
          );
        }
      }
      for (const [vid, qtyNeeded] of varTotals.entries()) {
        const snap = varSnaps.get(vid);
        if (snap && snap.exists()) {
          const vd = snap.data() as Record<string, unknown>;
          if (vd.availability === 'disabled') {
            throw new Error('One of the selected pack sizes is currently unavailable.');
          }
          const currentStock = Math.max(0, Math.floor(Number(vd.stockQuantity || 0)));
          if (currentStock < qtyNeeded) {
            throw new Error(
              `Only ${currentStock} packet${currentStock === 1 ? '' : 's'} left for the selected pack size (${String(vd.packSize || '')}).`
            );
          }
        }
      }

      // Resolve authoritative Product IDs (productCode) directly from Firestore product docs
      const itemsWithAuthoritativeCodes = itemsPayload.map((it) => {
        const pd = prodSnaps.get(it.productId)?.data() as Record<string, unknown> | undefined;
        const authoritativeCode = String(pd?.productCode || it.productCode || '').trim().slice(0, 32);
        return {
          ...it,
          productCode: authoritativeCode,
        };
      });
      finalizedItems = itemsWithAuthoritativeCodes;

      // 3. ATOMIC STOCK DEDUCTION + INVENTORY AUDIT LOGS
      for (const [pid, qtyNeeded] of prodTotals.entries()) {
        const snap = prodSnaps.get(pid)!;
        const pd = snap.data() as Record<string, unknown>;
        const prevQty = Math.max(0, Math.floor(Number(pd.stockQuantity || 0)));
        const nextQty = Math.max(0, prevQty - qtyNeeded);
        const nextAvail = nextQty === 0 ? 'out_of_stock' : 'available';
        tx.update(doc(db, 'products', pid), {
          stockQuantity: nextQty,
          availability: nextAvail,
          updatedAt: serverTimestamp(),
        });
        const logId = makeDocId('log');
        tx.set(doc(db, 'inventoryLogs', logId), {
          id: logId,
          productId: pid,
          productCode: String(pd.productCode || '').slice(0, 32),
          productName: String(pd.productName || '').slice(0, 140),
          changeType: 'order_deduct',
          quantityChanged: nextQty - prevQty,
          previousQuantity: prevQty,
          newQuantity: nextQty,
          referenceId: orderRef,
          reason: `Order placed (${orderRef})`,
          note: `Deducted ${qtyNeeded} packet${qtyNeeded === 1 ? '' : 's'} for pickup order ${orderRef}`,
          actorUid: input.user.id,
          actorRole: 'customer',
          createdAt: serverTimestamp(),
        });
      }

      for (const [vid, qtyNeeded] of varTotals.entries()) {
        const snap = varSnaps.get(vid);
        if (snap && snap.exists()) {
          const vd = snap.data() as Record<string, unknown>;
          const prevQty = Math.max(0, Math.floor(Number(vd.stockQuantity || 0)));
          const nextQty = Math.max(0, prevQty - qtyNeeded);
          tx.update(doc(db, 'productVariants', vid), {
            stockQuantity: nextQty,
            availability: nextQty === 0 ? 'out_of_stock' : 'available',
            updatedAt: serverTimestamp(),
          });
        }
      }

      // 4. ATOMIC UTR UNIQUENESS LOCK (zero-PII doc keyed by uppercase UTR)
      tx.set(doc(db, 'utrLocks', cleanedUtr), {
        createdAt: serverTimestamp(),
      });

      // 5. CREATE ORDER
      const orderDoc: Record<string, unknown> = {
        id: docId,
        orderId: orderRef,
        customerUid: input.user.id,
        customerId: input.user.customer_id || `USR-${input.user.id.slice(0, 6)}`,
        customerName: input.user.full_name.slice(0, 120),
        customerMobile: input.user.mobile_number.slice(0, 32),
        customerEmail: input.user.email.slice(0, 200),
        fulfillmentType,
        items: itemsWithAuthoritativeCodes,
        subtotal,
        deliveryCharge: 0,
        discount: 0,
        totalAmount,
        paymentMethod: normalizedMethod,
        paymentStatus,
        paymentVerified: false,
        orderStatus,
        razorpayOrderId: '',
        razorpayPaymentId: '',
        utrNumber: cleanedUtr,
        stockDeducted: true,
        stockRestored: false,
        statusUpdatedAt: serverTimestamp(),
        statusUpdatedByUid: input.user.id,
        statusUpdatedByRole: 'customer',
        statusUpdatedByName: actorName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      tx.set(orderRefDoc, orderDoc);

      // 6. AUTO-CREATE STRICTLY PRICE-FREE SHOPKEEPER MIRROR FOR CONFIRMED UPI ORDERS
      tx.set(doc(db, 'shopkeeperOrders', docId), {
        id: docId,
        orderId: orderRef,
        customerId: input.user.customer_id || `USR-${input.user.id.slice(0, 6)}`,
        customerName: input.user.full_name.slice(0, 120),
        customerMobile: input.user.mobile_number.slice(0, 32),
        fulfillmentType,
        items: itemsWithAuthoritativeCodes.map((it) => ({
          productId: it.productId,
          productCode: it.productCode,
          variantCode: it.variantCode || 0,
          productName: it.productName,
          packSize: it.packSize || '',
          unit: it.unit,
          quantity: it.quantity,
        })),
        orderStatus: 'Confirmed',
        processedByShopkeeperId: null,
        statusUpdatedAt: serverTimestamp(),
        statusUpdatedByUid: input.user.id,
        statusUpdatedByRole: 'customer',
        statusUpdatedByName: actorName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      // 7. INITIAL STATUS HISTORY ENTRY
      const histId = makeDocId('osh');
      tx.set(doc(db, 'orderStatusHistory', histId), {
        id: histId,
        orderInternalId: docId,
        orderRef,
        orderKind: 'normal',
        previousStatus: '',
        newStatus: orderStatus,
        updatedByUid: input.user.id,
        updatedByRole: 'customer',
        updatedByName: actorName,
        timestamp: serverTimestamp(),
      });

      // 8. PAYMENT RECORD (NEVER exposed to shopkeeper)
      tx.set(doc(db, 'payments', paymentDocId), {
        id: paymentDocId,
        orderId: orderRef,
        preOrderId: null,
        customerUid: input.user.id,
        customerId: input.user.customer_id || `USR-${input.user.id.slice(0, 6)}`,
        customerName: input.user.full_name.slice(0, 120),
        paymentMethod: normalizedMethod,
        paymentGateway: 'Manual UPI',
        gatewayMode: 'manual_upi',
        transactionId: cleanedUtr,
        razorpayOrderId: '',
        amount: totalAmount,
        currency: 'INR',
        paymentType: 'normal_order',
        status: 'Pending',
        verified: false,
        gatewayReference: cleanedUtr,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      // 9. ADMIN NOTIFICATION
      const notifId = makeDocId('ntf');
      tx.set(doc(db, 'notifications', notifId), {
        id: notifId,
        recipientRole: 'admin',
        recipientUid: '',
        title: 'New Confirmed Pickup Order',
        message: `${input.user.full_name} placed ${orderRef} (Pickup · UPI + UTR) for ₹${totalAmount.toFixed(2)}.`,
        type: 'order',
        referenceId: orderRef,
        read: false,
        createdAt: serverTimestamp(),
      });
    });
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'permission-denied') {
      throw new Error(
        'This UTR number may already have been submitted for another order, or the order could not be saved. Please check your UTR and try again.'
      );
    }
    if (err instanceof Error && !code) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, `orders/${docId}`);
  }

  if (existingOrderResult) {
    return {
      order: existingOrderResult,
      paymentId: (existingOrderResult as Order).utr_number || cleanedUtr,
      deduplicated: true,
    };
  }

  const nowIso = new Date().toISOString();
  return {
    paymentId: paymentDocId,
    order: {
      id: docId,
      order_id: orderRef,
      customer_uid: input.user.id,
      customer_id: input.user.customer_id || '',
      customer_name: input.user.full_name,
      customer_mobile: input.user.mobile_number,
      customer_email: input.user.email,
      fulfillment_type: fulfillmentType,
      items: finalizedItems.map((it) => ({
        id: it.id,
        order_id: docId,
        product_id: it.productId,
        product_code: it.productCode || undefined,
        variant_id: it.variantId,
        variant_code: it.variantCode,
        pack_size: it.packSize,
        product_name: it.productName,
        unit: it.unit,
        quantity: it.quantity,
        unit_price: it.unitPrice,
        subtotal: it.subtotal,
      })),
      subtotal,
      delivery_charge: deliveryCharge,
      discount: 0,
      total_amount: totalAmount,
      payment_method: normalizedMethod,
      payment_status: paymentStatus,
      payment_verified: false,
      order_status: orderStatus,
      utr_number: cleanedUtr,
      stock_deducted: true,
      stock_restored: false,
      razorpay_order_id: '',
      razorpay_payment_id: '',
      processed_by_shopkeeper_id: null,
      created_at: nowIso,
      updated_at: nowIso,
    },
  };
}

export async function createCustomerPreOrder(input: {
  user: AuthSessionUser;
  product: Product;
  variant: ProductVariant;
  quantity: number;
  expectedCollectionDate: string;
  notes?: string;
}): Promise<PreOrder> {
  const qty = Math.max(1, Math.floor(input.quantity));
  const unitPrice = roundMoney(input.variant.pre_order_price ?? input.variant.price);
  const totalAmount = roundMoney(unitPrice * qty);
  const seq = await nextSequenceNumber('preOrder');
  const docId = makeDocId('pre');
  const reqRef = `REQ-PRE-${seq}`;

  const batch = writeBatch(db);
  batch.set(doc(db, 'preOrders', docId), {
    id: docId,
    preOrderId: '',
    requestRef: reqRef,
    customerUid: input.user.id,
    customerId: input.user.customer_id || `USR-${input.user.id.slice(0, 6)}`,
    customerName: input.user.full_name.slice(0, 120),
    customerMobile: input.user.mobile_number.slice(0, 32),
    customerEmail: input.user.email.slice(0, 200),
    deliveryAddress: (input.user.address || '').slice(0, 500),
    productId: input.product.id,
    variantId: input.variant.id,
    variantCode: input.variant.variant_code,
    packSize: input.variant.pack_size,
    productName: input.product.product_name.slice(0, 140),
    productImage: safeUrl(input.variant.image_url || input.product.image_url),
    unit: input.variant.unit,
    quantity: qty,
    unitPrice,
    totalAmount,
    paymentMethod: 'manual_upi',
    paymentStatus: 'Awaiting Payment',
    paymentVerified: false,
    preOrderStatus: 'Awaiting Payment',
    expectedCollectionDate: input.expectedCollectionDate,
    notes: (input.notes || '').slice(0, 500),
    razorpayOrderId: '',
    razorpayPaymentId: '',
    statusUpdatedAt: serverTimestamp(),
    statusUpdatedByUid: input.user.id,
    statusUpdatedByRole: 'customer',
    statusUpdatedByName: input.user.full_name.slice(0, 120),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  appendOrderStatusHistory(batch, {
    orderInternalId: docId,
    orderRef: reqRef,
    orderKind: 'preorder',
    previousStatus: '',
    newStatus: 'Awaiting Payment',
    actor: input.user,
    role: 'customer',
  });

  const payId = makeDocId('pay');
  batch.set(doc(db, 'payments', payId), {
    id: payId,
    orderId: null,
    preOrderId: reqRef,
    customerUid: input.user.id,
    customerId: input.user.customer_id || `USR-${input.user.id.slice(0, 6)}`,
    customerName: input.user.full_name.slice(0, 120),
    paymentMethod: 'manual_upi',
    paymentGateway: 'Manual UPI',
    gatewayMode: 'manual_upi',
    transactionId: '',
    razorpayOrderId: '',
    amount: totalAmount,
    currency: 'INR',
    paymentType: 'pre_order_full',
    status: 'Awaiting Payment',
    verified: false,
    gatewayReference: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `preOrders/${docId}`);
  }

  const nowIso = new Date().toISOString();
  return {
    id: docId,
    pre_order_id: null,
    request_ref: reqRef,
    customer_uid: input.user.id,
    customer_id: input.user.customer_id || '',
    customer_name: input.user.full_name,
    customer_mobile: input.user.mobile_number,
    customer_email: input.user.email,
    product_id: input.product.id,
    variant_id: input.variant.id,
    variant_code: input.variant.variant_code,
    pack_size: input.variant.pack_size,
    product_name: input.product.product_name,
    product_image: safeUrl(input.variant.image_url || input.product.image_url),
    unit: input.variant.unit,
    quantity: qty,
    unit_price: unitPrice,
    total_amount: totalAmount,
    payment_method: 'manual_upi',
    payment_status: 'Awaiting Payment',
    payment_verified: false,
    pre_order_status: 'Awaiting Payment',
    expected_collection_date: input.expectedCollectionDate,
    notes: input.notes || '',
    razorpay_order_id: '',
    razorpay_payment_id: '',
    processed_by_shopkeeper_id: null,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

export async function submitManualUpiProof(input: {
  user: AuthSessionUser;
  orderType: 'normal_order' | 'pre_order_full';
  orderInternalId: string;
  orderRef: string;
  amount: number;
  utrNumber: string;
  itemsSummary: string;
  expectedCollectionDate?: string;
  file: File;
  onProgress?: (percent: number) => void;
}): Promise<{ message: string; order_ref: string; status: string }> {
  const cleanedUtr = input.utrNumber.trim().replace(/\s+/g, '');
  if (cleanedUtr.length < 6 || cleanedUtr.length > 32 || !/^[A-Za-z0-9\-_]+$/.test(cleanedUtr)) {
    throw new Error('Enter a valid UPI Transaction Reference / UTR number (6–32 letters or digits).');
  }

  const submissionId = makeDocId('pv');
  const uploaded = await uploadPaymentProofToCloudinary(
    input.file,
    input.orderType,
    input.orderInternalId,
    input.onProgress
  );

  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);
  batch.set(doc(db, 'paymentVerifications', submissionId), {
    id: submissionId,
    orderType: input.orderType,
    orderInternalId: input.orderInternalId,
    orderRef: input.orderRef,
    customerUid: input.user.id,
    customerId: input.user.customer_id || '',
    customerName: input.user.full_name.slice(0, 120),
    customerMobile: input.user.mobile_number.slice(0, 32),
    itemsSummary: input.itemsSummary.slice(0, 500),
    expectedCollectionDate: input.expectedCollectionDate || '',
    amount: roundMoney(input.amount),
    utrNumber: cleanedUtr,
    paymentMethod: 'manual_upi_qr',
    proofFileName: input.file.name.slice(0, 160),
    proofMimeType: uploaded.mimeType,
    proofSizeBytes: uploaded.bytes,
    paymentProofPublicId: uploaded.publicId,
    paymentProofResourceType: uploaded.resourceType,
    paymentProofFormat: uploaded.format,
    paymentProofUploadedAt: nowIso,
    paymentProofStatus: 'submitted',
    status: 'Verification Pending',
    rejectionReason: '',
    submittedAt: nowIso,
    reviewedByAdminId: null,
    reviewedByAdminName: null,
    reviewedAt: null,
    history: [
      {
        action: 'submitted',
        actor_id: input.user.id,
        actor_role: 'customer',
        actor_name: input.user.full_name,
        note: `UTR ${cleanedUtr} submitted for admin verification`,
        timestamp: nowIso,
      },
    ],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  if (input.orderType === 'normal_order') {
    batch.update(doc(db, 'orders', input.orderInternalId), {
      utrNumber: cleanedUtr,
      paymentProofId: submissionId,
      paymentProofPublicId: uploaded.publicId,
      paymentProofResourceType: uploaded.resourceType,
      paymentProofUploadedAt: nowIso,
      paymentProofStatus: 'submitted',
      paymentMethod: 'manual_upi_qr',
      paymentSubmittedAt: nowIso,
      paymentStatus: 'Verification Pending',
      orderStatus: 'Payment Verification Pending',
      paymentRejectionReason: '',
      updatedAt: serverTimestamp(),
    });
  } else {
    batch.update(doc(db, 'preOrders', input.orderInternalId), {
      utrNumber: cleanedUtr,
      paymentProofId: submissionId,
      paymentProofPublicId: uploaded.publicId,
      paymentProofResourceType: uploaded.resourceType,
      paymentProofUploadedAt: nowIso,
      paymentProofStatus: 'submitted',
      paymentMethod: 'manual_upi_qr',
      paymentSubmittedAt: nowIso,
      paymentStatus: 'Verification Pending',
      preOrderStatus: 'Payment Verification Pending',
      paymentRejectionReason: '',
      updatedAt: serverTimestamp(),
    });
  }

  const notifId = makeDocId('ntf');
  batch.set(doc(db, 'notifications', notifId), {
    id: notifId,
    recipientRole: 'admin',
    recipientUid: '',
    title: 'Manual UPI Payment Submitted',
    message: `${input.user.full_name} submitted UTR ${cleanedUtr} for ${input.orderRef} (₹${roundMoney(input.amount).toFixed(2)}).`,
    type: 'payment',
    referenceId: input.orderRef,
    read: false,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `paymentVerifications/${submissionId}`);
  }

  return {
    order_ref: input.orderRef,
    status: 'Verification Pending',
    message: 'Payment proof received securely. Our administrator will verify your UPI transaction and confirm your order shortly.',
  };
}

export async function fetchVerificationProofDownloadUrl(submissionId: string): Promise<{
  url: string;
  downloadUrl: string;
  expiresAt: string;
  expiresInSeconds: number;
  mimeType: string;
  fileName: string;
}> {
  const signed = await fetchSignedPaymentProofUrl(submissionId);
  return {
    url: signed.viewUrl,
    downloadUrl: signed.downloadUrl,
    expiresAt: signed.expiresAt,
    expiresInSeconds: signed.expiresInSeconds,
    mimeType: signed.mimeType,
    fileName: signed.fileName,
  };
}

// ---------------------------------------------------------------------------
// Notifications (Role- and User-Scoped Live Sync)
// ---------------------------------------------------------------------------
export function subscribeNotifications(
  user: AuthSessionUser,
  onData: (items: NotificationItem[]) => void
): Unsubscribe {
  const q =
    user.role === 'admin'
      ? query(collection(db, 'notifications'), where('recipientRole', '==', 'admin'), limit(50))
      : user.role === 'shopkeeper'
      ? query(collection(db, 'notifications'), where('recipientRole', '==', 'shopkeeper'), limit(50))
      : query(collection(db, 'notifications'), where('recipientUid', '==', user.id), limit(50));

  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            recipient_role: (data.recipientRole as UserRole) || 'customer',
            recipient_profile_id: data.recipientUid ? String(data.recipientUid) : null,
            title: String(data.title || ''),
            message: String(data.message || ''),
            type: (data.type as NotificationItem['type']) || 'system',
            reference_id: String(data.referenceId || ''),
            read: Boolean(data.read),
            created_at: toIso(data.createdAt),
          };
        })
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      onData(list);
    },
    (err) => {
      console.warn('Notification listener error:', extractFriendlyError(err));
    }
  );
}

export async function markNotificationRead(id: string): Promise<void> {
  await updateDoc(doc(db, 'notifications', id), { read: true });
}

export async function markAllNotificationsRead(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const batch = writeBatch(db);
  ids.slice(0, 50).forEach((id) => batch.update(doc(db, 'notifications', id), { read: true }));
  await batch.commit();
}

// ---------------------------------------------------------------------------
// SHOPKEEPER DATA LAYER (STRICTLY PRICE-FREE COLLECTIONS ONLY)
// ---------------------------------------------------------------------------
export function subscribeShopkeeperWorkspace(callbacks: {
  onProducts?: (products: ShopkeeperProduct[]) => void;
  onCategories?: (categories: Category[]) => void;
  onOrders: (orders: ShopkeeperOrder[]) => void;
  onPreOrders?: (preOrders: ShopkeeperPreOrder[]) => void;
  onError?: (err: Error) => void;
}): Unsubscribe {
  const unsubOrders = onSnapshot(
    query(collection(db, 'shopkeeperOrders'), limit(500)),
    (snap) => {
      const list = snap.docs
        .map((d) => mapShopkeeperOrder(d.id, d.data()))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      callbacks.onOrders(list);
    },
    (err) => callbacks.onError?.(new Error(extractFriendlyError(err)))
  );

  // Deprecated callbacks stay empty since Shopkeepers only access Search Orders & Completed Orders
  callbacks.onProducts?.([]);
  callbacks.onCategories?.([]);
  callbacks.onPreOrders?.([]);

  return () => {
    unsubOrders();
  };
}

export async function shopkeeperUpdateStock(input: {
  actorUid: string;
  product: ShopkeeperProduct;
  newStock: number;
  availability: 'available' | 'out_of_stock' | 'disabled';
}): Promise<void> {
  const qty = Math.max(0, Math.floor(input.newStock));
  const nextAvail = input.availability === 'disabled' ? 'disabled' : qty > 0 ? 'available' : 'out_of_stock';
  const batch = writeBatch(db);
  batch.update(doc(db, 'shopkeeperProducts', input.product.id), {
    stockQuantity: qty,
    availability: nextAvail,
    updatedAt: serverTimestamp(),
  });
  const logId = makeDocId('log');
  batch.set(doc(db, 'inventoryLogs', logId), {
    id: logId,
    productId: input.product.id,
    productName: input.product.product_name,
    changeType: 'shopkeeper_adjust',
    quantityChanged: qty - input.product.stock_quantity,
    previousQuantity: input.product.stock_quantity,
    newQuantity: qty,
    referenceId: input.product.product_code,
    note: 'Updated by shopkeeper',
    actorUid: input.actorUid,
    createdAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `shopkeeperProducts/${input.product.id}`);
  }
}

export async function shopkeeperUpdateVariantStock(input: {
  actorUid: string;
  variant: ShopkeeperVariant;
  productName: string;
  newStock: number;
  availability: 'available' | 'out_of_stock' | 'disabled';
}): Promise<void> {
  const qty = Math.max(0, Math.floor(input.newStock));
  const nextAvail = input.availability === 'disabled' ? 'disabled' : qty > 0 ? 'available' : 'out_of_stock';
  const batch = writeBatch(db);
  batch.update(doc(db, 'shopkeeperVariants', input.variant.id), {
    stockQuantity: qty,
    availability: nextAvail,
    updatedAt: serverTimestamp(),
  });
  const logId = makeDocId('log');
  batch.set(doc(db, 'inventoryLogs', logId), {
    id: logId,
    productId: input.variant.product_id,
    productName: `${input.productName} (${input.variant.pack_size})`,
    changeType: 'shopkeeper_adjust',
    quantityChanged: qty - input.variant.stock_quantity,
    previousQuantity: input.variant.stock_quantity,
    newQuantity: qty,
    referenceId: `#${input.variant.variant_code}`,
    note: 'Variant stock updated by shopkeeper',
    actorUid: input.actorUid,
    createdAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `shopkeeperVariants/${input.variant.id}`);
  }
}

export async function shopkeeperUpdateOrderStatus(input: {
  orderId: string;
  orderRef: string;
  previousStatus: string;
  status: NormalOrderStatus;
  actor: AuthSessionUser;
}): Promise<void> {
  if (input.status !== 'Delivered') {
    throw new Error('Only the Confirmed to Delivered transition is allowed.');
  }
  const validFromStatuses = [
    'Confirmed',
    'Preparing',
    'Ready for Delivery',
    'Ready for Pickup',
    'Out for Delivery',
  ];

  const actorName = (input.actor.full_name || input.actor.email || 'Shopkeeper').slice(0, 120);
  const shopkeeperCode = input.actor.shopkeeper_id || input.actor.id;

  try {
    await runTransaction(db, async (tx) => {
      const skRef = doc(db, 'shopkeeperOrders', input.orderId);
      const ordRef = doc(db, 'orders', input.orderId);
      const skSnap = await tx.get(skRef);
      if (!skSnap.exists()) {
        throw new Error('Order not found.');
      }
      const currentStatus = String(skSnap.data()?.orderStatus || '');
      if (currentStatus === 'Delivered' || currentStatus === 'Completed') {
        return;
      }
      if (!validFromStatuses.includes(currentStatus)) {
        throw new Error(`Invalid status transition from "${currentStatus}" to "Delivered".`);
      }

      const operationalPatch: Record<string, unknown> = {
        orderStatus: 'Delivered',
        deliveredAt: serverTimestamp(),
        statusUpdatedAt: serverTimestamp(),
        statusUpdatedByUid: input.actor.id,
        statusUpdatedByRole: 'shopkeeper' as const,
        statusUpdatedByName: actorName,
        processedByShopkeeperId: shopkeeperCode,
        updatedAt: serverTimestamp(),
      };

      tx.update(ordRef, operationalPatch);
      tx.update(skRef, operationalPatch);

      const histId = makeDocId('osh');
      tx.set(doc(db, 'orderStatusHistory', histId), {
        id: histId,
        orderInternalId: input.orderId,
        orderRef: input.orderRef,
        orderKind: 'normal',
        previousStatus: currentStatus,
        newStatus: 'Delivered',
        updatedByUid: input.actor.id,
        updatedByRole: 'shopkeeper',
        updatedByName: actorName,
        timestamp: serverTimestamp(),
      });

      const notifId = `ntf_del_${input.orderId}`.slice(0, 128);
      tx.set(doc(db, 'notifications', notifId), {
        id: notifId,
        recipientRole: 'admin',
        recipientUid: '',
        title: 'Order Delivered (Pickup)',
        message: `Order ${input.orderRef} has been collected by the customer and marked Delivered.`,
        type: 'order',
        referenceId: input.orderRef,
        read: false,
        createdAt: serverTimestamp(),
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `orders/${input.orderId}`);
  }
}

export async function shopkeeperUpdatePreOrderStatus(input: {
  preOrderId: string;
  orderRef: string;
  previousStatus: string;
  status: PreOrderStatus;
  actor: AuthSessionUser;
}): Promise<void> {
  const actorName = (input.actor.full_name || input.actor.email || 'Shopkeeper').slice(0, 120);
  const shopkeeperCode = input.actor.shopkeeper_id || input.actor.id;
  const operationalPatch = {
    preOrderStatus: input.status,
    statusUpdatedAt: serverTimestamp(),
    statusUpdatedByUid: input.actor.id,
    statusUpdatedByRole: 'shopkeeper' as const,
    statusUpdatedByName: actorName,
    processedByShopkeeperId: shopkeeperCode,
    updatedAt: serverTimestamp(),
  };

  const batch = writeBatch(db);
  batch.update(doc(db, 'preOrders', input.preOrderId), operationalPatch);
  batch.update(doc(db, 'shopkeeperPreOrders', input.preOrderId), operationalPatch);
  appendOrderStatusHistory(batch, {
    orderInternalId: input.preOrderId,
    orderRef: input.orderRef,
    orderKind: 'preorder',
    previousStatus: input.previousStatus,
    newStatus: input.status,
    actor: input.actor,
    role: 'shopkeeper',
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `preOrders/${input.preOrderId}`);
  }
}

// ---------------------------------------------------------------------------
// ADMIN DATA LAYER
// ---------------------------------------------------------------------------
export interface AdminDataSnapshot {
  products: Product[];
  categories: Category[];
  inventoryLogs: InventoryLog[];
  orders: Order[];
  preOrders: PreOrder[];
  customers: (CustomerRecord & { total_orders: number; total_preorders: number; total_spent: number })[];
  shopkeepers: ShopkeeperRecord[];
  payments: PaymentRecord[];
  paymentTransactions: PaymentTransactionRecord[];
  verifications: PaymentVerificationSubmission[];
  settings: StoreSettings;
  upiSettings: ManualUpiSettings;
  productSales: { product_name: string; unit: string; normal_qty: number; preorder_qty: number; revenue: number; cost: number; profit: number }[];
}

export function subscribeAdminOrdersAndHistory(callbacks: {
  onOrders: (orders: Order[]) => void;
  onPreOrders: (preOrders: PreOrder[]) => void;
  onHistory: (history: OrderStatusHistoryEntry[]) => void;
  onError?: (err: Error) => void;
}): Unsubscribe {
  const unsubOrders = onSnapshot(
    query(collection(db, 'orders'), limit(300)),
    (snap) => {
      const list = snap.docs
        .map((d) => mapOrder(d.id, d.data()))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      callbacks.onOrders(list);
    },
    (err) => callbacks.onError?.(new Error(extractFriendlyError(err)))
  );

  const unsubPre = onSnapshot(
    query(collection(db, 'preOrders'), limit(300)),
    (snap) => {
      const list = snap.docs
        .map((d) => mapPreOrder(d.id, d.data()))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      callbacks.onPreOrders(list);
    },
    (err) => callbacks.onError?.(new Error(extractFriendlyError(err)))
  );

  const unsubHistory = onSnapshot(
    query(collection(db, 'orderStatusHistory'), limit(500)),
    (snap) => {
      const list = snap.docs
        .map((d) => mapOrderStatusHistory(d.id, d.data()))
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      callbacks.onHistory(list);
    },
    (err) => callbacks.onError?.(new Error(extractFriendlyError(err)))
  );

  return () => {
    unsubOrders();
    unsubPre();
    unsubHistory();
  };
}

export async function fetchAdminSnapshot(): Promise<AdminDataSnapshot> {
  try {
    const [
      catSnap,
      prodSnap,
      costSnap,
      varSnap,
      logSnap,
      ordSnap,
      preSnap,
      usrSnap,
      shpSnap,
      paySnap,
      txSnap,
      verSnap,
      settings,
      upiSettings,
    ] = await Promise.all([
      getDocs(query(collection(db, 'categories'), limit(100))),
      getDocs(query(collection(db, 'products'), limit(300))),
      getDocs(query(collection(db, 'productCosts'), limit(300))),
      getDocs(query(collection(db, 'productVariants'), limit(500))),
      getDocs(query(collection(db, 'inventoryLogs'), limit(300))),
      getDocs(query(collection(db, 'orders'), limit(300))),
      getDocs(query(collection(db, 'preOrders'), limit(300))),
      getDocs(query(collection(db, 'users'), limit(500))),
      getDocs(query(collection(db, 'shopkeepers'), limit(100))),
      getDocs(query(collection(db, 'payments'), limit(400))),
      getDocs(query(collection(db, 'paymentTransactions'), limit(400))),
      getDocs(query(collection(db, 'paymentVerifications'), limit(300))),
      fetchStoreSettings(),
      fetchUpiSettings(),
    ]);

    const categories = catSnap.docs
      .map((d) => mapCategory(d.id, d.data()))
      .sort((a, b) => a.category_name.localeCompare(b.category_name));

    const costsByProduct = new Map<string, number>();
    costSnap.docs.forEach((d) => {
      costsByProduct.set(d.id, Number(d.data().purchaseCost || 0));
    });

    const variants = varSnap.docs.map((d) => mapVariant(d.id, d.data()));
    const products = prodSnap.docs
      .map((d) => mapProduct(d.id, d.data(), variants, costsByProduct.get(d.id) ?? 0))
      .sort((a, b) => a.product_name.localeCompare(b.product_name));

    const inventoryLogs: InventoryLog[] = logSnap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          product_id: String(data.productId || ''),
          product_code: data.productCode ? String(data.productCode) : undefined,
          product_name: String(data.productName || ''),
          change_type: (data.changeType as InventoryLog['change_type']) || 'manual_set',
          quantity_changed: Number(data.quantityChanged || 0),
          previous_quantity: Number(data.previousQuantity || 0),
          new_quantity: Number(data.newQuantity || 0),
          reference_id: String(data.referenceId || ''),
          reason: data.reason ? String(data.reason) : undefined,
          note: String(data.note || ''),
          actor_uid: data.actorUid ? String(data.actorUid) : undefined,
          actor_role:
            data.actorRole === 'admin' || data.actorRole === 'shopkeeper' || data.actorRole === 'customer'
              ? data.actorRole
              : undefined,
          created_at: toIso(data.createdAt),
        };
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));

    const orders = ordSnap.docs
      .map((d) => mapOrder(d.id, d.data()))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));

    const preOrders = preSnap.docs
      .map((d) => mapPreOrder(d.id, d.data()))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));

    const payments = paySnap.docs
      .map((d) => mapPayment(d.id, d.data()))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));

    const paymentTransactions: PaymentTransactionRecord[] = txSnap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          payment_id: String(data.paymentId || ''),
          order_id: String(data.orderId || ''),
          event_type: String(data.eventType || ''),
          previous_status: String(data.previousStatus || ''),
          new_status: String(data.newStatus || ''),
          gateway_event_id: String(data.gatewayEventId || ''),
          actor_uid: String(data.actorUid || ''),
          actor_role: (data.actorRole as UserRole) || 'admin',
          note: String(data.note || ''),
          timestamp: toIso(data.timestamp),
        };
      })
      .sort((a, b) => b.timestamp.localeCompare(a.timestamp));

    const verifications = verSnap.docs
      .map((d) => mapVerification(d.id, d.data()))
      .sort((a, b) => b.submitted_at.localeCompare(a.submitted_at));

    const shopkeepers: ShopkeeperRecord[] = shpSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        profile_id: String(data.uid || d.id),
        shopkeeper_id: String(data.shopkeeperId || ''),
        username: data.username ? String(data.username) : undefined,
        full_name: String(data.fullName || ''),
        email: String(data.email || ''),
        mobile_number: String(data.mobileNumber || ''),
        status: data.status === 'inactive' ? 'inactive' : 'active',
        orders_processed: Number(data.ordersProcessed || 0),
        created_at: toIso(data.createdAt),
      };
    });

    const customers = usrSnap.docs
      .filter((d) => d.data().role === 'customer')
      .map((d) => {
        const data = d.data();
        const cid = String(data.customerId || d.id);
        const custOrders = orders.filter((o) => o.customer_uid === d.id || o.customer_id === cid);
        const custPre = preOrders.filter((p) => p.customer_uid === d.id || p.customer_id === cid);
        const spent =
          custOrders.filter((o) => o.payment_verified).reduce((s, o) => s + o.total_amount, 0) +
          custPre.filter((p) => p.payment_verified).reduce((s, p) => s + p.total_amount, 0);
        return {
          id: d.id,
          profile_id: d.id,
          customer_id: cid,
          username: data.username ? String(data.username) : undefined,
          full_name: String(data.fullName || ''),
          mobile_number: String(data.mobileNumber || ''),
          email: String(data.email || ''),
          address: String(data.address || ''),
          status: (data.status === 'inactive' ? 'inactive' : 'active') as 'active' | 'inactive',
          created_at: toIso(data.createdAt),
          total_orders: custOrders.length,
          total_preorders: custPre.length,
          total_spent: roundMoney(spent),
        };
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));

    // Product-wise sales & profit (Admin ONLY)
    const prodById = new Map(products.map((p) => [p.id, p]));
    const salesMap = new Map<
      string,
      { product_name: string; unit: string; normal_qty: number; preorder_qty: number; revenue: number; cost: number; profit: number }
    >();
    const addSale = (productId: string, name: string, unit: string, qty: number, rev: number, isPre: boolean) => {
      const existing = salesMap.get(name) || {
        product_name: name,
        unit,
        normal_qty: 0,
        preorder_qty: 0,
        revenue: 0,
        cost: 0,
        profit: 0,
      };
      const unitCost = Number(prodById.get(productId)?.purchase_cost || 0);
      const itemCost = roundMoney(unitCost * qty);
      if (isPre) existing.preorder_qty += qty;
      else existing.normal_qty += qty;
      existing.revenue = roundMoney(existing.revenue + rev);
      existing.cost = roundMoney(existing.cost + itemCost);
      existing.profit = roundMoney(existing.revenue - existing.cost);
      salesMap.set(name, existing);
    };
    orders
      .filter((o) => o.payment_verified)
      .forEach((o) => o.items.forEach((it) => addSale(it.product_id, it.product_name, it.unit, it.quantity, it.subtotal, false)));
    preOrders
      .filter((p) => p.payment_verified)
      .forEach((p) => addSale(p.product_id, p.product_name, p.unit, p.quantity, p.total_amount, true));

    return {
      products,
      categories,
      inventoryLogs,
      orders,
      preOrders,
      customers,
      shopkeepers,
      payments,
      paymentTransactions,
      verifications,
      settings,
      upiSettings,
      productSales: Array.from(salesMap.values()).sort((a, b) => b.revenue - a.revenue),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'admin-snapshot');
  }
}

// ---------------------------------------------------------------------------
// Admin Catalog Management (Atomic Dual-Write: /products + /productCosts + /shopkeeperProducts)
// ---------------------------------------------------------------------------
export async function adminSaveCategory(
  id: string | null,
  input: { category_name: string; description: string; status: 'active' | 'inactive' }
): Promise<void> {
  const catId = id || makeDocId('cat');
  const payload = {
    id: catId,
    categoryName: input.category_name.trim().slice(0, 100),
    description: input.description.trim().slice(0, 500),
    status: input.status,
    updatedAt: serverTimestamp(),
  };
  if (id) {
    await updateDoc(doc(db, 'categories', catId), payload);
  } else {
    await setDoc(doc(db, 'categories', catId), { ...payload, createdAt: serverTimestamp() });
  }
}

export async function adminDeleteCategory(id: string): Promise<void> {
  await deleteDoc(doc(db, 'categories', id));
}

export async function adminSaveProduct(
  existingId: string | null,
  input: {
    product_code?: string;
    product_name: string;
    category_id?: string;
    image_url: string;
    image_public_id?: string;
    description?: string;
    price: number;
    purchase_cost?: number;
    unit?: SellingUnit;
    selling_unit_qty?: number;
    selling_unit_measurement?: SellingUnitMeasurement;
    stock_quantity: number;
    availability?: 'available' | 'out_of_stock' | 'disabled';
    featured?: boolean;
    seasonal?: boolean;
    offer_label?: string;
    pre_order_enabled?: boolean;
    pre_order_price?: number;
    pre_order_expected_date?: string;
    pre_order_min_qty?: number;
    pre_order_max_qty?: number;
    pre_order_window_start?: string;
    pre_order_window_end?: string;
    existingCode?: string;
    existingBookedQty?: number;
  }
): Promise<string> {
  const isNew = !existingId;
  const prodId = existingId || makeDocId('prd');
  const rawCode = (input.product_code || input.existingCode || '').trim().toUpperCase().slice(0, 32);
  if (!rawCode) {
    throw new Error('Please enter a unique Product ID (for example: SFC-001).');
  }
  if (!/^[A-Z0-9_-]{2,32}$/.test(rawCode)) {
    throw new Error('Product ID can only contain letters, numbers, hyphens, and underscores.');
  }

  // Validate uniqueness of manual Product ID across products collection
  const dupSnap = await getDocs(
    query(collection(db, 'products'), where('productCode', '==', rawCode), limit(5))
  );
  if (dupSnap.docs.some((d) => d.id !== prodId)) {
    throw new Error(`Product ID "${rawCode}" is already used by another product. Please choose a unique ID.`);
  }

  const name = input.product_name.trim().slice(0, 140);
  if (!name) throw new Error('Please enter a product name.');

  const unitMeasurement: SellingUnitMeasurement =
    normalizeSellingUnitMeasurement(input.selling_unit_measurement) ??
    normalizeSellingUnitMeasurement(input.unit) ??
    'kg';
  const unitQty = Number(input.selling_unit_qty);
  if (!Number.isFinite(unitQty) || unitQty <= 0) {
    throw new Error('Selling unit quantity must be a positive number (e.g. 250, 500, 1, 2).');
  }
  const derivedUnit: SellingUnit = sellingUnitMeasurementToUnit(unitMeasurement);
  const packLabel = `${unitQty} ${formatSellingUnitMeasurement(unitMeasurement)}`;

  const stockRaw = Number(input.stock_quantity);
  if (!Number.isFinite(stockRaw) || stockRaw < 0 || !Number.isInteger(stockRaw)) {
    throw new Error('Available stock must be a whole number of packets (0 or greater).');
  }
  const stock = stockRaw;
  const avail = input.availability === 'disabled' ? 'disabled' : stock > 0 ? 'available' : 'out_of_stock';
  const cleanImg = safeUrl(input.image_url);
  const cleanPublicId = cleanImg ? (input.image_public_id || '').trim().slice(0, 200) : '';
  const priceRaw = Number(input.price);
  if (!Number.isFinite(priceRaw) || priceRaw < 0) {
    throw new Error('Selling price must be 0 or greater.');
  }
  const price = roundMoney(priceRaw);
  const prePrice = roundMoney(Number(input.pre_order_price ?? price));

  const batch = writeBatch(db);

  // 1. Customer/Admin catalog doc (NO purchaseCost, categoryId optional for legacy compatibility)
  const prodData: Record<string, unknown> = {
    id: prodId,
    productCode: rawCode,
    productName: name,
    imageUrl: cleanImg,
    imagePublicId: cleanPublicId,
    description: (input.description || '').trim().slice(0, 2000),
    price,
    unit: derivedUnit,
    sellingUnitQty: unitQty,
    sellingUnitMeasurement: unitMeasurement,
    stockQuantity: stock,
    availability: avail,
    featured: Boolean(input.featured),
    seasonal: Boolean(input.seasonal),
    offerLabel: (input.offer_label || '').trim().slice(0, 80),
    preOrderEnabled: Boolean(input.pre_order_enabled),
    preOrderPrice: prePrice,
    preOrderExpectedDate: input.pre_order_expected_date || '',
    preOrderMinQty: Math.max(1, Math.floor(Number(input.pre_order_min_qty || 1))),
    preOrderMaxQty: Math.max(1, Math.floor(Number(input.pre_order_max_qty || 20))),
    preOrderWindowStart: input.pre_order_window_start || '',
    preOrderWindowEnd: input.pre_order_window_end || '',
    preOrderBookedQty: Number(input.existingBookedQty || 0),
    updatedAt: serverTimestamp(),
  };
  if (input.category_id && input.category_id.trim()) {
    prodData.categoryId = input.category_id.trim();
  }

  if (isNew) {
    batch.set(doc(db, 'products', prodId), { ...prodData, createdAt: serverTimestamp() });
  } else {
    batch.update(doc(db, 'products', prodId), prodData);
  }

  // 2. STRICTLY PRICE-FREE Shopkeeper mirror (kept for admin backup/consistency)
  const skData: Record<string, unknown> = {
    id: prodId,
    productCode: rawCode,
    productName: name,
    description: (input.description || '').trim().slice(0, 2000),
    imageUrl: cleanImg,
    unit: derivedUnit,
    sellingUnitQty: unitQty,
    sellingUnitMeasurement: unitMeasurement,
    stockQuantity: stock,
    availability: avail,
    updatedAt: serverTimestamp(),
  };
  if (input.category_id && input.category_id.trim()) {
    skData.categoryId = input.category_id.trim();
  }
  batch.set(doc(db, 'shopkeeperProducts', prodId), skData, { merge: true });

  // 3. Keep default variant synced so cart/checkout immediately reflect selling unit, price, image & stock
  if (isNew) {
    const varCode = await nextSequenceNumber('variant');
    const varId = `var-${varCode}`;
    batch.set(doc(db, 'productVariants', varId), {
      id: varId,
      variantCode: varCode,
      productId: prodId,
      packSize: packLabel,
      unit: derivedUnit,
      price,
      preOrderPrice: prePrice,
      stockQuantity: stock,
      availability: avail,
      imageUrl: cleanImg,
      imagePublicId: cleanPublicId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'shopkeeperVariants', varId), {
      id: varId,
      variantCode: varCode,
      productId: prodId,
      packSize: packLabel,
      unit: derivedUnit,
      stockQuantity: stock,
      availability: avail,
      imageUrl: cleanImg,
      updatedAt: serverTimestamp(),
    });
  } else {
    const existingVars = await getDocs(
      query(collection(db, 'productVariants'), where('productId', '==', prodId), limit(10))
    );
    if (existingVars.docs.length === 1) {
      const vDoc = existingVars.docs[0];
      batch.update(vDoc.ref, {
        packSize: packLabel,
        unit: derivedUnit,
        price,
        stockQuantity: stock,
        availability: avail,
        imageUrl: cleanImg,
        imagePublicId: cleanPublicId,
        updatedAt: serverTimestamp(),
      });
      batch.set(
        doc(db, 'shopkeeperVariants', vDoc.id),
        {
          id: vDoc.id,
          variantCode: Number(vDoc.data().variantCode || 101),
          productId: prodId,
          packSize: packLabel,
          unit: derivedUnit,
          stockQuantity: stock,
          availability: avail,
          imageUrl: cleanImg,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
  }

  await batch.commit();
  return prodId;
}

export async function adminDeleteProduct(productId: string): Promise<void> {
  const varsSnap = await getDocs(
    query(collection(db, 'productVariants'), where('productId', '==', productId), limit(50))
  );
  const batch = writeBatch(db);
  varsSnap.docs.forEach((d) => {
    batch.delete(d.ref);
    batch.delete(doc(db, 'shopkeeperVariants', d.id));
  });
  batch.delete(doc(db, 'products', productId));
  batch.delete(doc(db, 'productCosts', productId));
  batch.delete(doc(db, 'shopkeeperProducts', productId));
  await batch.commit();
}

export interface ProductResetResult {
  deletedCounts: {
    products: number;
    productVariants: number;
    productCosts: number;
    shopkeeperProducts: number;
    shopkeeperVariants: number;
    categories: number;
  };
  cloudinaryProductPublicIds: string[];
}

export async function adminResetAllProductData(
  onProgress?: (message: string) => void
): Promise<ProductResetResult> {
  const publicIdSet = new Set<string>();
  const deletedCounts = {
    products: 0,
    productVariants: 0,
    productCosts: 0,
    shopkeeperProducts: 0,
    shopkeeperVariants: 0,
    categories: 0,
  };

  const purgeCollection = async (
    colName: keyof ProductResetResult['deletedCounts'],
    collectImageIds: boolean
  ) => {
    let total = 0;
    while (true) {
      const snap = await getDocs(query(collection(db, colName), limit(300)));
      if (snap.empty) break;

      const batch = writeBatch(db);
      snap.docs.forEach((docSnap) => {
        if (collectImageIds) {
          const pid = docSnap.data()?.imagePublicId;
          if (typeof pid === 'string' && pid.trim().startsWith('fresh-harvest/products/')) {
            publicIdSet.add(pid.trim());
          }
        }
        batch.delete(docSnap.ref);
      });
      await batch.commit();
      total += snap.size;
      onProgress?.(`Deleted ${total} record(s) from ${colName}…`);

      if (snap.size < 300) break;
    }
    deletedCounts[colName] = total;
  };

  onProgress?.('Clearing product variants…');
  await purgeCollection('productVariants', true);
  onProgress?.('Clearing products…');
  await purgeCollection('products', true);
  onProgress?.('Clearing product cost records…');
  await purgeCollection('productCosts', false);
  onProgress?.('Clearing shopkeeper product mirrors…');
  await purgeCollection('shopkeeperProducts', false);
  onProgress?.('Clearing shopkeeper variant mirrors…');
  await purgeCollection('shopkeeperVariants', false);
  onProgress?.('Clearing categories…');
  await purgeCollection('categories', false);

  return {
    deletedCounts,
    cloudinaryProductPublicIds: Array.from(publicIdSet),
  };
}

export async function adminCreateVariant(
  productId: string,
  input: {
    pack_size: string;
    unit: SellingUnit;
    price: number;
    pre_order_price?: number;
    stock_quantity: number;
    availability: 'available' | 'out_of_stock' | 'disabled';
    image_url?: string;
    image_public_id?: string;
  }
): Promise<ProductVariant> {
  const code = await nextSequenceNumber('variant');
  const varId = `var-${code}`;
  const stock = Math.max(0, Math.floor(Number(input.stock_quantity || 0)));
  const avail = input.availability === 'disabled' ? 'disabled' : stock > 0 ? 'available' : 'out_of_stock';
  const img = safeUrl(input.image_url);
  const publicId = img ? (input.image_public_id || '').trim().slice(0, 200) : '';
  const price = roundMoney(Number(input.price || 0));
  const prePrice = roundMoney(Number(input.pre_order_price ?? price));

  const batch = writeBatch(db);
  batch.set(doc(db, 'productVariants', varId), {
    id: varId,
    variantCode: code,
    productId,
    packSize: input.pack_size.trim().slice(0, 60),
    unit: input.unit,
    price,
    preOrderPrice: prePrice,
    stockQuantity: stock,
    availability: avail,
    imageUrl: img,
    imagePublicId: publicId,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'shopkeeperVariants', varId), {
    id: varId,
    variantCode: code,
    productId,
    packSize: input.pack_size.trim().slice(0, 60),
    unit: input.unit,
    stockQuantity: stock,
    availability: avail,
    imageUrl: img,
    updatedAt: serverTimestamp(),
  });
  await batch.commit();

  const nowIso = new Date().toISOString();
  return {
    id: varId,
    variant_code: code,
    product_id: productId,
    pack_size: input.pack_size.trim(),
    unit: input.unit,
    price,
    pre_order_price: prePrice,
    stock_quantity: stock,
    availability: avail,
    image_url: img,
    image_public_id: publicId,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

export async function adminUpdateVariant(
  v: ProductVariant,
  updates: {
    pack_size: string;
    unit: SellingUnit;
    price: number;
    pre_order_price?: number;
    stock_quantity: number;
    availability: 'available' | 'out_of_stock' | 'disabled';
    image_url?: string;
    image_public_id?: string;
  }
): Promise<void> {
  const stock = Math.max(0, Math.floor(Number(updates.stock_quantity || 0)));
  const avail = updates.availability === 'disabled' ? 'disabled' : stock > 0 ? 'available' : 'out_of_stock';
  const img = safeUrl(updates.image_url);
  const publicId = img ? (updates.image_public_id || '').trim().slice(0, 200) : '';
  const price = roundMoney(Number(updates.price || 0));
  const prePrice = roundMoney(Number(updates.pre_order_price ?? price));

  const batch = writeBatch(db);
  batch.update(doc(db, 'productVariants', v.id), {
    packSize: updates.pack_size.trim().slice(0, 60),
    unit: updates.unit,
    price,
    preOrderPrice: prePrice,
    stockQuantity: stock,
    availability: avail,
    imageUrl: img,
    imagePublicId: publicId,
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'shopkeeperVariants', v.id), {
    id: v.id,
    variantCode: v.variant_code,
    productId: v.product_id,
    packSize: updates.pack_size.trim().slice(0, 60),
    unit: updates.unit,
    stockQuantity: stock,
    availability: avail,
    imageUrl: img,
    updatedAt: serverTimestamp(),
  });
  await batch.commit();
}

export async function adminDeleteVariant(variantId: string): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, 'productVariants', variantId));
  batch.delete(doc(db, 'shopkeeperVariants', variantId));
  await batch.commit();
}

export async function adminAdjustInventory(input: {
  actorUid: string;
  product: Product;
  mode: 'add' | 'deduct' | 'set';
  quantity: number;
  note: string;
  reason?: string;
}): Promise<void> {
  const delta = Math.max(0, Math.floor(Number(input.quantity)));
  if (!Number.isFinite(delta)) throw new Error('Quantity must be a valid whole number.');
  const prev = Math.max(0, Math.floor(input.product.stock_quantity));
  if (input.mode === 'deduct' && delta > prev) {
    throw new Error(`Cannot reduce stock by ${delta} packets. Only ${prev} available.`);
  }
  const next =
    input.mode === 'add' ? prev + delta : input.mode === 'deduct' ? prev - delta : delta;
  const nextAvail =
    input.product.availability === 'disabled' ? 'disabled' : next > 0 ? 'available' : 'out_of_stock';
  const reasonText =
    (input.reason || input.note || '').trim().slice(0, 200) ||
    (input.mode === 'add' ? 'Stock added by Admin' : input.mode === 'deduct' ? 'Stock reduced by Admin' : 'Stock set by Admin');

  const varsSnap = await getDocs(
    query(collection(db, 'productVariants'), where('productId', '==', input.product.id), limit(10))
  );

  const batch = writeBatch(db);
  batch.update(doc(db, 'products', input.product.id), {
    stockQuantity: next,
    availability: nextAvail,
    updatedAt: serverTimestamp(),
  });
  batch.set(
    doc(db, 'shopkeeperProducts', input.product.id),
    {
      stockQuantity: next,
      availability: nextAvail,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
  if (varsSnap.docs.length === 1) {
    const vDoc = varsSnap.docs[0];
    batch.update(vDoc.ref, {
      stockQuantity: next,
      availability: nextAvail,
      updatedAt: serverTimestamp(),
    });
    batch.set(
      doc(db, 'shopkeeperVariants', vDoc.id),
      { stockQuantity: next, availability: nextAvail, updatedAt: serverTimestamp() },
      { merge: true }
    );
  }
  const logId = makeDocId('log');
  batch.set(doc(db, 'inventoryLogs', logId), {
    id: logId,
    productId: input.product.id,
    productCode: input.product.product_code.slice(0, 32),
    productName: input.product.product_name.slice(0, 140),
    changeType:
      input.mode === 'add' ? 'manual_add' : input.mode === 'deduct' ? 'manual_deduct' : 'manual_set',
    quantityChanged: next - prev,
    previousQuantity: prev,
    newQuantity: next,
    referenceId: input.product.product_code.slice(0, 64),
    reason: reasonText,
    note: input.note.trim().slice(0, 500) || reasonText,
    actorUid: input.actorUid,
    actorRole: 'admin',
    createdAt: serverTimestamp(),
  });
  await batch.commit();
}

// ---------------------------------------------------------------------------
// Admin Order Confirmation & Payment Verification (Creates Price-Free Shopkeeper Mirror!)
// ---------------------------------------------------------------------------
export async function adminApprovePaymentAndConfirmOrder(
  admin: AuthSessionUser,
  submission: PaymentVerificationSubmission
): Promise<void> {
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);

  // Update verification submission
  batch.update(doc(db, 'paymentVerifications', submission.id), {
    status: 'Approved',
    paymentProofStatus: 'approved',
    reviewedByAdminId: admin.id,
    reviewedByAdminName: admin.full_name,
    reviewedAt: nowIso,
    history: [
      ...(submission.history || []),
      {
        action: 'approved',
        actor_id: admin.id,
        actor_role: 'admin',
        actor_name: admin.full_name,
        note: 'Order confirmed and pushed to shopkeeper fulfillment queue',
        timestamp: nowIso,
      },
    ],
    updatedAt: serverTimestamp(),
  });

  if (submission.order_type === 'normal_order') {
    const orderSnap = await getDoc(doc(db, 'orders', submission.order_internal_id));
    if (!orderSnap.exists()) throw new Error('Linked order not found.');
    const od = orderSnap.data();

    batch.update(doc(db, 'orders', submission.order_internal_id), {
      paymentStatus: 'Approved',
      paymentProofStatus: 'approved',
      paymentVerified: true,
      orderStatus: 'Confirmed',
      approvedByAdminId: admin.id,
      approvedAt: nowIso,
      statusUpdatedAt: serverTimestamp(),
      statusUpdatedByUid: admin.id,
      statusUpdatedByRole: 'admin',
      statusUpdatedByName: admin.full_name.slice(0, 120),
      updatedAt: serverTimestamp(),
    });

    // STRICTLY PRICE-FREE mirror for Shopkeeper!
    const rawItems = Array.isArray(od.items) ? (od.items as Record<string, unknown>[]) : [];
    const safeItems = rawItems.map((it) => ({
      productId: String(it.productId || ''),
      variantCode: it.variantCode ? Number(it.variantCode) : 0,
      productName: String(it.productName || ''),
      packSize: String(it.packSize || ''),
      unit: String(it.unit || 'KG'),
      quantity: Number(it.quantity || 1),
    }));

    batch.set(doc(db, 'shopkeeperOrders', submission.order_internal_id), {
      id: submission.order_internal_id,
      orderId: String(od.orderId || submission.order_ref),
      customerId: String(od.customerId || submission.customer_id),
      customerName: String(od.customerName || submission.customer_name),
      customerMobile: String(od.customerMobile || submission.customer_mobile || ''),
      deliveryInstructions: String(od.deliveryInstructions || ''),
      items: safeItems,
      orderStatus: 'Confirmed',
      processedByShopkeeperId: null,
      statusUpdatedAt: serverTimestamp(),
      statusUpdatedByUid: admin.id,
      statusUpdatedByRole: 'admin',
      statusUpdatedByName: admin.full_name.slice(0, 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    appendOrderStatusHistory(batch, {
      orderInternalId: submission.order_internal_id,
      orderRef: String(od.orderId || submission.order_ref),
      orderKind: 'normal',
      previousStatus: String(od.orderStatus || 'Payment Verification Pending'),
      newStatus: 'Confirmed',
      actor: admin,
      role: 'admin',
    });

    const nCust = makeDocId('ntf');
    batch.set(doc(db, 'notifications', nCust), {
      id: nCust,
      recipientRole: 'customer',
      recipientUid: String(od.customerUid || submission.customer_profile_id),
      title: 'Payment Approved — Order Confirmed',
      message: `Your payment for ${submission.order_ref} is verified and your order is now confirmed!`,
      type: 'order',
      referenceId: submission.order_ref,
      read: false,
      createdAt: serverTimestamp(),
    });
  } else {
    const preSnap = await getDoc(doc(db, 'preOrders', submission.order_internal_id));
    if (!preSnap.exists()) throw new Error('Linked pre-order not found.');
    const pd = preSnap.data();
    const seq = await nextSequenceNumber('preOrder');
    const preOrderCode = String(pd.preOrderId || `PRE${seq}`);

    batch.update(doc(db, 'preOrders', submission.order_internal_id), {
      preOrderId: preOrderCode,
      paymentStatus: 'Approved',
      paymentProofStatus: 'approved',
      paymentVerified: true,
      preOrderStatus: 'Confirmed',
      approvedByAdminId: admin.id,
      approvedAt: nowIso,
      statusUpdatedAt: serverTimestamp(),
      statusUpdatedByUid: admin.id,
      statusUpdatedByRole: 'admin',
      statusUpdatedByName: admin.full_name.slice(0, 120),
      updatedAt: serverTimestamp(),
    });

    // STRICTLY PRICE-FREE pre-order mirror for Shopkeeper!
    batch.set(doc(db, 'shopkeeperPreOrders', submission.order_internal_id), {
      id: submission.order_internal_id,
      preOrderId: preOrderCode,
      customerId: String(pd.customerId || submission.customer_id),
      customerName: String(pd.customerName || submission.customer_name),
      customerMobile: String(pd.customerMobile || submission.customer_mobile || ''),
      variantCode: pd.variantCode ? Number(pd.variantCode) : 0,
      productName: String(pd.productName || ''),
      packSize: String(pd.packSize || ''),
      unit: String(pd.unit || 'KG'),
      quantity: Number(pd.quantity || 1),
      productImage: safeUrl(String(pd.productImage || '')),
      expectedCollectionDate: String(pd.expectedCollectionDate || ''),
      notes: String(pd.notes || ''),
      preOrderStatus: 'Confirmed',
      processedByShopkeeperId: null,
      statusUpdatedAt: serverTimestamp(),
      statusUpdatedByUid: admin.id,
      statusUpdatedByRole: 'admin',
      statusUpdatedByName: admin.full_name.slice(0, 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    appendOrderStatusHistory(batch, {
      orderInternalId: submission.order_internal_id,
      orderRef: preOrderCode,
      orderKind: 'preorder',
      previousStatus: String(pd.preOrderStatus || 'Payment Verification Pending'),
      newStatus: 'Confirmed',
      actor: admin,
      role: 'admin',
    });
  }

  // Record verified payment & immutable transaction entry
  const payId = makeDocId('pay');
  batch.set(doc(db, 'payments', payId), {
    id: payId,
    orderId: submission.order_type === 'normal_order' ? submission.order_ref : null,
    preOrderId: submission.order_type === 'pre_order_full' ? submission.order_ref : null,
    customerUid: submission.customer_profile_id,
    customerId: submission.customer_id,
    customerName: submission.customer_name,
    paymentMethod: 'manual_upi',
    paymentGateway: 'Manual UPI',
    gatewayMode: 'manual_upi',
    transactionId: submission.utr_number,
    razorpayOrderId: '',
    amount: roundMoney(submission.amount),
    currency: 'INR',
    paymentType: submission.order_type,
    status: 'Successful',
    verified: true,
    gatewayReference: submission.utr_number,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const txId = makeDocId('tx');
  batch.set(doc(db, 'paymentTransactions', txId), {
    id: txId,
    paymentId: payId,
    orderId: submission.order_ref,
    eventType: 'manual_upi_approved',
    previousStatus: 'Verification Pending',
    newStatus: 'Successful',
    gatewayEventId: submission.utr_number,
    actorUid: admin.id,
    actorRole: 'admin',
    note: `Approved by ${admin.full_name}`,
    timestamp: serverTimestamp(),
  });

  const nShop = makeDocId('ntf');
  batch.set(doc(db, 'notifications', nShop), {
    id: nShop,
    recipientRole: 'shopkeeper',
    recipientUid: '',
    title: 'New Confirmed Order',
    message: `${submission.order_ref} is confirmed and ready for preparation.`,
    type: submission.order_type === 'pre_order_full' ? 'preorder' : 'order',
    referenceId: submission.order_ref,
    read: false,
    createdAt: serverTimestamp(),
  });

  await batch.commit();
}

export async function adminRejectPayment(
  admin: AuthSessionUser,
  submission: PaymentVerificationSubmission,
  reason: string
): Promise<void> {
  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);
  batch.update(doc(db, 'paymentVerifications', submission.id), {
    status: 'Rejected',
    paymentProofStatus: 'rejected',
    rejectionReason: reason.trim().slice(0, 500),
    reviewedByAdminId: admin.id,
    reviewedByAdminName: admin.full_name,
    reviewedAt: nowIso,
    history: [
      ...(submission.history || []),
      {
        action: 'rejected',
        actor_id: admin.id,
        actor_role: 'admin',
        actor_name: admin.full_name,
        note: reason.trim(),
        timestamp: nowIso,
      },
    ],
    updatedAt: serverTimestamp(),
  });

  const colName = submission.order_type === 'normal_order' ? 'orders' : 'preOrders';
  const statusField = submission.order_type === 'normal_order' ? 'orderStatus' : 'preOrderStatus';
  batch.update(doc(db, colName, submission.order_internal_id), {
    paymentStatus: 'Rejected',
    paymentProofStatus: 'rejected',
    paymentVerified: false,
    [statusField]: 'Payment Rejected',
    paymentRejectionReason: reason.trim().slice(0, 500),
    statusUpdatedAt: serverTimestamp(),
    statusUpdatedByUid: admin.id,
    statusUpdatedByRole: 'admin',
    statusUpdatedByName: admin.full_name.slice(0, 120),
    updatedAt: serverTimestamp(),
  });

  appendOrderStatusHistory(batch, {
    orderInternalId: submission.order_internal_id,
    orderRef: submission.order_ref,
    orderKind: submission.order_type === 'normal_order' ? 'normal' : 'preorder',
    previousStatus: 'Payment Verification Pending',
    newStatus: 'Payment Rejected',
    actor: admin,
    role: 'admin',
  });

  await batch.commit();
}

export async function adminUpdateOrder(
  admin: AuthSessionUser,
  order: Order,
  updates: {
    order_status?: NormalOrderStatus;
    payment_status?: PaymentStatus;
    action?: 'cancel' | 'refund' | 'mark_collected';
  }
): Promise<void> {
  const nextOrderStatus: NormalOrderStatus =
    updates.action === 'cancel'
      ? 'Cancelled'
      : updates.order_status ?? order.order_status;
  const nextPaymentStatus: PaymentStatus =
    updates.action === 'refund'
      ? 'Refunded'
      : updates.action === 'mark_collected'
      ? 'Collected'
      : updates.payment_status ?? order.payment_status;
  const verified =
    nextPaymentStatus === 'Refunded'
      ? false
      : updates.action === 'mark_collected'
      ? true
      : ['Paid', 'Approved', 'Successful', 'Collected'].includes(nextPaymentStatus) || order.payment_verified;

  const statusChanged = nextOrderStatus !== order.order_status;
  const isCancelling = nextOrderStatus === 'Cancelled';
  const isDelivering = nextOrderStatus === 'Delivered';

  const statusAudit: Record<string, unknown> = statusChanged
    ? {
        statusUpdatedAt: serverTimestamp(),
        statusUpdatedByUid: admin.id,
        statusUpdatedByRole: 'admin' as const,
        statusUpdatedByName: admin.full_name.slice(0, 120),
      }
    : {};
  if (isDelivering && statusChanged) {
    statusAudit.deliveredAt = serverTimestamp();
  }

  const syncShopkeeper = [
    'Confirmed',
    'Processing',
    'Preparing',
    'Ready for Pickup',
    'Ready for Delivery',
    'Out for Delivery',
    'Delivered',
    'Completed',
    'Cancelled',
  ].includes(nextOrderStatus);

  await runTransaction(db, async (tx) => {
    // 1. ALL READS FIRST
    const orderRef = doc(db, 'orders', order.id);
    const ordSnap = await tx.get(orderRef);
    if (!ordSnap.exists()) throw new Error('Order not found.');
    const od = ordSnap.data() as Record<string, unknown>;

    const skRef = doc(db, 'shopkeeperOrders', order.id);
    const skSnap = syncShopkeeper ? await tx.get(skRef) : null;

    const shouldRestoreStock =
      isCancelling && od.stockDeducted === true && od.stockRestored !== true;

    const prodTotals = new Map<string, number>();
    const varTotals = new Map<string, number>();
    const prodSnaps = new Map<string, Awaited<ReturnType<typeof tx.get>>>();
    const varSnaps = new Map<string, Awaited<ReturnType<typeof tx.get>>>();

    if (shouldRestoreStock) {
      const rawItems = Array.isArray(od.items) ? (od.items as Record<string, unknown>[]) : [];
      for (const it of rawItems) {
        const pid = String(it.productId || '');
        const vid = it.variantId ? String(it.variantId) : '';
        const qty = Math.max(0, Math.floor(Number(it.quantity || 0)));
        if (pid && qty > 0) prodTotals.set(pid, (prodTotals.get(pid) || 0) + qty);
        if (vid && qty > 0) varTotals.set(vid, (varTotals.get(vid) || 0) + qty);
      }
      for (const pid of prodTotals.keys()) {
        prodSnaps.set(pid, await tx.get(doc(db, 'products', pid)));
      }
      for (const vid of varTotals.keys()) {
        varSnaps.set(vid, await tx.get(doc(db, 'productVariants', vid)));
      }
    }

    // 2. WRITES
    const orderPatch: Record<string, unknown> = {
      orderStatus: nextOrderStatus,
      paymentStatus: nextPaymentStatus,
      paymentVerified: verified,
      ...statusAudit,
      updatedAt: serverTimestamp(),
    };
    if (updates.action === 'mark_collected') {
      orderPatch.collectedAt = serverTimestamp();
    }
    if (shouldRestoreStock) {
      orderPatch.stockRestored = true;
    }
    tx.update(orderRef, orderPatch);

    if (shouldRestoreStock) {
      for (const [pid, qtyRestore] of prodTotals.entries()) {
        const snap = prodSnaps.get(pid);
        if (!snap || !snap.exists()) continue;
        const pd = snap.data() as Record<string, unknown>;
        const prevQty = Math.max(0, Math.floor(Number(pd.stockQuantity || 0)));
        const nextQty = prevQty + qtyRestore;
        const nextAvail = pd.availability === 'disabled' ? 'disabled' : 'available';
        tx.update(doc(db, 'products', pid), {
          stockQuantity: nextQty,
          availability: nextAvail,
          updatedAt: serverTimestamp(),
        });
        tx.set(
          doc(db, 'shopkeeperProducts', pid),
          { stockQuantity: nextQty, availability: nextAvail, updatedAt: serverTimestamp() },
          { merge: true }
        );
        const logId = makeDocId('log');
        tx.set(doc(db, 'inventoryLogs', logId), {
          id: logId,
          productId: pid,
          productCode: String(pd.productCode || '').slice(0, 32),
          productName: String(pd.productName || '').slice(0, 140),
          changeType: 'order_restock',
          quantityChanged: qtyRestore,
          previousQuantity: prevQty,
          newQuantity: nextQty,
          referenceId: order.order_id,
          reason: `Order cancelled (${order.order_id}) — stock restored`,
          note: `Restored ${qtyRestore} packet${qtyRestore === 1 ? '' : 's'} after cancellation`,
          actorUid: admin.id,
          actorRole: 'admin',
          createdAt: serverTimestamp(),
        });
      }
      for (const [vid, qtyRestore] of varTotals.entries()) {
        const snap = varSnaps.get(vid);
        if (!snap || !snap.exists()) continue;
        const vd = snap.data() as Record<string, unknown>;
        const prevQty = Math.max(0, Math.floor(Number(vd.stockQuantity || 0)));
        const nextQty = prevQty + qtyRestore;
        const nextAvail = vd.availability === 'disabled' ? 'disabled' : 'available';
        tx.update(doc(db, 'productVariants', vid), {
          stockQuantity: nextQty,
          availability: nextAvail,
          updatedAt: serverTimestamp(),
        });
      }
    }

    if (syncShopkeeper && skSnap) {
      if (skSnap.exists()) {
        tx.update(skRef, {
          orderStatus: nextOrderStatus,
          ...statusAudit,
          updatedAt: serverTimestamp(),
        });
      } else if (nextOrderStatus !== 'Cancelled') {
        const skDoc: Record<string, unknown> = {
          id: order.id,
          orderId: order.order_id,
          customerId: order.customer_id,
          customerName: order.customer_name,
          customerMobile: order.customer_mobile || '',
          fulfillmentType: order.fulfillment_type === 'delivery' ? 'delivery' : 'pickup',
          items: order.items.map((it) => ({
            productId: it.product_id,
            variantCode: it.variant_code || 0,
            productName: it.product_name,
            packSize: it.pack_size || '',
            unit: it.unit,
            quantity: it.quantity,
          })),
          orderStatus: nextOrderStatus,
          processedByShopkeeperId: order.processed_by_shopkeeper_id || null,
          statusUpdatedAt: serverTimestamp(),
          statusUpdatedByUid: admin.id,
          statusUpdatedByRole: 'admin',
          statusUpdatedByName: admin.full_name.slice(0, 120),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (order.fulfillment_type === 'delivery' && order.delivery_address) {
          skDoc.deliveryAddress = order.delivery_address;
        }
        tx.set(skRef, skDoc);
      }
    }

    if (statusChanged) {
      const histId = makeDocId('osh');
      tx.set(doc(db, 'orderStatusHistory', histId), {
        id: histId,
        orderInternalId: order.id,
        orderRef: order.order_id || order.id,
        orderKind: 'normal',
        previousStatus: order.order_status,
        newStatus: nextOrderStatus,
        updatedByUid: admin.id,
        updatedByRole: 'admin',
        updatedByName: admin.full_name.slice(0, 120),
        timestamp: serverTimestamp(),
      });
    }

    if (nextPaymentStatus !== order.payment_status) {
      const txId = makeDocId('tx');
      tx.set(doc(db, 'paymentTransactions', txId), {
        id: txId,
        paymentId: order.payment_proof_id || order.id,
        orderId: order.order_id,
        eventType:
          updates.action === 'refund'
            ? 'admin_refund'
            : updates.action === 'mark_collected'
            ? 'admin_payment_collected'
            : 'admin_status_update',
        previousStatus: order.payment_status,
        newStatus: nextPaymentStatus,
        gatewayEventId: '',
        actorUid: admin.id,
        actorRole: 'admin',
        note: `${updates.action ? `${updates.action.toUpperCase()} by` : 'Updated by'} ${admin.full_name}`,
        timestamp: serverTimestamp(),
      });
    }
  });
}

export async function adminUpdatePreOrder(
  admin: AuthSessionUser,
  preOrder: PreOrder,
  updates: {
    pre_order_status?: PreOrderStatus;
    payment_status?: PaymentStatus;
    expected_collection_date?: string;
    action?: 'cancel' | 'refund';
  }
): Promise<void> {
  const batch = writeBatch(db);
  const nextStatus: PreOrderStatus =
    updates.action === 'cancel'
      ? 'Cancelled'
      : updates.pre_order_status ?? preOrder.pre_order_status;
  const nextPaymentStatus: PaymentStatus =
    updates.action === 'refund'
      ? 'Refunded'
      : updates.payment_status ?? preOrder.payment_status;
  const verified =
    nextPaymentStatus === 'Refunded'
      ? false
      : ['Paid', 'Approved', 'Successful'].includes(nextPaymentStatus) || preOrder.payment_verified;

  const statusChanged = nextStatus !== preOrder.pre_order_status;
  const statusAudit = statusChanged
    ? {
        statusUpdatedAt: serverTimestamp(),
        statusUpdatedByUid: admin.id,
        statusUpdatedByRole: 'admin' as const,
        statusUpdatedByName: admin.full_name.slice(0, 120),
      }
    : {};

  const patch: Record<string, unknown> = {
    preOrderStatus: nextStatus,
    paymentStatus: nextPaymentStatus,
    paymentVerified: verified,
    ...statusAudit,
    updatedAt: serverTimestamp(),
  };
  if (updates.expected_collection_date !== undefined) {
    patch.expectedCollectionDate = updates.expected_collection_date;
  }
  batch.update(doc(db, 'preOrders', preOrder.id), patch);

  const skRef = doc(db, 'shopkeeperPreOrders', preOrder.id);
  const skSnap = await getDoc(skRef);
  if (skSnap.exists()) {
    const skPatch: Record<string, unknown> = {
      preOrderStatus: nextStatus,
      ...statusAudit,
      updatedAt: serverTimestamp(),
    };
    if (updates.expected_collection_date !== undefined) {
      skPatch.expectedCollectionDate = updates.expected_collection_date;
    }
    batch.update(skRef, skPatch);
  }

  if (statusChanged) {
    appendOrderStatusHistory(batch, {
      orderInternalId: preOrder.id,
      orderRef: preOrder.pre_order_id || preOrder.request_ref || preOrder.id,
      orderKind: 'preorder',
      previousStatus: preOrder.pre_order_status,
      newStatus: nextStatus,
      actor: admin,
      role: 'admin',
    });
  }

  if (nextPaymentStatus !== preOrder.payment_status) {
    const txId = makeDocId('tx');
    batch.set(doc(db, 'paymentTransactions', txId), {
      id: txId,
      paymentId: preOrder.payment_proof_id || preOrder.id,
      orderId: preOrder.pre_order_id || preOrder.request_ref || preOrder.id,
      eventType: updates.action === 'refund' ? 'admin_refund' : 'admin_status_update',
      previousStatus: preOrder.payment_status,
      newStatus: nextPaymentStatus,
      gatewayEventId: '',
      actorUid: admin.id,
      actorRole: 'admin',
      note: `${updates.action ? `${updates.action.toUpperCase()} by` : 'Updated by'} ${admin.full_name}`,
      timestamp: serverTimestamp(),
    });
  }

  await batch.commit();
}

// ---------------------------------------------------------------------------
// Admin Users, Shopkeepers & Settings
// ---------------------------------------------------------------------------
export async function loginWithUsername(
  username: string,
  password: string,
  portal: UserRole
): Promise<AuthSessionUser> {
  const cleanedUsername = username.trim().toLowerCase();
  if (!cleanedUsername || !password) {
    throw new Error('Please enter both username and password.');
  }
  const resp = await fetch('/api/auth/login-username', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: cleanedUsername, password, portal }),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    customToken?: string;
    error?: string;
    code?: string;
  };
  if (!resp.ok || !data.customToken) {
    throw new Error(data.error || 'Invalid username or password.');
  }
  const cred = await signInWithCustomToken(auth, data.customToken);
  await cred.user.getIdToken(true);
  const { session } = await resolveSessionUserWithDiagnostics(cred.user, true);
  if (session.status === 'inactive') {
    await signOut(auth);
    throw new Error('This account has been deactivated by the administrator.');
  }
  return session;
}

export async function registerCustomerWithUsername(input: {
  fullName: string;
  username: string;
  mobileNumber: string;
  email: string;
  password: string;
  address?: string;
}): Promise<AuthSessionUser> {
  const resp = await fetch('/api/auth/register-customer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: input.fullName.trim(),
      username: input.username.trim().toLowerCase(),
      mobileNumber: input.mobileNumber.trim(),
      email: input.email.trim().toLowerCase(),
      password: input.password,
      address: (input.address || '').trim(),
    }),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    customToken?: string;
    error?: string;
  };
  if (!resp.ok || !data.customToken) {
    throw new Error(data.error || 'Unable to create customer account.');
  }
  const cred = await signInWithCustomToken(auth, data.customToken);
  await cred.user.getIdToken(true);
  return resolveSessionUser(cred.user, true);
}

export async function forgotPasswordByUsername(username: string): Promise<string> {
  const resp = await fetch('/api/auth/forgot-password-username', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: username.trim().toLowerCase() }),
  });
  const data = (await resp.json().catch(() => ({}))) as { message?: string; error?: string };
  if (!resp.ok) {
    throw new Error(data.error || 'Unable to process password reset request.');
  }
  return (
    data.message ||
    'If that username is registered, a password reset link has been sent to its associated email address.'
  );
}

export async function setAccountUsername(
  username: string,
  targetUid?: string
): Promise<{ uid: string; username: string }> {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Please sign in first.');
  const idToken = await currentUser.getIdToken(true);
  const resp = await fetch('/api/auth/set-username', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      username: username.trim().toLowerCase(),
      ...(targetUid ? { targetUid } : {}),
    }),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    uid?: string;
    username?: string;
    error?: string;
  };
  if (!resp.ok || !data.username) {
    throw new Error(data.error || 'Failed to save username.');
  }
  return { uid: data.uid || targetUid || currentUser.uid, username: data.username };
}

export class StockReservationError extends Error {
  public readonly code: string;
  public readonly unavailableProducts: string[];
  constructor(message: string, code = 'OUT_OF_STOCK', unavailableProducts: string[] = []) {
    super(message);
    this.name = 'StockReservationError';
    this.code = code;
    this.unavailableProducts = unavailableProducts;
  }
}

export async function reserveCartStockForCheckout(input: {
  cart: CartItem[];
  sessionId?: string;
  previousReservationId?: string;
}): Promise<StockReservationInfo> {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Please sign in to proceed to checkout.');
  const idToken = await currentUser.getIdToken();
  const resp = await fetch('/api/stock/reserve', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      items: input.cart.map((c) => ({
        productId: c.product.id,
        variantId: c.variant?.id || undefined,
        quantity: Math.max(1, Math.floor(c.quantity)),
      })),
      sessionId: input.sessionId || '',
      previousReservationId: input.previousReservationId || '',
    }),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    reservationId?: string;
    expiresAt?: string;
    ttlMs?: number;
    error?: string;
    code?: string;
    unavailableProducts?: string[];
  };
  if (!resp.ok || !data.reservationId || !data.expiresAt) {
    throw new StockReservationError(
      data.error ||
        'Sorry, this product is now out of stock. Another customer has purchased or reserved the remaining stock.',
      data.code || 'OUT_OF_STOCK',
      Array.isArray(data.unavailableProducts) ? data.unavailableProducts : []
    );
  }
  return {
    reservationId: data.reservationId,
    expiresAt: data.expiresAt,
    ttlMs: Number(data.ttlMs || 10 * 60 * 1000),
  };
}

export async function releaseStockReservation(reservationId: string): Promise<void> {
  if (!reservationId) return;
  const currentUser = auth.currentUser;
  if (!currentUser) return;
  try {
    const idToken = await currentUser.getIdToken();
    await fetch('/api/stock/release', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ reservationId }),
      keepalive: true,
    });
  } catch {
    // Expired reservations are automatically released on the server after 10 minutes
  }
}

export async function placeOrderWithReservation(input: {
  cart: CartItem[];
  utrNumber: string;
  reservationId?: string;
  clientOrderId?: string;
}): Promise<{ order: Order; paymentId: string; deduplicated?: boolean }> {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Please sign in to place your order.');
  const check = normalizeAndValidateUtr(input.utrNumber || '');
  if (!check.valid) throw new Error(check.error || 'Please enter a valid UTR number.');
  const idToken = await currentUser.getIdToken();
  const resp = await fetch('/api/orders/place', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      reservationId: input.reservationId || '',
      utrNumber: check.value,
      clientOrderId: input.clientOrderId || '',
      items: input.cart.map((c) => ({
        productId: c.product.id,
        variantId: c.variant?.id || undefined,
        quantity: Math.max(1, Math.floor(c.quantity)),
      })),
    }),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    order?: Record<string, unknown>;
    paymentId?: string;
    deduplicated?: boolean;
    error?: string;
    code?: string;
  };
  if (!resp.ok || !data.order) {
    throw new Error(data.error || 'Unable to place your order right now.');
  }
  return {
    order: mapOrder(String(data.order.id || ''), data.order),
    paymentId: String(data.paymentId || check.value),
    deduplicated: Boolean(data.deduplicated),
  };
}

export async function adminCreateShopkeeperAccount(input: {
  full_name: string;
  username?: string;
  email: string;
  mobile_number: string;
  password: string;
}): Promise<ShopkeeperRecord> {
  if (input.password.length < 6) {
    throw new Error('Shopkeeper password must be at least 6 characters.');
  }
  const email = input.email.trim().toLowerCase();
  const fullName = input.full_name.trim();
  const mobile = input.mobile_number.trim();
  const username = (input.username || '').trim().toLowerCase();

  if (username) {
    const currentUser = auth.currentUser;
    if (!currentUser) throw new Error('Please sign in as Administrator.');
    const idToken = await currentUser.getIdToken(true);
    const resp = await fetch('/api/admin/create-shopkeeper', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        full_name: fullName,
        username,
        email,
        mobile_number: mobile,
        password: input.password,
      }),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      shopkeeper?: ShopkeeperRecord;
      error?: string;
    };
    if (!resp.ok || !data.shopkeeper) {
      throw new Error(data.error || 'Failed to create shopkeeper account.');
    }
    return data.shopkeeper;
  }

  // Fallback for legacy callers without username (preserves existing secondary-auth creation)
  const newUid = await withSecondaryAuth(async (secAuth) => {
    const cred = await createUserWithEmailAndPassword(secAuth, email, input.password);
    await updateProfile(cred.user, { displayName: fullName });
    return cred.user.uid;
  });

  const seq = await nextSequenceNumber('shopkeeper');
  const shopkeeperId = `SHP${seq}`;

  const batch = writeBatch(db);
  batch.set(doc(db, 'shopkeepers', newUid), {
    uid: newUid,
    shopkeeperId,
    fullName: fullName.slice(0, 120),
    email: email.slice(0, 200),
    mobileNumber: mobile.slice(0, 32),
    status: 'active',
    ordersProcessed: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'users', newUid), {
    uid: newUid,
    fullName: fullName.slice(0, 120),
    email: email.slice(0, 200),
    mobileNumber: mobile.slice(0, 32),
    address: '',
    role: 'shopkeeper',
    status: 'active',
    shopkeeperId,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await batch.commit();

  return {
    id: newUid,
    profile_id: newUid,
    shopkeeper_id: shopkeeperId,
    full_name: fullName,
    email,
    mobile_number: mobile,
    status: 'active',
    orders_processed: 0,
    created_at: new Date().toISOString(),
  };
}

export async function adminToggleAccountStatus(
  type: 'customers' | 'shopkeepers',
  uid: string,
  status: 'active' | 'inactive'
): Promise<void> {
  const batch = writeBatch(db);
  batch.update(doc(db, 'users', uid), { status, updatedAt: serverTimestamp() });
  if (type === 'shopkeepers') {
    batch.update(doc(db, 'shopkeepers', uid), { status, updatedAt: serverTimestamp() });
  }
  await batch.commit();
}

export async function adminSaveStoreSettings(settings: Partial<StoreSettings>): Promise<void> {
  await setDoc(
    doc(db, 'settings', 'store'),
    {
      storeName: (settings.store_name || 'Sree Fresh Cuts').trim().slice(0, 120),
      contactPhone: (settings.contact_phone || '').trim().slice(0, 40),
      contactEmail: (settings.contact_email || '').trim().slice(0, 200),
      storeAddress: (settings.store_address || '').trim().slice(0, 500),
      pickupHours: (settings.pickup_hours || '').trim().slice(0, 120),
      lowStockThreshold: Math.max(1, Math.floor(Number(settings.low_stock_threshold ?? 15))),
      deliveryCharge: 0,
      freeDeliveryThreshold: 0,
      codEnabled: false,
      manualUpiEnabled: settings.manual_upi_enabled !== false,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

export async function adminSaveUpiSettings(upi: ManualUpiSettings): Promise<void> {
  const cleanQrUrl = safeUrl(upi.qr_image_url);
  const cleanQrPublicId = cleanQrUrl ? (upi.qr_public_id || '').trim().slice(0, 200) : '';
  await setDoc(
    doc(db, 'settings', 'upi'),
    {
      enabled: Boolean(upi.enabled),
      upiId: upi.upi_id.trim().slice(0, 120),
      displayName: upi.display_name.trim().slice(0, 120),
      qrImageUrl: cleanQrUrl,
      qrPublicId: cleanQrPublicId,
      instructions: upi.instructions.trim().slice(0, 600),
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

// ---------------------------------------------------------------------------
// Safe Legacy Migration Tool (Imports exported JSON backup into Firestore)
// ---------------------------------------------------------------------------
export async function adminImportLegacyBackupJson(rawJson: string): Promise<{
  categories: number;
  products: number;
  variants: number;
}> {
  const parsed = JSON.parse(rawJson) as {
    categories?: { id: string; category_name: string; description?: string; status?: string }[];
    products?: {
      id: string;
      product_code?: string;
      product_name: string;
      category_id: string;
      image_url?: string;
      description?: string;
      price: number;
      purchase_cost?: number;
      unit: SellingUnit;
      stock_quantity: number;
      availability?: string;
      featured?: boolean;
      seasonal?: boolean;
      offer_label?: string;
      pre_order_enabled?: boolean;
      pre_order_price?: number;
      pre_order_expected_date?: string;
      pre_order_min_qty?: number;
      pre_order_max_qty?: number;
      pre_order_window_start?: string;
      pre_order_window_end?: string;
      pre_order_booked_qty?: number;
    }[];
    variants?: {
      id: string;
      variant_code: number;
      product_id: string;
      pack_size: string;
      unit: SellingUnit;
      price: number;
      pre_order_price?: number;
      stock_quantity: number;
      availability?: string;
      image_url?: string;
    }[];
  };

  const cats = parsed.categories || [];
  const prods = parsed.products || [];
  const vars = parsed.variants || [];

  // Write in chunks to stay well under Firestore 500-op batch limit
  const commitChunked = async (ops: ((batch: ReturnType<typeof writeBatch>) => void)[]) => {
    for (let i = 0; i < ops.length; i += 350) {
      const batch = writeBatch(db);
      ops.slice(i, i + 350).forEach((fn) => fn(batch));
      await batch.commit();
    }
  };

  const ops: ((batch: ReturnType<typeof writeBatch>) => void)[] = [];

  for (const c of cats) {
    ops.push((b) =>
      b.set(doc(db, 'categories', c.id), {
        id: c.id,
        categoryName: String(c.category_name || '').slice(0, 100),
        description: String(c.description || '').slice(0, 500),
        status: c.status === 'inactive' ? 'inactive' : 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  }

  for (const p of prods) {
    const avail = p.availability === 'disabled' ? 'disabled' : p.stock_quantity > 0 ? 'available' : 'out_of_stock';
    const img = safeUrl(p.image_url);
    ops.push((b) => {
      b.set(doc(db, 'products', p.id), {
        id: p.id,
        productCode: String(p.product_code || p.id.toUpperCase()).slice(0, 32),
        productName: String(p.product_name || '').slice(0, 140),
        categoryId: p.category_id,
        imageUrl: img,
        description: String(p.description || '').slice(0, 2000),
        price: roundMoney(Number(p.price || 0)),
        unit: p.unit || 'KG',
        stockQuantity: Math.max(0, Math.floor(Number(p.stock_quantity || 0))),
        availability: avail,
        featured: Boolean(p.featured),
        seasonal: Boolean(p.seasonal),
        offerLabel: String(p.offer_label || '').slice(0, 80),
        preOrderEnabled: Boolean(p.pre_order_enabled),
        preOrderPrice: roundMoney(Number(p.pre_order_price ?? p.price ?? 0)),
        preOrderExpectedDate: String(p.pre_order_expected_date || ''),
        preOrderMinQty: Math.max(1, Math.floor(Number(p.pre_order_min_qty || 1))),
        preOrderMaxQty: Math.max(1, Math.floor(Number(p.pre_order_max_qty || 20))),
        preOrderWindowStart: String(p.pre_order_window_start || ''),
        preOrderWindowEnd: String(p.pre_order_window_end || ''),
        preOrderBookedQty: Math.max(0, Math.floor(Number(p.pre_order_booked_qty || 0))),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      b.set(doc(db, 'productCosts', p.id), {
        productId: p.id,
        purchaseCost: roundMoney(Number(p.purchase_cost || 0)),
        updatedAt: serverTimestamp(),
      });
      b.set(doc(db, 'shopkeeperProducts', p.id), {
        id: p.id,
        productCode: String(p.product_code || p.id.toUpperCase()).slice(0, 32),
        productName: String(p.product_name || '').slice(0, 140),
        categoryId: p.category_id,
        description: String(p.description || '').slice(0, 2000),
        imageUrl: img,
        unit: p.unit || 'KG',
        stockQuantity: Math.max(0, Math.floor(Number(p.stock_quantity || 0))),
        availability: avail,
        updatedAt: serverTimestamp(),
      });
    });
  }

  let maxVariantCode = 100;
  for (const v of vars) {
    maxVariantCode = Math.max(maxVariantCode, Number(v.variant_code) || 0);
    const avail = v.availability === 'disabled' ? 'disabled' : v.stock_quantity > 0 ? 'available' : 'out_of_stock';
    const img = safeUrl(v.image_url);
    ops.push((b) => {
      b.set(doc(db, 'productVariants', v.id), {
        id: v.id,
        variantCode: Math.max(101, Math.floor(Number(v.variant_code || 101))),
        productId: v.product_id,
        packSize: String(v.pack_size || '').slice(0, 60),
        unit: v.unit || 'KG',
        price: roundMoney(Number(v.price || 0)),
        preOrderPrice: roundMoney(Number(v.pre_order_price ?? v.price ?? 0)),
        stockQuantity: Math.max(0, Math.floor(Number(v.stock_quantity || 0))),
        availability: avail,
        imageUrl: img,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      b.set(doc(db, 'shopkeeperVariants', v.id), {
        id: v.id,
        variantCode: Math.max(101, Math.floor(Number(v.variant_code || 101))),
        productId: v.product_id,
        packSize: String(v.pack_size || '').slice(0, 60),
        unit: v.unit || 'KG',
        stockQuantity: Math.max(0, Math.floor(Number(v.stock_quantity || 0))),
        availability: avail,
        imageUrl: img,
        updatedAt: serverTimestamp(),
      });
    });
  }

  ops.push((b) =>
    b.set(
      doc(db, 'counters', 'sequences'),
      {
        customer: 1002,
        shopkeeper: 1001,
        order: 1002,
        preOrder: 1001,
        product: Math.max(1015, prods.length + 1001),
        variant: Math.max(101, maxVariantCode + 1),
        category: Math.max(106, cats.length + 101),
      },
      { merge: true }
    )
  );

  await commitChunked(ops);
  return { categories: cats.length, products: prods.length, variants: vars.length };
}

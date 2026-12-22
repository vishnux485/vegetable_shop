import crypto from 'crypto';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import {
  FirebaseAdminConfigError,
  getAdminApp,
  getNamedFirestore,
  type AdminRegistrationResult,
} from './adminRegistration';

export const RESERVATION_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const OUT_OF_STOCK_RESERVATION_ERROR =
  'Sorry, this product is now out of stock. Another customer has purchased or reserved the remaining stock.';

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const UTR_REGEX = /^[A-Z0-9]{6,32}$/;

interface ReserveItemInput {
  productId: string;
  variantId?: string;
  quantity: number;
}

function makeDocId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
}

function roundMoney(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

function extractBearerToken(authHeader: string | null | undefined): string {
  if (!authHeader || typeof authHeader !== 'string') return '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function handleError(err: unknown, fallback: string): AdminRegistrationResult {
  if (err instanceof FirebaseAdminConfigError) {
    return {
      status: 503,
      body: {
        error: err.publicMessage,
        code: err.code,
        missingVars: err.missingVars,
        invalidVars: err.invalidVars,
      },
    };
  }
  console.error('[StockReservation] Error:', err instanceof Error ? err.message : String(err));
  return {
    status: 500,
    body: { error: fallback, code: 'STOCK_RESERVATION_ERROR' },
  };
}

function parseItems(raw: unknown): ReserveItemInput[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) return null;
  const parsed: ReserveItemInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    const rec = item as Record<string, unknown>;
    const productId = typeof rec.productId === 'string' ? rec.productId.trim() : '';
    const variantId = typeof rec.variantId === 'string' ? rec.variantId.trim() : '';
    const quantity = Math.floor(Number(rec.quantity));
    if (!SAFE_ID_REGEX.test(productId)) return null;
    if (variantId && !SAFE_ID_REGEX.test(variantId)) return null;
    if (!Number.isFinite(quantity) || quantity < 1 || quantity > 999) return null;
    parsed.push({ productId, variantId: variantId || undefined, quantity });
  }
  return parsed;
}

function aggregateItems(items: ReserveItemInput[]): {
  prodTotals: Map<string, number>;
  varTotals: Map<string, number>;
} {
  const prodTotals = new Map<string, number>();
  const varTotals = new Map<string, number>();
  for (const it of items) {
    prodTotals.set(it.productId, (prodTotals.get(it.productId) || 0) + it.quantity);
    if (it.variantId) {
      varTotals.set(it.variantId, (varTotals.get(it.variantId) || 0) + it.quantity);
    }
  }
  return { prodTotals, varTotals };
}

class ReservationConflictError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly unavailableProducts: string[];

  constructor(message: string, code: string, status = 409, unavailableProducts: string[] = []) {
    super(message);
    this.status = status;
    this.code = code;
    this.unavailableProducts = unavailableProducts;
  }
}

/**
 * Atomically reserves stock for ALL items in a customer's cart when clicking "Proceed to Checkout".
 * Also automatically releases any expired active reservations inside the same transaction
 * so abandoned checkouts never permanently lock stock.
 */
export async function handleReserveStock(
  authHeader: string | null | undefined,
  rawBody: unknown
): Promise<AdminRegistrationResult> {
  const token = extractBearerToken(authHeader);
  if (!token) {
    return { status: 401, body: { error: 'Please sign in to proceed to checkout.', code: 'UNAUTHORIZED' } };
  }

  const body = rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : {};
  const items = parseItems(body.items);
  if (!items) {
    return { status: 400, body: { error: 'Your cart is empty or contains invalid items.', code: 'INVALID_ITEMS' } };
  }
  const previousReservationId =
    typeof body.previousReservationId === 'string' && SAFE_ID_REGEX.test(body.previousReservationId.trim())
      ? body.previousReservationId.trim()
      : '';
  const sessionId =
    typeof body.sessionId === 'string' && body.sessionId.trim().length <= 120
      ? body.sessionId.trim()
      : '';

  try {
    const { app, firestoreDatabaseId } = getAdminApp();
    const adminAuth: Auth = getAuth(app);
    const db = getNamedFirestore(app, firestoreDatabaseId);
    const decoded = await adminAuth.verifyIdToken(token);
    const uid = decoded.uid;

    const shopkeeperSnap = await db.collection('shopkeepers').doc(uid).get();
    if (shopkeeperSnap.exists) {
      return { status: 403, body: { error: 'Shopkeeper accounts cannot place customer orders.', code: 'FORBIDDEN' } };
    }

    const nowMs = Date.now();
    const nowTs = Timestamp.fromMillis(nowMs);
    const expiresAtMs = nowMs + RESERVATION_TTL_MS;
    const expiresAtTs = Timestamp.fromMillis(expiresAtMs);
    const reservationId = makeDocId('res');

    // Candidate expired active reservations (re-verified inside the transaction)
    const expiredCandidatesSnap = await db
      .collection('stockReservations')
      .where('status', '==', 'active')
      .where('expiresAt', '<=', nowTs)
      .limit(50)
      .get();

    const expiredCandidateIds = expiredCandidatesSnap.docs.map((d) => d.id);
    const { prodTotals: reqProdTotals, varTotals: reqVarTotals } = aggregateItems(items);

    await db.runTransaction(async (tx) => {
      // 1. ALL READS FIRST
      const expiredDocs = await Promise.all(
        expiredCandidateIds.map((id) => tx.get(db.collection('stockReservations').doc(id)))
      );
      const prevSnap = previousReservationId
        ? await tx.get(db.collection('stockReservations').doc(previousReservationId))
        : null;

      const prodRestore = new Map<string, number>();
      const varRestore = new Map<string, number>();
      const expiredToMark: Array<{ id: string; items: ReserveItemInput[] }> = [];

      for (const snap of expiredDocs) {
        if (!snap.exists) continue;
        const data = snap.data() || {};
        const exp = data.expiresAt instanceof Timestamp ? data.expiresAt.toMillis() : 0;
        if (data.status === 'active' && exp > 0 && exp <= nowMs) {
          const rItems = parseItems(data.items) || [];
          expiredToMark.push({ id: snap.id, items: rItems });
          for (const it of rItems) {
            prodRestore.set(it.productId, (prodRestore.get(it.productId) || 0) + it.quantity);
            if (it.variantId) {
              varRestore.set(it.variantId, (varRestore.get(it.variantId) || 0) + it.quantity);
            }
          }
        }
      }

      let releasePrev = false;
      if (prevSnap && prevSnap.exists) {
        const pd = prevSnap.data() || {};
        if (pd.customerUid === uid && pd.status === 'active' && !expiredToMark.some((e) => e.id === prevSnap.id)) {
          releasePrev = true;
          const rItems = parseItems(pd.items) || [];
          for (const it of rItems) {
            prodRestore.set(it.productId, (prodRestore.get(it.productId) || 0) + it.quantity);
            if (it.variantId) {
              varRestore.set(it.variantId, (varRestore.get(it.variantId) || 0) + it.quantity);
            }
          }
        }
      }

      const allProdIds = new Set([...reqProdTotals.keys(), ...prodRestore.keys()]);
      const allVarIds = new Set([...reqVarTotals.keys(), ...varRestore.keys()]);

      const prodSnaps = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      const skProdSnaps = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      for (const pid of allProdIds) {
        const [pSnap, skSnap] = await Promise.all([
          tx.get(db.collection('products').doc(pid)),
          tx.get(db.collection('shopkeeperProducts').doc(pid)),
        ]);
        prodSnaps.set(pid, pSnap);
        skProdSnaps.set(pid, skSnap);
      }

      const varSnaps = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      const skVarSnaps = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      for (const vid of allVarIds) {
        const [vSnap, skSnap] = await Promise.all([
          tx.get(db.collection('productVariants').doc(vid)),
          tx.get(db.collection('shopkeeperVariants').doc(vid)),
        ]);
        varSnaps.set(vid, vSnap);
        skVarSnaps.set(vid, skSnap);
      }

      // 2. VALIDATE ALL REQUESTED ITEMS (ALL-OR-NOTHING)
      const unavailableProducts: string[] = [];
      for (const [pid, qtyNeeded] of reqProdTotals.entries()) {
        const snap = prodSnaps.get(pid);
        if (!snap || !snap.exists) {
          unavailableProducts.push('Removed product');
          continue;
        }
        const pd = snap.data() || {};
        const name = String(pd.productName || 'Product');
        const code = String(pd.productCode || '').trim();
        const label = code ? `${name} (ID: ${code})` : name;
        if (pd.availability === 'disabled') {
          unavailableProducts.push(label);
          continue;
        }
        const storedQty = Math.max(0, Math.floor(Number(pd.stockQuantity || 0)));
        const effectiveQty = storedQty + (prodRestore.get(pid) || 0);
        if (effectiveQty < qtyNeeded) {
          unavailableProducts.push(label);
        }
      }

      for (const [vid, qtyNeeded] of reqVarTotals.entries()) {
        const snap = varSnaps.get(vid);
        if (!snap || !snap.exists) continue;
        const vd = snap.data() || {};
        if (vd.availability === 'disabled') {
          unavailableProducts.push(String(vd.packSize || 'Pack variant'));
          continue;
        }
        const storedQty = Math.max(0, Math.floor(Number(vd.stockQuantity || 0)));
        const effectiveQty = storedQty + (varRestore.get(vid) || 0);
        if (effectiveQty < qtyNeeded) {
          const parentSnap = vd.productId ? prodSnaps.get(String(vd.productId)) : undefined;
          const parentName = String(parentSnap?.data()?.productName || 'Product');
          unavailableProducts.push(`${parentName} (${String(vd.packSize || '')})`);
        }
      }

      if (unavailableProducts.length > 0) {
        const unique = Array.from(new Set(unavailableProducts));
        throw new ReservationConflictError(
          OUT_OF_STOCK_RESERVATION_ERROR,
          'OUT_OF_STOCK',
          409,
          unique
        );
      }

      // 3. APPLY STOCK UPDATES (RESTORE EXPIRED/PREV + DEDUCT NEW)
      const now = FieldValue.serverTimestamp();
      for (const exp of expiredToMark) {
        tx.update(db.collection('stockReservations').doc(exp.id), {
          status: 'expired',
          updatedAt: now,
        });
      }
      if (releasePrev && previousReservationId) {
        tx.update(db.collection('stockReservations').doc(previousReservationId), {
          status: 'released',
          updatedAt: now,
        });
      }

      for (const pid of allProdIds) {
        const snap = prodSnaps.get(pid);
        if (!snap || !snap.exists) continue;
        const pd = snap.data() || {};
        const prevQty = Math.max(0, Math.floor(Number(pd.stockQuantity || 0)));
        const restored = prodRestore.get(pid) || 0;
        const deducted = reqProdTotals.get(pid) || 0;
        const nextQty = Math.max(0, prevQty + restored - deducted);
        if (nextQty === prevQty && deducted === 0 && restored === 0) continue;
        const nextAvail = pd.availability === 'disabled' ? 'disabled' : nextQty === 0 ? 'out_of_stock' : 'available';

        tx.update(db.collection('products').doc(pid), {
          stockQuantity: nextQty,
          availability: nextAvail,
          updatedAt: now,
        });

        const skSnap = skProdSnaps.get(pid);
        if (skSnap && skSnap.exists) {
          tx.update(db.collection('shopkeeperProducts').doc(pid), {
            stockQuantity: nextQty,
            availability: nextAvail,
            updatedAt: now,
          });
        }
      }

      for (const vid of allVarIds) {
        const snap = varSnaps.get(vid);
        if (!snap || !snap.exists) continue;
        const vd = snap.data() || {};
        const prevQty = Math.max(0, Math.floor(Number(vd.stockQuantity || 0)));
        const restored = varRestore.get(vid) || 0;
        const deducted = reqVarTotals.get(vid) || 0;
        const nextQty = Math.max(0, prevQty + restored - deducted);
        if (nextQty === prevQty && deducted === 0 && restored === 0) continue;
        const nextAvail = vd.availability === 'disabled' ? 'disabled' : nextQty === 0 ? 'out_of_stock' : 'available';

        tx.update(db.collection('productVariants').doc(vid), {
          stockQuantity: nextQty,
          availability: nextAvail,
          updatedAt: now,
        });

        const skSnap = skVarSnaps.get(vid);
        if (skSnap && skSnap.exists) {
          tx.update(db.collection('shopkeeperVariants').doc(vid), {
            stockQuantity: nextQty,
            availability: nextAvail,
            updatedAt: now,
          });
        }
      }

      // 4. CREATE ACTIVE RESERVATION RECORD (NO PII)
      tx.set(db.collection('stockReservations').doc(reservationId), {
        id: reservationId,
        customerUid: uid,
        sessionId,
        items,
        status: 'active',
        expiresAt: expiresAtTs,
        createdAt: now,
        updatedAt: now,
      });
    });

    return {
      status: 200,
      body: {
        reservationId,
        expiresAt: new Date(expiresAtMs).toISOString(),
        ttlMs: RESERVATION_TTL_MS,
        items,
      },
    };
  } catch (err) {
    if (err instanceof ReservationConflictError) {
      return {
        status: err.status,
        body: {
          error: err.message,
          code: err.code,
          unavailableProducts: err.unavailableProducts,
        },
      };
    }
    return handleError(err, 'Unable to reserve stock right now. Please try again.');
  }
}

/**
 * Releases an active checkout stock reservation and restores stock atomically.
 */
export async function handleReleaseStock(
  authHeader: string | null | undefined,
  rawBody: unknown
): Promise<AdminRegistrationResult> {
  const token = extractBearerToken(authHeader);
  if (!token) {
    return { status: 401, body: { error: 'Authentication required.', code: 'UNAUTHORIZED' } };
  }

  const body = rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : {};
  const reservationId = typeof body.reservationId === 'string' ? body.reservationId.trim() : '';
  if (!SAFE_ID_REGEX.test(reservationId)) {
    return { status: 400, body: { error: 'Invalid reservation ID.', code: 'INVALID_RESERVATION' } };
  }

  try {
    const { app, firestoreDatabaseId } = getAdminApp();
    const adminAuth: Auth = getAuth(app);
    const db = getNamedFirestore(app, firestoreDatabaseId);
    const decoded = await adminAuth.verifyIdToken(token);
    const uid = decoded.uid;

    let released = false;
    let finalStatus = 'missing';

    await db.runTransaction(async (tx) => {
      const resRef = db.collection('stockReservations').doc(reservationId);
      const resSnap = await tx.get(resRef);
      if (!resSnap.exists) {
        finalStatus = 'missing';
        return;
      }
      const data = resSnap.data() || {};
      if (data.customerUid !== uid && decoded.role !== 'admin' && decoded.admin !== true) {
        throw new ReservationConflictError('Not authorized to release this reservation.', 'FORBIDDEN', 403);
      }
      finalStatus = String(data.status || 'released');
      if (data.status !== 'active') return;

      const items = parseItems(data.items) || [];
      const { prodTotals, varTotals } = aggregateItems(items);

      const prodSnaps = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      const skProdSnaps = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      for (const pid of prodTotals.keys()) {
        const [pSnap, skSnap] = await Promise.all([
          tx.get(db.collection('products').doc(pid)),
          tx.get(db.collection('shopkeeperProducts').doc(pid)),
        ]);
        prodSnaps.set(pid, pSnap);
        skProdSnaps.set(pid, skSnap);
      }

      const varSnaps = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      const skVarSnaps = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      for (const vid of varTotals.keys()) {
        const [vSnap, skSnap] = await Promise.all([
          tx.get(db.collection('productVariants').doc(vid)),
          tx.get(db.collection('shopkeeperVariants').doc(vid)),
        ]);
        varSnaps.set(vid, vSnap);
        skVarSnaps.set(vid, skSnap);
      }

      const now = FieldValue.serverTimestamp();
      for (const [pid, qty] of prodTotals.entries()) {
        const snap = prodSnaps.get(pid);
        if (!snap || !snap.exists) continue;
        const pd = snap.data() || {};
        const prevQty = Math.max(0, Math.floor(Number(pd.stockQuantity || 0)));
        const nextQty = prevQty + qty;
        const nextAvail = pd.availability === 'disabled' ? 'disabled' : nextQty === 0 ? 'out_of_stock' : 'available';
        tx.update(db.collection('products').doc(pid), {
          stockQuantity: nextQty,
          availability: nextAvail,
          updatedAt: now,
        });
        const skSnap = skProdSnaps.get(pid);
        if (skSnap && skSnap.exists) {
          tx.update(db.collection('shopkeeperProducts').doc(pid), {
            stockQuantity: nextQty,
            availability: nextAvail,
            updatedAt: now,
          });
        }
      }

      for (const [vid, qty] of varTotals.entries()) {
        const snap = varSnaps.get(vid);
        if (!snap || !snap.exists) continue;
        const vd = snap.data() || {};
        const prevQty = Math.max(0, Math.floor(Number(vd.stockQuantity || 0)));
        const nextQty = prevQty + qty;
        const nextAvail = vd.availability === 'disabled' ? 'disabled' : nextQty === 0 ? 'out_of_stock' : 'available';
        tx.update(db.collection('productVariants').doc(vid), {
          stockQuantity: nextQty,
          availability: nextAvail,
          updatedAt: now,
        });
        const skSnap = skVarSnaps.get(vid);
        if (skSnap && skSnap.exists) {
          tx.update(db.collection('shopkeeperVariants').doc(vid), {
            stockQuantity: nextQty,
            availability: nextAvail,
            updatedAt: now,
          });
        }
      }

      tx.update(resRef, {
        status: 'released',
        updatedAt: now,
      });
      released = true;
      finalStatus = 'released';
    });

    return { status: 200, body: { ok: true, released, status: finalStatus } };
  } catch (err) {
    if (err instanceof ReservationConflictError) {
      return { status: err.status, body: { error: err.message, code: err.code } };
    }
    return handleError(err, 'Unable to release stock reservation.');
  }
}

/**
 * Places a Pickup-only UPI order consuming an active stock reservation atomically
 * WITHOUT deducting stock a second time. Prices are ALWAYS read from Firestore.
 */
export async function handlePlaceOrder(
  authHeader: string | null | undefined,
  rawBody: unknown
): Promise<AdminRegistrationResult> {
  const token = extractBearerToken(authHeader);
  if (!token) {
    return { status: 401, body: { error: 'Please sign in to place an order.', code: 'UNAUTHORIZED' } };
  }

  const body = rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : {};
  const reservationId = typeof body.reservationId === 'string' ? body.reservationId.trim() : '';
  const items = parseItems(body.items);
  const rawUtr = typeof body.utrNumber === 'string' ? body.utrNumber : '';
  const utr = rawUtr.replace(/\s+/g, '').trim().toUpperCase();
  const clientOrderId =
    typeof body.clientOrderId === 'string' && SAFE_ID_REGEX.test(body.clientOrderId.trim())
      ? body.clientOrderId.trim()
      : '';

  if (!items) {
    return { status: 400, body: { error: 'Your cart is empty or invalid.', code: 'INVALID_ITEMS' } };
  }
  if (!UTR_REGEX.test(utr)) {
    return {
      status: 400,
      body: { error: 'UTR must be 6–32 letters or numbers (no spaces or special characters).', code: 'INVALID_UTR' },
    };
  }
  if (reservationId && !SAFE_ID_REGEX.test(reservationId)) {
    return { status: 400, body: { error: 'Invalid reservation reference.', code: 'INVALID_RESERVATION' } };
  }

  try {
    const { app, firestoreDatabaseId } = getAdminApp();
    const adminAuth: Auth = getAuth(app);
    const db = getNamedFirestore(app, firestoreDatabaseId);
    const decoded = await adminAuth.verifyIdToken(token);
    const uid = decoded.uid;

    const shopkeeperSnap = await db.collection('shopkeepers').doc(uid).get();
    if (shopkeeperSnap.exists) {
      return { status: 403, body: { error: 'Shopkeeper accounts cannot place customer orders.', code: 'FORBIDDEN' } };
    }

    const docId = clientOrderId || makeDocId('ord');
    const nowMs = Date.now();
    let createdOrderPayload: Record<string, unknown> | null = null;
    let deduplicated = false;

    await db.runTransaction(async (tx) => {
      // 1. ALL READS FIRST
      const orderDocRef = db.collection('orders').doc(docId);
      const existingOrderSnap = await tx.get(orderDocRef);
      if (existingOrderSnap.exists) {
        const existingData = existingOrderSnap.data() || {};
        if (existingData.customerUid !== uid) {
          throw new ReservationConflictError('Order ID conflict.', 'ORDER_CONFLICT', 409);
        }
        createdOrderPayload = { id: docId, ...existingData };
        deduplicated = true;
        return;
      }

      const utrLockRef = db.collection('utrLocks').doc(utr);
      const utrSnap = await tx.get(utrLockRef);
      if (utrSnap.exists) {
        throw new ReservationConflictError(
          'This UTR / transaction reference number has already been submitted for another order.',
          'DUPLICATE_UTR',
          409
        );
      }

      const userSnap = await tx.get(db.collection('users').doc(uid));
      const userData = userSnap.data() || {};

      let resSnap: FirebaseFirestore.DocumentSnapshot | null = null;
      if (reservationId) {
        resSnap = await tx.get(db.collection('stockReservations').doc(reservationId));
        if (!resSnap.exists) {
          throw new ReservationConflictError(
            'Your checkout reservation has expired or was released. Please click Proceed to Checkout again.',
            'RESERVATION_MISSING',
            409
          );
        }
        const rd = resSnap.data() || {};
        if (rd.customerUid !== uid) {
          throw new ReservationConflictError('Invalid checkout reservation.', 'FORBIDDEN', 403);
        }
        if (rd.status === 'consumed') {
          throw new ReservationConflictError('This checkout reservation has already been used.', 'RESERVATION_USED', 409);
        }
        const expMs = rd.expiresAt instanceof Timestamp ? rd.expiresAt.toMillis() : 0;
        if (rd.status !== 'active' || (expMs > 0 && expMs <= nowMs)) {
          throw new ReservationConflictError(
            'Your 10-minute checkout reservation has expired. Please return to your cart and proceed to checkout again.',
            'RESERVATION_EXPIRED',
            409
          );
        }
      }

      const { prodTotals, varTotals } = aggregateItems(items);
      const prodSnaps = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      for (const pid of prodTotals.keys()) {
        prodSnaps.set(pid, await tx.get(db.collection('products').doc(pid)));
      }
      const varSnaps = new Map<string, FirebaseFirestore.DocumentSnapshot>();
      for (const vid of varTotals.keys()) {
        varSnaps.set(vid, await tx.get(db.collection('productVariants').doc(vid)));
      }

      const seqRef = db.collection('counters').doc('sequences');
      const seqSnap = await tx.get(seqRef);

      // 2. If NO reservation was used, validate & deduct stock right here atomically
      if (!resSnap) {
        for (const [pid, qtyNeeded] of prodTotals.entries()) {
          const snap = prodSnaps.get(pid);
          if (!snap || !snap.exists) {
            throw new ReservationConflictError(OUT_OF_STOCK_RESERVATION_ERROR, 'OUT_OF_STOCK', 409);
          }
          const pd = snap.data() || {};
          if (pd.availability === 'disabled' || Math.max(0, Math.floor(Number(pd.stockQuantity || 0))) < qtyNeeded) {
            throw new ReservationConflictError(OUT_OF_STOCK_RESERVATION_ERROR, 'OUT_OF_STOCK', 409, [
              String(pd.productName || 'Product'),
            ]);
          }
        }
      }

      // 3. Build authoritative line items from Firestore product/variant records
      const orderItems = items.map((it, idx) => {
        const pd = prodSnaps.get(it.productId)?.data() || {};
        const vd = it.variantId ? varSnaps.get(it.variantId)?.data() || {} : {};
        const unitPrice = roundMoney(Number(vd.price ?? pd.price ?? 0));
        const qty = Math.max(1, Math.floor(it.quantity));
        return {
          id: `${docId}-i${idx + 1}`,
          productId: it.productId,
          productCode: String(pd.productCode || '').trim().slice(0, 32),
          variantId: it.variantId || '',
          variantCode: Number(vd.variantCode || 101),
          packSize: String(vd.packSize || `${pd.sellingUnitQty || 1} ${pd.sellingUnitMeasurement || pd.unit || 'Packet'}`),
          productName: String(pd.productName || 'Product').slice(0, 140),
          unit: String(vd.unit || pd.unit || 'Packet'),
          quantity: qty,
          unitPrice,
          subtotal: roundMoney(unitPrice * qty),
        };
      });

      const subtotal = roundMoney(orderItems.reduce((sum, it) => sum + it.subtotal, 0));
      const seqNum = Math.max(1000, Math.floor(Number(seqSnap.data()?.order || 1000))) + 1;
      const orderRef = `ORD${seqNum}`;
      const paymentDocId = makeDocId('pay');
      const histId = makeDocId('hist');
      const now = FieldValue.serverTimestamp();

      // Update sequence counter
      if (seqSnap.exists) {
        tx.update(seqRef, { order: seqNum });
      } else {
        tx.set(seqRef, { order: seqNum, customer: 1000, shopkeeper: 1000, preOrder: 1000 }, { merge: true });
      }

      // Consume reservation OR deduct stock (never both!)
      if (resSnap && reservationId) {
        tx.update(db.collection('stockReservations').doc(reservationId), {
          status: 'consumed',
          consumedOrderRef: orderRef,
          updatedAt: now,
        });
        for (const [pid, qty] of prodTotals.entries()) {
          const pd = prodSnaps.get(pid)?.data() || {};
          const curQty = Math.max(0, Math.floor(Number(pd.stockQuantity || 0)));
          const logId = makeDocId('log');
          tx.set(db.collection('inventoryLogs').doc(logId), {
            id: logId,
            productId: pid,
            productCode: String(pd.productCode || '').slice(0, 32),
            productName: String(pd.productName || '').slice(0, 140),
            changeType: 'order_deduct',
            quantityChanged: -qty,
            previousQuantity: curQty + qty,
            newQuantity: curQty,
            referenceId: orderRef,
            reason: `Order placed from reservation (${orderRef})`,
            note: `Converted checkout reservation ${reservationId} into pickup order ${orderRef} without double-deducting stock.`,
            actorUid: uid,
            actorRole: 'customer',
            createdAt: now,
          });
        }
      } else {
        for (const [pid, qtyNeeded] of prodTotals.entries()) {
          const pd = prodSnaps.get(pid)?.data() || {};
          const prevQty = Math.max(0, Math.floor(Number(pd.stockQuantity || 0)));
          const nextQty = Math.max(0, prevQty - qtyNeeded);
          const nextAvail = nextQty === 0 ? 'out_of_stock' : 'available';
          tx.update(db.collection('products').doc(pid), {
            stockQuantity: nextQty,
            availability: nextAvail,
            updatedAt: now,
          });
          tx.set(
            db.collection('shopkeeperProducts').doc(pid),
            { stockQuantity: nextQty, availability: nextAvail, updatedAt: now },
            { merge: true }
          );
          const logId = makeDocId('log');
          tx.set(db.collection('inventoryLogs').doc(logId), {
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
            note: `Deducted ${qtyNeeded} pack${qtyNeeded === 1 ? '' : 's'} for pickup order ${orderRef}`,
            actorUid: uid,
            actorRole: 'customer',
            createdAt: now,
          });
        }
        for (const [vid, qtyNeeded] of varTotals.entries()) {
          const snap = varSnaps.get(vid);
          if (!snap || !snap.exists) continue;
          const vd = snap.data() || {};
          const prevQty = Math.max(0, Math.floor(Number(vd.stockQuantity || 0)));
          const nextQty = Math.max(0, prevQty - qtyNeeded);
          const nextAvail = nextQty === 0 ? 'out_of_stock' : 'available';
          tx.update(db.collection('productVariants').doc(vid), {
            stockQuantity: nextQty,
            availability: nextAvail,
            updatedAt: now,
          });
          tx.set(
            db.collection('shopkeeperVariants').doc(vid),
            { stockQuantity: nextQty, availability: nextAvail, updatedAt: now },
            { merge: true }
          );
        }
      }

      // Claim UTR atomically
      tx.set(utrLockRef, { createdAt: now });

      const customerName = String(userData.fullName || decoded.name || 'Customer').slice(0, 120);
      const customerMobile = String(userData.mobileNumber || '').slice(0, 32);
      const customerEmail = String(userData.email || decoded.email || '').slice(0, 200);
      const customerId = String(userData.customerId || `USR-${uid.slice(0, 6)}`);

      // Financial order doc (Admin & owning Customer only)
      const orderDoc = {
        id: docId,
        orderId: orderRef,
        customerUid: uid,
        customerId,
        customerName,
        customerMobile,
        customerEmail,
        fulfillmentType: 'pickup',
        items: orderItems,
        subtotal,
        deliveryCharge: 0,
        discount: 0,
        totalAmount: subtotal,
        paymentMethod: 'manual_upi_qr',
        paymentStatus: 'UTR Submitted / Unverified',
        paymentVerified: false,
        utrNumber: utr,
        paymentSubmittedAt: new Date(nowMs).toISOString(),
        paymentId: utr,
        orderStatus: 'Confirmed',
        stockDeducted: true,
        stockRestored: false,
        createdAt: now,
        updatedAt: now,
      };
      tx.set(orderDocRef, orderDoc);

      // STRICTLY PRICE-FREE shopkeeper fulfillment mirror
      tx.set(db.collection('shopkeeperOrders').doc(docId), {
        id: docId,
        orderId: orderRef,
        customerId,
        customerName,
        customerMobile,
        fulfillmentType: 'pickup',
        items: orderItems.map((it) => ({
          id: it.id,
          productId: it.productId,
          productCode: it.productCode,
          variantId: it.variantId,
          variantCode: it.variantCode,
          packSize: it.packSize,
          productName: it.productName,
          unit: it.unit,
          quantity: it.quantity,
        })),
        orderStatus: 'Confirmed',
        createdAt: now,
        updatedAt: now,
      });

      // Payment verification queue entry (Admin reviews UTR manually)
      tx.set(db.collection('paymentVerifications').doc(paymentDocId), {
        id: paymentDocId,
        orderType: 'normal_order',
        orderInternalId: docId,
        orderRef,
        customerUid: uid,
        customerId,
        customerName,
        customerEmail,
        customerMobile,
        amount: subtotal,
        utrNumber: utr,
        paymentMethod: 'manual_upi_qr',
        paymentProofStatus: 'submitted',
        status: 'Verification Pending',
        submittedAt: new Date(nowMs).toISOString(),
        history: [],
        createdAt: now,
        updatedAt: now,
      });

      tx.set(db.collection('orderStatusHistory').doc(histId), {
        id: histId,
        orderInternalId: docId,
        orderRef,
        orderKind: 'normal',
        previousStatus: '',
        newStatus: 'Confirmed',
        updatedByUid: uid,
        updatedByRole: 'customer',
        updatedByName: customerName,
        timestamp: now,
      });

      const nAdmin = makeDocId('ntf');
      tx.set(db.collection('notifications').doc(nAdmin), {
        id: nAdmin,
        recipientRole: 'admin',
        recipientUid: null,
        title: `New Pickup Order ${orderRef}`,
        message: `${customerName} placed a UPI order for ₹${subtotal.toFixed(2)} (UTR: ${utr}).`,
        type: 'order',
        referenceId: orderRef,
        read: false,
        createdAt: now,
      });

      const nCust = makeDocId('ntf');
      tx.set(db.collection('notifications').doc(nCust), {
        id: nCust,
        recipientRole: 'customer',
        recipientUid: uid,
        title: `Order ${orderRef} Confirmed`,
        message: `Your pickup order ${orderRef} is confirmed. Collect your order at Sree Fresh Cuts.`,
        type: 'order',
        referenceId: orderRef,
        read: false,
        createdAt: now,
      });

      // Clear customer cart atomically
      tx.delete(db.collection('carts').doc(uid));

      createdOrderPayload = {
        ...orderDoc,
        createdAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
      };
    });

    return {
      status: 201,
      body: {
        order: createdOrderPayload,
        paymentId: utr,
        deduplicated,
      },
    };
  } catch (err) {
    if (err instanceof ReservationConflictError) {
      return {
        status: err.status,
        body: {
          error: err.message,
          code: err.code,
          unavailableProducts: err.unavailableProducts,
        },
      };
    }
    return handleError(err, 'Unable to place your order right now. Please try again.');
  }
}

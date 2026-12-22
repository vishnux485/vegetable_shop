import crypto from 'crypto';
import { getAuth } from 'firebase-admin/auth';
import {
  FirebaseAdminConfigError,
  getAdminApp,
  getNamedFirestore,
} from './adminRegistration.ts';

export type CloudinaryPurpose = 'product' | 'payment_qr';

export interface ServerResult {
  status: number;
  body: Record<string, unknown>;
}

const ALLOWED_FOLDERS: Record<CloudinaryPurpose, string> = {
  product: 'fresh-harvest/products',
  payment_qr: 'fresh-harvest/payment-qr',
};

const PAYMENT_PROOFS_FOLDER = 'fresh-harvest/payment-proofs';
const PROOF_URL_TTL_SECONDS = 300; // 5 minutes short-lived signed delivery URL

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;
const ALLOWED_FORMATS_PARAM = 'jpg,jpeg,png,webp';
const DEFAULT_ADMIN_EMAIL = 'admin@mail.com';
const BOOTSTRAPPED_ADMIN_EMAIL = 'vishnux485@gmail.com';
const PUBLIC_ID_REGEX = /^fresh-harvest\/(products|payment-qr)\/[a-zA-Z0-9_-]{4,120}$/;
const PROOF_PUBLIC_ID_REGEX = /^fresh-harvest\/payment-proofs\/[a-zA-Z0-9_-]{4,120}$/;
const SAFE_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function getMissingCloudinaryEnvVars(): string[] {
  const missing: string[] = [];
  if (!(process.env.CLOUDINARY_CLOUD_NAME || '').trim()) missing.push('CLOUDINARY_CLOUD_NAME');
  if (!(process.env.CLOUDINARY_API_KEY || '').trim()) missing.push('CLOUDINARY_API_KEY');
  if (!(process.env.CLOUDINARY_API_SECRET || '').trim()) missing.push('CLOUDINARY_API_SECRET');
  return missing;
}

function getCloudinaryConfig(): { cloudName: string; apiKey: string; apiSecret: string } | null {
  const missing = getMissingCloudinaryEnvVars();
  if (missing.length > 0) {
    console.error('[Cloudinary] Missing server environment variables:', missing.join(', '));
    return null;
  }
  return {
    cloudName: (process.env.CLOUDINARY_CLOUD_NAME || '').trim(),
    apiKey: (process.env.CLOUDINARY_API_KEY || '').trim(),
    apiSecret: (process.env.CLOUDINARY_API_SECRET || '').trim(),
  };
}

function getSafeErrorInfo(err: unknown): { code: string; message: string } {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code: unknown }).code)
      : '';
  const rawMessage = err instanceof Error ? err.message : String(err);
  // Prevent accidental leakage of private keys, bearer tokens, or signatures in logs
  const sanitized = rawMessage
    .replace(/-----BEGIN[^-]*-----[\s\S]*?-----END[^-]*-----/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 300);
  return { code, message: sanitized };
}

function signCloudinaryParams(params: Record<string, string | number>, apiSecret: string): string {
  const sorted = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');
  return crypto.createHash('sha1').update(`${sorted}${apiSecret}`, 'utf8').digest('hex');
}

function extractBearerToken(authHeader?: string | null): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function formatFromMimeType(mimeType: string, fallbackFormat?: string): string {
  const f = (fallbackFormat || '').trim().toLowerCase().replace(/^\./, '');
  if (ALLOWED_EXTENSIONS.has(f)) return f === 'jpeg' ? 'jpg' : f;
  const m = (mimeType || '').trim().toLowerCase();
  if (m === 'image/png') return 'png';
  if (m === 'image/webp') return 'webp';
  return 'jpg';
}

function buildPrivateDownloadUrl(options: {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  publicId: string;
  resourceType: 'image';
  format: string;
  expiresAt: number;
  attachment?: boolean;
}): string {
  const timestamp = Math.floor(Date.now() / 1000);
  const signedParams: Record<string, string | number> = {
    expires_at: options.expiresAt,
    format: options.format,
    public_id: options.publicId,
    timestamp,
    type: 'authenticated',
  };
  if (options.attachment) {
    signedParams.attachment = 'true';
  }
  const signature = signCloudinaryParams(signedParams, options.apiSecret);
  const query = new URLSearchParams({
    public_id: options.publicId,
    format: options.format,
    type: 'authenticated',
    expires_at: String(options.expiresAt),
    timestamp: String(timestamp),
    api_key: options.apiKey,
    signature,
  });
  if (options.attachment) {
    query.set('attachment', 'true');
  }
  return `https://api.cloudinary.com/v1_1/${encodeURIComponent(options.cloudName)}/${options.resourceType}/download?${query.toString()}`;
}

interface VerifiedCaller {
  uid: string;
  email: string;
  emailVerified: boolean;
  isClaimAdmin: boolean;
  app: ReturnType<typeof getAdminApp>['app'];
  firestoreDatabaseId: string;
}

async function verifyAuthenticatedCaller(
  authHeader?: string | null
): Promise<{ ok: true; caller: VerifiedCaller } | { ok: false; result: ServerResult }> {
  const token = extractBearerToken(authHeader);
  if (!token) {
    return {
      ok: false,
      result: {
        status: 401,
        body: { error: 'Authentication required. Please sign in.', code: 'UNAUTHENTICATED' },
      },
    };
  }

  let app;
  let firestoreDatabaseId = '';
  try {
    const initialized = getAdminApp();
    app = initialized.app;
    firestoreDatabaseId = initialized.firestoreDatabaseId;
  } catch (err) {
    if (err instanceof FirebaseAdminConfigError) {
      return {
        ok: false,
        result: {
          status: 503,
          body: {
            error: err.publicMessage,
            code: err.code,
            ...(err.missingVars.length > 0 ? { missingEnvVars: err.missingVars } : {}),
            ...(err.invalidVars.length > 0 ? { invalidEnvVars: err.invalidVars } : {}),
          },
        },
      };
    }
    const info = getSafeErrorInfo(err);
    console.error('[Cloudinary] Firebase Admin init failed:', info);
    return {
      ok: false,
      result: {
        status: 503,
        body: {
          error:
            'Server authentication is not configured yet. Verify FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY, and FIREBASE_FIRESTORE_DATABASE_ID in Netlify environment variables.',
          code: 'AUTH_NOT_CONFIGURED',
        },
      },
    };
  }

  let decoded;
  try {
    decoded = await getAuth(app).verifyIdToken(token);
  } catch (err) {
    const info = getSafeErrorInfo(err);
    console.warn('[Cloudinary] Firebase ID token verification failed:', { code: info.code || 'unknown' });
    return {
      ok: false,
      result: {
        status: 401,
        body: { error: 'Invalid or expired authentication token. Please sign in again.', code: 'INVALID_TOKEN' },
      },
    };
  }

  const emailLower = (decoded.email || '').toLowerCase();
  const isClaimAdmin =
    decoded.role === 'admin' ||
    decoded.admin === true ||
    (decoded.email_verified === true &&
      (emailLower === DEFAULT_ADMIN_EMAIL || emailLower === BOOTSTRAPPED_ADMIN_EMAIL));

  return {
    ok: true,
    caller: {
      uid: decoded.uid,
      email: emailLower,
      emailVerified: decoded.email_verified === true,
      isClaimAdmin,
      app,
      firestoreDatabaseId,
    },
  };
}

async function isActiveAdminRecord(caller: VerifiedCaller): Promise<{ isAdmin: boolean; inactive?: boolean; error?: string }> {
  if (caller.isClaimAdmin) return { isAdmin: true };
  try {
    const db = getNamedFirestore(caller.app, caller.firestoreDatabaseId);
    const adminSnap = await db.collection('admins').doc(caller.uid).get();
    if (!adminSnap.exists) return { isAdmin: false };
    const data = adminSnap.data() || {};
    const status = typeof data.accountStatus === 'string' ? data.accountStatus.toLowerCase() : 'active';
    if (status === 'active') return { isAdmin: true };
    return { isAdmin: false, inactive: true };
  } catch (err) {
    return { isAdmin: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function verifyTrustedAdmin(
  authHeader?: string | null
): Promise<{ ok: true; uid: string } | { ok: false; result: ServerResult }> {
  const auth = await verifyAuthenticatedCaller(authHeader);
  if (!auth.ok) return auth;

  const adminCheck = await isActiveAdminRecord(auth.caller);
  if (adminCheck.isAdmin) {
    return { ok: true, uid: auth.caller.uid };
  }
  if (adminCheck.inactive) {
    return {
      ok: false,
      result: {
        status: 403,
        body: { error: 'This administrator account is inactive.', code: 'ADMIN_INACTIVE' },
      },
    };
  }
  if (adminCheck.error) {
    console.error('[Cloudinary] Failed checking admins registry:', adminCheck.error);
    return {
      ok: false,
      result: {
        status: 500,
        body: {
          error: 'Could not verify administrator privileges against Firestore.',
          code: 'ADMIN_CHECK_FAILED',
        },
      },
    };
  }

  return {
    ok: false,
    result: {
      status: 403,
      body: {
        error: 'Forbidden. Only verified administrators can upload or delete images.',
        code: 'FORBIDDEN_ROLE',
      },
    },
  };
}

function validateImageMetadata(input: unknown): { ok: true } | { ok: false; result: ServerResult } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      result: { status: 400, body: { error: 'Invalid JSON request body.', code: 'INVALID_BODY' } },
    };
  }
  const body = input as { mimeType?: unknown; fileSize?: unknown; fileName?: unknown };
  const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
  const fileSize = typeof body.fileSize === 'number' ? body.fileSize : Number(body.fileSize);
  const fileName = typeof body.fileName === 'string' ? body.fileName.trim() : '';

  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return {
      ok: false,
      result: {
        status: 400,
        body: {
          error: 'Unsupported image format. Only JPG, JPEG, PNG, and WEBP images are allowed.',
          code: 'INVALID_FILE_TYPE',
        },
      },
    };
  }

  if (fileName) {
    const ext = fileName.includes('.') ? fileName.split('.').pop()?.toLowerCase() || '' : '';
    if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
      return {
        ok: false,
        result: {
          status: 400,
          body: {
            error: 'Unsupported file extension. Only .jpg, .jpeg, .png, and .webp are allowed.',
            code: 'INVALID_FILE_EXTENSION',
          },
        },
      };
    }
  }

  if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > MAX_FILE_SIZE_BYTES) {
    return {
      ok: false,
      result: {
        status: 400,
        body: {
          error: 'Image size must be greater than 0 bytes and no larger than 5 MB.',
          code: 'FILE_TOO_LARGE',
        },
      },
    };
  }

  return { ok: true };
}

export async function handleCloudinarySign(
  purpose: CloudinaryPurpose,
  authHeader: string | null | undefined,
  rawBody: unknown
): Promise<ServerResult> {
  const authCheck = await verifyTrustedAdmin(authHeader);
  if (!authCheck.ok) return authCheck.result;

  const cloud = getCloudinaryConfig();
  if (!cloud) {
    return {
      status: 503,
      body: {
        error:
          'Cloudinary is not configured on the server. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in Netlify environment variables.',
        code: 'CLOUDINARY_NOT_CONFIGURED',
      },
    };
  }

  const fileCheck = validateImageMetadata(rawBody);
  if (!fileCheck.ok) return fileCheck.result;

  // Strictly server-controlled folder and public_id (ignore any folder/upload params from client)
  const folder = ALLOWED_FOLDERS[purpose];
  const prefix = purpose === 'product' ? 'prd' : 'qr';
  const publicIdLeaf = `${prefix}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
  const timestamp = Math.floor(Date.now() / 1000);

  const paramsToSign: Record<string, string | number> = {
    allowed_formats: ALLOWED_FORMATS_PARAM,
    folder,
    public_id: publicIdLeaf,
    timestamp,
  };

  const signature = signCloudinaryParams(paramsToSign, cloud.apiSecret);

  return {
    status: 200,
    body: {
      cloudName: cloud.cloudName,
      apiKey: cloud.apiKey,
      timestamp,
      signature,
      folder,
      publicId: publicIdLeaf,
      fullPublicId: `${folder}/${publicIdLeaf}`,
      allowedFormats: ALLOWED_FORMATS_PARAM,
      maxFileSizeBytes: MAX_FILE_SIZE_BYTES,
    },
  };
}

async function isPublicIdReferencedInFirestore(publicId: string): Promise<boolean> {
  const { app, firestoreDatabaseId } = getAdminApp();
  const db = getNamedFirestore(app, firestoreDatabaseId);

  if (publicId.startsWith('fresh-harvest/products/')) {
    const [prodSnap, varSnap] = await Promise.all([
      db.collection('products').where('imagePublicId', '==', publicId).limit(1).get(),
      db.collection('productVariants').where('imagePublicId', '==', publicId).limit(1).get(),
    ]);
    return !prodSnap.empty || !varSnap.empty;
  }

  if (publicId.startsWith('fresh-harvest/payment-qr/')) {
    const upiSnap = await db.collection('settings').doc('upi').get();
    if (upiSnap.exists && upiSnap.data()?.qrPublicId === publicId) {
      return true;
    }
    return false;
  }

  return true; // Fail safe for any unexpected prefix
}

export async function handleCloudinaryDelete(
  authHeader: string | null | undefined,
  rawBody: unknown
): Promise<ServerResult> {
  const authCheck = await verifyTrustedAdmin(authHeader);
  if (!authCheck.ok) return authCheck.result;

  const cloud = getCloudinaryConfig();
  if (!cloud) {
    return {
      status: 503,
      body: {
        error: 'Cloudinary is not configured on the server.',
        code: 'CLOUDINARY_NOT_CONFIGURED',
      },
    };
  }

  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return {
      status: 400,
      body: { error: 'Invalid JSON request body.', code: 'INVALID_BODY' },
    };
  }

  const publicId =
    typeof (rawBody as { publicId?: unknown }).publicId === 'string'
      ? (rawBody as { publicId: string }).publicId.trim()
      : '';

  if (!PUBLIC_ID_REGEX.test(publicId)) {
    return {
      status: 400,
      body: {
        error: 'Invalid Cloudinary publicId. Only Sree Fresh Cuts product and payment-qr assets can be deleted.',
        code: 'INVALID_PUBLIC_ID',
      },
    };
  }

  // Never delete an asset still referenced by an existing Firestore product, variant, or payment QR doc
  try {
    const stillUsed = await isPublicIdReferencedInFirestore(publicId);
    if (stillUsed) {
      return {
        status: 409,
        body: {
          error: 'This image is still referenced by an existing record and was not deleted.',
          code: 'ASSET_IN_USE',
        },
      };
    }
  } catch (err) {
    console.error('[Cloudinary] Reference check failed:', err instanceof Error ? err.message : String(err));
    return {
      status: 500,
      body: {
        error: 'Could not verify whether this image is still in use. Deletion aborted safely.',
        code: 'REFERENCE_CHECK_FAILED',
      },
    };
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signCloudinaryParams(
    { invalidate: 'true', public_id: publicId, timestamp },
    cloud.apiSecret
  );

  const form = new URLSearchParams({
    public_id: publicId,
    timestamp: String(timestamp),
    invalidate: 'true',
    api_key: cloud.apiKey,
    signature,
  });

  try {
    const destroyRes = await fetch(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloud.cloudName)}/image/destroy`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
      }
    );
    const data = (await destroyRes.json().catch(() => ({}))) as { result?: string; error?: { message?: string } };
    if (!destroyRes.ok || (data.result !== 'ok' && data.result !== 'not found')) {
      return {
        status: 502,
        body: {
          error: data.error?.message || 'Cloudinary failed to delete the previous image.',
          code: 'CLOUDINARY_DELETE_FAILED',
        },
      };
    }
    return {
      status: 200,
      body: { ok: true, result: data.result || 'ok', publicId },
    };
  } catch (err) {
    console.error('[Cloudinary] Destroy request failed:', err instanceof Error ? err.message : String(err));
    return {
      status: 502,
      body: {
        error: 'Unable to reach Cloudinary to delete the previous image.',
        code: 'CLOUDINARY_UNREACHABLE',
      },
    };
  }
}

/**
 * Signs a private (`type: 'authenticated'`) customer UPI payment proof upload
 * into the dedicated `fresh-harvest/payment-proofs` folder.
 *
 * Security invariants:
 * - Caller must have a valid Firebase ID token.
 * - Shopkeepers are explicitly rejected.
 * - Caller must own the referenced order/pre-order document in the named Firestore DB.
 * - Order must not be COD and must not already be payment-verified.
 * - Folder, public_id, resource_type, allowed_formats, and type='authenticated' are
 *   strictly server-controlled.
 */
export async function handleCloudinarySignPaymentProof(
  authHeader: string | null | undefined,
  rawBody: unknown
): Promise<ServerResult> {
  try {
    const auth = await verifyAuthenticatedCaller(authHeader);
    if (!auth.ok) return auth.result;

    const cloud = getCloudinaryConfig();
    if (!cloud) {
      return {
        status: 503,
        body: {
          error:
            'Cloudinary is not configured on the server. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in Netlify environment variables.',
          code: 'CLOUDINARY_NOT_CONFIGURED',
        },
      };
    }

    const fileCheck = validateImageMetadata(rawBody);
    if (!fileCheck.ok) return fileCheck.result;

    const body = rawBody as { orderType?: unknown; orderInternalId?: unknown };
    const orderType = typeof body.orderType === 'string' ? body.orderType.trim() : '';
    const orderInternalId = typeof body.orderInternalId === 'string' ? body.orderInternalId.trim() : '';

    if (orderType !== 'normal_order' && orderType !== 'pre_order_full') {
      return {
        status: 400,
        body: { error: 'Invalid order type for payment proof upload.', code: 'INVALID_ORDER_TYPE' },
      };
    }

    if (!SAFE_DOC_ID_REGEX.test(orderInternalId)) {
      return {
        status: 400,
        body: { error: 'Invalid order ID for payment proof upload.', code: 'INVALID_ORDER_ID' },
      };
    }

    try {
      const db = getNamedFirestore(auth.caller.app, auth.caller.firestoreDatabaseId);

      // Reject shopkeepers from uploading customer payment proofs
      const shopkeeperSnap = await db.collection('shopkeepers').doc(auth.caller.uid).get();
      if (shopkeeperSnap.exists) {
        console.warn('[Cloudinary] Payment proof upload denied for shopkeeper role:', { uid: auth.caller.uid });
        return {
          status: 403,
          body: {
            error: 'Shopkeeper accounts are not allowed to upload customer payment proofs.',
            code: 'FORBIDDEN_ROLE',
          },
        };
      }

      const colName = orderType === 'normal_order' ? 'orders' : 'preOrders';
      const orderSnap = await db.collection(colName).doc(orderInternalId).get();
      if (!orderSnap.exists) {
        console.warn('[Cloudinary] Order not found during payment proof sign:', {
          collection: colName,
          orderInternalId,
          uid: auth.caller.uid,
        });
        return {
          status: 404,
          body: { error: 'Order record not found. Please refresh and try again.', code: 'ORDER_NOT_FOUND' },
        };
      }

      const orderData = orderSnap.data() || {};
      const ownerUid = typeof orderData.customerUid === 'string' ? orderData.customerUid : '';
      if (!ownerUid || ownerUid !== auth.caller.uid) {
        console.warn('[Cloudinary] Payment proof upload denied: caller does not own order:', {
          collection: colName,
          orderInternalId,
          uid: auth.caller.uid,
        });
        return {
          status: 403,
          body: {
            error: 'You can only upload payment proof for your own orders.',
            code: 'FORBIDDEN_OWNER',
          },
        };
      }

      const paymentMethod = typeof orderData.paymentMethod === 'string' ? orderData.paymentMethod : '';
      if (paymentMethod === 'cod') {
        return {
          status: 400,
          body: {
            error: 'Cash on Delivery orders do not accept UPI payment proof uploads.',
            code: 'INVALID_PAYMENT_METHOD',
          },
        };
      }

      if (orderData.paymentVerified === true) {
        return {
          status: 409,
          body: {
            error: 'Payment for this order is already verified.',
            code: 'ALREADY_VERIFIED',
          },
        };
      }

      const statusField = orderType === 'normal_order' ? 'orderStatus' : 'preOrderStatus';
      const currentStatus = typeof orderData[statusField] === 'string' ? orderData[statusField] : '';
      if (currentStatus === 'Cancelled' || currentStatus === 'Delivered' || currentStatus === 'Completed') {
        return {
          status: 409,
          body: {
            error: `Payment proof cannot be uploaded when order status is ${currentStatus}.`,
            code: 'INVALID_ORDER_STATUS',
          },
        };
      }
    } catch (err) {
      const info = getSafeErrorInfo(err);
      console.error('[Cloudinary] Order ownership check failed:', {
        code: info.code,
        message: info.message,
        databaseId: auth.caller.firestoreDatabaseId || '(default)',
      });
      return {
        status: 500,
        body: {
          error: 'Could not verify order ownership against Firestore. Please try again shortly.',
          code: 'ORDER_CHECK_FAILED',
        },
      };
    }

    const publicIdLeaf = `prf_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const timestamp = Math.floor(Date.now() / 1000);

    const paramsToSign: Record<string, string | number> = {
      allowed_formats: ALLOWED_FORMATS_PARAM,
      folder: PAYMENT_PROOFS_FOLDER,
      public_id: publicIdLeaf,
      timestamp,
      type: 'authenticated',
    };

    const signature = signCloudinaryParams(paramsToSign, cloud.apiSecret);

    return {
      status: 200,
      body: {
        cloudName: cloud.cloudName,
        apiKey: cloud.apiKey,
        timestamp,
        signature,
        folder: PAYMENT_PROOFS_FOLDER,
        publicId: publicIdLeaf,
        fullPublicId: `${PAYMENT_PROOFS_FOLDER}/${publicIdLeaf}`,
        type: 'authenticated',
        resourceType: 'image',
        allowedFormats: ALLOWED_FORMATS_PARAM,
        maxFileSizeBytes: MAX_FILE_SIZE_BYTES,
      },
    };
  } catch (err) {
    const info = getSafeErrorInfo(err);
    console.error('[Cloudinary] Unexpected error in sign-payment-proof:', info);
    return {
      status: 500,
      body: {
        error: 'Unable to authorize payment proof upload right now. Please try again.',
        code: 'SIGN_PAYMENT_PROOF_FAILED',
      },
    };
  }
}

/**
 * Generates a short-lived (5-minute) signed Cloudinary private download URL for
 * an authenticated payment proof screenshot.
 *
 * Security invariants:
 * - Only verified Admins OR the customer who owns the payment verification record
 *   may retrieve a signed URL.
 * - Shopkeepers are explicitly denied even if not flagged as another customer.
 * - Never returns a permanent public URL or exposes CLOUDINARY_API_SECRET.
 */
export async function handleCloudinaryPaymentProofUrl(
  authHeader: string | null | undefined,
  rawBody: unknown
): Promise<ServerResult> {
  const auth = await verifyAuthenticatedCaller(authHeader);
  if (!auth.ok) return auth.result;

  const cloud = getCloudinaryConfig();
  if (!cloud) {
    return {
      status: 503,
      body: {
        error: 'Cloudinary is not configured on the server.',
        code: 'CLOUDINARY_NOT_CONFIGURED',
      },
    };
  }

  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return {
      status: 400,
      body: { error: 'Invalid JSON request body.', code: 'INVALID_BODY' },
    };
  }

  const submissionId =
    typeof (rawBody as { submissionId?: unknown }).submissionId === 'string'
      ? (rawBody as { submissionId: string }).submissionId.trim()
      : '';

  if (!SAFE_DOC_ID_REGEX.test(submissionId)) {
    return {
      status: 400,
      body: { error: 'Invalid payment proof submission ID.', code: 'INVALID_SUBMISSION_ID' },
    };
  }

  try {
    const db = getNamedFirestore(auth.caller.app, auth.caller.firestoreDatabaseId);
    const adminCheck = await isActiveAdminRecord(auth.caller);
    if (adminCheck.error) {
      console.error('[Cloudinary] Failed checking admins registry for proof view:', adminCheck.error);
      return {
        status: 500,
        body: { error: 'Could not verify authorization privileges.', code: 'AUTH_CHECK_FAILED' },
      };
    }

    if (!adminCheck.isAdmin) {
      const shopkeeperSnap = await db.collection('shopkeepers').doc(auth.caller.uid).get();
      if (shopkeeperSnap.exists) {
        return {
          status: 403,
          body: {
            error: 'Shopkeepers are not authorized to view payment proofs or financial documents.',
            code: 'FORBIDDEN_ROLE',
          },
        };
      }
    }

    const verifSnap = await db.collection('paymentVerifications').doc(submissionId).get();
    if (!verifSnap.exists) {
      return {
        status: 404,
        body: { error: 'Payment proof record not found.', code: 'PROOF_NOT_FOUND' },
      };
    }

    const data = verifSnap.data() || {};
    const ownerUid = typeof data.customerUid === 'string' ? data.customerUid : '';
    if (!adminCheck.isAdmin && ownerUid !== auth.caller.uid) {
      return {
        status: 403,
        body: {
          error: 'You do not have permission to view another customer\'s payment proof.',
          code: 'FORBIDDEN_OWNER',
        },
      };
    }

    const publicId =
      typeof data.paymentProofPublicId === 'string' ? data.paymentProofPublicId.trim() : '';
    if (!publicId || !PROOF_PUBLIC_ID_REGEX.test(publicId)) {
      if (typeof data.proofStorageKey === 'string' && data.proofStorageKey.trim()) {
        return {
          status: 404,
          body: {
            error:
              'This older payment proof was saved in legacy Firebase Storage and is unavailable on the Spark plan. Ask the customer to re-upload their screenshot if needed.',
            code: 'LEGACY_STORAGE_PROOF',
          },
        };
      }
      return {
        status: 404,
        body: {
          error: 'No private Cloudinary payment proof is attached to this record.',
          code: 'PROOF_ASSET_MISSING',
        },
      };
    }

    const mimeType = typeof data.proofMimeType === 'string' ? data.proofMimeType : 'image/jpeg';
    const rawFormat = typeof data.paymentProofFormat === 'string' ? data.paymentProofFormat : '';
    const format = formatFromMimeType(mimeType, rawFormat);
    const fileName =
      typeof data.proofFileName === 'string' && data.proofFileName.trim()
        ? data.proofFileName.trim().slice(0, 160)
        : `payment-proof-${submissionId}.${format}`;

    const expiresAt = Math.floor(Date.now() / 1000) + PROOF_URL_TTL_SECONDS;
    const viewUrl = buildPrivateDownloadUrl({
      cloudName: cloud.cloudName,
      apiKey: cloud.apiKey,
      apiSecret: cloud.apiSecret,
      publicId,
      resourceType: 'image',
      format,
      expiresAt,
      attachment: false,
    });
    const downloadUrl = buildPrivateDownloadUrl({
      cloudName: cloud.cloudName,
      apiKey: cloud.apiKey,
      apiSecret: cloud.apiSecret,
      publicId,
      resourceType: 'image',
      format,
      expiresAt,
      attachment: true,
    });

    return {
      status: 200,
      body: {
        viewUrl,
        downloadUrl,
        expiresAt: new Date(expiresAt * 1000).toISOString(),
        expiresInSeconds: PROOF_URL_TTL_SECONDS,
        mimeType,
        fileName,
        resourceType: 'image',
        format,
      },
    };
  } catch (err) {
    const info = getSafeErrorInfo(err);
    console.error('[Cloudinary] Failed generating signed proof URL:', info);
    return {
      status: 500,
      body: {
        error: 'Unable to generate secure payment proof link right now.',
        code: 'SIGNED_URL_FAILED',
      },
    };
  }
}

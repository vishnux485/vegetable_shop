import crypto from 'crypto';
import { getAuth } from 'firebase-admin/auth';
import { getAdminApp, getNamedFirestore } from './adminRegistration.ts';

export type CloudinaryPurpose = 'product' | 'payment_qr';

export interface ServerResult {
  status: number;
  body: Record<string, unknown>;
}

const ALLOWED_FOLDERS: Record<CloudinaryPurpose, string> = {
  product: 'fresh-harvest/products',
  payment_qr: 'fresh-harvest/payment-qr',
};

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

function getCloudinaryConfig(): { cloudName: string; apiKey: string; apiSecret: string } | null {
  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
  const apiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();
  if (!cloudName || !apiKey || !apiSecret) {
    return null;
  }
  return { cloudName, apiKey, apiSecret };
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

async function verifyTrustedAdmin(
  authHeader?: string | null
): Promise<{ ok: true; uid: string } | { ok: false; result: ServerResult }> {
  const token = extractBearerToken(authHeader);
  if (!token) {
    return {
      ok: false,
      result: {
        status: 401,
        body: { error: 'Authentication required. Please sign in as Admin.', code: 'UNAUTHENTICATED' },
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
    console.error('[Cloudinary] Firebase Admin init failed:', err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      result: {
        status: 503,
        body: {
          error: 'Server authentication is not configured yet.',
          code: 'AUTH_NOT_CONFIGURED',
        },
      },
    };
  }

  let decoded;
  try {
    // Verifying ID tokens with verifyIdToken() validates signature, issuer, audience, and expiry
    decoded = await getAuth(app).verifyIdToken(token);
  } catch {
    return {
      ok: false,
      result: {
        status: 401,
        body: { error: 'Invalid or expired authentication token.', code: 'INVALID_TOKEN' },
      },
    };
  }

  // 1. Check trusted Firebase Custom Claims first (no IAM required)
  if (decoded.role === 'admin' || decoded.admin === true) {
    return { ok: true, uid: decoded.uid };
  }

  // 2. Check verified reserved admin email
  const emailLower = (decoded.email || '').toLowerCase();
  if (
    decoded.email_verified === true &&
    (emailLower === DEFAULT_ADMIN_EMAIL || emailLower === BOOTSTRAPPED_ADMIN_EMAIL)
  ) {
    return { ok: true, uid: decoded.uid };
  }

  // 3. Check trusted /admins/{uid} registry in the named Firestore database
  try {
    const db = getNamedFirestore(app, firestoreDatabaseId);
    const adminSnap = await db.collection('admins').doc(decoded.uid).get();
    if (adminSnap.exists) {
      const data = adminSnap.data() || {};
      const status = typeof data.accountStatus === 'string' ? data.accountStatus.toLowerCase() : 'active';
      if (status === 'active') {
        return { ok: true, uid: decoded.uid };
      }
      return {
        ok: false,
        result: {
          status: 403,
          body: { error: 'This administrator account is inactive.', code: 'ADMIN_INACTIVE' },
        },
      };
    }
  } catch (err) {
    console.error('[Cloudinary] Failed checking admins registry:', err instanceof Error ? err.message : String(err));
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
        error: 'Invalid Cloudinary publicId. Only FreshHarvest product and payment-qr assets can be deleted.',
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

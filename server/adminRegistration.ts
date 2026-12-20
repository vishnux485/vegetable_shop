import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { cert, getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore';

interface AppletFirebaseConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

interface AdminRegistrationInput {
  fullName?: unknown;
  email?: unknown;
  phoneNumber?: unknown;
  password?: unknown;
  confirmPassword?: unknown;
  adminRegistrationCode?: unknown;
}

export interface AdminRegistrationResult {
  status: number;
  body: Record<string, unknown>;
}

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 8;
const attemptsByIp = new Map<string, number[]>();

const STRONG_PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,128}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function readAppletConfig(): AppletFirebaseConfig {
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(process.cwd(), '..', 'firebase-applet-config.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const raw = fs.readFileSync(candidate, 'utf8');
        const parsed = JSON.parse(raw) as AppletFirebaseConfig;
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      }
    } catch {
      // Try next candidate
    }
  }
  return {};
}

function getResolvedProjectInfo(): { projectId: string; firestoreDatabaseId: string } {
  const fileConfig = readAppletConfig();
  const projectId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    process.env.GCLOUD_PROJECT ||
    fileConfig.projectId ||
    ''
  ).trim();
  const firestoreDatabaseId = (
    process.env.FIREBASE_FIRESTORE_DATABASE_ID ||
    fileConfig.firestoreDatabaseId ||
    ''
  ).trim();
  return { projectId, firestoreDatabaseId };
}

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function getAdminApp(): { app: App; firestoreDatabaseId: string; projectId: string } {
  const { projectId, firestoreDatabaseId } = getResolvedProjectInfo();
  if (!projectId) {
    console.error('[FirebaseAdmin] Missing FIREBASE_PROJECT_ID (and fallback config projectId).');
    throw new Error('FIREBASE_PROJECT_ID is not configured on the server.');
  }

  if (getApps().length > 0) {
    return { app: getApp(), firestoreDatabaseId, projectId };
  }

  const clientEmail = stripWrappingQuotes(process.env.FIREBASE_CLIENT_EMAIL || '');
  const rawPrivateKey = stripWrappingQuotes(process.env.FIREBASE_PRIVATE_KEY || '');
  const privateKey = rawPrivateKey.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();

  if (clientEmail && privateKey) {
    if (!privateKey.includes('BEGIN PRIVATE KEY') || !privateKey.includes('END PRIVATE KEY')) {
      console.error('[FirebaseAdmin] FIREBASE_PRIVATE_KEY is present but missing valid PEM boundaries.');
      throw new Error('FIREBASE_PRIVATE_KEY is malformed.');
    }
    // External runtime (e.g., Netlify Functions): authenticate via server-side env vars only
    const app = initializeApp({
      credential: cert({
        projectId,
        clientEmail,
        privateKey,
      }),
      projectId,
    });
    return { app, firestoreDatabaseId, projectId };
  }

  const missingCredVars: string[] = [];
  if (!clientEmail) missingCredVars.push('FIREBASE_CLIENT_EMAIL');
  if (!rawPrivateKey) missingCredVars.push('FIREBASE_PRIVATE_KEY');

  // On Netlify, Application Default Credentials are never present — fail clearly with 503-compatible error
  if (process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    console.error('[FirebaseAdmin] Missing Netlify server credentials:', missingCredVars.join(', '));
    throw new Error(`Missing required server environment variables: ${missingCredVars.join(', ')}.`);
  }

  // Google Cloud / AI Studio preview runtime: use Application Default Credentials (no key file)
  const app = initializeApp({ projectId });
  return { app, firestoreDatabaseId, projectId };
}

export function getNamedFirestore(app: App, firestoreDatabaseId: string): Firestore {
  if (firestoreDatabaseId && firestoreDatabaseId !== '(default)') {
    return getFirestore(app, firestoreDatabaseId);
  }
  return getFirestore(app);
}

function timingSafeCodeMatch(submitted: string, expected: string): boolean {
  const submittedHash = crypto.createHash('sha256').update(submitted, 'utf8').digest();
  const expectedHash = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(submittedHash, expectedHash);
}

function isRateLimited(clientIp: string): boolean {
  const now = Date.now();
  const key = clientIp || 'unknown';
  const recent = (attemptsByIp.get(key) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX_ATTEMPTS) {
    attemptsByIp.set(key, recent);
    return true;
  }
  recent.push(now);
  attemptsByIp.set(key, recent);
  if (attemptsByIp.size > 1000) {
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    for (const [ip, timestamps] of attemptsByIp.entries()) {
      const kept = timestamps.filter((ts) => ts >= cutoff);
      if (kept.length === 0) attemptsByIp.delete(ip);
      else attemptsByIp.set(ip, kept);
    }
  }
  return false;
}

function getErrorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    return String((err as { code: unknown }).code);
  }
  return '';
}

function isPermissionDeniedError(err: unknown): boolean {
  const code = getErrorCode(err);
  const msg = err instanceof Error ? err.message : String(err);
  return (
    code === '7' ||
    code === 'permission-denied' ||
    code === 'PERMISSION_DENIED' ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('Missing or insufficient permissions') ||
    msg.includes('Insufficient Permission')
  );
}

export function validatePasswordStrength(password: string): string | null {
  if (password.length < 8) return 'Password must be at least 8 characters long.';
  if (password.length > 128) return 'Password must be 128 characters or fewer.';
  if (!/[a-z]/.test(password)) return 'Password must include at least one lowercase letter.';
  if (!/[A-Z]/.test(password)) return 'Password must include at least one uppercase letter.';
  if (!/\d/.test(password)) return 'Password must include at least one number.';
  if (!/[^A-Za-z0-9]/.test(password)) return 'Password must include at least one special character.';
  if (!STRONG_PASSWORD_REGEX.test(password)) return 'Password does not meet strength requirements.';
  return null;
}

export async function handleAdminRegistration(
  rawBody: unknown,
  clientIp: string
): Promise<AdminRegistrationResult> {
  if (isRateLimited(clientIp)) {
    return {
      status: 429,
      body: {
        error: 'Too many registration attempts. Please wait 15 minutes and try again.',
        code: 'RATE_LIMITED',
      },
    };
  }

  const expectedCode = (process.env.ADMIN_REGISTRATION_CODE || '').trim();
  if (!expectedCode) {
    return {
      status: 503,
      body: {
        error:
          'Admin registration is not configured on this server yet. Set the server-side ADMIN_REGISTRATION_CODE environment variable.',
        code: 'NOT_CONFIGURED',
      },
    };
  }

  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return {
      status: 400,
      body: { error: 'Invalid JSON request body.', code: 'INVALID_BODY' },
    };
  }

  const input = rawBody as AdminRegistrationInput;
  const fullName = typeof input.fullName === 'string' ? input.fullName.trim() : '';
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const phoneNumber = typeof input.phoneNumber === 'string' ? input.phoneNumber.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  const confirmPassword =
    typeof input.confirmPassword === 'string' ? input.confirmPassword : undefined;
  const submittedCode =
    typeof input.adminRegistrationCode === 'string' ? input.adminRegistrationCode.trim() : '';

  if (fullName.length < 2 || fullName.length > 120) {
    return {
      status: 400,
      body: { error: 'Full name must be between 2 and 120 characters.', code: 'INVALID_NAME' },
    };
  }
  if (!EMAIL_REGEX.test(email) || email.length > 200) {
    return {
      status: 400,
      body: { error: 'Enter a valid email address.', code: 'INVALID_EMAIL' },
    };
  }
  const phoneDigits = phoneNumber.replace(/\D/g, '');
  if (phoneDigits.length < 10 || phoneDigits.length > 15 || phoneNumber.length > 32) {
    return {
      status: 400,
      body: { error: 'Enter a valid phone number (10 to 15 digits).', code: 'INVALID_PHONE' },
    };
  }
  const passwordError = validatePasswordStrength(password);
  if (passwordError) {
    return {
      status: 400,
      body: { error: passwordError, code: 'WEAK_PASSWORD' },
    };
  }
  if (confirmPassword !== undefined && confirmPassword !== password) {
    return {
      status: 400,
      body: { error: 'Passwords do not match.', code: 'PASSWORD_MISMATCH' },
    };
  }
  if (!submittedCode || submittedCode.length > 256) {
    return {
      status: 400,
      body: { error: 'Admin Registration Code is required.', code: 'MISSING_CODE' },
    };
  }

  // Constant-time server-side code verification (never expose expected code)
  if (!timingSafeCodeMatch(submittedCode, expectedCode)) {
    return {
      status: 403,
      body: {
        error: 'Invalid Admin Registration Code.',
        code: 'INVALID_ADMIN_CODE',
      },
    };
  }

  let adminAuth: Auth;
  let firestore: Firestore;
  let projectId: string;
  let firestoreDatabaseId: string;

  try {
    const initialized = getAdminApp();
    projectId = initialized.projectId;
    firestoreDatabaseId = initialized.firestoreDatabaseId;
    adminAuth = getAuth(initialized.app);
    firestore = getNamedFirestore(initialized.app, firestoreDatabaseId);
  } catch (err) {
    console.error('[AdminRegistration] Failed to initialize Firebase Admin SDK:', err instanceof Error ? err.message : String(err));
    return {
      status: 503,
      body: {
        error:
          'Server Firebase credentials are not properly configured. Check FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY on Netlify.',
        code: 'FIREBASE_ADMIN_INIT_FAILED',
      },
    };
  }

  // Prevent duplicate accounts or accidental elevation of existing customers/shopkeepers
  try {
    await adminAuth.getUserByEmail(email);
    return {
      status: 409,
      body: {
        error: 'An account with this email is already registered. Please sign in instead.',
        code: 'EMAIL_ALREADY_EXISTS',
      },
    };
  } catch (err) {
    const code = getErrorCode(err);
    if (code !== 'auth/user-not-found') {
      if (isPermissionDeniedError(err)) {
        return {
          status: 500,
          body: {
            error:
              'Server service account lacks permission to manage Firebase Auth users (needs roles/firebaseauth.admin).',
            code: 'AUTH_PERMISSION_DENIED',
          },
        };
      }
      console.error('[AdminRegistration] Failed checking existing user:', code || (err instanceof Error ? err.message : String(err)));
      return {
        status: 500,
        body: {
          error: 'Could not verify whether this email is already registered. Please try again.',
          code: 'USER_LOOKUP_FAILED',
        },
      };
    }
  }

  let createdUid: string | null = null;
  try {
    const userRecord = await adminAuth.createUser({
      email,
      password,
      displayName: fullName,
      emailVerified: false,
      disabled: false,
    });
    createdUid = userRecord.uid;

    // Assign trusted Firebase Custom Claims server-side
    await adminAuth.setCustomUserClaims(createdUid, {
      role: 'admin',
      admin: true,
    });

    // Write /admins/{uid} and /users/{uid} in the exact named Firestore database
    const batch = firestore.batch();
    const adminRef = firestore.collection('admins').doc(createdUid);
    const userRef = firestore.collection('users').doc(createdUid);

    batch.set(adminRef, {
      uid: createdUid,
      fullName,
      email,
      phoneNumber,
      role: 'admin',
      accountStatus: 'active',
      createdAt: FieldValue.serverTimestamp(),
    });

    batch.set(userRef, {
      uid: createdUid,
      fullName,
      email,
      mobileNumber: phoneNumber,
      address: '',
      role: 'admin',
      status: 'active',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    await batch.commit();

    return {
      status: 201,
      body: {
        ok: true,
        uid: createdUid,
        email,
        fullName,
        role: 'admin',
        accountStatus: 'active',
      },
    };
  } catch (err) {
    // Roll back partially created Auth user so retries do not hit duplicate-email errors
    if (createdUid) {
      try {
        await adminAuth.deleteUser(createdUid);
      } catch (rollbackErr) {
        console.error(
          '[AdminRegistration] Rollback deleteUser failed:',
          rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
        );
      }
    }

    const code = getErrorCode(err);
    if (code === 'auth/email-already-exists') {
      return {
        status: 409,
        body: {
          error: 'An account with this email is already registered. Please sign in instead.',
          code: 'EMAIL_ALREADY_EXISTS',
        },
      };
    }
    if (isPermissionDeniedError(err)) {
      return {
        status: 500,
        body: {
          error: `Server service account lacks IAM permission for project "${projectId}" or Firestore database "${firestoreDatabaseId || '(default)'}". Grant roles/firebaseauth.admin and roles/datastore.user.`,
          code: 'PERMISSION_DENIED',
        },
      };
    }

    console.error('[AdminRegistration] Failed creating admin account:', code || (err instanceof Error ? err.message : String(err)));
    return {
      status: 500,
      body: {
        error: 'Unable to complete admin registration. Please verify server configuration and try again.',
        code: 'REGISTRATION_FAILED',
      },
    };
  }
}

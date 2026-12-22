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
  username?: unknown;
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
const CHECK_USERNAME_MAX_ATTEMPTS = 25;
const attemptsByIp = new Map<string, number[]>();
const checkAttemptsByIp = new Map<string, number[]>();

const STRONG_PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,128}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const ADMIN_USERNAME_REGEX = /^[a-z0-9._-]{3,32}$/;

export function normalizeAdminUsername(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

export function isValidAdminUsername(username: string): boolean {
  return ADMIN_USERNAME_REGEX.test(username) && !username.includes('..');
}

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

const SERVICE_ACCOUNT_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PEM_PRIVATE_KEY_BEGIN_REGEX = /-----BEGIN (?:RSA )?PRIVATE KEY-----/;
const PEM_PRIVATE_KEY_END_REGEX = /-----END (?:RSA )?PRIVATE KEY-----/;

export type FirebaseAdminConfigErrorCode =
  | 'AUTH_NOT_CONFIGURED'
  | 'FIREBASE_PROJECT_ID_MISSING'
  | 'FIREBASE_CLIENT_EMAIL_INVALID'
  | 'FIREBASE_PRIVATE_KEY_INVALID'
  | 'FIREBASE_ADMIN_INIT_FAILED';

/**
 * Error thrown when Firebase Admin SDK server-side environment configuration
 * is missing or malformed. Exposes only variable names, never values.
 */
export class FirebaseAdminConfigError extends Error {
  public readonly code: FirebaseAdminConfigErrorCode;
  public readonly missingVars: string[];
  public readonly invalidVars: string[];
  public readonly publicMessage: string;

  constructor(options: {
    code: FirebaseAdminConfigErrorCode;
    message: string;
    publicMessage: string;
    missingVars?: string[];
    invalidVars?: string[];
  }) {
    super(options.message);
    this.name = 'FirebaseAdminConfigError';
    this.code = options.code;
    this.missingVars = options.missingVars || [];
    this.invalidVars = options.invalidVars || [];
    this.publicMessage = options.publicMessage;
  }
}

function getResolvedProjectInfo(): {
  projectId: string;
  firestoreDatabaseId: string;
  projectIdSource: 'env' | 'config' | 'none';
  databaseIdSource: 'env' | 'config' | 'none';
} {
  const fileConfig = readAppletConfig();
  const envProjectId = stripWrappingQuotes(
    process.env.FIREBASE_PROJECT_ID ||
      process.env.GOOGLE_CLOUD_PROJECT ||
      process.env.GCLOUD_PROJECT ||
      ''
  );
  const configProjectId = stripWrappingQuotes(fileConfig.projectId || '');
  const projectId = envProjectId || configProjectId;
  const projectIdSource = envProjectId ? 'env' : configProjectId ? 'config' : 'none';

  const envDatabaseId = stripWrappingQuotes(process.env.FIREBASE_FIRESTORE_DATABASE_ID || '');
  const configDatabaseId = stripWrappingQuotes(fileConfig.firestoreDatabaseId || '');
  const firestoreDatabaseId = envDatabaseId || configDatabaseId;
  const databaseIdSource = envDatabaseId ? 'env' : configDatabaseId ? 'config' : 'none';

  return { projectId, firestoreDatabaseId, projectIdSource, databaseIdSource };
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

/**
 * Normalizes a PEM private key loaded from an environment variable (such as Netlify UI).
 * Handles accidental outer quotes, double-escaped newlines, literal `\n` escapes,
 * and CRLF/CR line endings without ever logging or exposing key contents.
 */
export function normalizePrivateKey(rawValue: string): string {
  return stripWrappingQuotes(rawValue)
    .replace(/\\\\r\\\\n/g, '\n')
    .replace(/\\\\n/g, '\n')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\n')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

function isExternalServerlessRuntime(): boolean {
  return Boolean(
    process.env.NETLIFY ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.AWS_EXECUTION_ENV ||
      process.env.DEPLOY_ID
  );
}

export function getAdminApp(): { app: App; firestoreDatabaseId: string; projectId: string } {
  const { projectId, firestoreDatabaseId, databaseIdSource } = getResolvedProjectInfo();
  if (!projectId) {
    console.error('[FirebaseAdmin] Missing FIREBASE_PROJECT_ID (and fallback firebase-applet-config.json projectId).');
    throw new FirebaseAdminConfigError({
      code: 'FIREBASE_PROJECT_ID_MISSING',
      missingVars: ['FIREBASE_PROJECT_ID'],
      message: 'FIREBASE_PROJECT_ID is not configured on the server.',
      publicMessage:
        'Server authentication is not configured: missing FIREBASE_PROJECT_ID in Netlify environment variables.',
    });
  }

  if (getApps().length > 0) {
    return { app: getApp(), firestoreDatabaseId, projectId };
  }

  const clientEmail = stripWrappingQuotes(process.env.FIREBASE_CLIENT_EMAIL || '');
  const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  const privateKey = normalizePrivateKey(rawPrivateKey);

  const missingCredVars: string[] = [];
  if (!clientEmail) missingCredVars.push('FIREBASE_CLIENT_EMAIL');
  if (!privateKey) missingCredVars.push('FIREBASE_PRIVATE_KEY');

  if (missingCredVars.length > 0) {
    // Fail clearly on Netlify/Lambda, or whenever only half of the service account pair was configured
    const partiallyConfigured = missingCredVars.length === 1;
    if (isExternalServerlessRuntime() || partiallyConfigured) {
      console.error('[FirebaseAdmin] Missing required server environment variables:', {
        missingVars: missingCredVars,
        projectId,
        databaseIdSource,
        runtime: isExternalServerlessRuntime() ? 'netlify-or-lambda' : 'node',
      });
      throw new FirebaseAdminConfigError({
        code: 'AUTH_NOT_CONFIGURED',
        missingVars: missingCredVars,
        message: `Missing required server environment variables: ${missingCredVars.join(', ')}.`,
        publicMessage: `Server authentication is not configured: missing ${missingCredVars.join(', ')} in Netlify environment variables.`,
      });
    }

    // Google Cloud / AI Studio preview runtime: use Application Default Credentials (no key file)
    const app = initializeApp({ projectId });
    return { app, firestoreDatabaseId, projectId };
  }

  if (!SERVICE_ACCOUNT_EMAIL_REGEX.test(clientEmail)) {
    console.error('[FirebaseAdmin] FIREBASE_CLIENT_EMAIL is set but not a valid email address.');
    throw new FirebaseAdminConfigError({
      code: 'FIREBASE_CLIENT_EMAIL_INVALID',
      invalidVars: ['FIREBASE_CLIENT_EMAIL'],
      message: 'FIREBASE_CLIENT_EMAIL is malformed.',
      publicMessage:
        'Server authentication is misconfigured: FIREBASE_CLIENT_EMAIL is not a valid service account email.',
    });
  }

  if (!PEM_PRIVATE_KEY_BEGIN_REGEX.test(privateKey) || !PEM_PRIVATE_KEY_END_REGEX.test(privateKey)) {
    console.error('[FirebaseAdmin] FIREBASE_PRIVATE_KEY is present but missing valid PEM boundaries.');
    throw new FirebaseAdminConfigError({
      code: 'FIREBASE_PRIVATE_KEY_INVALID',
      invalidVars: ['FIREBASE_PRIVATE_KEY'],
      message: 'FIREBASE_PRIVATE_KEY is malformed (missing PEM boundaries).',
      publicMessage:
        'Server authentication is misconfigured: FIREBASE_PRIVATE_KEY is malformed (missing PEM BEGIN/END PRIVATE KEY header or valid \\n newlines).',
    });
  }

  const saDomainMatch = clientEmail.match(/@([^.]+)\.iam\.gserviceaccount\.com$/i);
  if (saDomainMatch && saDomainMatch[1].toLowerCase() !== projectId.toLowerCase()) {
    console.warn('[FirebaseAdmin] Service account project does not match FIREBASE_PROJECT_ID:', {
      serviceAccountProject: saDomainMatch[1],
      configuredProjectId: projectId,
    });
  }

  // External runtime (e.g., Netlify Functions): authenticate via server-side env vars only
  try {
    const app = initializeApp({
      credential: cert({
        projectId,
        clientEmail,
        privateKey,
      }),
      projectId,
    });
    return { app, firestoreDatabaseId, projectId };
  } catch (err) {
    const code = getErrorCode(err);
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isPrivateKeyIssue =
      /PEM|private key|DECODER|unsupported|ASN\.1|key/i.test(rawMsg);
    console.error('[FirebaseAdmin] initializeApp(cert(...)) failed:', {
      code: code || 'unknown',
      reason: isPrivateKeyIssue ? 'invalid_private_key_or_pem' : 'credential_init_error',
      projectId,
    });
    throw new FirebaseAdminConfigError({
      code: isPrivateKeyIssue ? 'FIREBASE_PRIVATE_KEY_INVALID' : 'FIREBASE_ADMIN_INIT_FAILED',
      invalidVars: isPrivateKeyIssue ? ['FIREBASE_PRIVATE_KEY'] : [],
      message: 'Failed to initialize Firebase Admin SDK with provided server credentials.',
      publicMessage: isPrivateKeyIssue
        ? 'Server authentication is misconfigured: FIREBASE_PRIVATE_KEY could not be parsed. Copy the full private_key value with \\n newline escapes into Netlify environment variables.'
        : 'Server authentication is misconfigured: verify FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY in Netlify environment variables.',
    });
  }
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

function isRateLimited(
  clientIp: string,
  bucket: Map<string, number[]> = attemptsByIp,
  maxAttempts: number = RATE_LIMIT_MAX_ATTEMPTS
): boolean {
  const now = Date.now();
  const key = clientIp || 'unknown';
  const recent = (bucket.get(key) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= maxAttempts) {
    bucket.set(key, recent);
    return true;
  }
  recent.push(now);
  bucket.set(key, recent);
  if (bucket.size > 1000) {
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    for (const [ip, timestamps] of bucket.entries()) {
      const kept = timestamps.filter((ts) => ts >= cutoff);
      if (kept.length === 0) bucket.delete(ip);
      else bucket.set(ip, kept);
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
  const username = normalizeAdminUsername(input.username);
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const phoneNumber = typeof input.phoneNumber === 'string' ? input.phoneNumber.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  const confirmPassword = typeof input.confirmPassword === 'string' ? input.confirmPassword : '';
  const submittedCode =
    typeof input.adminRegistrationCode === 'string' ? input.adminRegistrationCode.trim() : '';

  if (fullName.length < 2 || fullName.length > 120) {
    return {
      status: 400,
      body: { error: 'Full name must be between 2 and 120 characters.', code: 'INVALID_NAME' },
    };
  }
  if (!username) {
    return {
      status: 400,
      body: { error: 'Username is required.', code: 'MISSING_USERNAME' },
    };
  }
  if (!isValidAdminUsername(username)) {
    return {
      status: 400,
      body: {
        error:
          'Username must be 3–32 characters using only lowercase letters, numbers, dot (.), hyphen (-), or underscore (_), without consecutive dots.',
        code: 'INVALID_USERNAME',
      },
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
  if (!confirmPassword || confirmPassword !== password) {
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
    if (err instanceof FirebaseAdminConfigError) {
      return {
        status: 503,
        body: {
          error: err.publicMessage,
          code: err.code,
          ...(err.missingVars.length > 0 ? { missingEnvVars: err.missingVars } : {}),
          ...(err.invalidVars.length > 0 ? { invalidEnvVars: err.invalidVars } : {}),
        },
      };
    }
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

  // Prevent duplicate usernames (case-insensitive via normalized lowercase doc ID)
  const usernameRef = firestore.collection('usernames').doc(username);
  try {
    const existingUsername = await usernameRef.get();
    if (existingUsername.exists) {
      return {
        status: 409,
        body: {
          error: `Username "@${username}" is already taken. Please choose a different username.`,
          code: 'USERNAME_TAKEN',
        },
      };
    }
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      return {
        status: 500,
        body: {
          error: `Server service account lacks IAM permission for project "${projectId}" or Firestore database "${firestoreDatabaseId || '(default)'}". Grant roles/firebaseauth.admin and roles/datastore.user.`,
          code: 'PERMISSION_DENIED',
        },
      };
    }
    console.error('[AdminRegistration] Failed checking username availability:', getErrorCode(err) || (err instanceof Error ? err.message : String(err)));
    return {
      status: 500,
      body: {
        error: 'Could not verify username availability. Please try again.',
        code: 'USERNAME_LOOKUP_FAILED',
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

    // Atomically claim /usernames/{username} and create /admins/{uid} + /users/{uid}
    const adminRef = firestore.collection('admins').doc(createdUid);
    const userRef = firestore.collection('users').doc(createdUid);

    await firestore.runTransaction(async (tx) => {
      const existingSnap = await tx.get(usernameRef);
      if (existingSnap.exists) {
        throw new Error('USERNAME_TAKEN_RACE');
      }

      const now = FieldValue.serverTimestamp();
      tx.set(usernameRef, {
        username,
        uid: createdUid,
        email,
        role: 'admin',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });

      tx.set(adminRef, {
        uid: createdUid,
        username,
        fullName,
        email,
        phoneNumber,
        role: 'admin',
        accountStatus: 'active',
        createdAt: now,
      });

      tx.set(userRef, {
        uid: createdUid,
        username,
        fullName,
        email,
        mobileNumber: phoneNumber,
        address: '',
        role: 'admin',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
    });

    return {
      status: 201,
      body: {
        ok: true,
        uid: createdUid,
        username,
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

    if (err instanceof Error && err.message === 'USERNAME_TAKEN_RACE') {
      return {
        status: 409,
        body: {
          error: `Username "@${username}" is already taken. Please choose a different username.`,
          code: 'USERNAME_TAKEN',
        },
      };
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

/**
 * Authorized server-side username availability check for Admin registration.
 * Requires the valid Admin Registration Code so arbitrary callers cannot enumerate usernames.
 */
export async function handleCheckAdminUsernameAvailability(
  rawBody: unknown,
  clientIp: string
): Promise<AdminRegistrationResult> {
  if (isRateLimited(clientIp, checkAttemptsByIp, CHECK_USERNAME_MAX_ATTEMPTS)) {
    return {
      status: 429,
      body: {
        error: 'Too many username checks. Please wait a few minutes and try again.',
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

  const input = rawBody as { username?: unknown; adminRegistrationCode?: unknown };
  const username = normalizeAdminUsername(input.username);
  const submittedCode =
    typeof input.adminRegistrationCode === 'string' ? input.adminRegistrationCode.trim() : '';

  if (!username) {
    return {
      status: 400,
      body: { error: 'Enter a username to check availability.', code: 'MISSING_USERNAME' },
    };
  }
  if (!isValidAdminUsername(username)) {
    return {
      status: 400,
      body: {
        error:
          'Username must be 3–32 characters using only lowercase letters, numbers, dot (.), hyphen (-), or underscore (_), without consecutive dots.',
        code: 'INVALID_USERNAME',
      },
    };
  }
  if (!submittedCode || submittedCode.length > 256) {
    return {
      status: 400,
      body: {
        error: 'Enter your Admin Registration Code first to check username availability.',
        code: 'MISSING_CODE',
      },
    };
  }
  if (!timingSafeCodeMatch(submittedCode, expectedCode)) {
    return {
      status: 403,
      body: {
        error: 'Invalid Admin Registration Code.',
        code: 'INVALID_ADMIN_CODE',
      },
    };
  }

  try {
    const { app, firestoreDatabaseId } = getAdminApp();
    const firestore = getNamedFirestore(app, firestoreDatabaseId);
    const snap = await firestore.collection('usernames').doc(username).get();
    const available = !snap.exists;
    return {
      status: 200,
      body: {
        available,
        username,
        message: available
          ? `Username "@${username}" is available.`
          : `Username "@${username}" is already taken. Please choose a different username.`,
      },
    };
  } catch (err) {
    if (err instanceof FirebaseAdminConfigError) {
      return {
        status: 503,
        body: {
          error: err.publicMessage,
          code: err.code,
          ...(err.missingVars.length > 0 ? { missingEnvVars: err.missingVars } : {}),
          ...(err.invalidVars.length > 0 ? { invalidEnvVars: err.invalidVars } : {}),
        },
      };
    }
    if (isPermissionDeniedError(err)) {
      return {
        status: 500,
        body: {
          error:
            'Server service account lacks permission to query Firestore usernames. Grant roles/datastore.user.',
          code: 'PERMISSION_DENIED',
        },
      };
    }
    console.error('[AdminRegistration] Username availability check failed:', getErrorCode(err) || (err instanceof Error ? err.message : String(err)));
    return {
      status: 500,
      body: {
        error: 'Could not check username availability right now. Please try again.',
        code: 'USERNAME_LOOKUP_FAILED',
      },
    };
  }
}

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { FieldValue } from 'firebase-admin/firestore';
import {
  FirebaseAdminConfigError,
  getAdminApp,
  getNamedFirestore,
  type AdminRegistrationResult,
} from './adminRegistration';

export const USERNAME_REGEX = /^[a-z0-9._-]{3,32}$/;
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS_PER_IP = 25;
const MAX_LOGIN_ATTEMPTS_PER_USER = 10;
const MAX_REGISTER_ATTEMPTS_PER_IP = 12;
const MAX_FORGOT_ATTEMPTS_PER_IP = 10;

const loginAttemptsByIp = new Map<string, number[]>();
const loginAttemptsByUser = new Map<string, number[]>();
const registerAttemptsByIp = new Map<string, number[]>();
const forgotAttemptsByIp = new Map<string, number[]>();

const UNIFORM_LOGIN_ERROR = 'Invalid username or password.';

function checkRateLimit(bucket: Map<string, number[]>, key: string, maxAttempts: number): boolean {
  const now = Date.now();
  const safeKey = key || 'unknown';
  const prev = bucket.get(safeKey) || [];
  const active = prev.filter((ts) => now - ts < RATE_WINDOW_MS);
  if (active.length >= maxAttempts) {
    bucket.set(safeKey, active);
    return false;
  }
  active.push(now);
  bucket.set(safeKey, active);
  return true;
}

export function normalizeUsername(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

export function isValidUsername(username: string): boolean {
  return USERNAME_REGEX.test(username) && !username.includes('..');
}

function getFirebaseWebApiKey(): string {
  const envKey = (process.env.FIREBASE_WEB_API_KEY || process.env.VITE_FIREBASE_API_KEY || '').trim();
  if (envKey) return envKey;
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(process.cwd(), '..', 'firebase-applet-config.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const raw = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { apiKey?: string };
        if (raw && typeof raw.apiKey === 'string' && raw.apiKey.trim()) {
          return raw.apiKey.trim();
        }
      }
    } catch {
      // ignore and continue
    }
  }
  return '';
}

function handleAdminConfigError(err: unknown, fallbackMessage: string): AdminRegistrationResult {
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
  console.error('[UsernameAuth] Unexpected error:', err instanceof Error ? err.message : String(err));
  return {
    status: 500,
    body: {
      error: fallbackMessage,
      code: 'INTERNAL_AUTH_ERROR',
    },
  };
}

function extractBearerToken(authHeader: string | null | undefined): string {
  if (!authHeader || typeof authHeader !== 'string') return '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

async function isAdminUid(
  db: ReturnType<typeof getNamedFirestore>,
  uid: string,
  decoded: { role?: unknown; admin?: unknown; email?: string; email_verified?: boolean }
): Promise<boolean> {
  if (decoded.role === 'admin' || decoded.admin === true) return true;
  if (
    decoded.email_verified === true &&
    (decoded.email === 'admin@mail.com' || decoded.email === 'vishnux485@gmail.com')
  ) {
    return true;
  }
  const snap = await db.collection('admins').doc(uid).get();
  if (!snap.exists) return false;
  const data = snap.data() || {};
  return !data.accountStatus || data.accountStatus === 'active';
}

async function verifyPasswordWithFirebaseAuth(email: string, password: string): Promise<boolean> {
  const apiKey = getFirebaseWebApiKey();
  if (!apiKey) {
    throw new FirebaseAdminConfigError({
      code: 'AUTH_NOT_CONFIGURED',
      missingVars: ['FIREBASE_WEB_API_KEY'],
      message: 'FIREBASE_WEB_API_KEY is not configured.',
      publicMessage: 'Server authentication is not configured: missing FIREBASE_WEB_API_KEY.',
    });
  }
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email,
      password,
      returnSecureToken: false,
    }),
  });
  return resp.ok;
}

async function sendPasswordResetViaRest(email: string): Promise<void> {
  const apiKey = getFirebaseWebApiKey();
  if (!apiKey) return;
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(apiKey)}`;
  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requestType: 'PASSWORD_RESET',
      email,
    }),
  });
}

function getSafeRoleFromDocs(params: {
  isAdmin: boolean;
  isShopkeeper: boolean;
}): 'admin' | 'shopkeeper' | 'customer' {
  if (params.isAdmin) return 'admin';
  if (params.isShopkeeper) return 'shopkeeper';
  return 'customer';
}

function makeSequenceFallback(prefix: string): string {
  return `${prefix}${crypto.randomInt(10000, 99999)}`;
}

/**
 * Authenticates a user using Username + Password strictly on the server.
 * Prevents username enumeration and never exposes email addresses to the browser.
 */
export async function handleLoginWithUsername(
  rawBody: unknown,
  clientIp: string
): Promise<AdminRegistrationResult> {
  if (!checkRateLimit(loginAttemptsByIp, clientIp, MAX_LOGIN_ATTEMPTS_PER_IP)) {
    return {
      status: 429,
      body: { error: 'Too many login attempts. Please wait a few minutes and try again.', code: 'RATE_LIMITED' },
    };
  }

  const body = rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : {};
  const username = normalizeUsername(body.username);
  const password = typeof body.password === 'string' ? body.password : '';
  const requestedPortal =
    body.portal === 'admin' || body.portal === 'shopkeeper' || body.portal === 'customer'
      ? body.portal
      : 'customer';

  if (!username || !password || !isValidUsername(username)) {
    return { status: 401, body: { error: UNIFORM_LOGIN_ERROR, code: 'INVALID_CREDENTIALS' } };
  }

  if (!checkRateLimit(loginAttemptsByUser, username, MAX_LOGIN_ATTEMPTS_PER_USER)) {
    return {
      status: 429,
      body: { error: 'Too many login attempts. Please wait a few minutes and try again.', code: 'RATE_LIMITED' },
    };
  }

  try {
    const { app, firestoreDatabaseId } = getAdminApp();
    const adminAuth: Auth = getAuth(app);
    const db = getNamedFirestore(app, firestoreDatabaseId);

    const usernameSnap = await db.collection('usernames').doc(username).get();
    if (!usernameSnap.exists) {
      return { status: 401, body: { error: UNIFORM_LOGIN_ERROR, code: 'INVALID_CREDENTIALS' } };
    }

    const mapping = usernameSnap.data() || {};
    const uid = typeof mapping.uid === 'string' ? mapping.uid.trim() : '';
    const email = typeof mapping.email === 'string' ? mapping.email.trim().toLowerCase() : '';
    const mappingStatus = mapping.status === 'inactive' ? 'inactive' : 'active';

    if (!uid || !email || mappingStatus === 'inactive') {
      return { status: 401, body: { error: UNIFORM_LOGIN_ERROR, code: 'INVALID_CREDENTIALS' } };
    }

    const passwordOk = await verifyPasswordWithFirebaseAuth(email, password);
    if (!passwordOk) {
      return { status: 401, body: { error: UNIFORM_LOGIN_ERROR, code: 'INVALID_CREDENTIALS' } };
    }

    const userRecord = await adminAuth.getUser(uid);
    if (userRecord.disabled) {
      return { status: 401, body: { error: UNIFORM_LOGIN_ERROR, code: 'INVALID_CREDENTIALS' } };
    }

    const [adminSnap, shopkeeperSnap, userDocSnap] = await Promise.all([
      db.collection('admins').doc(uid).get(),
      db.collection('shopkeepers').doc(uid).get(),
      db.collection('users').doc(uid).get(),
    ]);

    const userDoc = userDocSnap.exists ? userDocSnap.data() || {} : {};
    if (userDoc.status === 'inactive') {
      return {
        status: 403,
        body: { error: 'Your account has been deactivated. Please contact the store administrator.', code: 'ACCOUNT_INACTIVE' },
      };
    }

    const claims = userRecord.customClaims || {};
    const adminOk =
      claims.role === 'admin' ||
      claims.admin === true ||
      (adminSnap.exists && (!adminSnap.data()?.accountStatus || adminSnap.data()?.accountStatus === 'active'));
    const shopkeeperOk =
      shopkeeperSnap.exists && shopkeeperSnap.data()?.status === 'active';

    if (requestedPortal === 'admin' && !adminOk) {
      return {
        status: 403,
        body: { error: 'This account does not have Administrator access.', code: 'PORTAL_DENIED' },
      };
    }
    if (requestedPortal === 'shopkeeper' && !shopkeeperOk && !adminOk) {
      return {
        status: 403,
        body: { error: 'This account does not have active Shopkeeper access.', code: 'PORTAL_DENIED' },
      };
    }

    const customToken = await adminAuth.createCustomToken(uid);
    const resolvedRole = getSafeRoleFromDocs({ isAdmin: adminOk, isShopkeeper: shopkeeperOk });

    return {
      status: 200,
      body: {
        customToken,
        role: resolvedRole,
        username,
      },
    };
  } catch (err) {
    return handleAdminConfigError(err, 'Unable to complete sign in right now. Please try again.');
  }
}

/**
 * Registers a new Customer account with a unique username + email atomically.
 * Cleans up the Firebase Auth user if the Firestore transaction fails.
 */
export async function handleRegisterCustomer(
  rawBody: unknown,
  clientIp: string
): Promise<AdminRegistrationResult> {
  if (!checkRateLimit(registerAttemptsByIp, clientIp, MAX_REGISTER_ATTEMPTS_PER_IP)) {
    return {
      status: 429,
      body: { error: 'Too many registration attempts. Please try again later.', code: 'RATE_LIMITED' },
    };
  }

  const body = rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : {};
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const username = normalizeUsername(body.username);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const mobileNumber = typeof body.mobileNumber === 'string' ? body.mobileNumber.trim() : '';
  const address = typeof body.address === 'string' ? body.address.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (fullName.length < 2 || fullName.length > 120) {
    return { status: 400, body: { error: 'Please enter your full name (2–120 characters).', code: 'INVALID_NAME' } };
  }
  if (!isValidUsername(username)) {
    return {
      status: 400,
      body: {
        error: 'Username must be 3–32 characters using only lowercase letters, numbers, dot (.), hyphen (-), or underscore (_).',
        code: 'INVALID_USERNAME',
      },
    };
  }
  if (!EMAIL_REGEX.test(email) || email.length > 200) {
    return {
      status: 400,
      body: { error: 'Please enter a valid email address (for example: name@example.com).', code: 'INVALID_EMAIL' },
    };
  }
  const phoneDigits = mobileNumber.replace(/\D/g, '');
  if (phoneDigits.length < 7 || phoneDigits.length > 15) {
    return { status: 400, body: { error: 'Please enter a valid mobile number.', code: 'INVALID_PHONE' } };
  }
  if (password.length < 6 || password.length > 128) {
    return { status: 400, body: { error: 'Password must be at least 6 characters long.', code: 'WEAK_PASSWORD' } };
  }

  try {
    const { app, firestoreDatabaseId } = getAdminApp();
    const adminAuth: Auth = getAuth(app);
    const db = getNamedFirestore(app, firestoreDatabaseId);

    const usernameDoc = db.collection('usernames').doc(username);
    const existingUsername = await usernameDoc.get();
    if (existingUsername.exists) {
      return {
        status: 409,
        body: { error: 'That username is already taken. Please choose a different username.', code: 'USERNAME_TAKEN' },
      };
    }

    let createdUid = '';
    try {
      const userRecord = await adminAuth.createUser({
        email,
        password,
        displayName: fullName.slice(0, 120),
      });
      createdUid = userRecord.uid;
    } catch (authErr: unknown) {
      const code =
        authErr && typeof authErr === 'object' && 'code' in authErr
          ? String((authErr as { code: unknown }).code)
          : '';
      if (code === 'auth/email-already-exists') {
        return {
          status: 409,
          body: { error: 'An account with this email address already exists. Please sign in instead.', code: 'EMAIL_EXISTS' },
        };
      }
      if (code === 'auth/invalid-email') {
        return {
          status: 400,
          body: { error: 'Please enter a valid email address (for example: name@example.com).', code: 'INVALID_EMAIL' },
        };
      }
      if (code === 'auth/invalid-password') {
        return {
          status: 400,
          body: { error: 'Password must be at least 6 characters long.', code: 'WEAK_PASSWORD' },
        };
      }
      throw authErr;
    }

    let customerId = '';
    try {
      await db.runTransaction(async (tx) => {
        const uSnap = await tx.get(usernameDoc);
        if (uSnap.exists) {
          throw new Error('USERNAME_TAKEN_RACE');
        }
        const seqRef = db.collection('counters').doc('sequences');
        const seqSnap = await tx.get(seqRef);
        const currentSeq = Number(seqSnap.data()?.customer || 1000);
        const nextSeq = Number.isFinite(currentSeq) && currentSeq >= 1000 ? currentSeq + 1 : 1001;
        customerId = `USR${nextSeq}`;

        if (seqSnap.exists) {
          tx.update(seqRef, { customer: nextSeq });
        } else {
          tx.set(seqRef, { customer: nextSeq, shopkeeper: 1000, order: 1000, preOrder: 1000 }, { merge: true });
        }

        const now = FieldValue.serverTimestamp();
        tx.set(usernameDoc, {
          username,
          uid: createdUid,
          email,
          role: 'customer',
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
        tx.set(db.collection('users').doc(createdUid), {
          uid: createdUid,
          username,
          fullName: fullName.slice(0, 120),
          email,
          mobileNumber: mobileNumber.slice(0, 32),
          address: address.slice(0, 500),
          role: 'customer',
          status: 'active',
          customerId,
          createdAt: now,
          updatedAt: now,
        });
      });
    } catch (txErr) {
      try {
        await adminAuth.deleteUser(createdUid);
      } catch (cleanupErr) {
        console.error('[UsernameAuth] Rollback deleteUser failed:', cleanupErr);
      }
      if (txErr instanceof Error && txErr.message === 'USERNAME_TAKEN_RACE') {
        return {
          status: 409,
          body: { error: 'That username is already taken. Please choose a different username.', code: 'USERNAME_TAKEN' },
        };
      }
      throw txErr;
    }

    const customToken = await adminAuth.createCustomToken(createdUid);
    return {
      status: 201,
      body: {
        customToken,
        user: {
          id: createdUid,
          username,
          full_name: fullName,
          email,
          mobile_number: mobileNumber,
          address,
          role: 'customer',
          status: 'active',
          customer_id: customerId || makeSequenceFallback('USR'),
        },
      },
    };
  } catch (err) {
    return handleAdminConfigError(err, 'Unable to create customer account right now.');
  }
}

/**
 * Authenticated endpoint allowing a signed-in user to set/update their own username,
 * or an Admin to assign/update a Shopkeeper or Customer username.
 */
export async function handleSetUsername(
  authHeader: string | null | undefined,
  rawBody: unknown
): Promise<AdminRegistrationResult> {
  const token = extractBearerToken(authHeader);
  if (!token) {
    return { status: 401, body: { error: 'Authentication required.', code: 'UNAUTHORIZED' } };
  }

  const body = rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : {};
  const newUsername = normalizeUsername(body.username);
  const requestedTargetUid = typeof body.targetUid === 'string' ? body.targetUid.trim() : '';

  if (!isValidUsername(newUsername)) {
    return {
      status: 400,
      body: {
        error: 'Username must be 3–32 characters using only lowercase letters, numbers, dot (.), hyphen (-), or underscore (_).',
        code: 'INVALID_USERNAME',
      },
    };
  }

  try {
    const { app, firestoreDatabaseId } = getAdminApp();
    const adminAuth: Auth = getAuth(app);
    const db = getNamedFirestore(app, firestoreDatabaseId);
    const decoded = await adminAuth.verifyIdToken(token);
    const callerUid = decoded.uid;
    const callerIsAdmin = await isAdminUid(db, callerUid, decoded);

    const targetUid = requestedTargetUid || callerUid;
    if (targetUid !== callerUid && !callerIsAdmin) {
      return { status: 403, body: { error: 'Only administrators can change another user’s username.', code: 'FORBIDDEN' } };
    }

    const targetAuthUser = await adminAuth.getUser(targetUid);
    const email = (targetAuthUser.email || '').trim().toLowerCase();
    if (!email) {
      return { status: 400, body: { error: 'Account has no associated email address.', code: 'MISSING_EMAIL' } };
    }

    const [adminSnap, shopkeeperSnap, userSnap] = await Promise.all([
      db.collection('admins').doc(targetUid).get(),
      db.collection('shopkeepers').doc(targetUid).get(),
      db.collection('users').doc(targetUid).get(),
    ]);

    const role = adminSnap.exists
      ? 'admin'
      : shopkeeperSnap.exists
      ? 'shopkeeper'
      : (userSnap.data()?.role as string) || 'customer';
    const status = userSnap.data()?.status === 'inactive' ? 'inactive' : 'active';

    await db.runTransaction(async (tx) => {
      const targetUserRef = db.collection('users').doc(targetUid);
      const targetShopkeeperRef = db.collection('shopkeepers').doc(targetUid);
      const targetAdminRef = db.collection('admins').doc(targetUid);
      const newUsernameRef = db.collection('usernames').doc(newUsername);

      const [tUserSnap, tShopSnap, tAdminSnap, newUSnap] = await Promise.all([
        tx.get(targetUserRef),
        tx.get(targetShopkeeperRef),
        tx.get(targetAdminRef),
        tx.get(newUsernameRef),
      ]);

      if (newUSnap.exists && newUSnap.data()?.uid !== targetUid) {
        throw new Error('USERNAME_TAKEN');
      }

      const oldUsername = normalizeUsername(
        tUserSnap.data()?.username || tShopSnap.data()?.username || tAdminSnap.data()?.username || ''
      );
      if (oldUsername && oldUsername !== newUsername) {
        const oldRef = db.collection('usernames').doc(oldUsername);
        const oldSnap = await tx.get(oldRef);
        if (oldSnap.exists && oldSnap.data()?.uid === targetUid) {
          tx.delete(oldRef);
        }
      }

      const now = FieldValue.serverTimestamp();
      tx.set(newUsernameRef, {
        username: newUsername,
        uid: targetUid,
        email,
        role,
        status,
        createdAt: newUSnap.exists ? newUSnap.data()?.createdAt || now : now,
        updatedAt: now,
      });

      if (tUserSnap.exists) {
        tx.update(targetUserRef, { username: newUsername, updatedAt: now });
      }
      if (tShopSnap.exists) {
        tx.update(targetShopkeeperRef, { username: newUsername, updatedAt: now });
      }
      if (tAdminSnap.exists) {
        tx.update(targetAdminRef, { username: newUsername });
      }
    });

    return {
      status: 200,
      body: { ok: true, uid: targetUid, username: newUsername },
    };
  } catch (err) {
    if (err instanceof Error && err.message === 'USERNAME_TAKEN') {
      return {
        status: 409,
        body: { error: 'That username is already taken. Please choose another.', code: 'USERNAME_TAKEN' },
      };
    }
    return handleAdminConfigError(err, 'Failed to save username.');
  }
}

/**
 * Admin-only endpoint to create a Shopkeeper account with a unique username + email atomically.
 */
export async function handleAdminCreateShopkeeper(
  authHeader: string | null | undefined,
  rawBody: unknown
): Promise<AdminRegistrationResult> {
  const token = extractBearerToken(authHeader);
  if (!token) {
    return { status: 401, body: { error: 'Authentication required.', code: 'UNAUTHORIZED' } };
  }

  const body = rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : {};
  const fullName = typeof body.full_name === 'string' ? body.full_name.trim() : '';
  const username = normalizeUsername(body.username);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const mobileNumber = typeof body.mobile_number === 'string' ? body.mobile_number.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (fullName.length < 2 || fullName.length > 120) {
    return { status: 400, body: { error: 'Shopkeeper full name is required.', code: 'INVALID_NAME' } };
  }
  if (!isValidUsername(username)) {
    return {
      status: 400,
      body: {
        error: 'Username must be 3–32 characters using only lowercase letters, numbers, dot (.), hyphen (-), or underscore (_).',
        code: 'INVALID_USERNAME',
      },
    };
  }
  if (!EMAIL_REGEX.test(email)) {
    return { status: 400, body: { error: 'Please enter a valid email address.', code: 'INVALID_EMAIL' } };
  }
  if (password.length < 6) {
    return { status: 400, body: { error: 'Shopkeeper password must be at least 6 characters.', code: 'WEAK_PASSWORD' } };
  }

  try {
    const { app, firestoreDatabaseId } = getAdminApp();
    const adminAuth: Auth = getAuth(app);
    const db = getNamedFirestore(app, firestoreDatabaseId);
    const decoded = await adminAuth.verifyIdToken(token);
    if (!(await isAdminUid(db, decoded.uid, decoded))) {
      return { status: 403, body: { error: 'Administrator access required.', code: 'FORBIDDEN' } };
    }

    const usernameDoc = db.collection('usernames').doc(username);
    if ((await usernameDoc.get()).exists) {
      return { status: 409, body: { error: 'That username is already taken.', code: 'USERNAME_TAKEN' } };
    }

    let createdUid = '';
    try {
      const userRecord = await adminAuth.createUser({
        email,
        password,
        displayName: fullName.slice(0, 120),
      });
      createdUid = userRecord.uid;
    } catch (authErr: unknown) {
      const code =
        authErr && typeof authErr === 'object' && 'code' in authErr
          ? String((authErr as { code: unknown }).code)
          : '';
      if (code === 'auth/email-already-exists') {
        return { status: 409, body: { error: 'An account with this email already exists.', code: 'EMAIL_EXISTS' } };
      }
      throw authErr;
    }

    let shopkeeperId = '';
    try {
      await db.runTransaction(async (tx) => {
        const uSnap = await tx.get(usernameDoc);
        if (uSnap.exists) throw new Error('USERNAME_TAKEN_RACE');

        const seqRef = db.collection('counters').doc('sequences');
        const seqSnap = await tx.get(seqRef);
        const currentSeq = Number(seqSnap.data()?.shopkeeper || 1000);
        const nextSeq = Number.isFinite(currentSeq) && currentSeq >= 1000 ? currentSeq + 1 : 1001;
        shopkeeperId = `SHP${nextSeq}`;

        if (seqSnap.exists) {
          tx.update(seqRef, { shopkeeper: nextSeq });
        } else {
          tx.set(seqRef, { shopkeeper: nextSeq, customer: 1000, order: 1000, preOrder: 1000 }, { merge: true });
        }

        const now = FieldValue.serverTimestamp();
        tx.set(usernameDoc, {
          username,
          uid: createdUid,
          email,
          role: 'shopkeeper',
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
        tx.set(db.collection('shopkeepers').doc(createdUid), {
          uid: createdUid,
          shopkeeperId,
          username,
          fullName: fullName.slice(0, 120),
          email: email.slice(0, 200),
          mobileNumber: mobileNumber.slice(0, 32),
          status: 'active',
          ordersProcessed: 0,
          createdAt: now,
          updatedAt: now,
        });
        tx.set(db.collection('users').doc(createdUid), {
          uid: createdUid,
          username,
          fullName: fullName.slice(0, 120),
          email: email.slice(0, 200),
          mobileNumber: mobileNumber.slice(0, 32),
          address: '',
          role: 'shopkeeper',
          status: 'active',
          shopkeeperId,
          createdAt: now,
          updatedAt: now,
        });
      });
    } catch (txErr) {
      try {
        await adminAuth.deleteUser(createdUid);
      } catch {
        // ignore rollback cleanup failure
      }
      if (txErr instanceof Error && txErr.message === 'USERNAME_TAKEN_RACE') {
        return { status: 409, body: { error: 'That username is already taken.', code: 'USERNAME_TAKEN' } };
      }
      throw txErr;
    }

    return {
      status: 201,
      body: {
        shopkeeper: {
          id: createdUid,
          profile_id: createdUid,
          shopkeeper_id: shopkeeperId,
          username,
          full_name: fullName,
          email,
          mobile_number: mobileNumber,
          status: 'active',
          orders_processed: 0,
          created_at: new Date().toISOString(),
        },
      },
    };
  } catch (err) {
    return handleAdminConfigError(err, 'Failed to create shopkeeper account.');
  }
}

/**
 * Initiates a password reset by username without revealing whether the username exists.
 */
export async function handleForgotPasswordUsername(
  rawBody: unknown,
  clientIp: string
): Promise<AdminRegistrationResult> {
  if (!checkRateLimit(forgotAttemptsByIp, clientIp, MAX_FORGOT_ATTEMPTS_PER_IP)) {
    return {
      status: 429,
      body: { error: 'Too many requests. Please wait a few minutes and try again.', code: 'RATE_LIMITED' },
    };
  }

  const uniformMessage =
    'If that username is registered, a password reset link has been sent to its associated email address.';
  const body = rawBody && typeof rawBody === 'object' ? (rawBody as Record<string, unknown>) : {};
  const username = normalizeUsername(body.username);

  if (!isValidUsername(username)) {
    return { status: 200, body: { ok: true, message: uniformMessage } };
  }

  try {
    const { app, firestoreDatabaseId } = getAdminApp();
    const db = getNamedFirestore(app, firestoreDatabaseId);
    const snap = await db.collection('usernames').doc(username).get();
    if (snap.exists) {
      const email = typeof snap.data()?.email === 'string' ? snap.data()!.email.trim().toLowerCase() : '';
      if (email) {
        await sendPasswordResetViaRest(email).catch(() => {});
      }
    }
  } catch {
    // Always return uniform message to avoid username enumeration
  }
  return { status: 200, body: { ok: true, message: uniformMessage } };
}

import { initializeApp, getApps, getApp, deleteApp, type FirebaseApp } from 'firebase/app';
import { getAuth, browserLocalPersistence, setPersistence, type Auth } from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  type Firestore,
} from 'firebase/firestore';
import appletConfig from '../../firebase-applet-config.json';

interface ResolvedFirebaseConfig {
  apiKey: string;
  authDomain: string;
  databaseURL?: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
  firestoreDatabaseId?: string;
}

function cleanEnv(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

const resolvedConfig: ResolvedFirebaseConfig = {
  apiKey: cleanEnv(import.meta.env.VITE_FIREBASE_API_KEY) || cleanEnv(appletConfig.apiKey),
  authDomain:
    cleanEnv(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN) || cleanEnv(appletConfig.authDomain),
  databaseURL: cleanEnv(import.meta.env.VITE_FIREBASE_DATABASE_URL) || undefined,
  projectId: cleanEnv(import.meta.env.VITE_FIREBASE_PROJECT_ID) || cleanEnv(appletConfig.projectId),
  storageBucket:
    cleanEnv(import.meta.env.VITE_FIREBASE_STORAGE_BUCKET) || cleanEnv(appletConfig.storageBucket),
  messagingSenderId:
    cleanEnv(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID) ||
    cleanEnv(appletConfig.messagingSenderId),
  appId: cleanEnv(import.meta.env.VITE_FIREBASE_APP_ID) || cleanEnv(appletConfig.appId),
  measurementId:
    cleanEnv(import.meta.env.VITE_FIREBASE_MEASUREMENT_ID) ||
    cleanEnv(appletConfig.measurementId) ||
    undefined,
  firestoreDatabaseId:
    cleanEnv(import.meta.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID) ||
    cleanEnv(appletConfig.firestoreDatabaseId) ||
    undefined,
};

export const firebaseConfigured = Boolean(
  resolvedConfig.apiKey && resolvedConfig.projectId && resolvedConfig.appId
);

export const firebaseConfigSummary = {
  projectId: resolvedConfig.projectId,
  authDomain: resolvedConfig.authDomain,
  storageBucket: resolvedConfig.storageBucket,
  firestoreDatabaseId: resolvedConfig.firestoreDatabaseId || '(default)',
};

// Single-initialization guard
export const app: FirebaseApp = getApps().length > 0 ? getApp() : initializeApp(resolvedConfig);

export const auth: Auth = getAuth(app);
setPersistence(auth, browserLocalPersistence).catch((err) => {
  console.warn('Could not enable local auth persistence:', err);
});

// Explicitly bind provisioned Enterprise Firestore database ID when set
export const db: Firestore =
  resolvedConfig.firestoreDatabaseId && resolvedConfig.firestoreDatabaseId !== '(default)'
    ? getFirestore(app, resolvedConfig.firestoreDatabaseId)
    : getFirestore(app);

console.info('[Sree Fresh Cuts Firebase] Initialized', {
  projectId: firebaseConfigSummary.projectId,
  authDomain: firebaseConfigSummary.authDomain,
  firestoreDatabaseId: firebaseConfigSummary.firestoreDatabaseId,
});

/**
 * Creates a temporary secondary Firebase Auth instance so an Admin can create
 * Shopkeeper accounts without signing out of their own Admin session.
 */
export async function withSecondaryAuth<T>(fn: (secondaryAuth: Auth) => Promise<T>): Promise<T> {
  const secondaryName = `secondary-auth-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const secondaryApp = initializeApp(resolvedConfig, secondaryName);
  const secondaryAuth = getAuth(secondaryApp);
  try {
    return await fn(secondaryAuth);
  } finally {
    try {
      await secondaryAuth.signOut();
    } catch {
      // ignore sign-out errors
    }
    try {
      await deleteApp(secondaryApp);
    } catch {
      // ignore cleanup errors
    }
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function extractFriendlyError(err: unknown, fallback = 'Operation failed.'): string {
  if (!err) return fallback;
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(raw) as Partial<FirestoreErrorInfo>;
    if (parsed && typeof parsed.error === 'string') {
      if (parsed.error.toLowerCase().includes('missing or insufficient permissions')) {
        return `Access denied for this action (${parsed.operationType || 'request'} on ${parsed.path || 'resource'}).`;
      }
      return parsed.error;
    }
  } catch {
    // Not a JSON FirestoreErrorInfo payload
  }
  const lower = raw.toLowerCase();
  if (lower.includes('auth/invalid-email')) {
    return 'Please enter a valid email address (for example: name@example.com).';
  }
  if (lower.includes('auth/missing-email')) {
    return 'Please enter your email address.';
  }
  if (lower.includes('auth/invalid-credential') || lower.includes('auth/wrong-password')) {
    return 'Invalid credentials. Please check your details and try again.';
  }
  if (lower.includes('auth/user-not-found')) {
    return 'No account found with those details.';
  }
  if (lower.includes('auth/email-already-in-use')) {
    return 'An account with this email address is already registered. Please sign in instead.';
  }
  if (lower.includes('auth/weak-password')) {
    return 'Password should be at least 6 characters long.';
  }
  if (lower.includes('auth/too-many-requests')) {
    return 'Too many attempts. Please wait a few minutes and try again.';
  }
  if (lower.includes('auth/network-request-failed')) {
    return 'Network error while connecting to authentication service. Check your connection and try again.';
  }
  if (lower.includes('auth/operation-not-allowed')) {
    return 'Email/Password sign-in is not enabled in Firebase Console yet. Enable it under Authentication → Sign-in method.';
  }
  if (lower.includes('auth/unauthorized-domain')) {
    return 'This domain is not authorized in Firebase Authentication → Settings → Authorized domains.';
  }
  if (lower.includes('quota exceeded')) {
    return 'Firestore daily free-tier quota exceeded. It resets at midnight Pacific.';
  }
  return raw || fallback;
}

let connectionChecked = false;

export async function testConnection(): Promise<{ ok: boolean; offline?: boolean; error?: string }> {
  if (connectionChecked) return { ok: true };
  connectionChecked = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { ok: true };
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return { ok: false, offline: true, error: 'Firestore client is offline. Check Firebase config.' };
    }
    // Permission denied or not-found still proves the backend responded online
    return { ok: true };
  }
}

void testConnection();

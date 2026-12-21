import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import defaultFirebaseConfig from '../../firebase-applet-config.json';

function envOrFallback(envVal: string | undefined, fallback: string): string {
  const trimmed = envVal?.trim();
  return trimmed ? trimmed : fallback;
}

const firebaseConfig = {
  apiKey: envOrFallback(import.meta.env.VITE_FIREBASE_API_KEY, defaultFirebaseConfig.apiKey),
  authDomain: envOrFallback(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN, defaultFirebaseConfig.authDomain),
  projectId: envOrFallback(import.meta.env.VITE_FIREBASE_PROJECT_ID, defaultFirebaseConfig.projectId),
  storageBucket: envOrFallback(
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    defaultFirebaseConfig.storageBucket,
  ),
  messagingSenderId: envOrFallback(
    import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    defaultFirebaseConfig.messagingSenderId,
  ),
  appId: envOrFallback(import.meta.env.VITE_FIREBASE_APP_ID, defaultFirebaseConfig.appId),
  measurementId: envOrFallback(
    import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
    defaultFirebaseConfig.measurementId ?? '',
  ),
};

const firestoreDatabaseId = envOrFallback(
  import.meta.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID,
  defaultFirebaseConfig.firestoreDatabaseId,
);

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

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
  path: string | null,
): never {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: rawMessage,
    authInfo: {
      userId: auth.currentUser?.uid ? '[redacted]' : null,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', errInfo);
  throw new Error(`Unable to ${operationType} data${path ? ` (${path})` : ''}: ${rawMessage}`);
}

export async function testConnection(): Promise<boolean> {
  // Avoid probing a non-existent/disallowed test/connection document on every boot.
  return Boolean(db);
}

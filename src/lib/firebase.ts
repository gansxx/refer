import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  AIEngine,
  Article,
  GemmaConfig,
  ReadingEvent,
  RecommenderParams,
  SubscriptionSource,
} from '../types';

const app = initializeApp(firebaseConfig);
const firestoreDatabaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;
export const db = firestoreDatabaseId ? getFirestore(app, firestoreDatabaseId) : getFirestore(app);
export const auth = getAuth(app);

export const SCOPES = ['https://www.googleapis.com/auth/drive.file'] as const;

const googleProvider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  googleProvider.addScope(scope);
}

// Keep Google Workspace OAuth access token strictly in memory (never localStorage/sessionStorage)
let isGoogleSigningIn = false;
let cachedWorkspaceAccessToken: string | null = null;

onAuthStateChanged(auth, (user) => {
  if (!user && !isGoogleSigningIn) {
    cachedWorkspaceAccessToken = null;
  }
});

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

async function testConnection() {
  if (!firestoreDatabaseId) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export function sanitizeDocId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 120);
  return cleaned.length > 0 ? cleaned : `id-${Date.now()}`;
}

export async function signInWithGoogle(): Promise<User> {
  isGoogleSigningIn = true;
  try {
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      cachedWorkspaceAccessToken = credential.accessToken;
    }
    return result.user;
  } finally {
    isGoogleSigningIn = false;
  }
}

export async function signInWithGoogleDrive(): Promise<{ user: User; accessToken: string }> {
  isGoogleSigningIn = true;
  try {
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('未能获取 Google Drive 访问令牌，请在弹窗中同意授权后重试。');
    }
    cachedWorkspaceAccessToken = credential.accessToken;
    return { user: result.user, accessToken: credential.accessToken };
  } finally {
    isGoogleSigningIn = false;
  }
}

export function getWorkspaceAccessToken(): string | null {
  return cachedWorkspaceAccessToken;
}

export function clearWorkspaceAccessToken(): void {
  cachedWorkspaceAccessToken = null;
}

export async function signInWithEmailPassword(email: string, password: string): Promise<User> {
  const result = await signInWithEmailAndPassword(auth, email.trim(), password);
  return result.user;
}

export async function getCurrentIdToken(forceRefresh = false): Promise<string | null> {
  if (!auth.currentUser) return null;
  return await auth.currentUser.getIdToken(forceRefresh);
}

export async function signOutUser(): Promise<void> {
  cachedWorkspaceAccessToken = null;
  await signOut(auth);
}

export interface CloudUserState {
  preferredEngine?: AIEngine;
  gemmaEndpoint?: string;
  gemmaModel?: string;
  mmrLambda?: number;
  timeDecayRate?: number;
  explorationAlpha?: number;
  subscriptions: SubscriptionSource[];
  savedArticles: Record<
    string,
    {
      bookmarked: boolean;
      liked: boolean;
      dismissed: boolean;
      summary?: string;
      keyPoints?: string[];
      tags?: string[];
      category?: string;
      engineUsed?: AIEngine;
    }
  >;
  readingEvents: ReadingEvent[];
}

export async function ensureUserProfile(
  user: User,
  defaults: {
    engine: AIEngine;
    gemma: GemmaConfig;
    params: RecommenderParams;
  },
): Promise<void> {
  const uid = sanitizeDocId(user.uid);
  const path = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: user.uid,
        displayName: (user.displayName || '阅读者').slice(0, 80),
        preferredEngine: defaults.engine,
        gemmaEndpoint: defaults.gemma.endpoint.slice(0, 200),
        gemmaModel: defaults.gemma.model.slice(0, 64),
        mmrLambda: defaults.params.mmrLambda,
        timeDecayRate: defaults.params.timeDecayRate,
        explorationAlpha: defaults.params.explorationAlpha,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveProfilePreferencesToCloud(
  user: User,
  engine: AIEngine,
  gemma: GemmaConfig,
  params: RecommenderParams,
): Promise<void> {
  const uid = sanitizeDocId(user.uid);
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      preferredEngine: engine,
      gemmaEndpoint: gemma.endpoint.slice(0, 200),
      gemmaModel: gemma.model.slice(0, 64),
      mmrLambda: params.mmrLambda,
      timeDecayRate: params.timeDecayRate,
      explorationAlpha: params.explorationAlpha,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function saveSubscriptionToCloud(
  user: User,
  sub: SubscriptionSource,
): Promise<void> {
  const uid = sanitizeDocId(user.uid);
  const subId = sanitizeDocId(sub.id);
  const path = `users/${uid}/subscriptions/${subId}`;
  const ref = doc(db, 'users', uid, 'subscriptions', subId);
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        name: sub.name.slice(0, 100),
        url: sub.url.slice(0, 500),
        sourceType: sub.sourceType,
        category: sub.category.slice(0, 40),
        enabled: sub.enabled,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId: user.uid,
        name: sub.name.slice(0, 100),
        url: sub.url.slice(0, 500),
        sourceType: sub.sourceType,
        category: sub.category.slice(0, 40),
        enabled: sub.enabled,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteSubscriptionFromCloud(user: User, subId: string): Promise<void> {
  const uid = sanitizeDocId(user.uid);
  const safeId = sanitizeDocId(subId);
  const path = `users/${uid}/subscriptions/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'subscriptions', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveArticleStateToCloud(
  user: User,
  article: Article,
  mode: 'feedback' | 'summary',
): Promise<void> {
  const uid = sanitizeDocId(user.uid);
  const artId = sanitizeDocId(article.id);
  const path = `users/${uid}/savedArticles/${artId}`;
  const ref = doc(db, 'users', uid, 'savedArticles', artId);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: user.uid,
        title: article.title.slice(0, 240),
        url: article.url.slice(0, 500),
        sourceName: article.sourceName.slice(0, 100),
        sourceType: article.sourceType,
        category: article.category.slice(0, 40),
        summary: (article.aiSummary?.summary ?? '').slice(0, 1500),
        keyPoints: (article.aiSummary?.keyPoints ?? []).slice(0, 8).map((k) => k.slice(0, 190)),
        tags: article.tags.slice(0, 10).map((t) => t.slice(0, 60)),
        engineUsed: article.aiSummary?.engineUsed ?? 'none',
        bookmarked: Boolean(article.bookmarked),
        liked: Boolean(article.liked),
        dismissed: Boolean(article.dismissed),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (mode === 'feedback') {
      await updateDoc(ref, {
        bookmarked: Boolean(article.bookmarked),
        liked: Boolean(article.liked),
        dismissed: Boolean(article.dismissed),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        summary: (article.aiSummary?.summary ?? '').slice(0, 1500),
        keyPoints: (article.aiSummary?.keyPoints ?? []).slice(0, 8).map((k) => k.slice(0, 190)),
        tags: article.tags.slice(0, 10).map((t) => t.slice(0, 60)),
        category: article.category.slice(0, 40),
        engineUsed: article.aiSummary?.engineUsed ?? 'none',
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function logReadingEventToCloud(user: User, event: ReadingEvent): Promise<void> {
  const uid = sanitizeDocId(user.uid);
  const evId = sanitizeDocId(event.id);
  const path = `users/${uid}/readingEvents/${evId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'readingEvents', evId), {
      ownerId: user.uid,
      articleId: sanitizeDocId(event.articleId),
      articleTitle: event.articleTitle.slice(0, 240),
      category: event.category.slice(0, 40),
      tags: event.tags.slice(0, 10).map((t) => t.slice(0, 60)),
      eventType: event.eventType,
      weight: Math.max(-5, Math.min(5, event.weight)),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function loadUserCloudData(user: User): Promise<CloudUserState> {
  const uid = sanitizeDocId(user.uid);
  const result: CloudUserState = {
    subscriptions: [],
    savedArticles: {},
    readingEvents: [],
  };

  try {
    const profileSnap = await getDoc(doc(db, 'users', uid));
    if (profileSnap.exists()) {
      const data = profileSnap.data();
      result.preferredEngine = data.preferredEngine;
      result.gemmaEndpoint = data.gemmaEndpoint;
      result.gemmaModel = data.gemmaModel;
      result.mmrLambda = data.mmrLambda;
      result.timeDecayRate = data.timeDecayRate;
      result.explorationAlpha = data.explorationAlpha;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/${uid}`);
  }

  try {
    const subsQ = query(
      collection(db, 'users', uid, 'subscriptions'),
      where('ownerId', '==', user.uid),
      limit(50),
    );
    const subsSnap = await getDocs(subsQ);
    result.subscriptions = subsSnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        name: String(data.name ?? ''),
        url: String(data.url ?? ''),
        sourceType: data.sourceType,
        category: String(data.category ?? '行业观察'),
        description: '云端同步订阅源',
        enabled: Boolean(data.enabled),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `users/${uid}/subscriptions`);
  }

  try {
    const artQ = query(
      collection(db, 'users', uid, 'savedArticles'),
      where('ownerId', '==', user.uid),
      limit(80),
    );
    const artSnap = await getDocs(artQ);
    for (const d of artSnap.docs) {
      const data = d.data();
      result.savedArticles[d.id] = {
        bookmarked: Boolean(data.bookmarked),
        liked: Boolean(data.liked),
        dismissed: Boolean(data.dismissed),
        summary: data.summary ? String(data.summary) : undefined,
        keyPoints: Array.isArray(data.keyPoints) ? data.keyPoints.map(String) : undefined,
        tags: Array.isArray(data.tags) ? data.tags.map(String) : undefined,
        category: data.category ? String(data.category) : undefined,
        engineUsed: data.engineUsed === 'gemini' || data.engineUsed === 'gemma' ? data.engineUsed : undefined,
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `users/${uid}/savedArticles`);
  }

  try {
    const evQ = query(
      collection(db, 'users', uid, 'readingEvents'),
      where('ownerId', '==', user.uid),
      orderBy('createdAt', 'desc'),
      limit(60),
    );
    const evSnap = await getDocs(evQ);
    result.readingEvents = evSnap.docs.map((d) => {
      const data = d.data();
      const ts = data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString();
      return {
        id: d.id,
        articleId: String(data.articleId ?? ''),
        articleTitle: String(data.articleTitle ?? ''),
        category: String(data.category ?? '行业观察'),
        tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
        eventType: data.eventType,
        weight: Number(data.weight ?? 1),
        timestamp: ts,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `users/${uid}/readingEvents`);
  }

  return result;
}

import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider, type AppCheck } from 'firebase/app-check';
import {
  GoogleAuthProvider,
  connectAuthEmulator,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  connectFirestoreEmulator,
  doc,
  getDoc,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
  type Firestore,
} from 'firebase/firestore';
import { loadFirebaseConfig, type FirebaseWebConfig } from './config';
import type { Profile, Role, UserStatus } from './types';

export interface FirebaseSession {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  user: User;
  profile: Profile;
  signOut: () => Promise<void>;
  onProfileChange: (callback: (profile: Profile | null) => void) => () => void;
}

const ROLES: Role[] = ['admin', 'teacher', 'student'];
const STATUSES: UserStatus[] = ['pending', 'active', 'suspended', 'rejected'];

function byId<T extends Element = HTMLElement>(selector: string): T {
  return document.querySelector(selector) as T;
}

const gate = byId('#gate');
const gateText = byId('#gateText');
const gateError = byId('#gateError');
const signInButton = byId<HTMLButtonElement>('#googleSignIn');
const gateSignOut = byId<HTMLButtonElement>('#gateSignOut');

interface GateOptions {
  text: string;
  error?: string;
  signIn?: boolean;
  signOut?: boolean;
}

function showGate({ text, error, signIn = false, signOut: showOut = false }: GateOptions): void {
  gate.hidden = false;
  gateText.textContent = text;
  gateError.hidden = !error;
  gateError.textContent = error ?? '';
  signInButton.hidden = !signIn;
  gateSignOut.hidden = !showOut;
}

function hideGate(): void {
  gate.hidden = true;
}

export function mapProfile(uid: string, data: Record<string, unknown>): Profile {
  const role = ROLES.includes(data.role as Role) ? (data.role as Role) : 'student';
  const status = STATUSES.includes(data.status as UserStatus)
    ? (data.status as UserStatus)
    : 'pending';
  const access = (data.access as { maxLesson?: number } | undefined) ?? {};
  return {
    uid,
    email: String(data.email ?? ''),
    displayName: String(data.displayName ?? data.email ?? ''),
    photoURL: (data.photoURL as string | null) ?? null,
    role,
    status,
    access: { maxLesson: Math.max(0, Number(access.maxLesson) || 0) },
    createdAt: (data.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.(),
  };
}

async function ensureProfile(db: Firestore, user: User): Promise<void> {
  const ref = doc(db, 'users', user.uid);
  const existing = await getDoc(ref);
  if (existing.exists()) return;

  try {
    await setDoc(ref, {
      email: user.email ?? '',
      displayName: user.displayName ?? user.email ?? '',
      photoURL: user.photoURL ?? null,
      role: 'student',
      status: 'pending',
      access: { maxLesson: 0 },
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    // Another tab may have created it first; re-read before failing.
    const retry = await getDoc(ref);
    if (!retry.exists()) throw error;
  }
}

function connectEmulators(auth: Auth, db: Firestore): void {
  const marker = globalThis as typeof globalThis & { __tablaEmulators?: boolean };
  if (marker.__tablaEmulators) return;
  connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, 'localhost', 8080);
  marker.__tablaEmulators = true;
}

function statusMessage(profile: Profile): string {
  if (profile.status === 'pending') {
    return `Signed in as ${profile.email}. Waiting for your teacher to approve this account.`;
  }
  if (profile.status === 'suspended') {
    return `This account is suspended. Contact your teacher to restore access.`;
  }
  return `This registration was not approved. Contact your teacher if this is a mistake.`;
}

function initializeAppCheckFor(app: FirebaseApp, config: FirebaseWebConfig): AppCheck | null {
  const siteKey = config.appCheckSiteKey?.trim();
  if (!siteKey) return null;

  // App Check's production reCAPTCHA provider rejects localhost. Use a
  // registered debug token in development and keep it out of production builds.
  if (import.meta.env.DEV) {
    const debugToken = (import.meta.env.VITE_APPCHECK_DEBUG_TOKEN as string | undefined)?.trim();
    if (!debugToken) return null;
    (globalThis as typeof globalThis & { FIREBASE_APPCHECK_DEBUG_TOKEN?: string }).FIREBASE_APPCHECK_DEBUG_TOKEN =
      debugToken;
  }

  return initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(siteKey),
    isTokenAutoRefreshEnabled: true,
  });
}

export async function startFirebase(): Promise<FirebaseSession | null> {
  const config = await loadFirebaseConfig();
  if (!config) return null;

  showGate({ text: 'Checking sign-in…' });

  const app = getApps()[0] ?? initializeApp(config);
  initializeAppCheckFor(app, config);
  const auth = getAuth(app);
  const db = getFirestore(app);
  if (config.useEmulators) connectEmulators(auth, db);

  const listeners = new Set<(profile: Profile | null) => void>();
  const emit = (profile: Profile | null) => {
    for (const listener of listeners) listener(profile);
  };

  let resolveReady!: (session: FirebaseSession) => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<FirebaseSession>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  let readyResolved = false;
  let profileUnsub: (() => void) | null = null;
  let current: { user: User; profile: Profile } | null = null;
  let signingIn = false;

  if (!signInButton.dataset.bound) {
    signInButton.dataset.bound = 'true';
    signInButton.addEventListener('click', async () => {
      if (signingIn) return;
      signingIn = true;
      gateError.hidden = true;
      try {
        const provider = new GoogleAuthProvider();
        const mobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
        if (mobile) {
          await signInWithRedirect(auth, provider);
        } else {
          await signInWithPopup(auth, provider);
        }
      } catch (error) {
        const code = (error as { code?: string })?.code ?? '';
        const message =
          code === 'auth/popup-blocked'
            ? 'The sign-in popup was blocked. Allow popups for this site and try again.'
            : code === 'auth/unauthorized-domain'
              ? 'This domain is not authorised in Firebase Authentication → Settings → Authorized domains.'
              : 'Sign-in failed. Please try again.';
        showGate({ text: 'Sign in with the Google account your teacher knows.', error: message, signIn: true });
        console.error(error);
      } finally {
        signingIn = false;
      }
    });

  }

  if (!gateSignOut.dataset.bound) {
    gateSignOut.dataset.bound = 'true';
    gateSignOut.addEventListener('click', () => {
      void signOut(auth).then(() => location.reload());
    });
  }

  void getRedirectResult(auth).catch((error) => {
    console.error(error);
    const code = (error as { code?: string })?.code ?? '';
    showGate({
      text: 'Sign in with the Google account your teacher knows.',
      error:
        code === 'auth/unauthorized-domain'
          ? 'This domain is not authorised in Firebase Authentication → Settings → Authorized domains.'
          : error.message,
      signIn: true,
    });
  });

  onAuthStateChanged(
    auth,
    async (user) => {
      profileUnsub?.();
      profileUnsub = null;
      current = null;

      if (!user) {
        emit(null);
        showGate({
          text: 'This library is private. Sign in with the Google account your teacher knows.',
          signIn: true,
        });
        return;
      }

      showGate({ text: 'Checking your access…' });

      try {
        await ensureProfile(db, user);
      } catch (error) {
        console.error(error);
        showGate({
          text: 'Could not create your profile.',
          error: 'Firestore rules rejected the profile creation. Check the deployed rules.',
          signOut: true,
        });
        return;
      }

      const ref = doc(db, 'users', user.uid);
      profileUnsub = onSnapshot(
        ref,
        (snapshot) => {
          if (!snapshot.exists()) {
            showGate({
              text: 'Your profile is missing.',
              error: 'Ask the admin to restore your account.',
              signOut: true,
            });
            return;
          }

          const profile = mapProfile(user.uid, snapshot.data());
          current = { user, profile };
          emit(profile);

          if (profile.status !== 'active') {
            showGate({ text: statusMessage(profile), signOut: true });
            return;
          }

          hideGate();
          if (!readyResolved) {
            readyResolved = true;
            resolveReady({
              app,
              auth,
              db,
              user,
              profile,
              signOut: async () => {
                await signOut(auth);
                location.reload();
              },
              onProfileChange: (callback) => {
                listeners.add(callback);
                if (current) callback(current.profile);
                return () => listeners.delete(callback);
              },
            });
          }
        },
        (error) => {
          console.error(error);
          showGate({
            text: 'Could not read your profile.',
            error: 'Check that the Firestore rules are deployed.',
            signOut: true,
          });
        },
      );
    },
    (error) => {
      console.error(error);
      showGate({
        text: 'Firebase Authentication is unavailable.',
        error: error.message,
        signIn: true,
      });
      rejectReady(new Error('Firebase Authentication is unavailable'));
    },
  );

  return ready;
}

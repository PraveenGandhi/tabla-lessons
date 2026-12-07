export interface FirebaseWebConfig {
  apiKey: string;
  authDomain?: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  /** reCAPTCHA Enterprise site key registered with Firebase App Check. */
  appCheckSiteKey?: string;
  /** Connect Auth and Firestore to the local emulators. */
  useEmulators?: boolean;
}

export async function loadFirebaseConfig(): Promise<FirebaseWebConfig | null> {
  // Local static verification: VITE_STATIC=1 npm run dev
  if (import.meta.env.VITE_STATIC === '1') return null;

  let response: Response;
  try {
    response = await fetch(new URL('config/firebase.json', document.baseURI), { cache: 'no-store' });
  } catch {
    return null;
  }

  // Vite's dev fallback serves index.html for a missing JSON file.
  const type = response.headers.get('content-type') ?? '';
  if (!response.ok || type.includes('text/html')) return null;

  let config: FirebaseWebConfig;
  try {
    config = (await response.json()) as FirebaseWebConfig;
  } catch {
    throw new Error('config/firebase.json is not valid JSON');
  }
  if (!config.apiKey || !config.projectId) return null;
  return config;
}

/** Server-rendered sharing console URL. Set VITE_ADMIN_CONSOLE_URL in production. */
export function adminConsoleUrl(): string {
  const configured = (import.meta.env.VITE_ADMIN_CONSOLE_URL as string | undefined)?.trim();
  return (configured || 'http://localhost:8787').replace(/\/+$/, '');
}

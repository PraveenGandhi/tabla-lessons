export interface FirebaseWebConfig {
  apiKey: string;
  authDomain?: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  /** Connect Auth and Firestore to the local emulators. */
  useEmulators?: boolean;
}

export async function loadFirebaseConfig(): Promise<FirebaseWebConfig | null> {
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

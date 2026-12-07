import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
  type DocumentData,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import type { Lesson, Profile, Video } from './types';

function asArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

function asNumber(value: unknown): number {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

function asMillis(value: unknown): number {
  const timestamp = value as { toMillis?: () => number } | undefined;
  if (timestamp?.toMillis) return timestamp.toMillis();
  return asNumber(value);
}

function mapVideos(value: unknown): Video[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (typeof item === 'string') return { title: item, src: item };
    const video = item as { title?: string; src?: string; url?: string; file?: string; kind?: Video['kind'] };
    return {
      title: String(video.title ?? 'Video'),
      src: String(video.src ?? video.url ?? video.file ?? ''),
      kind: video.kind,
    };
  }).filter((video) => video.src);
}

export function docToLesson(id: string, data: DocumentData): Lesson {
  return {
    id,
    number: asNumber(data.number),
    title: String(data.title ?? id),
    titleHi: String(data.titleHi ?? ''),
    date: String(data.date ?? ''),
    taal: asArray(data.taal),
    topics: asArray(data.topics),
    tags: asArray(data.tags),
    keywords: asArray(data.keywords),
    aka: asArray(data.aka),
    summary: String(data.summary ?? ''),
    notes: String(data.notes ?? ''),
    pdf: '',
    pageCount: asNumber(data.pageCount),
    pages: asArray(data.pages),
    practicePages: asArray(data.practicePages),
    videos: mapVideos(data.videos),
    source: 'firebase',
    published: data.published === true,
    driveUrl: String(data.driveUrl ?? '').trim(),
    updatedAt: asMillis(data.updatedAt),
    updatedBy: data.updatedBy ? String(data.updatedBy) : undefined,
  };
}

function lessonsQuery(db: Firestore, profile: Profile) {
  const ref = collection(db, 'lessons');
  if (profile.role === 'student') {
    return query(
      ref,
      where('published', '==', true),
      where('number', '<=', profile.access.maxLesson),
      orderBy('number'),
    );
  }
  return query(ref, orderBy('number'));
}

function snapshotToLessons(snapshot: { docs: Array<{ id: string; data: () => DocumentData }> }): Lesson[] {
  return snapshot.docs.map((item) => docToLesson(item.id, item.data()));
}

export async function fetchLessons(db: Firestore, profile: Profile): Promise<Lesson[]> {
  const snapshot = await getDocs(lessonsQuery(db, profile));
  return snapshotToLessons(snapshot).sort((a, b) => a.number - b.number);
}

export function subscribeLessons(
  db: Firestore,
  profile: Profile,
  callback: (lessons: Lesson[]) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    lessonsQuery(db, profile),
    (snapshot) => callback(snapshotToLessons(snapshot).sort((a, b) => a.number - b.number)),
    (error) => onError?.(error),
  );
}

const pageImageCache = new Map<string, string[]>();

export async function loadLessonPageImages(db: Firestore, lesson: Lesson): Promise<string[]> {
  const key = `${lesson.id}:${lesson.updatedAt ?? 0}`;
  const cached = pageImageCache.get(key);
  if (cached) return cached;

  const snapshot = await getDocs(
    query(collection(db, 'lessons', lesson.id, 'pageImages'), orderBy('n')),
  );
  const urls = snapshot.docs
    .map((item) => {
      const data = item.data();
      const base64 = String(data.data ?? '');
      return base64 ? `data:${String(data.mime ?? 'image/png')};base64,${base64}` : '';
    })
    .filter(Boolean);
  pageImageCache.set(key, urls);
  return urls;
}

export function subscribeUsers(
  db: Firestore,
  callback: (users: Profile[]) => void,
  onError?: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    collection(db, 'users'),
    (snapshot) => {
      const users = snapshot.docs
        .map((item) => {
          const data = item.data();
          return {
            uid: item.id,
            email: String(data.email ?? ''),
            displayName: String(data.displayName ?? data.email ?? ''),
            photoURL: (data.photoURL as string | null) ?? null,
            role: data.role,
            status: data.status,
            access: { maxLesson: asNumber(data.access?.maxLesson) },
            createdAt: asMillis(data.createdAt),
          } as Profile;
        })
        .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      callback(users);
    },
    (error) => onError?.(error),
  );
}

export async function updateProfileFields(
  db: Firestore,
  uid: string,
  fields: Record<string, unknown>,
): Promise<void> {
  await updateDoc(doc(db, 'users', uid), fields);
}

export async function saveLesson(
  db: Firestore,
  lessonId: string,
  data: DocumentData,
): Promise<void> {
  await setDoc(doc(db, 'lessons', lessonId), data);
}

export async function patchLesson(
  db: Firestore,
  lessonId: string,
  fields: Record<string, unknown>,
): Promise<void> {
  await updateDoc(doc(db, 'lessons', lessonId), fields);
}

export async function deleteLesson(db: Firestore, lessonId: string): Promise<void> {
  await deleteDoc(doc(db, 'lessons', lessonId));
}

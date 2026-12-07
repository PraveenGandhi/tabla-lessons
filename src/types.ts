export type Role = 'admin' | 'teacher' | 'student';
export type UserStatus = 'pending' | 'active' | 'suspended' | 'rejected';

export interface Profile {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string | null;
  role: Role;
  status: UserStatus;
  access: { maxLesson: number };
  createdAt?: number;
}

export interface Video {
  title: string;
  /** URL for Firebase lessons, relative path for static lessons. */
  src: string;
  kind?: 'drive' | 'youtube' | 'url' | 'file';
}

export interface Lesson {
  id: string;
  number: number;
  title: string;
  titleHi: string;
  date: string;
  taal: string[];
  topics: string[];
  tags: string[];
  keywords: string[];
  aka: string[];
  summary: string;
  notes: string;
  /** Static build path. Empty for Firestore lessons. */
  pdf: string;
  pageCount: number;
  pages: string[];
  pageImages?: string[];
  /** Rich HTML per practice page, edited in Manage. */
  practicePages?: string[];
  videos: Video[];
  source?: 'static' | 'firebase';
  published?: boolean;
  driveUrl?: string;
  updatedAt?: number;
  updatedBy?: string;
}

export interface Library {
  generatedAt: string;
  lessons: Lesson[];
}

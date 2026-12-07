import { mountAlpinePage } from '../alpine';
import type { Lesson, Library, Profile } from '../types';
import { plural } from '../util';
import homeTemplate from './home.html?raw';

interface HomeLesson {
  id: string;
  number: string;
  title: string;
  titleHi: string;
  meta: string;
  href: string;
}

interface HomeView {
  empty: boolean;
  emptyBody: string;
  staff: boolean;
  eyebrow: string;
  lede: string;
  lessons: HomeLesson[];
  totalLessons: number;
  totalPages: number;
  totalVideos: number;
  totalTaals: number;
  taalLabel: string;
  lessonCount: string;
  lastHref: string;
  lastLabel: string;
  lastTitle: string;
  focusSearch: () => void;
}

export interface HomeOptions {
  library: Library;
  profile: Profile | null;
  session: boolean;
  staff: boolean;
  lastLesson?: Lesson;
  lessonHref: (lesson: Lesson) => string;
  focusSearch: () => void;
}

function emptyBody(options: HomeOptions): string {
  if (!options.session) {
    return `<p class="lede">No lessons yet. Add a PDF with <code>npm run import -- &lt;file.pdf&gt;</code>, then run <code>npm run index</code>.</p>`;
  }
  if (options.staff) {
    return `<p class="lede">The repository is empty. Upload the first PDF from <a href="#/manage">Manage lessons</a>.</p>`;
  }
  if (options.profile?.role === 'student' && options.profile.access.maxLesson === 0) {
    return `<p class="lede">Your account is approved. Your teacher has not set a lesson limit yet — ask them to share your first lessons.</p>`;
  }
  return `<p class="lede">Your teacher has not published a lesson yet. Check back shortly.</p>`;
}

export function renderHomePage(container: HTMLElement, options: HomeOptions): void {
  const lessons = options.library.lessons;
  const latest = lessons.at(-1);
  const last = options.lastLesson ?? latest;
  const totalPages = lessons.reduce((sum, lesson) => sum + lesson.pageCount, 0);
  const totalVideos = lessons.reduce((sum, lesson) => sum + lesson.videos.length, 0);
  const taals = new Set(lessons.flatMap((lesson) => lesson.taal));
  const empty = lessons.length === 0;

  const view: HomeView = {
    empty,
    emptyBody: emptyBody(options),
    staff: options.staff,
    eyebrow: options.session ? 'Shared practice library' : 'Personal practice library',
    lede: `${plural(lessons.length, 'lesson')}, ${plural(totalPages, 'page')} of notation and ${plural(
      totalVideos,
      'video',
    )}. Search a taal, a bol, or a topic you remember.`,
    lessons: lessons.map((lesson) => ({
      id: lesson.id,
      number: String(lesson.number).padStart(2, '0'),
      title: lesson.title,
      titleHi: lesson.titleHi,
      meta: [
        lesson.taal.join(', ') || 'Unfiled',
        plural(lesson.pageCount, 'page'),
        lesson.videos.length ? plural(lesson.videos.length, 'video') : '',
        lesson.published === false ? 'draft' : '',
      ]
        .filter(Boolean)
        .join(' · '),
      href: options.lessonHref(lesson),
    })),
    totalLessons: lessons.length,
    totalPages,
    totalVideos,
    totalTaals: taals.size,
    taalLabel: taals.size === 1 ? 'taal' : 'taals',
    lessonCount: plural(lessons.length, 'lesson'),
    lastHref: last ? options.lessonHref(last) : '#/',
    lastLabel: last ? (last === latest ? 'Open latest lesson' : `Continue lesson ${last.number}`) : 'Open lesson',
    lastTitle: last?.title ?? '',
    focusSearch: options.focusSearch,
  };

  mountAlpinePage(container, 'home', view, homeTemplate);
}

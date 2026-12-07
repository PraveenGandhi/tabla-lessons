import { AdminUI } from './admin';
import { startFirebase, type FirebaseSession } from './firebase';
import { fetchLessons, loadLessonPageImages, subscribeLessons } from './firestore';
import { closePractice, openPractice } from './practice';
import { PdfViewer } from './pdf';
import type { Lesson, Library, Profile } from './types';
import { search } from './search';
import { renderLessonPage } from './pages/lesson';
import { renderHomePage } from './pages/home';
import { renderResultsPage } from './pages/results';
import { renderMessagePage } from './pages/message';
import { mountChrome, type ChromeStaffLink, type ChromeView } from './pages/chrome';
import { assetUrl, debounce, plural } from './util';
import { confirmDialog } from './ui';

const $ = <T extends Element = HTMLElement>(selector: string): T =>
  document.querySelector(selector) as T;

const main = $('#main');
const sidebar = $('#sidebar');
const scrim = $('#scrim');
const menuBtn = $('#menuBtn') as HTMLButtonElement;
const searchInput = $('#search') as HTMLInputElement;
const themeBtn = $('#themeBtn') as HTMLButtonElement;

type RouteKind = 'home' | 'lesson' | 'admin' | 'manage';
type Route = { kind: RouteKind; lessonId: string | null; page: number };

let library: Library = { generatedAt: '', lessons: [] };
let session: FirebaseSession | null = null;
let profile: Profile | null = null;
let adminUI: AdminUI | null = null;
let lessonsUnsub: (() => void) | null = null;
let query = '';
let taal = '';
let videosOnly = false;
let viewer: PdfViewer | null = null;
let renderedLessonId: string | null = null;
let route: Route = { kind: 'home', lessonId: null, page: 1 };

const THEME_KEY = 'tabla.theme';
const LAST_KEY = 'tabla.lastLesson';

/* ------------------------------------------------------------------ theme */

function applyTheme(theme: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = theme;
  themeBtn.title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
}

function initTheme(): void {
  const saved = localStorage.getItem(THEME_KEY);
  const preferred = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  applyTheme(saved === 'dark' || saved === 'light' ? saved : preferred);
  themeBtn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    localStorage.setItem(THEME_KEY, next);
  });
}

/* ------------------------------------------------------------- permissions */

function isAdmin(): boolean {
  return profile?.role === 'admin';
}

function isStaff(): boolean {
  return profile?.role === 'admin' || profile?.role === 'teacher';
}

/* ------------------------------------------------------------------ route */

function lessonById(id: string | null): Lesson | undefined {
  if (!id) return undefined;
  return (
    library.lessons.find((lesson) => lesson.id === id) ??
    library.lessons.find((lesson) => String(lesson.number) === id.replace(/^0+/, ''))
  );
}

function readRoute(): void {
  const hash = location.hash.replace(/^#/, '') || '/';
  const path = hash.split('?')[0];
  const params = new URLSearchParams(hash.split('?')[1] ?? '');
  const page = Math.max(1, Math.round(Number(params.get('page') ?? '1')) || 1);

  if (path === '/admin') {
    route = { kind: 'admin', lessonId: null, page: 1 };
    return;
  }
  if (path === '/manage') {
    route = { kind: 'manage', lessonId: null, page: 1 };
    return;
  }

  const match = path.match(/^\/lesson\/([^/]+)/);
  if (match) {
    const lesson = lessonById(decodeURIComponent(match[1]));
    if (!lesson) {
      route = { kind: 'home', lessonId: null, page: 1 };
      history.replaceState(null, '', '#/');
      return;
    }
    route = { kind: 'lesson', lessonId: lesson.id, page };
    return;
  }
  route = { kind: 'home', lessonId: null, page: 1 };
}

function guardRoute(): void {
  if ((route.kind === 'admin' && !isAdmin()) || (route.kind === 'manage' && !isStaff())) {
    route = { kind: 'home', lessonId: null, page: 1 };
    history.replaceState(null, '', '#/');
  }
}

function lessonHash(lesson: Lesson, page: number): string {
  return `#/lesson/${lesson.id}${page > 1 ? `?page=${page}` : ''}`;
}

/* ----------------------------------------------------------------- header */

function uniqueTaals(): string[] {
  return [...new Set(library.lessons.flatMap((lesson) => lesson.taal))].sort((a, b) =>
    a.localeCompare(b),
  );
}

function visibleLessons(): Lesson[] {
  const base = query ? search(library, query).hits.map((hit) => hit.lesson) : library.lessons;
  return base.filter(
    (lesson) => (!taal || lesson.taal.includes(taal)) && (!videosOnly || lesson.videos.length),
  );
}

function renderChrome(): void {
  const taals = uniqueTaals();
  if (taal && !taals.includes(taal)) taal = '';
  const lessons = visibleLessons();
  const totalLessons = library.lessons.length;
  const pages = library.lessons.reduce((sum, lesson) => sum + lesson.pageCount, 0);
  const videos = library.lessons.reduce((sum, lesson) => sum + lesson.videos.length, 0);

  const staffLinks: ChromeStaffLink[] = [];
  if (isStaff()) {
    staffLinks.push({
      href: '#/manage',
      label: 'Manage lessons',
      active: route.kind === 'manage',
    });
  }
  if (isAdmin()) {
    staffLinks.push({ href: '#/admin', label: 'People', active: route.kind === 'admin' });
  }

  let footerMuted = '';
  if (profile) {
    const access =
      profile.role === 'student'
        ? `access through lesson ${profile.access.maxLesson}`
        : 'all lessons';
    footerMuted = `${profile.role} · ${access}`;
  } else {
    const built = library.generatedAt
      ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(
          new Date(library.generatedAt),
        )
      : '';
    footerMuted = built ? `Indexed ${built}` : '';
  }

  const view: ChromeView = {
    staffLinks,
    taals,
    taal,
    videosOnly,
    lessonCount:
      lessons.length === totalLessons
        ? plural(lessons.length, 'lesson')
        : `${lessons.length} of ${totalLessons}`,
    empty: totalLessons ? 'No lesson matches these filters.' : 'No lessons available yet.',
    lessons: lessons.map((lesson) => ({
      id: lesson.id,
      href: lessonHash(lesson, 1),
      number: String(lesson.number).padStart(2, '0'),
      title: lesson.title,
      meta: [
        lesson.taal.join(', ') || 'Unfiled',
        plural(lesson.pageCount, 'page'),
        lesson.videos.length ? plural(lesson.videos.length, 'video') : '',
      ]
        .filter(Boolean)
        .join(' · '),
      active: lesson.id === route.lessonId,
      draft: lesson.published === false,
      hasVideo: lesson.videos.length > 0,
    })),
    footerCounts: `${plural(totalLessons, 'lesson')} · ${plural(pages, 'page')} · ${plural(videos, 'video')}`,
    footerMuted,
    hasUser: Boolean(profile),
    userLabel: profile ? `${profile.displayName || profile.email} · ${profile.role}` : '',
    userTitle: profile ? `${profile.email} — sign out` : '',
    setTaal: (value) => {
      taal = value;
      renderChrome();
      renderMain();
    },
    setVideos: (checked) => {
      videosOnly = checked;
      renderChrome();
      renderMain();
    },
    signOut: () => {
      void (async () => {
        if (!profile) return;
        const confirmed = await confirmDialog({
          kicker: 'Session',
          title: 'Sign out?',
          message: 'You can sign back in with the same Google account at any time.',
          confirmLabel: 'Sign out',
        });
        if (confirmed) await session?.signOut();
      })();
    },
  };

  mountChrome(sidebar, view);
}

/* -------------------------------------------------------------------- home */

function renderHome(): void {
  destroyViewer();
  disposeAdmin();

  renderHomePage(main, {
    library,
    profile,
    session: Boolean(session),
    staff: isStaff(),
    lastLesson:
      lessonById(localStorage.getItem(LAST_KEY)) ?? library.lessons[library.lessons.length - 1],
    lessonHref: (lesson) => lessonHash(lesson, 1),
    focusSearch: () => {
      searchInput.focus();
      searchInput.select();
    },
  });
}

/* ----------------------------------------------------------------- results */

function renderResults(): void {
  destroyViewer();
  disposeAdmin();
  renderResultsPage(main, {
    library,
    query,
    session: Boolean(session),
    lessonHref: (lesson, page) => lessonHash(lesson, page),
  });
}


/* ------------------------------------------------------------------ lesson */


function mountPdf(host: HTMLElement, lesson: Lesson): void {
  const initialPage = route.kind === 'lesson' && route.lessonId === lesson.id ? route.page : 1;
  host.innerHTML = '';
  viewer = new PdfViewer(host, {
    url: assetUrl(lesson.pdf),
    filename: `${lesson.id}.pdf`,
    pageCount: lesson.pageCount,
    initialPage,
    onPageChange: (page) => {
      route.page = page;
      if (route.kind === 'lesson' && lesson.id === route.lessonId) {
        history.replaceState(null, '', lessonHash(lesson, page));
      }
    },
  });
  void viewer.load();
}

function openPracticeFor(lesson: Lesson): void {
  if (lesson.source === 'firebase' && session) {
    openPractice(lesson, () => loadLessonPageImages(session!.db, lesson));
    return;
  }
  openPractice(lesson, async () =>
    (lesson.pageImages ?? []).map((src) => assetUrl(src)),
  );
}

function renderLesson(lesson: Lesson): void {
  renderedLessonId = lesson.id;
  localStorage.setItem(LAST_KEY, lesson.id);
  renderLessonPage(main, {
    lesson,
    library,
    profileEmail: profile?.email ?? '',
    staff: isStaff(),
    lessonHref: (item) => lessonHash(item, 1),
    onPractice: () => openPracticeFor(lesson),
    onMounted: () => {
      if (lesson.source !== 'firebase') mountPdf($('#pdfHost'), lesson);
    },
  });
}

/* -------------------------------------------------------------------- staff */

function disposeAdmin(): void {
  adminUI?.dispose();
  adminUI = null;
}

function denied(message: string): void {
  renderMessagePage(main, 'Not available', message, true);
}

function renderStaffPage(kind: 'admin' | 'manage'): void {
  destroyViewer();
  if (!session || !profile) {
    disposeAdmin();
    denied('This page is only available in the Firebase build.');
    return;
  }
  if (kind === 'admin' && !isAdmin()) {
    disposeAdmin();
    denied('Only the admin can manage people.');
    return;
  }
  if (kind === 'manage' && !isStaff()) {
    disposeAdmin();
    denied('Only the admin and teachers can manage lessons.');
    return;
  }

  disposeAdmin();
  adminUI = new AdminUI(main, session, () => library.lessons);
  if (kind === 'admin') {
    adminUI.renderPeople();
  } else {
    adminUI.renderManage().catch((error) => {
      console.error(error);
      denied(`Could not load the repository: ${(error as Error).message}`);
    });
  }
}

/* -------------------------------------------------------------------- main */

function destroyViewer(): void {
  viewer?.destroy();
  viewer = null;
  renderedLessonId = null;
}

function renderMain(): void {
  if (query) {
    renderResults();
    return;
  }

  if (route.kind === 'admin' || route.kind === 'manage') {
    renderStaffPage(route.kind);
    return;
  }

  disposeAdmin();
  const lesson = lessonById(route.lessonId);
  if (!lesson) {
    renderHome();
    return;
  }
  if (renderedLessonId === lesson.id) {
    viewer?.goTo(route.page);
    return;
  }
  destroyViewer();
  renderLesson(lesson);
}

function renderAll(): void {
  renderChrome();
  renderMain();
}

/* ---------------------------------------------------------------- updates */

function setLibrary(lessons: Lesson[]): void {
  const previous = library;
  library = { generatedAt: '', lessons };
  readRoute();
  guardRoute();
  renderChrome();

  if (query) {
    renderResults();
    return;
  }
  if (route.kind === 'admin' || route.kind === 'manage') {
    return;
  }
  if (route.kind === 'lesson') {
    const lesson = lessonById(route.lessonId);
    if (!lesson) {
      route = { kind: 'home', lessonId: null, page: 1 };
      history.replaceState(null, '', '#/');
      renderHome();
      return;
    }
    const old = previous.lessons.find((item) => item.id === lesson.id);
    const changed =
      !old ||
      old.updatedAt !== lesson.updatedAt ||
      old.published !== lesson.published ||
      old.driveUrl !== lesson.driveUrl;
    if (changed) {
      destroyViewer();
      renderLesson(lesson);
    } else {
      viewer?.goTo(route.page);
    }
    return;
  }
  renderHome();
}

/* ------------------------------------------------------------------ events */

function closeNav(): void {
  document.body.classList.remove('nav-open');
  menuBtn.setAttribute('aria-expanded', 'false');
  scrim.hidden = true;
}

function openNav(): void {
  document.body.classList.add('nav-open');
  menuBtn.setAttribute('aria-expanded', 'true');
  scrim.hidden = false;
}

function initEvents(): void {
  menuBtn.addEventListener('click', () => {
    if (document.body.classList.contains('nav-open')) closeNav();
    else openNav();
  });
  scrim.addEventListener('click', closeNav);

  window.addEventListener('hashchange', () => {
    closePractice();
    if (query) {
      query = '';
      searchInput.value = '';
    }
    readRoute();
    guardRoute();
    closeNav();
    renderAll();
  });

  document.addEventListener('click', (event) => {
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#/lesson"]');
    if (!link) return;
    closeNav();
    if (query) {
      query = '';
      searchInput.value = '';
      renderChrome();
    }
    // The hash may already be the target (e.g. searching from a lesson page).
    if (location.hash === link.getAttribute('href')) {
      readRoute();
      renderMain();
    }
  });

  const runSearch = debounce(() => {
    query = searchInput.value.trim();
    renderChrome();
    renderMain();
  }, 120);
  searchInput.addEventListener('input', runSearch);

  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      searchInput.value = '';
      query = '';
      renderChrome();
      renderMain();
      searchInput.blur();
    }
  });

  main.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const suggestion = target.closest<HTMLElement>('[data-query]');
    if (suggestion?.dataset.query) {
      searchInput.value = suggestion.dataset.query;
      query = suggestion.dataset.query;
      renderChrome();
      renderMain();
      searchInput.focus();
    }
  });

  document.addEventListener('keydown', (event) => {
    const typing =
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement ||
      event.target instanceof HTMLSelectElement;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
      return;
    }
    if (event.key === '/' && !typing) {
      event.preventDefault();
      searchInput.focus();
      return;
    }
    if (event.key === 'Escape' && document.body.classList.contains('nav-open')) {
      closeNav();
    }
  });
}

/* ------------------------------------------------------------------- boot */

function showError(title: string, message: string): void {
  renderMessagePage(main, title, message);
}

async function loadStaticLibrary(): Promise<void> {
  const response = await fetch(assetUrl('data/library.json'), { cache: 'no-cache' });
  if (!response.ok) throw new Error(`library.json returned ${response.status}`);
  library = (await response.json()) as Library;
}

async function boot(): Promise<void> {
  initTheme();
  document.title = 'Tabla Lessons';

  let firebaseSession: FirebaseSession | null = null;
  try {
    firebaseSession = await startFirebase();
  } catch (error) {
    console.error(error);
    showError('Firebase could not start', (error as Error).message);
    return;
  }

  if (firebaseSession) {
    session = firebaseSession;
    profile = session.profile;
    try {
      library = {
        generatedAt: '',
        lessons: await fetchLessons(session.db, profile),
      };
    } catch (error) {
      console.error(error);
      showError(
        'Could not load lessons',
        `Check that the Firestore rules and the composite index are deployed. ${(error as Error).message}`,
      );
      return;
    }

    readRoute();
    guardRoute();
    renderAll();
    initEvents();

    lessonsUnsub = subscribeLessons(
      session.db,
      profile,
      (lessons) => setLibrary(lessons),
      (error) => {
        console.error(error);
        showError('Could not refresh lessons', (error as Error).message);
      },
    );

    session.onProfileChange((next) => {
      if (!next) {
        location.reload();
        return;
      }
      if (next.status !== 'active') {
        location.reload();
        return;
      }
      if (!profile || next.role !== profile.role || next.access.maxLesson !== profile.access.maxLesson) {
        location.reload();
        return;
      }
      profile = next;
      renderChrome();
    });
    return;
  }

  try {
    await loadStaticLibrary();
  } catch (error) {
    console.error(error);
    showError(
      'Library not found',
      'Run `npm run index` to build public/data/library.json, then reload. When serving a static build, make sure the data/ folder was copied.',
    );
    return;
  }

  readRoute();
  guardRoute();
  renderAll();
  initEvents();
}

window.addEventListener('beforeunload', () => {
  lessonsUnsub?.();
  disposeAdmin();
});

void boot();

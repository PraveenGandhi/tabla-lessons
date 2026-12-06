import { AdminUI } from './admin';
import { startFirebase, type FirebaseSession } from './firebase';
import { fetchLessons, subscribeLessons } from './firestore';
import { driveId, drivePreviewUrl, youtubeId } from './media';
import { PdfViewer } from './pdf';
import { resultSummary, search, type SearchHit } from './search';
import type { Lesson, Library, Profile, Video } from './types';
import { assetUrl, debounce, escapeHtml, formatDate, plural } from './util';

const $ = <T extends Element = HTMLElement>(selector: string): T =>
  document.querySelector(selector) as T;

const main = $('#main');
const scrim = $('#scrim');
const menuBtn = $('#menuBtn') as HTMLButtonElement;
const searchInput = $('#search') as HTMLInputElement;
const lessonList = $('#lessonList');
const lessonCount = $('#lessonCount');
const filters = $('#filters');
const sidebarFoot = $('#sidebarFoot');
const staffNav = $('#staffNav');
const themeBtn = $('#themeBtn') as HTMLButtonElement;
const userBadge = $('#userBadge') as HTMLButtonElement;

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

function renderUser(): void {
  if (!profile) {
    userBadge.hidden = true;
    userBadge.onclick = null;
    return;
  }
  userBadge.hidden = false;
  userBadge.textContent = `${profile.displayName || profile.email} · ${profile.role}`;
  userBadge.title = `${profile.email} — sign out`;
  userBadge.onclick = () => {
    if (confirm('Sign out?')) void session?.signOut();
  };
}

function renderStaffNav(): void {
  if (!isStaff()) {
    staffNav.hidden = true;
    staffNav.innerHTML = '';
    return;
  }
  staffNav.hidden = false;
  staffNav.innerHTML = `
    <a class="${route.kind === 'manage' ? 'is-active' : ''}" href="#/manage">Manage lessons</a>
    ${isAdmin() ? `<a class="${route.kind === 'admin' ? 'is-active' : ''}" href="#/admin">People</a>` : ''}`;
}

/* --------------------------------------------------------------- filters */

function uniqueTaals(): string[] {
  return [...new Set(library.lessons.flatMap((lesson) => lesson.taal))].sort((a, b) => a.localeCompare(b));
}

function renderFilters(): void {
  const taals = uniqueTaals();
  if (taal && !taals.includes(taal)) taal = '';

  filters.innerHTML = `
    <label class="filter-select">
      <span>Taal</span>
      <select id="taalFilter">
        <option value="">All taals</option>
        ${taals.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('')}
      </select>
    </label>
    <label class="switch">
      <input type="checkbox" id="videosOnly" />
      <span>Only with video</span>
    </label>`;

  const select = $('#taalFilter') as HTMLSelectElement;
  select.value = taal;
  select.addEventListener('change', () => {
    taal = select.value;
    renderSidebar();
    renderMain();
  });

  const checkbox = $('#videosOnly') as HTMLInputElement;
  checkbox.checked = videosOnly;
  checkbox.addEventListener('change', () => {
    videosOnly = checkbox.checked;
    renderSidebar();
    renderMain();
  });
}

/* --------------------------------------------------------------- sidebar */

function visibleLessons(): Lesson[] {
  const base = query ? search(library, query).hits.map((hit) => hit.lesson) : library.lessons;
  return base.filter(
    (lesson) => (!taal || lesson.taal.includes(taal)) && (!videosOnly || lesson.videos.length),
  );
}

function renderSidebar(): void {
  const lessons = visibleLessons();
  lessonCount.textContent =
    lessons.length === library.lessons.length
      ? plural(lessons.length, 'lesson')
      : `${lessons.length} of ${library.lessons.length}`;

  if (!lessons.length) {
    lessonList.innerHTML = `<p class="empty-side">${
      library.lessons.length ? 'No lesson matches these filters.' : 'No lessons available yet.'
    }</p>`;
    return;
  }

  lessonList.innerHTML = lessons
    .map((lesson) => {
      const active = lesson.id === route.lessonId;
      const meta = [
        lesson.taal.join(', ') || 'Unfiled',
        plural(lesson.pageCount, 'page'),
        lesson.videos.length ? plural(lesson.videos.length, 'video') : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return `
        <a class="lesson-item${active ? ' is-active' : ''}" href="${lessonHash(lesson, 1)}">
          <span class="item-number">${String(lesson.number).padStart(2, '0')}</span>
          <span class="item-text">
            <span class="item-title">${escapeHtml(lesson.title)}</span>
            <span class="item-meta">${escapeHtml(meta)}</span>
          </span>
          ${lesson.published === false ? '<span class="draft-badge">draft</span>' : ''}
          ${lesson.videos.length ? '<span class="item-video" title="Has video" aria-label="Has video">▶</span>' : ''}
        </a>`;
    })
    .join('');

  const active = lessonList.querySelector('.lesson-item.is-active');
  active?.scrollIntoView({ block: 'nearest' });
}

function renderFooter(): void {
  const pages = library.lessons.reduce((sum, lesson) => sum + lesson.pageCount, 0);
  const videos = library.lessons.reduce((sum, lesson) => sum + lesson.videos.length, 0);
  const counts = `${plural(library.lessons.length, 'lesson')} · ${plural(pages, 'page')} · ${plural(videos, 'video')}`;

  if (profile) {
    const access =
      profile.role === 'student'
        ? `access through lesson ${profile.access.maxLesson}`
        : 'all lessons';
    sidebarFoot.innerHTML = `<span>${counts}</span><span class="foot-muted">${escapeHtml(profile.role)} · ${escapeHtml(access)}</span>`;
    return;
  }

  const built = library.generatedAt
    ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(
        new Date(library.generatedAt),
      )
    : '';
  sidebarFoot.innerHTML = `<span>${counts}</span>${
    built ? `<span class="foot-muted">Indexed ${escapeHtml(built)}</span>` : ''
  }`;
}

/* -------------------------------------------------------------------- home */

function lessonCard(lesson: Lesson): string {
  return `
    <a class="lesson-card" href="${lessonHash(lesson, 1)}">
      <span class="card-number">${String(lesson.number).padStart(2, '0')}</span>
      <span class="card-body">
        <span class="card-title">${escapeHtml(lesson.title)}</span>
        ${lesson.titleHi ? `<span class="card-hi">${escapeHtml(lesson.titleHi)}</span>` : ''}
        <span class="card-meta">${escapeHtml(
          [
            lesson.taal.join(', ') || 'Unfiled',
            plural(lesson.pageCount, 'page'),
            lesson.videos.length ? plural(lesson.videos.length, 'video') : '',
          ]
            .filter(Boolean)
            .join(' · '),
        )}${lesson.published === false ? ' · draft' : ''}</span>
      </span>
      <span class="card-arrow" aria-hidden="true">→</span>
    </a>`;
}

function renderHome(): void {
  destroyViewer();
  disposeAdmin();

  if (!library.lessons.length) {
    const body = session
      ? isStaff()
        ? `<p class="lede">The repository is empty. Upload the first PDF from <a href="#/manage">Manage lessons</a>.</p>`
        : profile?.role === 'student' && profile.access.maxLesson === 0
          ? `<p class="lede">Your account is approved. Your teacher has not set a lesson limit yet — ask them to share your first lessons.</p>`
          : `<p class="lede">Your teacher has not published a lesson yet. Check back shortly.</p>`
      : `<p class="lede">No lessons yet. Add a PDF with <code>npm run import -- &lt;file.pdf&gt;</code>, then run <code>npm run index</code>.</p>`;
    main.innerHTML = `
      <section class="home">
        <div class="hero">
          <p class="eyebrow">Practice library</p>
          <h1>Your lessons,<br /><em>ready to search.</em></h1>
          ${body}
          ${isStaff() ? '<div class="hero-actions"><a class="btn btn-primary" href="#/manage">Manage lessons</a></div>' : ''}
        </div>
      </section>`;
    return;
  }

  const pages = library.lessons.reduce((sum, lesson) => sum + lesson.pageCount, 0);
  const videos = library.lessons.reduce((sum, lesson) => sum + lesson.videos.length, 0);
  const taals = uniqueTaals();
  const latest = library.lessons[library.lessons.length - 1];
  const last = lessonById(localStorage.getItem(LAST_KEY)) ?? latest;

  main.innerHTML = `
    <section class="home">
      <div class="hero">
        <p class="eyebrow">${session ? 'Shared practice library' : 'Personal practice library'}</p>
        <h1>Every lesson,<br /><em>one search away.</em></h1>
        <p class="lede">
          ${plural(library.lessons.length, 'lesson')}, ${plural(pages, 'page')} of notation and
          ${plural(videos, 'video')}. Search a taal, a bol, or a topic you remember.
        </p>
        <div class="hero-actions">
          <a class="btn btn-primary" href="${lessonHash(last, 1)}">
            ${last === latest ? 'Open latest lesson' : `Continue lesson ${last.number}`}
            <span class="btn-sub">${escapeHtml(last.title)}</span>
          </a>
          <button class="btn" type="button" data-action="focus-search">Search the library <kbd>/</kbd></button>
          ${isStaff() ? '<a class="btn" href="#/manage">Manage lessons</a>' : ''}
        </div>
      </div>

      <div class="stats">
        <div class="stat"><strong>${library.lessons.length}</strong><span>lessons</span></div>
        <div class="stat"><strong>${pages}</strong><span>PDF pages</span></div>
        <div class="stat"><strong>${videos}</strong><span>videos</span></div>
        <div class="stat"><strong>${taals.length}</strong><span>${taals.length === 1 ? 'taal' : 'taals'}</span></div>
      </div>

      <div class="section-head">
        <h2>All lessons</h2>
        <span class="count">${plural(library.lessons.length, 'lesson')}</span>
      </div>
      <div class="lesson-cards">${library.lessons.map(lessonCard).join('')}</div>
    </section>`;
}

/* ----------------------------------------------------------------- results */

function renderResults(): void {
  destroyViewer();
  disposeAdmin();
  const { hits, total, pageMatches } = search(library, query);

  main.innerHTML = `
    <section class="results">
      <p class="eyebrow">Search</p>
      <h1 class="results-title">“${escapeHtml(query)}”</h1>
      <p class="lede">${resultSummary(total)} · ${plural(pageMatches, 'page')} with matching text${
        session ? ' · Drive previews open at the start' : ''
      }</p>
      ${
        hits.length
          ? `<ol class="result-list">${hits.map(resultCard).join('')}</ol>`
          : `<div class="empty-results">
               <p>Nothing matched. Try a shorter word, another spelling, or a taal name.</p>
               <p class="muted">Examples: <button type="button" class="link-btn" data-query="Kehrwa">Kehrwa</button>,
                 <button type="button" class="link-btn" data-query="तुकड़ा">तुकड़ा</button>,
                 <button type="button" class="link-btn" data-query="tihai">tihai</button>.</p>
             </div>`
      }
    </section>`;
}

function resultCard(hit: SearchHit): string {
  const lesson = hit.lesson;
  const meta = [
    lesson.taal.join(', ') || 'Unfiled',
    plural(lesson.pageCount, 'page'),
    lesson.videos.length ? plural(lesson.videos.length, 'video') : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const pages = hit.pages.length
    ? `<div class="result-pages">${hit.pages
        .map(
          (page) => `
          <a class="page-hit" href="${lessonHash(lesson, lesson.source === 'firebase' ? 1 : page.page)}">
            <span class="page-chip">p. ${page.page}</span>
            <span class="snippet">${page.html}</span>
          </a>`,
        )
        .join('')}</div>`
    : `<p class="result-note">Matched in the lesson title or notes.</p>`;
  return `
    <li class="result-card">
      <a class="result-head" href="${lessonHash(lesson, lesson.source === 'firebase' ? 1 : hit.pages[0]?.page ?? 1)}">
        <span class="result-num">#${lesson.number}</span>
        <span class="result-title">${escapeHtml(lesson.title)}${lesson.titleHi ? ` <span class="result-hi">${escapeHtml(lesson.titleHi)}</span>` : ''}</span>
        <span class="result-meta">${escapeHtml(meta)}</span>
      </a>
      ${pages}
    </li>`;
}

/* ------------------------------------------------------------------ lesson */

function videoMarkup(video: Video): string {
  const drive = driveId(video.src);
  const youtube = youtubeId(video.src);
  let body: string;

  if (drive) {
    body = `<iframe src="https://drive.google.com/file/d/${drive}/preview" title="${escapeHtml(video.title)}"
      loading="lazy" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
  } else if (youtube) {
    body = `<iframe src="https://www.youtube-nocookie.com/embed/${youtube}" title="${escapeHtml(video.title)}"
      loading="lazy" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
      allowfullscreen></iframe>`;
  } else if (/^https?:/i.test(video.src) && !/\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(video.src)) {
    body = `<a class="video-link" href="${escapeHtml(video.src)}" target="_blank" rel="noopener">Open video ↗</a>`;
  } else {
    body = `<video controls preload="metadata" playsinline src="${escapeHtml(assetUrl(video.src))}"></video>`;
  }

  return `
    <figure class="video-card">
      <div class="video-frame">${body}</div>
      <figcaption>${escapeHtml(video.title)}</figcaption>
    </figure>`;
}

function driveMarkup(lesson: Lesson): string {
  const preview = drivePreviewUrl(lesson.driveUrl ?? '');
  if (!preview) {
    return `<div class="pdf-loading is-error">No Google Drive file is linked yet.${
      isStaff() ? ' Add one in Manage lessons.' : ''
    }</div>`;
  }
  return `
    <div class="drive-card">
      <div class="drive-bar">
        <span>Google Drive</span>
        <a href="${escapeHtml(lesson.driveUrl ?? '')}" target="_blank" rel="noopener">Open in Drive ↗</a>
      </div>
      <div class="drive-frame">
        <iframe src="${escapeHtml(preview)}" title="${escapeHtml(lesson.title)}"
          loading="lazy" allow="autoplay; fullscreen" allowfullscreen></iframe>
      </div>
      <p class="drive-note">Drive sharing controls access.${
        profile?.email ? ` Make sure Google Drive is using ${escapeHtml(profile.email)}.` : ''
      } Page-level jumps are not available in this view.</p>
    </div>`;
}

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

function renderLesson(lesson: Lesson): void {
  renderedLessonId = lesson.id;
  localStorage.setItem(LAST_KEY, lesson.id);
  const index = library.lessons.findIndex((item) => item.id === lesson.id);
  const previous = index > 0 ? library.lessons[index - 1] : null;
  const next = index >= 0 && index < library.lessons.length - 1 ? library.lessons[index + 1] : null;
  const related = library.lessons.filter(
    (item) => item.id !== lesson.id && item.taal.some((name) => lesson.taal.includes(name)),
  );
  const hasDrive = lesson.videos.some((video) => driveId(video.src));

  const chips = [
    ...lesson.taal.map((name) => `<span class="chip chip-accent">${escapeHtml(name)}</span>`),
    ...lesson.topics.map((name) => `<span class="chip">${escapeHtml(name)}</span>`),
    ...lesson.tags.map((name) => `<span class="chip chip-quiet">${escapeHtml(name)}</span>`),
  ].join('');

  main.innerHTML = `
    <article class="lesson">
      <nav class="crumbs" aria-label="Breadcrumb">
        <a href="#/">All lessons</a><span aria-hidden="true">/</span><span>Lesson ${lesson.number}</span>
      </nav>

      <header class="lesson-head">
        <div class="lesson-kicker">
          Lesson ${String(lesson.number).padStart(2, '0')}
          ${lesson.date ? `<span class="dot">·</span> ${escapeHtml(formatDate(lesson.date))}` : ''}
          <span class="dot">·</span> ${plural(lesson.pageCount, 'page')}
          ${lesson.published === false ? '<span class="draft-badge">draft</span>' : ''}
        </div>
        <h1>
          ${escapeHtml(lesson.title)}
          ${lesson.titleHi ? `<span class="title-hi">${escapeHtml(lesson.titleHi)}</span>` : ''}
        </h1>
        ${lesson.summary ? `<p class="summary">${escapeHtml(lesson.summary)}</p>` : ''}
        ${chips ? `<div class="chips">${chips}</div>` : ''}
      </header>

      <div class="lesson-grid">
        <div class="lesson-primary">
          ${
            lesson.source === 'firebase'
              ? driveMarkup(lesson)
              : '<div id="pdfHost" class="pdf-host"></div>'
          }
          ${
            lesson.videos.length
              ? `<section class="videos">
                   <div class="section-head"><h2>Videos</h2><span class="count">${plural(lesson.videos.length, 'clip')}</span></div>
                   ${hasDrive ? '<p class="video-note">Drive clips are visible only to the Google accounts they are shared with.</p>' : ''}
                   <div class="video-grid">${lesson.videos.map(videoMarkup).join('')}</div>
                 </section>`
              : ''
          }
        </div>

        <aside class="rail">
          ${
            lesson.topics.length
              ? `<section class="rail-card">
                   <h2>In this lesson</h2>
                   <ul class="topic-list">${lesson.topics.map((topic) => `<li>${escapeHtml(topic)}</li>`).join('')}</ul>
                 </section>`
              : ''
          }
          ${
            lesson.notes
              ? `<section class="rail-card">
                   <h2>Practice notes</h2>
                   <p class="notes">${escapeHtml(lesson.notes)}</p>
                 </section>`
              : ''
          }
          ${
            related.length
              ? `<section class="rail-card">
                   <h2>More in ${escapeHtml(lesson.taal.join(', ') || 'this taal')}</h2>
                   <ul class="related-list">
                     ${related
                       .map(
                         (item) => `<li><a href="${lessonHash(item, 1)}">
                           <span class="related-num">${String(item.number).padStart(2, '0')}</span>
                           <span>${escapeHtml(item.title)}</span></a></li>`,
                       )
                       .join('')}
                   </ul>
                 </section>`
              : ''
          }
        </aside>
      </div>

      <nav class="lesson-pager" aria-label="Lesson navigation">
        ${
          previous
            ? `<a class="pager-link pager-prev" href="${lessonHash(previous, 1)}"><span>← Previous</span><strong>${escapeHtml(previous.title)}</strong></a>`
            : '<span></span>'
        }
        ${
          next
            ? `<a class="pager-link pager-next" href="${lessonHash(next, 1)}"><span>Next →</span><strong>${escapeHtml(next.title)}</strong></a>`
            : '<span></span>'
        }
      </nav>
    </article>`;

  if (lesson.source !== 'firebase') mountPdf($('#pdfHost'), lesson);
}

/* -------------------------------------------------------------------- staff */

function disposeAdmin(): void {
  adminUI?.dispose();
  adminUI = null;
}

function denied(message: string): void {
  main.innerHTML = `
    <section class="home">
      <div class="error-card">
        <h1>Not available</h1>
        <p>${escapeHtml(message)}</p>
        <p><a class="link-btn" href="#/">Back to the library</a></p>
      </div>
    </section>`;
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
  renderStaffNav();
  renderSidebar();
  renderMain();
}

/* ---------------------------------------------------------------- updates */

function setLibrary(lessons: Lesson[]): void {
  const previous = library;
  library = { generatedAt: '', lessons };
  readRoute();
  guardRoute();
  renderStaffNav();
  renderFilters();
  renderSidebar();
  renderFooter();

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
      renderSidebar();
    }
    // The hash may already be the target (e.g. searching from a lesson page).
    if (location.hash === link.getAttribute('href')) {
      readRoute();
      renderMain();
    }
  });

  const runSearch = debounce(() => {
    query = searchInput.value.trim();
    renderSidebar();
    renderMain();
  }, 120);
  searchInput.addEventListener('input', runSearch);

  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      searchInput.value = '';
      query = '';
      renderSidebar();
      renderMain();
      searchInput.blur();
    }
  });

  main.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
    if (action === 'focus-search') {
      searchInput.focus();
      searchInput.select();
      return;
    }
    const suggestion = target.closest<HTMLElement>('[data-query]');
    if (suggestion?.dataset.query) {
      searchInput.value = suggestion.dataset.query;
      query = suggestion.dataset.query;
      renderSidebar();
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
  main.innerHTML = `
    <section class="home">
      <div class="error-card">
        <h1>${escapeHtml(title)}</h1>
        <p>${escapeHtml(message)}</p>
      </div>
    </section>`;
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
    renderUser();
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
    renderFilters();
    renderAll();
    renderFooter();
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
      renderUser();
      renderStaffNav();
      renderFooter();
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
  renderFilters();
  renderAll();
  renderFooter();
  initEvents();
}

window.addEventListener('beforeunload', () => {
  lessonsUnsub?.();
  disposeAdmin();
});

void boot();

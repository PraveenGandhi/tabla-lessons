import { mountAlpinePage } from '../alpine';
import { driveId, drivePreviewUrl, youtubeId } from '../media';
import type { Lesson, Library, Video } from '../types';
import { assetUrl, escapeHtml, formatDate, plural } from '../util';
import lessonTemplate from './lesson.html?raw';

function videoFrame(video: Video): string {
  const drive = driveId(video.src);
  const youtube = youtubeId(video.src);
  if (drive) {
    return `<iframe src="https://drive.google.com/file/d/${drive}/preview" title="${escapeHtml(video.title)}"
      loading="lazy" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
  }
  if (youtube) {
    return `<iframe src="https://www.youtube-nocookie.com/embed/${youtube}" title="${escapeHtml(video.title)}"
      loading="lazy" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
      allowfullscreen></iframe>`;
  }
  if (/^https?:/i.test(video.src) && !/\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(video.src)) {
    return `<a class="video-link" href="${escapeHtml(video.src)}" target="_blank" rel="noopener">Open video ↗</a>`;
  }
  return `<video controls preload="metadata" playsinline src="${escapeHtml(assetUrl(video.src))}"></video>`;
}

function driveMarkup(lesson: Lesson, profileEmail: string, staff: boolean): string {
  const preview = drivePreviewUrl(lesson.driveUrl ?? '');
  if (!preview) {
    return `<div class="pdf-loading is-error">No Google Drive file is linked yet.${
      staff ? ' Add one in Manage lessons.' : ''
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
        profileEmail ? ` Make sure Google Drive is using ${escapeHtml(profileEmail)}.` : ''
      } Page-level jumps are not available in this view.</p>
    </div>`;
}

interface LessonLinkView {
  href: string;
  title: string;
}

interface LessonView {
  crumb: string;
  kicker: string;
  draft: boolean;
  title: string;
  titleHi: string;
  summary: string;
  chips: { label: string; className: string }[];
  isFirebase: boolean;
  driveHtml: string;
  hasVideos: boolean;
  hasDriveVideo: boolean;
  videoCount: string;
  videos: { title: string; frame: string }[];
  topics: string[];
  notes: string;
  related: { number: string; title: string; href: string }[];
  relatedTitle: string;
  previous: LessonLinkView | null;
  next: LessonLinkView | null;
  openPractice: () => void;
}

export interface LessonOptions {
  lesson: Lesson;
  library: Library;
  profileEmail: string;
  staff: boolean;
  lessonHref: (lesson: Lesson) => string;
  onPractice: () => void;
  onMounted?: () => void;
}

export function renderLessonPage(container: HTMLElement, options: LessonOptions): void {
  const { lesson, library } = options;
  const index = library.lessons.findIndex((item) => item.id === lesson.id);
  const previous = index > 0 ? library.lessons[index - 1] : null;
  const next = index >= 0 && index < library.lessons.length - 1 ? library.lessons[index + 1] : null;
  const related = library.lessons.filter(
    (item) => item.id !== lesson.id && item.taal.some((name) => lesson.taal.includes(name)),
  );
  const hasDriveVideo = lesson.videos.some((video) => driveId(video.src));
  const chips = [
    ...lesson.taal.map((name) => ({ label: name, className: 'chip chip-accent' })),
    ...lesson.topics.map((name) => ({ label: name, className: 'chip' })),
    ...lesson.tags.map((name) => ({ label: name, className: 'chip chip-quiet' })),
  ];
  const kicker = `Lesson ${String(lesson.number).padStart(2, '0')}${
    lesson.date ? ` · ${formatDate(lesson.date)}` : ''
  } · ${plural(lesson.pageCount, 'page')}`;

  const view: LessonView = {
    crumb: `Lesson ${lesson.number}`,
    kicker,
    draft: lesson.published === false,
    title: lesson.title,
    titleHi: lesson.titleHi,
    summary: lesson.summary,
    chips,
    isFirebase: lesson.source === 'firebase',
    driveHtml: driveMarkup(lesson, options.profileEmail, options.staff),
    hasVideos: lesson.videos.length > 0,
    hasDriveVideo,
    videoCount: plural(lesson.videos.length, 'clip'),
    videos: lesson.videos.map((video) => ({ title: video.title, frame: videoFrame(video) })),
    topics: lesson.topics,
    notes: lesson.notes,
    related: related.map((item) => ({
      number: String(item.number).padStart(2, '0'),
      title: item.title,
      href: options.lessonHref(item),
    })),
    relatedTitle: `More in ${lesson.taal.join(', ') || 'this taal'}`,
    previous: previous
      ? { href: options.lessonHref(previous), title: previous.title }
      : null,
    next: next ? { href: options.lessonHref(next), title: next.title } : null,
    openPractice: options.onPractice,
  };

  mountAlpinePage(container, 'lesson', view, lessonTemplate);
  options.onMounted?.();
}

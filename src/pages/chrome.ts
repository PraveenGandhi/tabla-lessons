import { Alpine, ensureAlpine } from '../alpine';
import sidebarTemplate from './sidebar.html?raw';

export interface ChromeStaffLink {
  href: string;
  label: string;
  active: boolean;
}

export interface ChromeLesson {
  id: string;
  href: string;
  number: string;
  title: string;
  meta: string;
  active: boolean;
  draft: boolean;
  hasVideo: boolean;
}

export interface ChromeView {
  staffLinks: ChromeStaffLink[];
  taals: string[];
  taal: string;
  videosOnly: boolean;
  lessonCount: string;
  empty: string;
  lessons: ChromeLesson[];
  footerCounts: string;
  footerMuted: string;
  hasUser: boolean;
  userLabel: string;
  userTitle: string;
  setTaal: (value: string) => void;
  setVideos: (checked: boolean) => void;
  signOut: () => void;
}

export function mountChrome(sidebar: HTMLElement, view: ChromeView): void {
  Alpine.store('chrome', view);
  sidebar.innerHTML = sidebarTemplate;
  ensureAlpine();
  Alpine.initTree(sidebar);
  requestAnimationFrame(() => {
    const select = sidebar.querySelector<HTMLSelectElement>('#taalFilter');
    if (select) select.value = view.taal;
    const videos = sidebar.querySelector<HTMLInputElement>('#videosOnly');
    if (videos) videos.checked = view.videosOnly;
    sidebar.querySelector('.lesson-item.is-active')?.scrollIntoView({ block: 'nearest' });
  });
}

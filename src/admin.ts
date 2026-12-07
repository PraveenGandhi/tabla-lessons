import { serverTimestamp } from 'firebase/firestore';
import { mountAlpinePage } from './alpine';
import { adminConsoleUrl } from './config';
import Quill from 'quill';
import 'quill/dist/quill.snow.css';
import type { FirebaseSession } from './firebase';
import {
  deleteLesson,
  fetchLessons,
  patchLesson,
  saveLesson,
  subscribeUsers,
  updateProfileFields,
} from './firestore';
import { driveId, parseVideoLines, videosText } from './media';
import { extractPdfPages } from './pdf';
import { plainTextToHtml, richHtmlToText, sanitizeRichHtml } from './rich';
import type { Lesson, Profile, Role } from './types';
import { escapeHtml, plural } from './util';
import { confirmDialog, promptDialog, showToast } from './ui';
import peopleTemplate from './pages/admin-people.html?raw';
import manageTemplate from './pages/admin-manage.html?raw';

const RICH_TOOLBAR = [
  [{ header: [1, 2, 3, false] }],
  ['bold', 'italic', 'underline', 'strike'],
  [{ list: 'ordered' }, { list: 'bullet' }],
  [{ align: [] }],
  [{ size: ['small', false, 'large', 'huge'] }],
  ['clean'],
];

const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  teacher: 'Teacher',
  student: 'Student',
};

function splitList(value: FormDataEntryValue | null): string[] {
  return String(value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function padId(number: number): string {
  return String(number).padStart(4, '0');
}


export class AdminUI {
  private usersUnsub: (() => void) | null = null;
  private users: Profile[] = [];
  private lessons: Lesson[] = [];
  private editingId: string | null | undefined = undefined;
  private busy = false;
  private quill: Quill | null = null;
  private richPages: string[] = [];
  private richIndex = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly session: FirebaseSession,
    private readonly getStaffLessons: () => Lesson[],
  ) {}

  dispose(): void {
    this.usersUnsub?.();
    this.usersUnsub = null;
    this.quill = null;
    this.richPages = [];
    this.richIndex = 0;
    this.root.onclick = null;
    this.root.onchange = null;
    this.root.onsubmit = null;
  }

  /* ------------------------------------------------------------------ people */

  renderPeople(): void {
    this.dispose();
    this.root.innerHTML = `<section class="admin"><p class="muted">Loading accounts…</p></section>`;
    this.usersUnsub = subscribeUsers(
      this.session.db,
      (users) => {
        this.users = users;
        this.paintPeople();
      },
      (error) => {
        console.error(error);
        this.root.innerHTML = `<section class="admin"><div class="error-card"><h1>Could not load accounts</h1><p>${escapeHtml(error.message)}</p></div></section>`;
      },
    );
    this.root.onclick = (event) => void this.onPeopleClick(event);
    this.root.onchange = (event) => void this.onPeopleChange(event);
  }

  private paintPeople(): void {
    const pending = this.users.filter((user) => user.status === 'pending');
    const sorted = [...this.users].sort((a, b) => {
      if (a.status === 'pending' && b.status !== 'pending') return -1;
      if (b.status === 'pending' && a.status !== 'pending') return 1;
      return a.displayName.localeCompare(b.displayName);
    });
    const published = this.getStaffLessons().filter((lesson) => lesson.published !== false);
    const defaultAccess = published.length ? Math.max(...published.map((lesson) => lesson.number)) : 0;
    const roleOptions = (Object.keys(ROLE_LABELS) as Role[]).map((role) => ({
      value: role,
      label: ROLE_LABELS[role],
    }));
    const view = {
      pending: pending.map((user) => this.personView(user, roleOptions)),
      users: sorted.map((user) => this.personView(user, roleOptions)),
      pendingCount: plural(pending.length, 'request'),
      accountCount: plural(this.users.length, 'account'),
      defaultAccess,
    };
    mountAlpinePage(this.root, 'people', view, peopleTemplate);
  }

  private personView(
    user: Profile,
    roleOptions: { value: string; label: string }[],
  ) {
    return {
      uid: user.uid,
      name: user.displayName || user.email || 'Unnamed',
      email: user.email,
      role: user.role,
      status: user.status,
      statusLabel: user.status,
      statusClass: `status-badge status-${user.status}`,
      self: user.uid === this.session.profile.uid,
      accessLabel: user.role === 'student' ? `through lesson ${user.access.maxLesson}` : 'all lessons',
      maxLesson: user.access.maxLesson,
      roleOptions,
    };
  }

  private async onPeopleChange(event: Event): Promise<void> {
    const select = (event.target as HTMLElement).closest<HTMLSelectElement>('select[data-admin="role"]');
    if (!select) return;
    const uid = select.dataset.uid;
    const user = this.users.find((item) => item.uid === uid);
    if (!uid || !user) return;
    const role = select.value as Role;
    if (role === user.role) return;

    const name = user.displayName || user.email;
    const confirmed = await confirmDialog({
      kicker: 'People',
      title: `Change ${name} to ${ROLE_LABELS[role]}?`,
      message: 'This changes what they can see and manage in the app.',
      confirmLabel: `Change to ${ROLE_LABELS[role]}`,
      tone: role === 'admin' ? 'danger' : 'default',
    });
    if (!confirmed) {
      select.value = user.role;
      return;
    }
    try {
      await updateProfileFields(this.session.db, uid, { role });
      showToast(`${name} is now ${ROLE_LABELS[role]}.`, 'success');
    } catch (error) {
      console.error(error);
      select.value = user.role;
      showToast(`Could not change the role: ${(error as Error).message}`, 'error');
    }
  }

  private async onPeopleClick(event: MouseEvent): Promise<void> {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-admin]');
    if (!target) return;
    const action = target.dataset.admin;
    const uid = target.dataset.uid;
    if (action === 'sharing') {
      window.open(`${adminConsoleUrl()}/admin/sharing`, '_blank', 'noopener');
      return;
    }
    if (action === 'refresh') {
      this.renderPeople();
      return;
    }
    if (!uid) return;

    const user = this.users.find((item) => item.uid === uid);
    if (!user) return;
    const name = user.displayName || user.email;

    try {
      if (action === 'approve') {
        const value = await promptDialog({
          kicker: 'Pending student',
          title: `Approve ${name}?`,
          message: 'They will be able to open lessons up to this number.',
          confirmLabel: 'Approve',
          field: {
            label: 'Highest lesson number',
            type: 'number',
            value: target.dataset.default || '1',
            min: 0,
          },
        });
        if (value == null) return;
        const maxLesson = Number(value);
        if (!Number.isFinite(maxLesson) || maxLesson < 0) {
          showToast('Enter a lesson number, 0 or greater.', 'error');
          return;
        }
        await updateProfileFields(this.session.db, uid, {
          status: 'active',
          access: { maxLesson: Math.floor(maxLesson) },
          approvedAt: serverTimestamp(),
          approvedBy: this.session.profile.uid,
        });
        showToast(`${name} approved through lesson ${Math.floor(maxLesson)}.`, 'success');
      } else if (action === 'reject') {
        const confirmed = await confirmDialog({
          kicker: 'Pending student',
          title: `Reject ${name}?`,
          message: 'They will not be able to open lessons. You can approve them later.',
          confirmLabel: 'Reject',
          tone: 'danger',
        });
        if (!confirmed) return;
        await updateProfileFields(this.session.db, uid, { status: 'rejected' });
        showToast(`${name} rejected.`, 'success');
      } else if (action === 'access') {
        const value = await promptDialog({
          kicker: 'Lesson access',
          title: `Set access for ${name}`,
          message: 'This is the highest lesson number they can read.',
          confirmLabel: 'Save access',
          field: {
            label: 'Highest lesson number',
            type: 'number',
            value: target.dataset.default || '0',
            min: 0,
          },
        });
        if (value == null) return;
        const maxLesson = Number(value);
        if (!Number.isFinite(maxLesson) || maxLesson < 0) {
          showToast('Enter a lesson number, 0 or greater.', 'error');
          return;
        }
        await updateProfileFields(this.session.db, uid, {
          access: { maxLesson: Math.floor(maxLesson) },
        });
        showToast(`${name} can read through lesson ${Math.floor(maxLesson)}.`, 'success');
      } else if (action === 'suspend') {
        const confirmed = await confirmDialog({
          kicker: 'Student access',
          title: `Suspend ${name}?`,
          message: 'They will be blocked from the app until reactivated. Drive shares must be removed separately.',
          confirmLabel: 'Suspend',
          tone: 'danger',
        });
        if (!confirmed) return;
        await updateProfileFields(this.session.db, uid, { status: 'suspended' });
        showToast(`${name} suspended.`, 'success');
      } else if (action === 'activate') {
        await updateProfileFields(this.session.db, uid, { status: 'active' });
        showToast(`${name} reactivated.`, 'success');
      }
    } catch (error) {
      console.error(error);
      showToast(`Could not update ${name}: ${(error as Error).message}`, 'error');
    }
  }

  /* ----------------------------------------------------------------- lessons */

  async renderManage(): Promise<void> {
    this.dispose();
    this.lessons = await fetchLessons(this.session.db, this.session.profile);
    if (this.editingId === undefined) this.editingId = undefined;
    this.paintManage();
    this.root.onclick = (event) => void this.onManageClick(event);
    this.root.onsubmit = (event) => void this.onManageSubmit(event);
  }

  private async refreshManage(): Promise<void> {
    this.lessons = await fetchLessons(this.session.db, this.session.profile);
    this.paintManage();
  }

  private paintManage(): void {
    const editing =
      this.editingId === null
        ? null
        : this.lessons.find((lesson) => lesson.id === this.editingId) ?? null;
    const showEditor = this.editingId !== undefined;
    const editor = {
      id: editing?.id ?? '',
      number: editing?.number ?? '',
      date: editing?.date ?? '',
      title: editing?.title ?? '',
      titleHi: editing?.titleHi ?? '',
      taal: editing?.taal.join(', ') ?? '',
      topics: editing?.topics.join(', ') ?? '',
      tags: editing?.tags.join(', ') ?? '',
      keywords: editing?.keywords.join(', ') ?? '',
      aka: editing?.aka.join(', ') ?? '',
      summary: editing?.summary ?? '',
      notes: editing?.notes ?? '',
      driveUrl: editing?.driveUrl ?? '',
      videos: videosText(editing?.videos ?? []),
      published: editing ? editing.published !== false : true,
    };
    const lessons = this.lessons.map((lesson) => ({
      id: lesson.id,
      number: String(lesson.number).padStart(2, '0'),
      title: lesson.title,
      draft: lesson.published === false,
      pageLabel: plural(lesson.pageCount, 'page'),
      driveLabel: lesson.driveUrl ? 'Drive linked' : 'no Drive link',
      videoLabel: plural(lesson.videos.length, 'video'),
      publishLabel: lesson.published === false ? 'Publish' : 'Unpublish',
    }));
    mountAlpinePage(this.root, 'manage', {
      showEditor,
      editing: editing !== null,
      editor,
      lessons,
      count: plural(this.lessons.length, 'lesson'),
    }, manageTemplate);
    if (showEditor) this.initRichEditor(editing);
  }

  private initRichEditor(lesson: Lesson | null): void {
    const editor = this.root.querySelector<HTMLElement>('[data-rich-editor]');
    if (!editor) return;

    this.quill = null;
    this.richIndex = 0;
    const source = lesson?.practicePages?.length
      ? lesson.practicePages
      : (lesson?.pages ?? []).map(plainTextToHtml);
    this.richPages = source.length ? source : ['<p><br></p>'];

    this.quill = new Quill(editor, {
      theme: 'snow',
      modules: { toolbar: RICH_TOOLBAR },
      placeholder: 'Clean up the extracted lesson text…',
    });
    this.quill.on('text-change', () => {
      if (this.quill) this.richPages[this.richIndex] = this.quill.root.innerHTML;
    });

    this.root.querySelectorAll<HTMLButtonElement>('.ql-toolbar button').forEach((button) => {
      button.type = 'button';
    });

    const tabs = this.root.querySelector<HTMLElement>('[data-rich-pages]');
    tabs?.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-rich-page]');
      if (!button) return;
      const index = Number(button.dataset.richPage);
      if (Number.isInteger(index)) this.loadRichPage(index);
    });

    this.root.querySelector('[data-rich-add]')?.addEventListener('click', () => {
      this.syncRich();
      this.richPages.push('<p><br></p>');
      this.loadRichPage(this.richPages.length - 1);
    });
    this.root.querySelector('[data-rich-remove]')?.addEventListener('click', () => {
      if (this.richPages.length <= 1) return;
      this.syncRich();
      this.richPages.splice(this.richIndex, 1);
      this.loadRichPage(Math.min(this.richIndex, this.richPages.length - 1));
    });

    this.loadRichPage(0, false);
  }

  private syncRich(): void {
    if (this.quill) this.richPages[this.richIndex] = this.quill.root.innerHTML;
  }

  private loadRichPage(index: number, sync = true): void {
    if (sync) this.syncRich();
    this.richIndex = Math.max(0, Math.min(index, this.richPages.length - 1));
    this.quill?.clipboard.dangerouslyPasteHTML(
      this.richPages[this.richIndex] || '<p><br></p>',
      'silent',
    );
    this.renderRichTabs();
  }

  private renderRichTabs(): void {
    const tabs = this.root.querySelector<HTMLElement>('[data-rich-pages]');
    if (!tabs) return;
    tabs.innerHTML = this.richPages
      .map(
        (_, index) =>
          `<button class="rich-page-tab${index === this.richIndex ? ' is-active' : ''}" type="button" data-rich-page="${index}">Page ${index + 1}</button>`,
      )
      .join('');
  }

  private async onManageClick(event: MouseEvent): Promise<void> {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-admin]');
    if (!target) return;
    const action = target.dataset.admin;

    if (action === 'new') {
      this.editingId = null;
      this.paintManage();
      this.root.querySelector<HTMLInputElement>('input[name="title"]')?.focus();
    } else if (action === 'edit') {
      this.editingId = target.dataset.id ?? null;
      this.paintManage();
      this.root.querySelector('form')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    } else if (action === 'cancel') {
      this.editingId = undefined;
      this.paintManage();
    } else if (action === 'publish') {
      const id = target.dataset.id;
      const lesson = this.lessons.find((item) => item.id === id);
      if (!id || !lesson) return;
      if (lesson.published === false && !lesson.driveUrl) {
        showToast('Add a Google Drive file link before publishing this lesson.', 'error');
        return;
      }
      try {
        await patchLesson(this.session.db, id, {
          published: lesson.published === false,
          updatedAt: serverTimestamp(),
          updatedBy: this.session.profile.uid,
        });
        await this.refreshManage();
        showToast(
          lesson.published === false
            ? `Published lesson ${lesson.number}.`
            : `Unpublished lesson ${lesson.number}.`,
          'success',
        );
      } catch (error) {
        console.error(error);
        showToast((error as Error).message, 'error');
      }
    } else if (action === 'delete') {
      const id = target.dataset.id;
      const lesson = this.lessons.find((item) => item.id === id);
      if (!id || !lesson) return;
      const confirmed = await confirmDialog({
        kicker: 'Delete lesson',
        title: `Delete lesson ${lesson.number}?`,
        message: `${lesson.title} and its links will be removed from the app. This cannot be undone.`,
        confirmLabel: 'Delete lesson',
        tone: 'danger',
      });
      if (!confirmed) return;
      try {
        await deleteLesson(this.session.db, id);
        if (this.editingId === id) this.editingId = undefined;
        await this.refreshManage();
        showToast(`Deleted lesson ${lesson.number}.`, 'success');
      } catch (error) {
        console.error(error);
        showToast((error as Error).message, 'error');
      }
    }
  }

  private async onManageSubmit(event: SubmitEvent): Promise<void> {
    const form = event.target as HTMLFormElement;
    if (form.id !== 'lessonForm') return;
    event.preventDefault();
    if (this.busy) return;
    this.syncRich();


    const errorNode = form.querySelector<HTMLElement>('#editorError');
    const showError = (message: string) => {
      if (!errorNode) return;
      errorNode.hidden = false;
      errorNode.textContent = message;
    };
    errorNode?.setAttribute('hidden', '');
    if (errorNode) errorNode.hidden = true;

    const data = new FormData(form);
    const number = Number(data.get('number'));
    const title = String(data.get('title') ?? '').trim();
    if (!Number.isInteger(number) || number < 0) return showError('Enter a valid lesson number.');
    if (!title) return showError('A title is required.');

    const editing = this.editingId ?? null;
    const existing = editing ? this.lessons.find((lesson) => lesson.id === editing) : null;
    const lessonId = existing?.id ?? padId(number);
    if (!existing && this.lessons.some((lesson) => lesson.id === lessonId)) {
      return showError(`Lesson ${number} already exists.`);
    }

    const driveUrl = String(data.get('driveUrl') ?? '').trim();
    if (!driveUrl) return showError('Paste the Google Drive file link.');
    if (!driveId(driveUrl)) return showError('That does not look like a Google Drive file link.');

    const fileInput = form.querySelector<HTMLInputElement>('input[name="pdf"]');
    const file = fileInput?.files?.[0] ?? null;

    let pageCount: number;
    let pages: string[];
    let practicePages: string[] = [];

    if (file) {
      if (file.size > 15 * 1024 * 1024) return showError('PDF is larger than 15 MB.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      try {
        const extracted = await extractPdfPages(bytes);
        pageCount = extracted.pageCount;
        pages = extracted.pages;
        practicePages = pages.map(plainTextToHtml);
      } catch {
        return showError('Could not read this PDF. Try another file.');
      }
    } else {
      const rawRich = this.richPages.length
        ? this.richPages
        : existing?.practicePages?.length
          ? existing.practicePages
          : (existing?.pages ?? []).map(plainTextToHtml);
      practicePages = (rawRich.length ? rawRich : ['<p><br></p>']).map(sanitizeRichHtml);
      pages = practicePages.map(richHtmlToText);
      pageCount = existing?.pageCount ?? practicePages.length;
    }

    if (JSON.stringify(practicePages).length > 700_000) {
      return showError('The practice text is too long to store in one lesson document.');
    }

    this.busy = true;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (submit) {
      submit.disabled = true;
      submit.textContent = 'Saving…';
    }

    try {
      const payload: Record<string, unknown> = {
        number,
        title,
        titleHi: String(data.get('titleHi') ?? '').trim(),
        date: String(data.get('date') ?? '').trim(),
        taal: splitList(data.get('taal')),
        topics: splitList(data.get('topics')),
        tags: splitList(data.get('tags')),
        keywords: splitList(data.get('keywords')),
        aka: splitList(data.get('aka')),
        summary: String(data.get('summary') ?? '').trim(),
        notes: String(data.get('notes') ?? '').trim(),
        published: data.get('published') === 'on',
        videos: parseVideoLines(String(data.get('videos') ?? '')),
        driveUrl,
        pageCount,
        pages,
        practicePages,
        updatedAt: serverTimestamp(),
        updatedBy: this.session.profile.uid,
      };

      await saveLesson(this.session.db, lessonId, payload);
      this.editingId = undefined;
      await this.refreshManage();
    } catch (error) {
      console.error(error);
      showError((error as Error).message);
    } finally {
      this.busy = false;
      if (submit) {
        submit.disabled = false;
        submit.textContent = editing ? 'Save lesson' : 'Create lesson';
      }
    }
  }
}

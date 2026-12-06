import { serverTimestamp } from 'firebase/firestore';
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
import type { Lesson, Profile, Role } from './types';
import { escapeHtml, plural } from './util';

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

function statusBadge(profile: Profile): string {
  return `<span class="status-badge status-${profile.status}">${profile.status}</span>`;
}

export class AdminUI {
  private usersUnsub: (() => void) | null = null;
  private users: Profile[] = [];
  private lessons: Lesson[] = [];
  private editingId: string | null | undefined = undefined;
  private busy = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly session: FirebaseSession,
    private readonly getStaffLessons: () => Lesson[],
  ) {}

  dispose(): void {
    this.usersUnsub?.();
    this.usersUnsub = null;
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

    this.root.innerHTML = `
      <section class="admin">
        <header class="admin-head">
          <div>
            <p class="eyebrow">Admin</p>
            <h1>People</h1>
            <p class="lede">Approve new students, set how far they can read, and manage roles.</p>
          </div>
          <button class="btn" type="button" data-admin="refresh">Refresh</button>
        </header>

        <section class="admin-card">
          <div class="section-head">
            <h2>Pending approvals</h2>
            <span class="count">${plural(pending.length, 'request')}</span>
          </div>
          ${
            pending.length
              ? `<div class="pending-list">${pending
                  .map(
                    (user) => `
                  <article class="pending-card">
                    <div>
                      <strong>${escapeHtml(user.displayName || user.email)}</strong>
                      <p class="muted">${escapeHtml(user.email)}</p>
                    </div>
                    <div class="pending-actions">
                      <button class="btn btn-primary" type="button" data-admin="approve" data-uid="${user.uid}" data-default="${defaultAccess}">Approve</button>
                      <button class="btn" type="button" data-admin="reject" data-uid="${user.uid}">Reject</button>
                    </div>
                  </article>`,
                  )
                  .join('')}</div>`
              : `<p class="muted empty-admin">No pending requests.</p>`
          }
        </section>

        <section class="admin-card">
          <div class="section-head">
            <h2>All accounts</h2>
            <span class="count">${plural(this.users.length, 'account')}</span>
          </div>
          <div class="people-table">
            <div class="people-row people-head">
              <span>Account</span><span>Role</span><span>Status</span><span>Access</span><span></span>
            </div>
            ${sorted
              .map((user) => {
                const self = user.uid === this.session.profile.uid;
                return `
                <div class="people-row${self ? ' is-self' : ''}">
                  <span class="people-id">
                    <strong>${escapeHtml(user.displayName || 'Unnamed')}</strong>
                    <small>${escapeHtml(user.email)}</small>
                  </span>
                  <span>
                    <select class="role-select" data-admin="role" data-uid="${user.uid}" ${self ? 'disabled' : ''} aria-label="Role for ${escapeHtml(user.email)}">
                      ${(Object.keys(ROLE_LABELS) as Role[])
                        .map((role) => `<option value="${role}" ${user.role === role ? 'selected' : ''}>${ROLE_LABELS[role]}</option>`)
                        .join('')}
                    </select>
                  </span>
                  <span>${statusBadge(user)}</span>
                  <span class="access-cell">${user.role === 'student' ? `through lesson ${user.access.maxLesson}` : 'all lessons'}</span>
                  <span class="row-actions">
                    <button class="link-btn" type="button" data-admin="access" data-uid="${user.uid}" data-default="${user.access.maxLesson}">Set access</button>
                    ${
                      self
                        ? ''
                        : user.status === 'active'
                          ? `<button class="link-btn danger" type="button" data-admin="suspend" data-uid="${user.uid}">Suspend</button>`
                          : `<button class="link-btn" type="button" data-admin="activate" data-uid="${user.uid}">Activate</button>`
                    }
                  </span>
                </div>`;
              })
              .join('')}
          </div>
        </section>
      </section>`;
  }

  private async onPeopleChange(event: Event): Promise<void> {
    const select = (event.target as HTMLElement).closest<HTMLSelectElement>('select[data-admin="role"]');
    if (!select) return;
    const uid = select.dataset.uid;
    const user = this.users.find((item) => item.uid === uid);
    if (!uid || !user) return;
    const role = select.value as Role;
    if (role === user.role) return;
    if (!window.confirm(`Change ${user.email} to ${ROLE_LABELS[role]}?`)) {
      select.value = user.role;
      return;
    }
    try {
      await updateProfileFields(this.session.db, uid, { role });
    } catch (error) {
      console.error(error);
      select.value = user.role;
      window.alert(`Could not change the role: ${(error as Error).message}`);
    }
  }

  private async onPeopleClick(event: MouseEvent): Promise<void> {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-admin]');
    if (!target) return;
    const action = target.dataset.admin;
    const uid = target.dataset.uid;
    if (action === 'refresh') {
      this.renderPeople();
      return;
    }
    if (!uid) return;

    const user = this.users.find((item) => item.uid === uid);
    if (!user) return;

    try {
      if (action === 'approve') {
        const value = window.prompt(
          `Approve ${user.email}.\nAccess through which lesson number?`,
          target.dataset.default || '1',
        );
        if (value == null) return;
        const maxLesson = Number(value);
        if (!Number.isFinite(maxLesson) || maxLesson < 0) {
          window.alert('Enter a lesson number, 0 or greater.');
          return;
        }
        await updateProfileFields(this.session.db, uid, {
          status: 'active',
          access: { maxLesson: Math.floor(maxLesson) },
          approvedAt: serverTimestamp(),
          approvedBy: this.session.profile.uid,
        });
      } else if (action === 'reject') {
        if (!window.confirm(`Reject ${user.email}? They will not be able to open lessons.`)) return;
        await updateProfileFields(this.session.db, uid, { status: 'rejected' });
      } else if (action === 'access') {
        const value = window.prompt(
          `How far can ${user.email} read? Set the highest lesson number.`,
          target.dataset.default || '0',
        );
        if (value == null) return;
        const maxLesson = Number(value);
        if (!Number.isFinite(maxLesson) || maxLesson < 0) {
          window.alert('Enter a lesson number, 0 or greater.');
          return;
        }
        await updateProfileFields(this.session.db, uid, {
          access: { maxLesson: Math.floor(maxLesson) },
        });
      } else if (action === 'suspend') {
        if (!window.confirm(`Suspend ${user.email}?`)) return;
        await updateProfileFields(this.session.db, uid, { status: 'suspended' });
      } else if (action === 'activate') {
        await updateProfileFields(this.session.db, uid, { status: 'active' });
      }
    } catch (error) {
      console.error(error);
      window.alert(`Could not update ${user.email}: ${(error as Error).message}`);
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

    this.root.innerHTML = `
      <section class="admin">
        <header class="admin-head">
          <div>
            <p class="eyebrow">Teacher tools</p>
            <h1>Lessons</h1>
            <p class="lede">Link a Google Drive PDF, write the metadata, and publish when it is ready.</p>
          </div>
          <button class="btn btn-primary" type="button" data-admin="new">New lesson</button>
        </header>

        ${showEditor ? this.editorHtml(editing) : ''}

        <section class="admin-card">
          <div class="section-head">
            <h2>Repository</h2>
            <span class="count">${plural(this.lessons.length, 'lesson')}</span>
          </div>
          ${
            this.lessons.length
              ? `<div class="manage-list">${this.lessons
                  .map(
                    (lesson) => `
                  <article class="manage-row">
                    <span class="manage-num">${String(lesson.number).padStart(2, '0')}</span>
                    <span class="manage-main">
                      <strong>${escapeHtml(lesson.title)}</strong>
                      <small>
                        ${lesson.published === false ? '<span class="draft-badge">draft</span>' : 'published'}
                        · ${plural(lesson.pageCount, 'page')}
                        · ${lesson.driveUrl ? 'Drive linked' : 'no Drive link'}
                        · ${plural(lesson.videos.length, 'video')}
                      </small>
                    </span>
                    <span class="manage-actions">
                      <button class="link-btn" type="button" data-admin="edit" data-id="${lesson.id}">Edit</button>
                      <button class="link-btn" type="button" data-admin="publish" data-id="${lesson.id}">${lesson.published === false ? 'Publish' : 'Unpublish'}</button>
                      <button class="link-btn danger" type="button" data-admin="delete" data-id="${lesson.id}">Delete</button>
                    </span>
                  </article>`,
                  )
                  .join('')}</div>`
              : `<p class="muted empty-admin">No lessons yet. Create the first one.</p>`
          }
        </section>
      </section>`;
  }

  private editorHtml(lesson: Lesson | null): string {
    const editing = lesson !== null;
    return `
      <form id="lessonForm" class="lesson-editor admin-card" data-id="${lesson?.id ?? ''}">
        <div class="section-head">
          <h2>${editing ? `Edit lesson ${lesson.number}` : 'New lesson'}</h2>
          <button class="link-btn" type="button" data-admin="cancel">Cancel</button>
        </div>

        <div class="form-grid">
          <label class="form-field"><span>Number</span>
            <input name="number" type="number" min="0" step="1" required value="${lesson?.number ?? ''}" />
          </label>
          <label class="form-field"><span>Date</span>
            <input name="date" type="date" value="${escapeHtml(lesson?.date ?? '')}" />
          </label>
          <label class="form-field span-2"><span>Title</span>
            <input name="title" type="text" required value="${escapeHtml(lesson?.title ?? '')}" />
          </label>
          <label class="form-field"><span>Hindi title</span>
            <input name="titleHi" type="text" value="${escapeHtml(lesson?.titleHi ?? '')}" />
          </label>
          <label class="form-field"><span>Taal (comma separated)</span>
            <input name="taal" type="text" value="${escapeHtml(lesson?.taal.join(', ') ?? '')}" />
          </label>
          <label class="form-field"><span>Topics</span>
            <input name="topics" type="text" value="${escapeHtml(lesson?.topics.join(', ') ?? '')}" />
          </label>
          <label class="form-field"><span>Tags</span>
            <input name="tags" type="text" value="${escapeHtml(lesson?.tags.join(', ') ?? '')}" />
          </label>
          <label class="form-field"><span>Search keywords</span>
            <input name="keywords" type="text" value="${escapeHtml(lesson?.keywords.join(', ') ?? '')}" />
          </label>
          <label class="form-field"><span>Alternate names</span>
            <input name="aka" type="text" value="${escapeHtml(lesson?.aka.join(', ') ?? '')}" />
          </label>
          <label class="form-field span-2"><span>Summary</span>
            <textarea name="summary" rows="2">${escapeHtml(lesson?.summary ?? '')}</textarea>
          </label>
          <label class="form-field span-2"><span>Practice notes</span>
            <textarea name="notes" rows="4">${escapeHtml(lesson?.notes ?? '')}</textarea>
          </label>
          <label class="form-field span-2"><span>Google Drive file link</span>
            <input name="driveUrl" type="url" value="${escapeHtml(lesson?.driveUrl ?? '')}" placeholder="https://drive.google.com/file/d/FILE_ID/view" />
            <small class="muted">Upload the PDF to Drive first. Share the file or a per-lesson folder with each student's Google address; this app does not change Drive sharing.</small>
          </label>
          <label class="form-field span-2"><span>PDF for search text (optional, not stored)</span>
            <input name="pdf" type="file" accept="application/pdf" />
            <small class="muted">${editing ? 'Leave empty to keep the existing page text. ' : ''}Read once with pdf.js to build search, then discarded. The Drive file remains the source.</small>
          </label>
          <label class="form-field span-2"><span>Videos — one per line: <code>Title | URL</code></span>
            <textarea name="videos" rows="3" placeholder="Practice clip | https://drive.google.com/file/d/FILE_ID/view">${escapeHtml(videosText(lesson?.videos ?? []))}</textarea>
            <small class="muted">Drive clips are access-controlled by Google sharing, not by this app.</small>
          </label>
          <label class="switch span-2"><input name="published" type="checkbox" ${lesson?.published === false || !editing ? '' : 'checked'} /> <span>Published</span></label>
        </div>

        <p id="editorError" class="form-error" hidden></p>
        <div class="editor-actions">
          <button class="btn btn-primary" type="submit">${editing ? 'Save lesson' : 'Create lesson'}</button>
          <button class="btn" type="button" data-admin="cancel">Cancel</button>
        </div>
      </form>`;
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
        window.alert('Add a Google Drive file link before publishing this lesson.');
        return;
      }
      try {
        await patchLesson(this.session.db, id, {
          published: lesson.published === false,
          updatedAt: serverTimestamp(),
          updatedBy: this.session.profile.uid,
        });
        await this.refreshManage();
      } catch (error) {
        console.error(error);
        window.alert((error as Error).message);
      }
    } else if (action === 'delete') {
      const id = target.dataset.id;
      const lesson = this.lessons.find((item) => item.id === id);
      if (!id || !lesson) return;
      if (!window.confirm(`Delete lesson ${lesson.number} — ${lesson.title}? This cannot be undone.`)) return;
      try {
        await deleteLesson(this.session.db, id);
        if (this.editingId === id) this.editingId = undefined;
        await this.refreshManage();
      } catch (error) {
        console.error(error);
        window.alert((error as Error).message);
      }
    }
  }

  private async onManageSubmit(event: SubmitEvent): Promise<void> {
    const form = event.target as HTMLFormElement;
    if (form.id !== 'lessonForm') return;
    event.preventDefault();
    if (this.busy) return;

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

    if (file) {
      if (file.size > 15 * 1024 * 1024) return showError('PDF is larger than 15 MB.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      try {
        const extracted = await extractPdfPages(bytes);
        pageCount = extracted.pageCount;
        pages = extracted.pages;
        if (JSON.stringify(pages).length > 700_000) {
          return showError('This PDF contains too much page text to store in one lesson document.');
        }
      } catch {
        return showError('Could not read this PDF. Try another file.');
      }
    } else if (existing) {
      pageCount = existing.pageCount;
      pages = existing.pages;
    } else {
      pageCount = 0;
      pages = [];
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

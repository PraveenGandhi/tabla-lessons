import practiceTemplate from './pages/practice.html?raw';
import { sanitizeRichHtml } from './rich';
import type { Lesson } from './types';
import { escapeHtml, plural } from './util';
import { showToast } from './ui';

let activeClose: (() => void) | null = null;
const MODE_KEY = 'tabla.practice.mode';
type LayoutMode = 'fit' | 1 | 2 | 3 | 4;

function readMode(): LayoutMode {
  try {
    const raw = localStorage.getItem(MODE_KEY);
    if (raw === 'fit') return 'fit';
    const value = Number(raw);
    if (value >= 1 && value <= 4) return value as LayoutMode;
  } catch {
    /* private mode */
  }
  return 2;
}

function saveMode(mode: LayoutMode): void {
  try {
    localStorage.setItem(MODE_KEY, String(mode));
  } catch {
    /* private mode */
  }
}


export function closePractice(): void {
  activeClose?.();
}

/**
 * Full-viewport practice view: every PDF page as a white A4 sheet.
 *
 * Layout modes:
 *  - Fit: all pages visible in a 2x2 / 3x2 grid.
 *  - 1..4 per row: full-width page rows, one row per screen, vertical scroll.
 *
 * `loadPages` returns image URLs (local assets or Firestore data: URLs).
 */
export function openPractice(lesson: Lesson, loadPages: () => Promise<string[]>): void {
  closePractice();

  const previousFocus = document.activeElement as HTMLElement | null;
  const overlay = document.createElement('div');
  overlay.className = 'practice-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', `Practice view: ${lesson.title}`);

  overlay.innerHTML = practiceTemplate;
  overlay.querySelector<HTMLElement>('[data-practice-number]')!.textContent = String(lesson.number);
  overlay.querySelector<HTMLElement>('[data-practice-title]')!.textContent = lesson.title;
  const practiceHi = overlay.querySelector<HTMLElement>('[data-practice-hi]')!;
  if (lesson.titleHi) {
    practiceHi.textContent = lesson.titleHi;
    practiceHi.hidden = false;
  }

  const app = document.querySelector<HTMLElement>('#app');
  if (app) app.inert = true;
  document.body.append(overlay);
  document.body.classList.add('practice-open');

  const bar = overlay.querySelector<HTMLElement>('.practice-bar')!;
  const scroll = overlay.querySelector<HTMLElement>('.practice-scroll')!;
  const grid = overlay.querySelector<HTMLElement>('.practice-grid')!;
  const count = overlay.querySelector<HTMLElement>('.practice-count')!;
  const closeButton = overlay.querySelector<HTMLButtonElement>('.practice-close')!;
  const fullscreenButton = overlay.querySelector<HTMLButtonElement>('.practice-fullscreen')!;
  const zoomInButton = overlay.querySelector<HTMLButtonElement>('.practice-zoom-in')!;
  const zoomOutButton = overlay.querySelector<HTMLButtonElement>('.practice-zoom-out')!;
  const fitButton = overlay.querySelector<HTMLButtonElement>('.practice-fit')!;
  const imagesButton = overlay.querySelector<HTMLButtonElement>('.practice-source-images')!;
  const textButton = overlay.querySelector<HTMLButtonElement>('.practice-source-text')!;
  const pagesWrap = overlay.querySelector<HTMLElement>('.practice-pages-wrap')!;
  const pagesButton = overlay.querySelector<HTMLButtonElement>('.practice-pages-button')!;
  const pagesCount = overlay.querySelector<HTMLElement>('.practice-pages-count')!;
  const pagesMenu = overlay.querySelector<HTMLElement>('.practice-pages-menu')!;
  const pagesList = overlay.querySelector<HTMLElement>('.practice-pages-list')!;
  const pagesAllButton = overlay.querySelector<HTMLButtonElement>('.practice-pages-all')!;

  let mode = readMode();
  let pageCount = 0;
  let pages: HTMLElement[] = [];
  let disposed = false;
  let frame = 0;
  let lastCols = 0;
  let allPages: HTMLElement[] = [];
  let hiddenPages = new Set<number>();
  const textPages = lesson.pages ?? [];
  const richPages = lesson.practicePages ?? [];
  let imageUrls: string[] = [];
  let source: 'images' | 'text' = 'images';

  const fitCols = () => (pageCount === 1 ? 1 : pageCount <= 4 ? 2 : 3);

  const buildRows = (cols: number) => {
    grid.replaceChildren();
    for (let i = 0; i < pages.length; i += cols) {
      const row = document.createElement('div');
      row.className = 'practice-row';
      for (const page of pages.slice(i, i + cols)) {
        const cell = document.createElement('div');
        cell.className = 'practice-cell';
        cell.append(page);
        row.append(cell);
      }
      grid.append(row);
    }
    lastCols = cols;
  };

  const updateButtons = () => {
    const active = mode === 'fit';
    fitButton.classList.toggle('is-active', active);
    fitButton.setAttribute('aria-pressed', String(active));
    const current = mode === 'fit' ? fitCols() : mode;
    zoomInButton.disabled = mode !== 'fit' && current <= 1;
    zoomOutButton.disabled = mode !== 'fit' && current >= 4;
  };

  const updateSourceButtons = () => {
    const imagesActive = source === 'images';
    imagesButton.classList.toggle('is-active', imagesActive);
    imagesButton.setAttribute('aria-pressed', String(imagesActive));
    textButton.classList.toggle('is-active', !imagesActive);
    textButton.setAttribute('aria-pressed', String(!imagesActive));
    textButton.disabled = !textPages.length && !richPages.length;
  };

  const pageSummary = () =>
    pageCount === allPages.length ? plural(pageCount, 'page') : `${pageCount} of ${allPages.length} pages`;

  const updatePagesMenu = () => {
    pagesCount.textContent = allPages.length ? `${pageCount}/${allPages.length}` : '–';
    pagesButton.disabled = !allPages.length;
    pagesList.innerHTML = allPages
      .map(
        (_, index) => `
          <label class="practice-page-option${hiddenPages.has(index) ? ' is-hidden' : ''}">
            <input type="checkbox" data-page-index="${index}" ${hiddenPages.has(index) ? '' : 'checked'} />
            <span>Page ${index + 1}</span>
          </label>`,
      )
      .join('');
  };

  const setPagesMenuOpen = (open: boolean) => {
    pagesMenu.hidden = !open;
    pagesButton.setAttribute('aria-expanded', String(open));
  };

  const applyVisibility = () => {
    hiddenPages = new Set(
      [...hiddenPages].filter((index) => index >= 0 && index < allPages.length),
    );
    if (allPages.length && hiddenPages.size >= allPages.length) {
      hiddenPages.delete(allPages.length - 1);
    }
    pages = allPages.filter((_, index) => !hiddenPages.has(index));
    pageCount = pages.length;
    grid.replaceChildren();
    lastCols = 0;
    scroll.scrollTop = 0;
    updatePagesMenu();
    if (!pageCount) {
      count.textContent = `0 of ${allPages.length} pages`;
      grid.innerHTML = `<p class="practice-status">All pages are hidden. Open Pages and choose Show all.</p>`;
      updateButtons();
      return;
    }
    count.textContent = pageSummary();
    layout();
  };

  const hidePage = (index: number) => {
    if (hiddenPages.has(index)) return;
    if (hiddenPages.size >= allPages.length - 1) {
      showToast('Keep at least one page visible.', 'info');
      return;
    }
    hiddenPages.add(index);
    applyVisibility();
  };

  const addHideButton = (figure: HTMLElement, index: number) => {
    const button = document.createElement('button');
    button.className = 'practice-hide-page';
    button.type = 'button';
    button.title = `Hide page ${index + 1}`;
    button.setAttribute('aria-label', `Hide page ${index + 1}`);
    button.textContent = '×';
    button.addEventListener('click', () => hidePage(index));
    figure.append(button);
  };

  const renderSource = (next: 'images' | 'text') => {
    if (next === 'text' && !textPages.length && !richPages.length) return;
    source = next;
    const rich = source === 'text' && richPages.length > 0;
    const content = source === 'images' ? imageUrls : rich ? richPages : textPages;

    updateSourceButtons();
    if (!content.length) {
      allPages = [];
      pageCount = 0;
      updatePagesMenu();
      count.textContent = 'No pages';
      grid.innerHTML = `<p class="practice-status is-error">${
        source === 'text'
          ? 'No practice text is available for this lesson yet.'
          : 'Page images are not available for this lesson yet.'
      }</p>`;
      return;
    }

    allPages =
      source === 'images'
        ? imageUrls.map((src, index) => {
            const figure = document.createElement('figure');
            figure.className = 'practice-page';
            const image = document.createElement('img');
            image.src = src;
            image.alt = `Lesson ${lesson.number}, page ${index + 1}`;
            image.draggable = false;
            figure.append(image);
            addHideButton(figure, index);
            return figure;
          })
        : content.map((item, index) => {
            const figure = document.createElement('figure');
            figure.className = 'practice-page practice-text-page';
            if (rich) {
              const body = document.createElement('div');
              body.className = 'practice-rich';
              body.innerHTML = sanitizeRichHtml(item);
              figure.append(body);
            } else {
              const pre = document.createElement('pre');
              pre.textContent = item || ' ';
              figure.append(pre);
            }
            addHideButton(figure, index);
            return figure;
          });
    applyVisibility();
  };

  const layout = () => {
    if (disposed || !pageCount) return;
    const mobile = window.innerWidth < 900;

    if (mobile) {
      if (lastCols !== 1) buildRows(1);
      grid.style.width = '100%';
      grid.style.height = 'auto';
      grid.classList.remove('is-paged');
      scroll.classList.remove('is-paged');
      grid.querySelectorAll<HTMLElement>('.practice-row').forEach((row) => {
        row.style.width = '100%';
        row.style.height = 'auto';
      });
      grid.querySelectorAll<HTMLElement>('.practice-cell').forEach((cell) => {
        cell.style.width = '100%';
        cell.style.height = 'auto';
      });
      pages.forEach((page) => {
        page.style.width = '100%';
        page.style.height = 'auto';
        if (page.classList.contains('practice-text-page')) page.style.fontSize = '16px';
      });
      count.textContent = pageSummary();
      updateButtons();
      return;
    }

    const gap = 14;
    const availableW = Math.max(320, window.innerWidth - gap * 2);
    const availableH = Math.max(320, window.innerHeight - bar.offsetHeight - gap * 2);
    let cols: number;
    let rows: number;
    let cellW: number;
    let pageW: number;
    let pageH: number;
    let rowH: number;
    let gridW: number;

    if (mode === 'fit') {
      cols = fitCols();
      rows = Math.ceil(pageCount / cols);
      const cellH = (availableH - gap * (rows - 1)) / rows;
      const fitW = (availableW - gap * (cols - 1)) / cols;
      pageW = Math.max(1, Math.min(fitW, cellH * (210 / 297)));
      pageH = pageW * (297 / 210);
      cellW = pageW;
      rowH = pageH;
      gridW = cols * pageW + gap * (cols - 1);
    } else {
      cols = Math.min(mode, pageCount);
      rows = Math.ceil(pageCount / cols);
      cellW = (availableW - gap * (cols - 1)) / cols;
      pageW = Math.max(1, Math.min(cellW, availableH * (210 / 297)));
      pageH = pageW * (297 / 210);
      rowH = pageH;
      gridW = availableW;
    }

    if (cols !== lastCols) buildRows(cols);

    grid.style.width = `${gridW}px`;
    grid.style.height = `${rows * rowH + gap * (rows - 1)}px`;
    grid.classList.toggle('is-paged', mode !== 'fit');
    scroll.classList.toggle('is-paged', mode !== 'fit');

    grid.querySelectorAll<HTMLElement>('.practice-row').forEach((row) => {
      row.style.width = '100%';
      row.style.height = `${rowH}px`;
    });
    grid.querySelectorAll<HTMLElement>('.practice-cell').forEach((cell) => {
      cell.style.width = `${cellW}px`;
      cell.style.height = '100%';
    });
    pages.forEach((page) => {
      page.style.width = `${pageW}px`;
      page.style.height = `${pageH}px`;
      if (page.classList.contains('practice-text-page')) {
        page.style.fontSize = `${Math.max(14, Math.min(30, pageW / 50))}px`;
      }
    });

    count.textContent =
      mode === 'fit'
        ? `${pageSummary()} · Fit ${cols}×${rows}`
        : `${pageSummary()} · ${cols} per row`;
    updateButtons();
  };

  const setMode = (next: LayoutMode) => {
    mode = next;
    saveMode(next);
    scroll.scrollTop = 0;
    layout();
  };

  const zoomIn = () => {
    if (mode === 'fit') setMode(Math.max(1, fitCols() - 1) as LayoutMode);
    else if (mode > 1) setMode((mode - 1) as LayoutMode);
  };

  const zoomOut = () => {
    if (mode === 'fit') setMode(Math.min(4, fitCols() + 1) as LayoutMode);
    else if (mode < 4) setMode((mode + 1) as LayoutMode);
  };

  const onResize = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(layout);
  };

  const onDocumentClick = (event: MouseEvent) => {
    if (!pagesMenu.hidden && !pagesWrap.contains(event.target as Node)) {
      setPagesMenuOpen(false);
    }
  };

  const close = () => {
    if (disposed) return;
    disposed = true;
    activeClose = null;
    window.removeEventListener('resize', onResize);
    document.removeEventListener('keydown', onKeyDown);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    document.removeEventListener('click', onDocumentClick);
    if (document.fullscreenElement === overlay) void document.exitFullscreen();
    overlay.remove();
    document.body.classList.remove('practice-open');
    if (app) app.inert = false;
    previousFocus?.focus?.();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!pagesMenu.hidden) {
        setPagesMenuOpen(false);
        return;
      }
      close();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomIn();
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomOut();
    } else if (event.key === '0') {
      event.preventDefault();
      setMode('fit');
    }
  };

  const onFullscreenChange = () => {
    fullscreenButton.textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
    onResize();
  };

  fullscreenButton.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await overlay.requestFullscreen();
    } catch (error) {
      console.error(error);
    }
  });

  zoomInButton.addEventListener('click', zoomIn);
  zoomOutButton.addEventListener('click', zoomOut);
  fitButton.addEventListener('click', () => setMode('fit'));
  imagesButton.addEventListener('click', () => renderSource('images'));
  textButton.addEventListener('click', () => renderSource('text'));
  pagesButton.addEventListener('click', (event) => {
    event.stopPropagation();
    setPagesMenuOpen(Boolean(pagesMenu.hidden));
  });
  pagesAllButton.addEventListener('click', () => {
    hiddenPages.clear();
    applyVisibility();
  });
  pagesList.addEventListener('change', (event) => {
    const input = (event.target as HTMLElement).closest<HTMLInputElement>('input[data-page-index]');
    if (!input) return;
    const index = Number(input.dataset.pageIndex);
    if (!Number.isInteger(index)) return;
    if (input.checked) {
      hiddenPages.delete(index);
    } else {
      if (hiddenPages.size >= allPages.length - 1) {
        input.checked = true;
        showToast('Keep at least one page visible.', 'info');
        return;
      }
      hiddenPages.add(index);
    }
    applyVisibility();
  });
  updateSourceButtons();

  activeClose = close;
  closeButton.addEventListener('click', close);
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('click', onDocumentClick);
  window.addEventListener('resize', onResize);
  closeButton.focus();

  loadPages()
    .then((urls) => {
      if (disposed) return;
      imageUrls = urls;
      updateSourceButtons();
      if (source === 'text') {
        if (!pageCount && textPages.length) renderSource('text');
        return;
      }
      if (urls.length) {
        renderSource('images');
      } else if (textPages.length) {
        renderSource('text');
      } else {
        pageCount = 0;
        count.textContent = 'No pages';
        grid.innerHTML = `
          <p class="practice-status is-error">Page images are not available for this lesson yet.
          Use the Drive view or ask the teacher to add them.</p>`;
      }
    })
    .catch((error) => {
      if (disposed) return;
      console.error(error);
      if (textPages.length) {
        renderSource('text');
        return;
      }
      count.textContent = 'Error';
      grid.innerHTML = `<p class="practice-status is-error">Could not load the lesson pages.<br /><span>${escapeHtml(
        (error as Error).message,
      )}</span></p>`;
    });
}

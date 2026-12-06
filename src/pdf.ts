import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { escapeHtml } from './util';

GlobalWorkerOptions.workerSrc = workerUrl;

interface ViewerOptions {
  url?: string;
  filename?: string;
  pageCount: number;
  initialPage?: number;
  onPageChange?: (page: number) => void;
}

const MIN_ZOOM = 0.6;
const MAX_ZOOM = 4;
const ZOOM_STEP = 1.18;

export class PdfViewer {
  private readonly stage: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly status: HTMLElement;
  private readonly pageInput: HTMLInputElement;
  private readonly pageTotal: HTMLElement;
  private readonly zoomLabel: HTMLElement;
  private readonly fitButton: HTMLButtonElement;

  private pdf: PDFDocumentProxy | null = null;
  private loadingTask: ReturnType<typeof getDocument> | null = null;
  private current = 1;
  private zoom = 1;
  private renderTask: RenderTask | null = null;
  private renderVersion = 0;
  private destroyed = false;
  private readonly pageCache = new Map<number, Awaited<ReturnType<PDFDocumentProxy['getPage']>>>();
  private readonly resizeObserver: ResizeObserver;
  private resizeFrame = 0;
  private readonly options: ViewerOptions;

  constructor(container: HTMLElement, options: ViewerOptions) {
    this.options = options;
    this.current = Math.min(Math.max(1, options.initialPage ?? 1), Math.max(1, options.pageCount));

    const openUrl = options.url ?? '';
    const download = options.filename ? ` download="${escapeHtml(options.filename)}"` : '';

    container.innerHTML = `
      <div class="viewer">
        <div class="viewer-bar">
          <div class="pager" role="group" aria-label="Page navigation">
            <button class="tool-btn" type="button" data-act="prev" aria-label="Previous page">‹</button>
            <span class="pagebox">
              <input class="page-input" type="number" min="1" max="${options.pageCount}" value="${this.current}" aria-label="Page number" />
              <span class="page-total">/ ${options.pageCount}</span>
            </span>
            <button class="tool-btn" type="button" data-act="next" aria-label="Next page">›</button>
          </div>
          <div class="zoomer" role="group" aria-label="Zoom">
            <button class="tool-btn" type="button" data-act="out" aria-label="Zoom out">−</button>
            <button class="tool-btn fit-btn" type="button" data-act="fit">Fit</button>
            <button class="tool-btn" type="button" data-act="in" aria-label="Zoom in">+</button>
            <span class="zoom-label">100%</span>
          </div>
          <a class="open-original" href="${escapeHtml(openUrl)}" target="_blank" rel="noopener"${download}>Open PDF ↗</a>
        </div>
        <div class="viewer-stage">
          <div class="page-wrap">
            <canvas class="pdf-canvas" aria-label="Lesson page"></canvas>
            <div class="viewer-status" role="status">Loading…</div>
          </div>
        </div>
      </div>`;

    this.stage = container.querySelector('.viewer-stage') as HTMLElement;
    this.canvas = container.querySelector('.pdf-canvas') as HTMLCanvasElement;
    this.status = container.querySelector('.viewer-status') as HTMLElement;
    this.pageInput = container.querySelector('.page-input') as HTMLInputElement;
    this.pageTotal = container.querySelector('.page-total') as HTMLElement;
    this.zoomLabel = container.querySelector('.zoom-label') as HTMLElement;
    this.fitButton = container.querySelector('.fit-btn') as HTMLButtonElement;

    container.querySelector('.viewer-bar')?.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
      if (!button) return;
      const act = button.dataset.act;
      if (act === 'prev') this.goTo(this.current - 1);
      else if (act === 'next') this.goTo(this.current + 1);
      else if (act === 'in') this.setZoom(this.zoom * ZOOM_STEP);
      else if (act === 'out') this.setZoom(this.zoom / ZOOM_STEP);
      else if (act === 'fit') this.setZoom(1);
    });

    this.pageInput.addEventListener('change', () => {
      const page = Number(this.pageInput.value);
      if (Number.isFinite(page)) this.goTo(page);
    });
    this.pageInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.pageInput.blur();
      }
    });

    this.resizeObserver = new ResizeObserver(() => {
      if (this.resizeFrame) cancelAnimationFrame(this.resizeFrame);
      this.resizeFrame = requestAnimationFrame(() => {
        if (!this.destroyed && this.pdf) void this.render(this.current);
      });
    });
    this.resizeObserver.observe(this.stage);
  }

  async load(): Promise<void> {
    try {
      this.loadingTask = getDocument({ url: this.options.url });
      this.pdf = await this.loadingTask.promise;
      if (this.destroyed) return;
      this.pageTotal.textContent = `/ ${this.pdf.numPages}`;
      this.pageInput.max = String(this.pdf.numPages);
      await this.render(this.current);
      this.options.onPageChange?.(this.current);
    } catch (error) {
      if (this.destroyed) return;
      console.error(error);
      this.status.hidden = false;
      this.status.classList.add('is-error');
      this.status.innerHTML = `Could not open this PDF. <a href="${escapeHtml(this.options.url ?? '')}" target="_blank" rel="noopener">Open it directly ↗</a>`;
    }
  }

  goTo(page: number): void {
    if (!this.pdf) {
      this.current = page;
      return;
    }
    const next = Math.min(Math.max(1, Math.round(page)), this.pdf.numPages);
    if (next === this.current) return;
    this.current = next;
    this.pageInput.value = String(next);
    void this.render(next);
    this.options.onPageChange?.(next);
  }

  private setZoom(zoom: number): void {
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
    this.updateZoomLabel();
    if (this.pdf) void this.render(this.current);
  }

  private updateZoomLabel(): void {
    this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
    this.fitButton.classList.toggle('is-active', Math.abs(this.zoom - 1) < 0.01);
  }

  private async render(pageNumber: number): Promise<void> {
    if (!this.pdf || this.destroyed) return;
    const version = ++this.renderVersion;

    this.status.hidden = false;
    this.status.classList.remove('is-error');
    this.status.textContent = 'Loading page…';

    try {
      let page = this.pageCache.get(pageNumber);
      if (!page) {
        page = await this.pdf.getPage(pageNumber);
        this.pageCache.set(pageNumber, page);
      }
      if (version !== this.renderVersion || this.destroyed) return;

      const unscaled = page.getViewport({ scale: 1 });
      const available = Math.max(320, this.stage.clientWidth - 48);
      const fit = available / unscaled.width;
      const scale = fit * this.zoom;
      const viewport = page.getViewport({ scale });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      this.canvas.width = Math.floor(viewport.width * dpr);
      this.canvas.height = Math.floor(viewport.height * dpr);
      this.canvas.style.width = `${Math.floor(viewport.width)}px`;
      this.canvas.style.height = `${Math.floor(viewport.height)}px`;

      this.renderTask?.cancel();
      const task = page.render({
        canvas: this.canvas,
        viewport,
        transform: [dpr, 0, 0, dpr, 0, 0],
      });
      this.renderTask = task;
      await task.promise;

      if (version !== this.renderVersion || this.destroyed) return;
      this.status.hidden = true;
      this.updateZoomLabel();
    } catch (error) {
      if (this.destroyed) return;
      const name = (error as { name?: string })?.name;
      if (name === 'RenderingCancelledException' || name === 'AbortException') return;
      console.error(error);
      this.status.hidden = false;
      this.status.classList.add('is-error');
      this.status.textContent = 'This page could not be displayed.';
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.renderVersion++;
    this.resizeObserver.disconnect();
    if (this.resizeFrame) cancelAnimationFrame(this.resizeFrame);
    this.renderTask?.cancel();
    void this.loadingTask?.destroy();
    this.pageCache.clear();
    this.pdf = null;
    this.loadingTask = null;
  }
}

export async function extractPdfPages(
  data: Uint8Array,
): Promise<{ pages: string[]; pageCount: number }> {
  const task = getDocument({ data: data.slice() });
  const doc = await task.promise;
  const pages: string[] = [];

  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    let text = '';
    let lastY: number | null = null;
    for (const item of content.items) {
      if (!('str' in item) || !item.str) continue;
      const y = Math.round(item.transform[5]);
      if (lastY !== null && Math.abs(y - lastY) > 2) text += '\n';
      else if (text && !/\s$/.test(text) && !/^\s/.test(item.str)) text += ' ';
      text += item.str;
      lastY = y;
    }
    pages.push(text.replace(/\n{3,}/g, '\n\n').trim());
  }

  await task.destroy();
  return { pages, pageCount: doc.numPages };
}

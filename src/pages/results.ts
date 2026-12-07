import { mountAlpinePage } from '../alpine';
import { resultSummary, search } from '../search';
import type { Lesson, Library } from '../types';
import { plural } from '../util';
import resultsTemplate from './results.html?raw';

interface ResultPage {
  page: number;
  label: string;
  html: string;
  href: string;
}

interface ResultHit {
  id: string;
  number: string;
  title: string;
  titleHi: string;
  meta: string;
  href: string;
  pages: ResultPage[];
}

interface ResultsView {
  title: string;
  summary: string;
  hits: ResultHit[];
}

export interface ResultsOptions {
  library: Library;
  query: string;
  session: boolean;
  lessonHref: (lesson: Lesson, page: number) => string;
}

export function renderResultsPage(container: HTMLElement, options: ResultsOptions): void {
  const { hits, total, pageMatches } = search(options.library, options.query);
  const view: ResultsView = {
    title: `“${options.query}”`,
    summary: `${resultSummary(total)} · ${plural(pageMatches, 'page')} with matching text${
      options.session ? ' · Drive previews open at the start' : ''
    }`,
    hits: hits.map((hit) => {
      const lesson = hit.lesson;
      const meta = [
        lesson.taal.join(', ') || 'Unfiled',
        plural(lesson.pageCount, 'page'),
        lesson.videos.length ? plural(lesson.videos.length, 'video') : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return {
        id: hit.lesson.id,
        number: `#${lesson.number}`,
        title: lesson.title,
        titleHi: lesson.titleHi,
        meta,
        href: options.lessonHref(
          lesson,
          lesson.source === 'firebase' ? 1 : hit.pages[0]?.page ?? 1,
        ),
        pages: hit.pages.map((page) => ({
          page: page.page,
          label: `p. ${page.page}`,
          html: page.html,
          href: options.lessonHref(
            lesson,
            lesson.source === 'firebase' ? 1 : page.page,
          ),
        })),
      };
    }),
  };

  mountAlpinePage(container, 'results', view, resultsTemplate);
}

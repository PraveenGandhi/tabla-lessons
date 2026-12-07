import { escapeHtml } from './util';

const ALLOWED_TAGS = new Set([
  'P',
  'BR',
  'DIV',
  'SPAN',
  'STRONG',
  'B',
  'EM',
  'I',
  'U',
  'S',
  'STRIKE',
  'H1',
  'H2',
  'H3',
  'H4',
  'UL',
  'OL',
  'LI',
  'BLOCKQUOTE',
  'PRE',
  'CODE',
]);

const ALLOWED_CLASS = /^ql-(?:align|size|font|indent)-[a-z0-9-]+$/;
const SAFE_VALUE = /^(#[0-9a-f]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\)|[a-z]+)$/i;

export function sanitizeRichHtml(html: string): string {
  const doc = new DOMParser().parseFromString(`<div id="rich-root">${html}</div>`, 'text/html');
  const root = doc.getElementById('rich-root');
  if (!root) return '';

  const clean = (parent: ParentNode) => {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) continue;
      if (!(node instanceof HTMLElement)) {
        node.remove();
        continue;
      }
      const tag = node.tagName;
      if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META'].includes(tag)) {
        node.remove();
        continue;
      }
      if (!ALLOWED_TAGS.has(tag)) {
        const fragment = doc.createDocumentFragment();
        while (node.firstChild) fragment.append(node.firstChild);
        clean(fragment);
        node.replaceWith(fragment);
        continue;
      }

      for (const attr of Array.from(node.attributes)) {
        const name = attr.name;
        if (name === 'class') {
          const classes = Array.from(node.classList).filter(
            (item) => ALLOWED_CLASS.test(item) || item === 'ql-ui',
          );
          if (classes.length) node.className = classes.join(' ');
          else node.removeAttribute('class');
        } else if (name === 'style') {
          const declarations = attr.value
            .split(';')
            .map((part) => part.trim())
            .filter(Boolean)
            .flatMap((part) => {
              const colon = part.indexOf(':');
              if (colon < 0) return [];
              const property = part.slice(0, colon).trim().toLowerCase();
              const value = part.slice(colon + 1).trim();
              if (!['color', 'background-color', 'text-align'].includes(property)) return [];
              if (property === 'text-align') {
                return /^(left|center|right|justify)$/.test(value) ? [`${property}: ${value}`] : [];
              }
              return SAFE_VALUE.test(value) ? [`${property}: ${value}`] : [];
            });
          if (declarations.length) node.setAttribute('style', declarations.join('; '));
          else node.removeAttribute('style');
        } else if (name === 'data-list' && tag === 'LI' && /^(bullet|ordered)$/.test(attr.value)) {
          // Quill list marker; rendered by CSS.
        } else {
          node.removeAttribute(name);
        }
      }
      clean(node);
    }
  };

  clean(root);
  return root.innerHTML;
}

export function plainTextToHtml(text: string): string {
  const lines = escapeHtml(text).split(/\r?\n/);
  return lines.map((line) => `<p>${line || '<br>'}</p>`).join('');
}

export function richHtmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(`<div id="rich-root">${html}</div>`, 'text/html');
  const root = doc.getElementById('rich-root');
  if (!root) return '';
  root.querySelectorAll('br').forEach((node) => node.replaceWith('\n'));
  root.querySelectorAll('p, h1, h2, h3, h4, li, blockquote, div').forEach((node) => node.append('\n'));
  return (root.textContent ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

import { embedLocalImages, type MarkdownSource } from './images.js';
import { fromHtml } from 'hast-util-from-html';
import { toMdast } from 'hast-util-to-mdast';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';
import type { RenderBrowser } from '../browser/chrome.js';
import { setPreparedContent } from '../utils/browser-readiness.js';
import { captureVisual } from '../utils/capture-visual.js';
import { EMBED_SELECTOR, DEFAULT_EMBED_SIZE, type EmbedSize } from '../utils/embed.js';
import { injectFontScale } from '../utils/font-size.js';

import { markdownHandlers } from './handlers.js';
import { markdownPolicy, type MarkdownFormat, type MarkdownStyle } from './policy.js';
export type { MarkdownFormat } from './policy.js';

function readMarkdownDOM(selector: string) {
  const clone = document.body.cloneNode(true) as HTMLElement;
  const copies = clone.querySelectorAll('*');
  const captures: string[] = [];
  document.body.querySelectorAll('*').forEach((element, index) => {
    const copy = copies[index];
    if (!clone.contains(copy)) return;
    const style = getComputedStyle(element);
    if (element.matches('script,style,noscript,template,[hidden],[data-header-type],[data-footer-type],[data-facet-slide-notes],.page-break,.markdown-alert-title,[data-callout-icon],[data-callout-default-label],pre .line-number') ||
        style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      copy.remove();
      return;
    }
    const literal = element.getAttribute('data-markdown-color') ?? element.getAttribute('data-markdown-math');
    if (literal !== null) copy.textContent = literal;
    copy.removeAttribute('data-css');
    copy.removeAttribute('data-value');
    if (element.matches('details[data-markdown-closed]')) copy.removeAttribute('open');
    if (element.matches('progress,meter,[role="progressbar"],[data-markdown-kind="progress"]')) {
      const bar = document.createElement('span');
      const attr = (name: string) => element.getAttribute('aria-value' + name) ?? element.getAttribute(name);
      bar.dataset.min = attr('min') ?? '0';
      bar.dataset.max = attr('max') ?? (element.matches('progress,meter') ? '1' : '100');
      const value = attr('now') ?? element.getAttribute('value');
      if (value === null) {
        copy.replaceWith(element.getAttribute('aria-label') ?? 'In progress');
        return;
      }
      bar.dataset.value = value;
      bar.dataset.label = element.getAttribute('aria-label') ?? '';
      bar.dataset.markdownTone = element.getAttribute('data-markdown-tone') ?? '';
      bar.setAttribute('aria-valuetext', element.getAttribute('aria-valuetext') ?? '');
      for (const segment of element.querySelectorAll('[data-markdown-count]')) {
        const part = document.createElement('span');
        part.dataset.markdownCount = segment.getAttribute('data-markdown-count')!;
        const rgb = getComputedStyle(segment).backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
        part.dataset.color = rgb ? '#' + rgb.slice(1).map(n => Number(n).toString(16).padStart(2, '0')).join('') : '#2563eb';
        bar.append(part);
      }
      copy.replaceWith(bar);
      return;
    }
    if (element instanceof HTMLElement && element.matches('span,mark,font,div,td,th')) {
      if (element.matches('td,th') && /^(left|center|right)$/.test(element.style.textAlign)) copy.setAttribute('align', element.style.textAlign);
      const css = ['color','background-color','padding','border','border-radius','font-size','font-weight','font-family']
        .filter(key => element.style.getPropertyValue(key) || (key === 'color' && element.hasAttribute('color')) || (key === 'background-color' && element.hasAttribute('bgcolor')))
        .filter(key => key !== 'font-family' || style.fontFamily === 'monospace')
        .map(key => key + ':' + style.getPropertyValue(key)).join(';');
      if (css) copy.setAttribute('data-css', css);
    }
    const layout = element.closest('[data-markdown-layout]');
    if (layout && (style.display.includes('flex') || style.display.includes('grid')) && !element.matches('[data-markdown-table]')) {
      for (const child of Array.from(copy.childNodes).slice(1)) child.before(' ');
    }
    if (layout && element.previousSibling && parseFloat(style.marginLeft) > 0) copy.before(' ');
    const text = element.getAttribute('data-markdown-text');
    if (text !== null) {
      if (element.hasAttribute('data-markdown-kind')) {
        copy.textContent = text;
        copy.before(' ');
        copy.after(' ');
      } else copy.replaceWith(' ' + text + ' ');
      return;
    }
    const fence = element.getAttribute('data-markdown-fence');
    const inline = element.getAttribute('data-markdown-code') ??
      (layout && !element.childElementCount && element.matches('span.font-mono') ? element.textContent : null);
    if (fence !== null || inline !== null) {
      const code = document.createElement('code');
      code.textContent = fence ?? inline;
      if (fence !== null) {
        const lines = element.getAttribute('data-markdown-lines');
        if (lines) {
          const extra: unknown = JSON.parse(lines);
          if (!Array.isArray(extra) || !extra.every(line => typeof line === 'string')) throw new Error('Expected Markdown code lines');
          code.textContent = [fence, ...extra].join('\n');
        }
        const language = element.getAttribute('data-markdown-language');
        if (language && /^[\w+-]+$/.test(language)) code.className = 'language-' + language;
        const pre = document.createElement('pre');
        pre.append(code);
        copy.replaceWith(pre);
      } else copy.replaceWith(code);
      return;
    }
    if (element.closest('[data-markdown-kind="badge"],[data-markdown-kind="status"]') && element.matches('svg')) {
      copy.replaceWith(' ');
      return;
    }
    if (layout && element.matches('svg') && !element.closest('[data-facet-diagram]')) {
      const { width, height } = element.getBoundingClientRect();
      if (width <= 32 && height <= 32) {
        const parent = element.parentElement;
        const label = element.getAttribute('aria-label') ?? element.querySelector('title')?.textContent ??
          (parent?.childElementCount === 1 && !parent.textContent?.trim() ? parent.title : '');
        if (label || element.matches('[aria-hidden="true"],[role="presentation"],[role="none"],.iconify')) {
          copy.replaceWith(label ? ' ' + label + ' ' : ' ');
          return;
        }
      }
    }
    if (element instanceof HTMLInputElement && element.type === 'checkbox') copy.toggleAttribute('checked', element.checked);
    if (element.matches('pre code')) {
      const language = element.closest('[data-code-language]')?.getAttribute('data-code-language');
      if (language) copy.setAttribute('class', 'language-' + language);
    }
    if (!element.matches(selector)) return;
    if (element.matches('[data-facet-ready="false"]') || element.querySelector('[data-facet-ready="false"]')) throw new Error('Unresolved Markdown visual. Render diagrams with --live');
    const image = document.createElement('img');
    image.alt = element.getAttribute('alt') ?? element.getAttribute('aria-label') ?? element.querySelector('title,figcaption,img[alt]')?.getAttribute('alt') ?? element.querySelector('title,figcaption')?.textContent?.trim() ?? '';
    const original = element instanceof HTMLImageElement ? element : undefined;
    if (original) {
      for (const key of ['width','height']) if (original.hasAttribute(key)) image.setAttribute(key, original.getAttribute(key)!);
      if (/^https?:\/\//i.test(original.getAttribute('src') ?? '')) {
        image.src = original.src;
        copy.replaceWith(image);
        return;
      }
    }
    if (original && !original.naturalWidth) throw new Error('Cannot decode image: ' + (image.alt || original.src.slice(0, 100)));
    const src = original?.currentSrc || original?.src;
    if (src && /^data:image\/(png|gif|jpeg|webp|avif);base64,/i.test(src)) {
      image.src = src;
    } else {
      const { width, height } = element.getBoundingClientRect();
      if (!width || !height) {
        if (element.matches('svg[aria-hidden="true"],svg[role="presentation"],svg[role="none"]')) {
          copy.remove();
          return;
        }
        throw new Error(`Cannot capture Markdown visual "${image.alt || element.localName}" at ${width}x${height}`);
      }
      const id = String(captures.length);
      element.setAttribute('data-markdown-media', id);
      captures.push(id);
      image.setAttribute('data-markdown-capture', id);
    }
    copy.replaceWith(image);
  });
  for (const summary of clone.querySelectorAll('summary')) summary.setAttribute('data-label', summary.textContent ?? '');
  for (const div of clone.querySelectorAll('div[data-css]')) {
    if (div.childElementCount || !div.textContent?.trim()) continue;
    const span = document.createElement('span');
    span.setAttribute('data-css', div.getAttribute('data-css')!);
    span.append(...div.childNodes);
    div.append(span);
  }
  for (const item of clone.querySelectorAll('[data-markdown-kind="badge"],[data-markdown-kind="status"]')) {
    if (item.localName === 'span') continue;
    const span = document.createElement('span');
    for (const attr of item.attributes) if (attr.name.startsWith('data-markdown-')) span.setAttribute(attr.name, attr.value);
    span.append(...item.childNodes);
    if (item.localName === 'a') item.append(span);
    else item.replaceWith(span);
  }
  for (const grid of clone.querySelectorAll('[data-markdown-table]')) {
    const table = document.createElement('table');
    const head = table.createTHead().insertRow();
    const body = table.createTBody();
    let row: HTMLTableRowElement | undefined;
    for (const item of grid.children) {
      if (item.hasAttribute('data-grid-head')) {
        const th = document.createElement('th');
        th.append(...item.childNodes);
        head.append(th);
      } else {
        if (!row || row.cells.length === head.cells.length || item.hasAttribute('data-grid-span')) row = body.insertRow();
        row.insertCell().append(...item.childNodes);
        if (item.hasAttribute('data-grid-span')) while (row.cells.length < head.cells.length) row.insertCell();
      }
    }
    grid.replaceWith(table);
  }
  for (const el of clone.querySelectorAll('[data-facet-callout],[data-markdown-kind="callout"],blockquote.markdown-alert')) {
    const quote = document.createElement('blockquote');
    const tone = el.getAttribute('data-facet-callout') ?? el.getAttribute('data-markdown-tone') ?? el.className.match(/markdown-alert-(\w+)/)?.[1];
    if (tone) quote.dataset.tone = tone;
    quote.append(...el.childNodes);
    el.replaceWith(quote);
  }
  return { html: clone.innerHTML, captures };
}

function serialize(html: string, format: MarkdownFormat, captures: Map<string, string>, style?: MarkdownStyle): string {
  const tree = toMdast(fromHtml(html, { fragment: true }), {
    handlers: markdownHandlers(markdownPolicy(format, style), captures),
  });
  if (tree.type !== 'root') throw new Error('Expected a Markdown document root');
  const output = unified().use(remarkGfm, { tablePipeAlign: false }).use(remarkStringify, { bullet: '-', fences: true }).stringify(tree);
  if (!output.trim()) throw new Error('Markdown export contains no visible content');
  return output;
}

export async function generateMarkdownBuffer(options: {
  browser: RenderBrowser;
  source?: MarkdownSource;
  html: string;
  format: MarkdownFormat;
  markdownStyle?: MarkdownStyle;
  fontSize?: number;
  embedSize?: EmbedSize;
}): Promise<Buffer> {
  const context = await options.browser.createBrowserContext();
  try {
    const page = await context.newPage();
    await page.setViewport({ width: 1280, height: 960, deviceScaleFactor: options.embedSize ?? DEFAULT_EMBED_SIZE });
    await setPreparedContent(page, injectFontScale(options.html, options.fontSize));
    await page.evaluate(() => {
      for (const detail of document.querySelectorAll('details:not([open])')) {
        detail.setAttribute('data-markdown-closed', '');
        detail.setAttribute('open', '');
      }
    });
    if (options.source) await embedLocalImages(page, options.source);
    const { html, captures } = await page.evaluate(readMarkdownDOM, EMBED_SELECTOR + ',img,svg,canvas');
    const images = new Map<string, string>();
    for (const id of captures) {
      const bytes = await captureVisual(page, `[data-markdown-media="${id}"]`);
      images.set(id, 'data:image/png;base64,' + Buffer.from(bytes).toString('base64'));
    }
    return Buffer.from(serialize(html, options.format, images, options.markdownStyle));
  } finally {
    await context.close();
  }
}

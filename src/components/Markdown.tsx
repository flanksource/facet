// Renders a markdown string as styled HTML for print and screen.
// Input that isn't markdown still renders: plain text comes through as text,
// and raw HTML is reduced to a formatting-only allowlist.
import React from 'react';
import { marked } from 'marked';

export interface MarkdownProps {
  /** Markdown source. Plain text and text containing raw HTML are both accepted. */
  children?: string | null;
  /** Extra classes on the wrapper. */
  className?: string;
  /**
   * Strip block-level wrappers so the result sits inside a line of text.
   * Useful for table cells and summary rows.
   */
  inline?: boolean;
  /** Trusted id applied to the first parsed heading, for PDF table-of-contents targets. */
  firstHeadingId?: string;
}

// Inline formatting survives everywhere; block tags only outside inline mode.
const INLINE_TAGS = new Set([
  'br', 'span', 'strong', 'em', 'b', 'i', 'del', 'ins', 'mark', 'sub', 'sup',
  'a', 'code', 'kbd', 'samp', 'u', 's', 'small', 'big', 'abbr',
]);

const BLOCK_TAGS = new Set([
  'p', 'hr', 'div', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'pre', 'blockquote',
  'details', 'summary', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);

const ALLOWED_TAGS = new Set([...INLINE_TAGS, ...BLOCK_TAGS]);

// Dropped along with everything up to their closing tag.
const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'link', 'meta',
  'template', 'noscript', 'svg', 'math', 'base', 'title',
]);

const ALLOWED_ATTRS = /^(href|title|align|colspan|rowspan|start|type)$/i;

// A URL without a scheme is relative and always fine; one with a scheme has to
// name a scheme that cannot execute.
const SAFE_SCHEMES = new Set(['http', 'https', 'mailto', 'tel', 'ftp']);

const ESCAPE: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  tab: '\t', newline: '\n', colon: ':', sol: '/',
};

function escapeHTML(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESCAPE[c]);
}

function codePoint(value: number): string {
  try {
    return String.fromCodePoint(value);
  } catch {
    return '';
  }
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => codePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_m, dec: string) => codePoint(parseInt(dec, 10)))
    .replace(/&(\w+);/g, (m, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
}

/**
 * Decides whether a URL is safe to keep. Browsers decode entities and discard
 * ASCII whitespace and control characters before resolving a scheme, so
 * `java\nscript:` reaches the network stack as `javascript:`. The comparison
 * has to run on the same normalized form the browser will see.
 */
function isSafeURL(value: string): boolean {
  const normalized = decodeEntities(value)
    .replace(/[\u0000-\u0020\u007f-\u009f]/g, '')
    .toLowerCase();
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(normalized);
  return !scheme || SAFE_SCHEMES.has(scheme[1]);
}

function safeStyle(value: string) {
  return value.split(';').map(part => part.trim()).filter(part =>
    /^(?:color|background-color|font-size|font-weight|padding|border|border-radius|font-family):\s*(?:[a-z0-9#.% -]+|rgba?\([\d.,% ]+\))$/i.test(part)
  ).join(';');
}

function renderAttrs(attrs: string, name: string): string {
  const kept: string[] = [];
  const pattern = /([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(attrs)) !== null) {
    const [, attr, dq, sq, bare] = match;
    if (attr === 'open' && name === 'details') {
      kept.push('open');
      continue;
    }
    if (attr === 'style' && ['span', 'mark', 'td', 'th'].includes(name)) {
      const style = safeStyle(dq ?? sq ?? bare ?? '');
      if (style) kept.push(`style="${style}"`);
      continue;
    }
    if (!ALLOWED_ATTRS.test(attr)) continue;
    const value = dq ?? sq ?? bare ?? '';
    if ((attr.toLowerCase() === 'href' || attr.toLowerCase() === 'src') && !isSafeURL(value)) continue;
    kept.push(`${attr.toLowerCase()}="${escapeHTML(decodeEntities(value))}"`);
  }
  return kept.length ? ' ' + kept.join(' ') : '';
}

/** Index just past the closing tag for `name`, or the end of the input. */
function endOfElement(html: string, from: number, name: string): number {
  const close = html.toLowerCase().indexOf(`</${name}`, from);
  if (close < 0) return html.length;
  const gt = html.indexOf('>', close);
  return gt < 0 ? html.length : gt + 1;
}

/**
 * Replaces fenced code blocks with a space. Uses indexOf rather than a lazy
 * pattern so a run of unmatched fences cannot drive quadratic backtracking.
 * An unterminated fence is left as text, as the source wrote it.
 */
function stripFences(source: string): string {
  let out = '';
  let i = 0;
  for (;;) {
    const open = source.indexOf('```', i);
    if (open < 0) {
      out += source.slice(i);
      return out;
    }
    out += source.slice(i, open);

    const close = source.indexOf('```', open + 3);
    if (close < 0) {
      out += source.slice(open);
      return out;
    }
    out += ' ';
    i = close + 3;
  }
}

/**
 * Drops tags and comments, keeping the text around them. Scans forward like
 * sanitizeHTML so a removal cannot splice its neighbours into a tag, and a '<'
 * that does not begin one stays put — advisories write "affects < 3.13.1", and
 * matching to the next '>' would swallow the rest of the sentence.
 */
function stripTags(html: string): string {
  const tag = /<\/?[a-zA-Z][\w:-]*(?:[^>"']|"[^"]*"|'[^']*')*>/y;
  let out = '';
  let i = 0;
  while (i < html.length) {
    const next = html.indexOf('<', i);
    if (next < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, next);

    if (html.startsWith('<!--', next)) {
      const end = html.indexOf('-->', next + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    // Without a '>' ahead there is no tag left to find, and letting the matcher
    // rescan the tail from every '<' is what turns this quadratic.
    if (html.indexOf('>', next) < 0) {
      out += html.slice(next);
      break;
    }

    tag.lastIndex = next;
    if (tag.exec(html)) {
      i = tag.lastIndex;
      continue;
    }
    out += '<';
    i = next + 1;
  }
  // Dropping tags can leave a '<' next to text that together reads as a tag.
  // A '<' only matters if a name could follow it, and prose keeps the rest.
  return out.replace(/<(?=[a-zA-Z/!?])/g, '');
}

/**
 * Reduces HTML to a formatting-only subset. Markdown permits raw HTML, and
 * markdown reaching a report is usually third-party text from an upstream
 * advisory or scraper, so scripts, embedded frames, event handlers and
 * javascript: URLs are removed before the result is injected.
 */
export function sanitizeHTML(html: string, options?: { inline?: boolean }): string {
  const allowed = options?.inline ? INLINE_TAGS : ALLOWED_TAGS;
  // Anchored so a tag is only recognised where one actually starts. Scanning
  // forward and rebuilding, rather than deleting substrings in place, is what
  // keeps a removal from splicing its neighbours into a fresh tag.
  const tag = /<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/y;

  let out = '';
  let i = 0;
  while (i < html.length) {
    const next = html.indexOf('<', i);
    if (next < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, next);

    if (html.startsWith('<!--', next)) {
      const end = html.indexOf('-->', next + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<!', next) || html.startsWith('<?', next)) {
      const end = html.indexOf('>', next + 1);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    // No '>' ahead means no tag can start here or later; rescanning the tail
    // from every '<' is what would make this quadratic.
    if (html.indexOf('>', next) < 0) {
      out += html.slice(next).replace(/</g, '&lt;');
      break;
    }

    tag.lastIndex = next;
    const match = tag.exec(html);
    if (!match) {
      // Not the start of a tag, so it is text and must not stay a bare '<'.
      out += '&lt;';
      i = next + 1;
      continue;
    }

    const [, close, rawName, attrs] = match;
    const name = rawName.toLowerCase();
    i = tag.lastIndex;

    if (DROP_WITH_CONTENT.has(name)) {
      if (!close) i = endOfElement(html, i, name);
      continue;
    }
    if (!allowed.has(name)) continue;

    out += close ? `</${name}>` : `<${name}${renderAttrs(attrs, name)}>`;
  }
  return out;
}

/**
 * Renders markdown to sanitized HTML. Never throws: if the source cannot be
 * parsed it is returned as escaped text so the surrounding page still renders.
 */
export function renderMarkdown(source: string, options?: { inline?: boolean; firstHeadingId?: string }): string {
  let html: string;
  try {
    const parsed = options?.inline
      ? marked.parseInline(source, { async: false, gfm: true })
      : marked.parse(source, { async: false, gfm: true, breaks: true });
    html = sanitizeHTML(parsed as string, { inline: options?.inline });
  } catch {
    html = escapeHTML(source);
  }

  if (options?.firstHeadingId !== undefined) {
    if (options.inline || !/^[A-Za-z][A-Za-z0-9_.:-]*$/.test(options.firstHeadingId)) {
      throw new Error(`Invalid first heading id "${options.firstHeadingId}"`);
    }
    const anchored = html.replace(/<h([1-6])>/, `<h$1 id="${options.firstHeadingId}">`);
    if (anchored === html) throw new Error(`Markdown has no first heading for id "${options.firstHeadingId}"`);
    return anchored;
  }
  return html;
}

/**
 * Flattens markdown to a single line of text, for summary rows and other places
 * that need the prose without any markup.
 */
export function markdownToPlainText(source: string): string {
  return stripTags(stripFences(source).replace(/<br\s*\/?>/gi, ' '))
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*[#>*-]+\s*/gm, '')
    .replace(/(\*\*|__|\*|_)/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export default function Markdown({ children, className, inline, firstHeadingId }: MarkdownProps) {
  const source = typeof children === 'string' ? children : '';
  const html = React.useMemo(
    () => renderMarkdown(source, { inline, firstHeadingId }),
    [source, inline, firstHeadingId],
  );

  if (!html) return null;

  const classes = ['facet-markdown', inline ? 'facet-markdown--inline' : '', className]
    .filter(Boolean)
    .join(' ');

  if (inline) {
    return <span className={classes} dangerouslySetInnerHTML={{ __html: html }} />;
  }
  return <div className={classes} dangerouslySetInnerHTML={{ __html: html }} />;
}

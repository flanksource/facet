import { defaultHandlers, type Handle, type Options } from 'hast-util-to-mdast';
import type { markdownPolicy } from './policy.js';

type Element = Parameters<Handle>[1];
type Supports = ReturnType<typeof markdownPolicy>;
const block = (value: string) => ({ type: 'html' as const, value });
// Mark generated inline tokens as phrasing so toMdast keeps them in their paragraph.
const html = (value: string) => ({ ...block(value), data: { hName: 'span' } });
const escape = (s: unknown) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const colors = new Map([
  ['success', '#15803d'], ['positive', '#15803d'], ['danger', '#b91c1c'], ['error', '#b91c1c'],
  ['warning', '#a16207'], ['pending', '#a16207'], ['neutral', '#475569'], ['info', '#1d4ed8'],
]);

function progress(node: Element, supports: Supports) {
  const p = node.properties;
  const min = Number(p.dataMin ?? 0);
  const max = Number(p.dataMax);
  const raw = Number(p.dataValue);
  const value = Math.max(min, Math.min(max, raw));
  if (![min, max, raw].every(Number.isFinite) || max <= min) throw Error('Invalid Markdown progress range');
  const percent = Math.round(100 * (value - min) / (max - min));
  const count = Math.round(percent / 10);
  const parts = node.children.flatMap(child => {
    if (child.type !== 'element' || child.properties.dataMarkdownCount == null) return [];
    const size = Number(child.properties.dataMarkdownCount);
    if (!Number.isFinite(size) || size < 0) throw Error('Invalid Markdown segment');
    return [{ size, color: String(child.properties.dataColor) }];
  });
  if (!parts.length) parts.push({size: value - min, color: colors.get(String(p.dataMarkdownTone)) ?? '#2563eb'});
  const total = parts.reduce((sum, part) => sum + part.size, 0);
  if (Math.abs(total - (value - min)) > 1e-6) throw Error('Markdown progress segments disagree with value');
  parts.push({size: max - value, color: '#cbd5e1'});
  const rules = parts.filter(part => part.size > 0).map(({size, color}) => {
    if (!/^#[\da-f]{6}$/i.test(color)) throw Error('Invalid Markdown progress color');
    return '\\color{' + color + '}\\rule{' + Number((80 * size / (max - min)).toFixed(2)) + 'pt}{8pt}';
  });
  const bar = supports(parts.length > 2 ? 'stackedRules' : 'rule')
    ? '$' + rules.join('') + '$' : '█'.repeat(count) + '░'.repeat(10 - count);
  return [html(bar), {type:'text' as const, value: ' ' + [percent + '%', p.dataLabel, p.ariaValueText].filter(Boolean).join(' ')}];
}

function styleFor(node: Element, supports: Supports) {
  const p = node.properties;
  if (p.dataMarkdownKind === 'badge' || p.dataMarkdownKind === 'status') {
    if (!supports('badgeStyle')) return '';
    const color = colors.get(String(p.dataMarkdownTone)) ?? '#475569';
    return 'color:' + color + ';background-color:' + color + '16;border:1px solid ' + color + ';border-radius:4px;padding:1px 4px;font-weight:600';
  }
  if (!supports('textColor')) return '';
  return String(p.dataCss ?? '').split(';').filter(pair =>
    /^(?:color|background-color|font-size|font-weight|padding|border|border-radius|font-family):[a-z0-9#.,%() -]+$/i.test(pair) &&
    !/(?:url|expression|var)\s*\(/i.test(pair)).join(';');
}

function styledTable(table: Element, supports: Supports) {
  let styled = false;
  function render(node: Element): string | undefined {
    const tag = node.tagName;
    if (!/^(table|thead|tbody|tfoot|tr|td|th|strong|b|em|i|ins|del|s|mark|kbd|code|sup|sub|span|u|small|big|a|br)$/.test(tag)) return;
    if (node.properties.dataValue !== undefined) return progress(node, supports).map(part => escape(part.value)).join('');
    if (tag === 'br') return '<br>';
    const css = styleFor(node, supports);
    if (css && (tag === 'th' || tag === 'td')) styled = true;
    let attrs = css ? ' style="' + css + '"' : '';
    const { align, href } = node.properties;
    if (/^(left|right|center)$/.test(String(align))) attrs += ' align="' + align + '"';
    if (tag === 'a') {
      if (typeof href !== 'string' || !/^(?:https?:\/\/|#|\.\/)/i.test(href)) return;
      attrs += ' href="' + escape(href) + '"';
    }
    let content = '';
    for (const child of node.children) {
      const value = child.type === 'text' ? escape(child.value) : child.type === 'element' ? render(child) : undefined;
      if (value === undefined) return;
      content += value;
    }
    return '<' + tag + attrs + '>' + content + '</' + tag + '>';
  }
  const result = render(table);
  return styled && result ? block(result.replaceAll('\n',' ')) : undefined;
}

export function markdownHandlers(supports: Supports, captures: Map<string,string>): Options['handlers'] {
  const inline: Handle = (state, node) => {
    const p = node.properties;
    if (typeof p.dataMarkdownMath === 'string') {
      const math = p.dataMarkdownMath;
      const symbol = /^\\(?:checkmark|times|triangle|bullet|circ|blacksquare)$/;
      const color = /^\\(?:textcolor|color)\{(?:[a-zA-Z]+|#[\da-fA-F]{6})\}\{([^{}]+)\}$/.exec(math);
      if ((supports('mathSymbols') && symbol.test(math)) ||
          (supports('mathColor') && color && (symbol.test(color[1]) || /^[\w .+-]+$/.test(color[1])))) {
        return html('$' + math + '$');
      }
      return {type:'inlineCode', value:math};
    }
    if (typeof p.dataMarkdownColor === 'string') {
      const color = p.dataMarkdownColor;
      if (!/^(?:#[\da-f]{3}(?:[\da-f]{3})?|(?:rgb|hsl)\([\d.,% ]+\))$/i.test(color)) throw Error('Invalid Markdown color literal');
      if (supports('swatches')) return {type:'inlineCode',value:color};
      return supports('textColor') ? html('<span style="color:' + color + '">' + color + '</span>') : {type:'text',value:color};
    }
    if (p.dataValue !== undefined) return progress(node, supports);
    const children = state.all(node);
    if (p.dataMarkdownSymbol) children.unshift({type:'text',value:String(p.dataMarkdownSymbol) + ' '});
    const css = styleFor(node, supports);
    let tag = node.tagName;
    if (tag === 'u' && !supports('underline')) tag = 'ins';
    if (['small','big'].includes(tag) && !supports('typography')) return children;
    if (tag === 'abbr' && !supports('abbreviation')) return children;
    if (tag === 'font' || tag === 'div') tag = 'span';
    if (tag === 'span' && !css) {
      if (['badge','status'].includes(String(p.dataMarkdownKind)) && children.length) {
        if (p.dataMarkdownSymbol) node.children.unshift({ type:'text', value:String(p.dataMarkdownSymbol) + ' ' });
        return defaultHandlers.strong(state, node);
      }
      return children;
    }
    const title = tag === 'abbr' && p.title ? ' title="' + escape(p.title) + '"' : '';
    return [html('<' + tag + title + (css ? ' style="' + css + '"' : '') + '>'), ...children, html('</' + tag + '>')];
  };
  return {
    span:inline, font:inline, mark:inline, kbd:inline, sup:inline, sub:inline, ins:inline, u:inline,
    small:inline, big:inline, abbr:inline, s:inline,
    table(state,node) {
      if (supports('tableStyle')) {
        const styled = styledTable(node, supports);
        if (styled) return styled;
      }
      return defaultHandlers.table(state,node);
    },
    details(state,node) {
      const summary = node.children.find(n => n.type === 'element' && n.tagName === 'summary');
      const title = summary?.type === 'element' ? summary.properties.dataLabel : undefined;
      node.children = node.children.filter(n => n !== summary);
      return [block((node.properties.open ? '<details open>' : '<details>') + '\n<summary>' + escape(title ?? 'Details') + '</summary>'),
        ...state.toFlow(state.all(node)), block('</details>')];
    },
    img(_, node) {
      const p = node.properties;
      const url = captures.get(String(p.dataMarkdownCapture)) ?? p.src;
      if (typeof url !== 'string' || !/^(?:data:image\/(?:png|gif|jpeg|webp|avif);base64,|https?:\/\/)/i.test(url)) throw Error('Missing Markdown image');
      const alt = String(p.alt ?? '');
      const dimensions = ['width','height'].filter(key => /^[1-9]\d*$/.test(String(p[key]))).map(key => key + '="' + p[key] + '"');
      if (dimensions.length) return html('<img src="' + escape(url) + '" alt="' + escape(alt) + '" ' + dimensions.join(' ') + '>');
      return { type:'image',url,alt };
    },
    blockquote(state,node) {
      const children = state.toFlow(state.all(node));
      const tone = String(node.properties.dataTone);
      if (/^(note|tip|important|warning|caution)$/.test(tone)) {
        const label = tone[0].toUpperCase() + tone.slice(1);
        children.unshift({type:'paragraph',children:[supports('alerts')
          ? html('[!' + tone.toUpperCase() + ']')
          : {type:'strong',children:[{type:'text',value:label}]}]});
      }
      return {type:'blockquote',children};
    },
  };
}

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SyntaxHighlighter from './SyntaxHighlighter';

const render = (code: string, language: string) => renderToStaticMarkup(<SyntaxHighlighter code={code} language={language} />);

// What a browser would show: tags dropped, entities decoded.
const entities: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };
const visibleText = (html: string) => html.replace(/<[^>]*>|&(?:lt|gt|quot|#39|amp);/g, (match) => entities[match] ?? '');

describe('SyntaxHighlighter', () => {
  it.each([
    ['sql', 'SELECT dbo.get_country() AS CountryToken -- ZIM ,'],
    ['sql', "IF a < 3\nBEGIN\n  -- c\nEND"],
    ['bash', '$ kubectl apply -f x.yaml --dry-run # go'],
  ])('renders %s source as well-formed spans whose text is the source', (language, source) => {
    const html = render(source, language);
    expect(html).not.toMatch(/&lt;span|span&gt;|SELECTspan>/);
    expect(visibleText(html)).toBe(source);
  });

  it('escapes < in SQL exactly once and wraps the keyword in one span', () => {
    const html = render('SELECT 1 WHERE a < b', 'sql');
    expect(html).toContain('a &lt; b');
    expect(html).not.toContain('&amp;lt;');
    expect(html).toContain('<span style="color: #569cd6;">SELECT</span>');
  });
});

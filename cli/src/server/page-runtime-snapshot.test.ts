// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { prepareSnapshot } from './page-runtime-snapshot.js';

const pdf = { rootId: null, pruneUnusedFonts: false };
const html = { rootId: 'facet-root', pruneUnusedFonts: true };

describe('prepareSnapshot', () => {
  it('removes executable snapshot markup while preserving styles and PDF targets', () => {
    const source = `<!doctype html><html onload="alert(0)"><head><meta http-equiv="refresh" content="0;url=https://example.test">
    <style>p { color: navy; }</style></head><body><iframe srcdoc="<script>fetch('/frame')</script>"></iframe>
    <svg><script>alert(1)</script><rect onLoad="alert(4)" /></svg><img src="data:image/png;base64,AA==" onerror="alert(2)">
    <a href="java&#9;script:alert(3)">Unsafe</a><a href="#section">Details</a><p id="section">Report</p></body></html>`;
    const snapshot = prepareSnapshot(source, pdf);
    expect(snapshot).toContain('Content-Security-Policy');
    expect(snapshot).toContain('p { color: navy; }');
    expect(snapshot).toContain('<a href="#section">Details</a>');
    expect(snapshot).toContain('<p id="section">Report</p>');
    expect(snapshot).not.toMatch(/<script|<iframe|onerror|http-equiv="refresh"|alert\(/);
  });

  it('renames the frame mount so standalone HTML embedders find #facet-root', () => {
    const snapshot = prepareSnapshot('<!doctype html><html><head></head><body><div id="root"><svg data-facet-arrow="true"></svg></div></body></html>', html);
    expect(snapshot).toContain('<div id="facet-root"><svg data-facet-arrow="true"></svg></div>');
    expect(snapshot).not.toContain('id="root"');
  });

  it('drops the per-process runtime origin from inlined stylesheets so repeated renders are identical', () => {
    const render = (port: number) => prepareSnapshot(`<!doctype html><html><head><style data-page-runtime-base="http://127.0.0.1:${port}/npm/@flanksource/facet/dist/styles.css">.card{color:red}</style></head><body><div id="root"></div></body></html>`, html);
    expect(render(53605)).toBe(render(54009));
    expect(render(53605)).toContain('<style>.card{color:red}</style>');
  });

  it('fails when the snapshot has no frame mount to rename', () => {
    expect(() => prepareSnapshot('<!doctype html><html><body><p>Report</p></body></html>', html)).toThrow('no #root mount');
  });

  it('keeps only the font subsets whose unicode-range covers the document text', () => {
    const face = (name: string, range?: string) => `@font-face{font-family:"${name}";src:url(data:font/woff2;base64,AA==)${range ? `;unicode-range:${range}` : ''}}`;
    const styles = [
      face('latin', 'U+0000-00FF, U+0131, U+FFFD'),
      face('cyrillic', 'U+0301, U+0400-045F, U+0490-0491'),
      face('greek', 'U+0370-0377, U+037A-037F'),
      face('arrows', 'U+219?'),
      face('unranged'),
    ].join('\n');
    const snapshot = prepareSnapshot(`<!doctype html><html><head><style>${styles} .card{color:red}</style></head><body><div id="root">Read → write</div></body></html>`, html);
    expect(['latin', 'cyrillic', 'greek', 'arrows', 'unranged'].filter(name => snapshot.includes(`font-family:"${name}"`))).toEqual(['latin', 'arrows', 'unranged']);
    expect(snapshot).toContain('.card{color:red}');
  });

  it('leaves every font subset in a PDF snapshot', () => {
    const style = '@font-face{font-family:"greek";unicode-range:U+0370-0377}';
    expect(prepareSnapshot(`<!doctype html><html><head><style>${style}</style></head><body>Report</body></html>`, pdf)).toContain(style);
  });
});

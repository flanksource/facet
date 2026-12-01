import { describe, expect, it } from 'vitest';
import { browserPageFiles, PAGE_LAYOUT_RUNTIME } from './browser-page';
import { PAGE_SIZE_PRESETS } from '../utils/page-size-presets';

const MM_TO_PX = 96 / 25.4;

interface Measurement { width: number; height: number; rules: string[] }
const { measurePage } = new Function(`${PAGE_LAYOUT_RUNTIME}\nreturn { measurePage };`)() as {
  measurePage: (root: unknown) => Measurement;
};

function fakeRoot(sizes: string[], { scrollWidth = 1190, scrollHeight = 2000 } = {}) {
  return {
    scrollWidth,
    scrollHeight,
    querySelectorAll: () => sizes.map((size) => ({ getAttribute: () => size })),
  };
}

function layout(ext: string) {
  return browserPageFiles({ ext, code: '', header: '', footer: '', css: '' }).files;
}

describe('browser template formats', () => {
  it.each(['tsx', 'jsx'])('renders %s as an authored React component', (ext) => {
    const result = browserPageFiles({ ext, code: 'export default () => <h1>Hello</h1>', header: '', footer: '', css: '' });
    expect(result.page).toBe(`report.${ext}`);
    expect(result.files['layout.tsx']).toContain('const props = { data }');
    expect(result.files['layout.tsx']).not.toContain('<Document title=');
  });
  it('wraps MDX in a document and page', () => {
    const result = browserPageFiles({ ext: 'mdx', code: '# Hello', header: '', footer: '', css: '' });
    expect(result.files['layout.tsx']).toContain('<Document title=');
  });
  it('rejects unsupported template extensions', () => {
    expect(() => browserPageFiles({ ext: 'html', code: '', header: '', footer: '', css: '' })).toThrow('Unsupported browser template extension: html');
  });
});

describe('browser page width and print size', () => {
  it('sizes an a4 page to its preset width instead of the preview pane', () => {
    const { width, height, rules } = measurePage(fakeRoot(['a4']));
    expect({ width, height, rules }).toEqual({
      width: Math.ceil(PAGE_SIZE_PRESETS.a4.width * MM_TO_PX),
      height: 2000,
      rules: [
        `#facet-browser-page { width: ${Math.ceil(PAGE_SIZE_PRESETS.a4.width * MM_TO_PX)}px; }`,
        '#facet-browser-page [data-page-size="a4" i] { width: 210mm; max-width: none; }',
      ],
    });
  });

  it('uses the px width of a canvas preset', () => {
    const { width, rules } = measurePage(fakeRoot(['powerpoint-wide']));
    expect({ width, rules }).toEqual({
      width: 1280,
      rules: ['#facet-browser-page { width: 1280px; }', '#facet-browser-page [data-page-size="powerpoint-wide" i] { width: 1280px; max-width: none; }'],
    });
  });

  it('prints at the widest page when sizes are mixed and de-duplicates repeated sizes', () => {
    const { width, rules } = measurePage(fakeRoot(['A4', 'a4', 'a3-landscape', 'powerpoint-standard']));
    expect(width).toBe(Math.ceil(420 * MM_TO_PX));
    expect(rules).toHaveLength(4);
    expect(rules[0]).toBe(`#facet-browser-page { width: ${Math.ceil(420 * MM_TO_PX)}px; }`);
  });

  it('resolves custom WxH sizes in millimetres', () => {
    const { width, rules } = measurePage(fakeRoot(['297x210']));
    expect({ width, rules }).toEqual({
      width: Math.ceil(297 * MM_TO_PX),
      rules: [`#facet-browser-page { width: ${Math.ceil(297 * MM_TO_PX)}px; }`, '#facet-browser-page [data-page-size="297x210" i] { width: 297mm; max-width: none; }'],
    });
  });

  it('falls back to measured width only when the document has no page element', () => {
    expect(measurePage(fakeRoot([], { scrollWidth: 640.2 }))).toEqual({ width: 641, height: 2000, rules: [] });
  });

  it('throws for an unknown page size preset', () => {
    expect(() => measurePage(fakeRoot(['a4', 'tabloid-xl']))).toThrow('Unknown page size preset: tabloid-xl');
  });

  it('embeds widths derived from the preset table, not a hand-written copy', () => {
    const embedded = JSON.parse(/const PAGE_PRESET_WIDTHS = (\{.*\});/.exec(PAGE_LAYOUT_RUNTIME)![1]);
    expect(embedded).toEqual(Object.fromEntries(Object.entries(PAGE_SIZE_PRESETS).map(([name, { width, unit }]) => [name, [width, unit]])));
  });
});

describe('browser page layout wiring', () => {
  it.each(['tsx', 'mdx'])('%s layout sizes @page from the page preset width and the measured height', (ext) => {
    const source = layout(ext)['layout.tsx'];
    expect(source).toContain(PAGE_LAYOUT_RUNTIME);
    expect(source).toContain("'@page { size: ' + width + 'px ' + height + 'px; margin: 0; }'");
    expect(source).not.toContain('page.scrollWidth');
  });

  it('centers the whole document sheet, header and footer included, over a neutral backdrop on screen only', () => {
    const css = layout('tsx')['report.css'];
    const [screen, print] = css.split('@media print');
    expect(screen).toMatch(/@media screen \{[^]*#facet-browser-page:has\(\[data-page-size\]\) \{[^}]*margin-left: auto; margin-right: auto;[^}]*background: white;[^}]*box-shadow/);
    expect(screen).toMatch(/:has\(#facet-browser-page \[data-page-size\]\)[^{]*\{[^}]*background: #e5e7eb/);
    expect(print).not.toMatch(/box-shadow|margin-left: auto|#e5e7eb/);
  });

  it('keeps a markdown page padding inside the sheet rather than around it', () => {
    const source = layout('md')['layout.tsx'];
    expect(source).toContain('<Page margins={{ top: 15, right: 15, bottom: 15, left: 15 }}>');
    expect(source).not.toContain('p-8');
  });
});

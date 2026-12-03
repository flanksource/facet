import { PAGE_SIZE_PRESETS } from '../utils/page-size-presets';

const pagePresetWidths = Object.fromEntries(Object.entries(PAGE_SIZE_PRESETS).map(([name, { width, unit }]) => [name, [width, unit]]));

/**
 * Plain JavaScript embedded verbatim in the generated layout (and evaluated by its unit test).
 * It must not reference module scope. Widths come from the shared page-size preset table.
 */
export const PAGE_LAYOUT_RUNTIME = String.raw`const PAGE_PRESET_WIDTHS = ${JSON.stringify(pagePresetWidths)};
const PAGE_MM_TO_PX = 96 / 25.4;
function resolvePageSize(name) {
  const key = name.toLowerCase();
  if (Object.hasOwn(PAGE_PRESET_WIDTHS, key)) { const [width, unit] = PAGE_PRESET_WIDTHS[key]; return { key, width, unit }; }
  const custom = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(key);
  if (custom && Number(custom[1]) > 0 && Number(custom[2]) > 0) return { key, width: Number(custom[1]), unit: 'mm' };
  throw new Error('Unknown page size preset: ' + name);
}
function measurePage(root) {
  const sizes = new Map();
  for (const element of root.querySelectorAll('[data-page-size]')) { const size = resolvePageSize(element.getAttribute('data-page-size')); sizes.set(size.key, size); }
  const widths = [...sizes.values()].map(({ width, unit }) => unit === 'mm' ? width * PAGE_MM_TO_PX : width);
  const width = Math.max(1, Math.ceil(widths.length ? Math.max(...widths) : root.scrollWidth));
  const pages = [...sizes.values()].map(({ key, width, unit }) => '#facet-browser-page [data-page-size="' + key + '" i] { width: ' + width + unit + '; max-width: none; }');
  return {
    width,
    height: Math.max(1, Math.ceil(root.scrollHeight)),
    // The document's own header and footer sit outside its pages, so the whole sheet takes the widest page's width.
    rules: pages.length ? ['#facet-browser-page { width: ' + width + 'px; }', ...pages] : [],
  };
}`;

export function browserPageFiles(options: { code: string; ext: string; header: string; footer: string; css: string; themeModule?: string }): { page: string; files: Record<string, string> } {
  if (!['tsx', 'jsx', 'mdx', 'md'].includes(options.ext)) throw new Error(`Unsupported browser template extension: ${options.ext}`);
  const component = options.ext === 'tsx' || options.ext === 'jsx';
  const page = `report.${options.ext}`;
  return { page, files: {
    [page]: options.code,
    'header.tsx': options.header || 'export default function Header() { return null; }',
    'footer.tsx': options.footer || 'export default function Footer() { return null; }',
    'custom.css': options.css,
    'layout.tsx': `import React, { useLayoutEffect, useRef } from 'react';
import * as facet from '@flanksource/facet';
import * as themeModule from ${JSON.stringify(options.themeModule ?? '@flanksource/facet/Theme')};
import Header from './header.tsx';
import Footer from './footer.tsx';
import './report.css';
import './custom.css';
${PAGE_LAYOUT_RUNTIME}
export const meta = { tailwind: 'dynamic' };
export default function Layout({ children, data }) {
  const root = useRef(null);
  useLayoutEffect(() => {
    const style = document.createElement('style');
    const size = () => { const { width, height, rules } = measurePage(root.current); style.textContent = [...rules, '@page { size: ' + width + 'px ' + height + 'px; margin: 0; }'].join('\\n'); };
    document.head.append(style); size();
    const resize = new ResizeObserver(size); resize.observe(root.current);
    const mutation = new MutationObserver(size); mutation.observe(root.current, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-page-size'] });
    window.addEventListener('beforeprint', size);
    return () => { resize.disconnect(); mutation.disconnect(); style.remove(); window.removeEventListener('beforeprint', size); };
  }, []);
  const props = ${component ? '{ data }' : "data && typeof data === 'object' && !Array.isArray(data) ? { ...Object.fromEntries(Object.entries(data).filter(([name]) => !['key', 'ref', 'children'].includes(name))), data } : { data }"};
  const { ThemeProvider, Document, Page } = facet;
  return <ThemeProvider theme={themeModule.theme ?? themeModule.facetTheme} options={data?.theme} overrides={${JSON.stringify({ header: !!options.header, footer: !!options.footer })}}><div ref={root} id="facet-browser-page"><Header {...props} /><div className={${JSON.stringify(component ? '' : 'prose max-w-none')}}>{${component ? 'React.cloneElement(children, props)' : '<Document title={data?.title}><Page margins={{ top: 15, right: 15, bottom: 15, left: 15 }}>{React.cloneElement(children, { ...props, components: facet.mdxComponents })}</Page></Document>'}}</div><Footer {...props} /></div></ThemeProvider>;
}`,
    'report.css': `html, body { margin: 0; padding: 0; background: white; }
#facet-browser-page { display: flow-root; width: 100%; }
@media screen {
  html:has(#facet-browser-page [data-page-size]), body:has(#facet-browser-page [data-page-size]) { background: #e5e7eb; }
  body:has(#facet-browser-page [data-page-size]) { padding: 24px 16px; }
  #facet-browser-page:has([data-page-size]) { margin-left: auto; margin-right: auto; background: white; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2), 0 4px 16px rgba(0, 0, 0, 0.08); }
}
@media print {
  html, body, #root, #facet-browser-page { height: auto !important; min-height: 0 !important; overflow: visible !important; margin: 0 !important; padding: 0 !important; }
  #facet-browser-page [data-page-size] { display: block !important; height: auto !important; min-height: 0 !important; }
  #facet-browser-page * { break-before: auto !important; break-after: auto !important; break-inside: auto !important; page-break-before: auto !important; page-break-after: auto !important; page-break-inside: auto !important; }
}`,
  } };
}

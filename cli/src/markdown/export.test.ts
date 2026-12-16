import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'puppeteer-core';
import sharp from 'sharp';
import { launchBrowser } from '../browser/chrome.js';
import { generateMarkdownBuffer } from './index.js';
import { rasterizeEmbeds } from '../utils/pdf-embed-raster.js';
import { generatePDFBuffer } from '../utils/pdf-generator.js';
import { writeMarkdown } from './files.js';
import { readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

describe('self-contained Markdown', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await launchBrowser(); });
  afterAll(async () => { await browser?.close(); });

  it('keeps progress visible in styled tables and clamps the bar', async () => {
    const html = '<table><tr><td style="background-color:red"><progress max="100" value="75"></progress></td></tr></table>' +
      '<div role="progressbar" aria-valuenow="150" aria-valuetext="150 points"></div>';
    const md = (await generateMarkdownBuffer({ browser, html, format: 'gfm-azure-devops' })).toString();
    expect(md).toContain('75%');
    expect(md).toContain('██████████ 100% 150 points');
  });

  it('resolves project-root images and ignores invisible images', async () => {
    const root = await mkdtemp('.tmp/images-');
    try {
      const logo = await sharp({create:{width:5,height:5,channels:3,background:'blue'}}).png().toBuffer();
      await writeFile(join(root, 'logo.png'), logo);
      const html = '<img src="/logo.png"><img style="opacity:0" src="missing.png"><img style="visibility:hidden" src="hidden.png">';
      const md = await generateMarkdownBuffer({browser, html, format:'gfm', source:{root,entryFile:'src/index.tsx'}});
      expect(md.toString()).toContain(logo.toString('base64'));
      const path = join(root, 'icons.md');
      const url = 'data:image/png;base64,' + logo.toString('base64');
      await writeMarkdown(path, '![](' + url + ')' + url);
      expect(await readFile(path, 'utf8')).toMatch(/^!\[\]\(\.\/icons\.images\/\w+\.png\)data:image/);
    } finally {
      await rm(root, {recursive:true,force:true});
    }
  });

  it('embeds a linked diagram relative to the Markdown source in the PDF', async () => {
    await mkdir('.tmp', { recursive: true });
    const root = await mkdtemp('.tmp/roundtrip-');
    try {
      await mkdir(join(root, 'notes'));
      await writeFile(join(root, 'notes/a b.png'), await sharp({ create: { width: 64, height: 32, channels: 3, background: 'blue' } }).png().toBuffer());
      const raster = await rasterizeEmbeds({
        browser, scale: 1, source: { root, entryFile: 'notes/report.md' },
        html: '<figure style="width:64px;margin:0"><img style="display:block" src="./a%20b.png"></figure>',
      });
      const png = raster.match(/src="data:image\/png;base64,([^"]+)"/);
      expect(png).not.toBeNull();
      const pixel = await sharp(Buffer.from(png![1], 'base64')).resize(1, 1).removeAlpha().raw().toBuffer();
      expect([...pixel]).toEqual([0, 0, 255]);
      const pdf = await generatePDFBuffer(browser, '<img src="./a%20b.png">', { source: { root, entryFile: 'notes/report.md' } });
      expect(pdf.toString('latin1')).toMatch(/\/Subtype\s*\/Image/);
    } finally {
      await rm(root, { recursive: true });
    }
  });

  it.each(['gfm', 'gfm-azure-devops'] as const)('uses semantic text, grids and code in %s', async format => {
    const html = `<div data-markdown-layout>
      <span style="display:inline-flex;gap:4px"><span data-markdown-text="✓ Verified"><svg width="12" height="12"></svg></span><span data-markdown-code="Apply()">styled</span></span>
      <div data-markdown-fence="Total = Due + 1" data-markdown-lines='["Total = 5"]'>math</div>
      <span class="font-mono">Group.20</span>
      <span title="Approved"><svg aria-hidden="true" width="16" height="16"></svg></span>
      <div data-markdown-table><span data-grid-head="0">State</span><span data-grid-cell="0:0">Settled</span></div></div>`;
    const md = (await generateMarkdownBuffer({ browser, html, format })).toString();
    expect(md).toContain('✓ Verified `Apply()`');
    expect(md).toContain('`Group.20`');
    expect(md).toContain('Approved');
    expect(md).toContain('```\nTotal = Due + 1\nTotal = 5\n```');
    expect(md).toMatch(/\| State \|\n\| -+ \|\n\| Settled \|/);
    expect(md).not.toMatch(/data:image|styled|math/);
  });

  it.each(['gfm', 'gfm-azure-devops'] as const)('exports %s in reading order', async format => {
    const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: 'blue' } }).png().toBuffer();
    const source = 'data:image/png;base64,' + png.toString('base64');
    const html = `<div data-header-type="default">omit header</div><h1>Review</h1>
      <p><strong>Ready</strong> <a href="https://example.org">details</a> <img alt="Logo" src="${source}"></p>
      <ol><li>Parent<ul><li>Child</li></ul></li></ol><ul><li><input type="checkbox" checked> Done</li></ul>
      <table><tr><th>Result</th></tr><tr><td>A|B</td></tr></table>
      <pre><code class="language-ts">const ok = true;</code></pre>
      <blockquote class="markdown-alert markdown-alert-tip"><p class="markdown-alert-title">Tip</p><p>Check logs</p></blockquote>
      <div data-facet-callout="warning">Review changes</div>
      <svg aria-label="Chart" width="30" height="20"><circle cx="8" cy="8" r="6"/></svg>
      <div data-facet-diagram><canvas width="32" height="24"></canvas><p>Diagram text</p></div>
      <div hidden>omit hidden</div><div data-facet-slide-notes>omit speaker</div><div data-footer-type>omit footer</div>`;
    const md = (await generateMarkdownBuffer({ browser, html, format })).toString();
    expect(md).toContain('# Review');
    expect(md).toContain('**Ready** [details](https://example.org) ![Logo](' + source + ')');
    expect(md).toMatch(/1\. Parent\s+- Child/);
    expect(md).toContain('- [x] Done');
    expect(md).toContain('A\\|B');
    expect(md).toContain('```ts\nconst ok = true;\n```');
    expect(md).toContain(format === 'gfm' ? '> [!TIP]' : '> **Tip**');
    expect(md).toContain(format === 'gfm' ? '> [!WARNING]' : '> **Warning**');
    expect(md).toContain('> Check logs');
    expect(md).not.toMatch(/omit|Diagram text/);
    const images = [...md.matchAll(/!\[(.*?)\]\(data:image\/png;base64,([\w+/=]+)\)/g)];
    expect(images).toHaveLength(3);
    expect(images[1][1]).toBe('Chart');
    for (const image of images) expect((await sharp(Buffer.from(image[2], 'base64')).metadata()).format).toBe('png');
  });

  it.each(['gfm', 'gfm-azure-devops'] as const)('omits collapsed decorative icons but keeps visible icons and commit text in %s', async format => {
    const icon = '<svg role="presentation" aria-hidden="true" width="10" height="10"><circle cx="5" cy="5" r="4"/></svg>';
    const html = `<span style="display:inline-flex;width:40px">${icon}<span style="flex:none;width:40px">abc123</span></span><p>${icon} Passed</p>`;
    const md = (await generateMarkdownBuffer({ browser, html, format })).toString();
    expect(md).toContain('abc123');
    expect(md).toContain('Passed');
    expect(md.match(/data:image\/png;base64,/g)).toHaveLength(1);
  });

  it.each(['gfm', 'gfm-azure-devops'] as const)('selects compatible styling for %s', async format => {
    const html = `<span data-markdown-kind="badge" data-markdown-tone="success" data-markdown-symbol="✓">Ready</span>
      <progress value="75" max="100"></progress>
      <details open><summary>Changes</summary><p><mark>flag</mark> <kbd>Enter</kbd> <u>seen</u> <sup>2</sup></p>
      <table><tr><th align="right">A</th></tr><tr><td>1</td></tr></table></details>
      <span style="color:red;background:url(x)" onclick="bad()">Risk</span>`;
    const md = (await generateMarkdownBuffer({ browser, html, format })).toString();
    expect(md).toContain('✓ Ready');
    expect(md).toContain('<details open>');
    expect(md).toContain('<summary>Changes</summary>');
    expect(md).toContain('<kbd>Enter</kbd>');
    expect(md).toContain('<sup>2</sup>');
    expect(md).toContain('75');
    expect(md).not.toMatch(/onclick|url\(|<progress/);
    if (format === 'gfm') {
      expect(md).toContain('\\rule');
      expect(md).toContain('<ins>seen</ins>');
      expect(md).not.toContain('style=');
    } else {
      expect(md).toContain('border-radius:');
      expect(md).toMatch(/<span style="[^"]+">✓ Ready<\/span>/);
      expect(md).toContain('<u>seen</u>');
      expect(md).not.toContain('\\rule');
    }
    const portable = (await generateMarkdownBuffer({ browser, html, format, markdownStyle: 'portable' })).toString();
    expect(portable).not.toMatch(/style=|\\rule|<u>/);
  });

  it.each(['gfm', 'gfm-azure-devops'] as const)('preserves safe cell color, segment totals and native diff in %s', async format => {
    const html = '<table><tr><th style="text-align:right">Result</th></tr><tr><td bgcolor="red">A &amp; B</td></tr></table>' +
      '<div data-markdown-fence="- old&#10;+ new" data-markdown-language="diff"></div>' +
      '<div role="progressbar" aria-valuenow="7" aria-valuemax="10" aria-valuetext="4 passed, 3 skipped">' +
      '<span data-markdown-count="4" style="background:green"></span><span data-markdown-count="3" style="background:orange"></span></div>';
    const md = (await generateMarkdownBuffer({browser,html,format})).toString();
    expect(md).toContain('```diff\n- old\n+ new\n```');
    expect(md).toContain('70% 4 passed, 3 skipped');
    if (format === 'gfm') {
      expect(md).toContain('| -: |');
      expect(md).toContain('\\rule{32pt}{8pt}');
      expect(md).not.toContain('style=');
    } else {
      expect(md).toContain('<td style="background-color:rgb(255, 0, 0)">A &amp; B</td>');
      expect(md).toContain('███████░░░');
    }
  });

  it.each(['gfm', 'gfm-azure-devops'] as const)('limits math and color previews in %s', async format => {
    const html = '<p><span data-markdown-math="\\textcolor{#15803d}{\\checkmark}"></span> <span data-markdown-math="\\boxed{no}"></span> <span data-markdown-color="#15803d"></span></p>';
    const md = (await generateMarkdownBuffer({browser,html,format})).toString();
    expect(md).toContain('$\\textcolor{#15803d}{\\checkmark}$');
    expect(md).toContain('`\\boxed{no}`');
    expect(md).toContain(format === 'gfm' ? '`#15803d`' : '<span style="color:#15803d">#15803d</span>');
  });

  it('links sized assets and preserves external images and literal code', async () => {
    await mkdir('.tmp', { recursive: true });
    const root = await mkdtemp('.tmp/sized-');
    try {
      const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'blue' } }).png().toBuffer();
      const src = 'data:image/png;base64,' + bytes.toString('base64');
      const md = await generateMarkdownBuffer({ browser, format: 'gfm', html: '<img width="24" alt="Badge" src="' + src + '">' });
      const path = join(root, 'review.md');
      await writeMarkdown(path, md + '\n![external](https://example.org/icon.png)\n\n`<img src="' + src + '">`');
      const result = await readFile(path, 'utf8');
      expect(result).toMatch(/<img src="\.\/review\.images\/[a-f0-9]+\.png" alt="Badge" width="24">/);
      expect(result).toContain('![external](https://example.org/icon.png)');
      expect(result).toContain('`<img src="' + src + '">`');
    } finally {
      await rm(root, {recursive:true,force:true});
    }
  });

  it('reports a collapsed content visual with its label and dimensions', async () => {
    const html = '<svg aria-label="Revenue" width="0" height="10"></svg>';
    await expect(generateMarkdownBuffer({ browser, html, format: 'gfm' })).rejects.toThrow(/Revenue.*0x10/);
  });

  it('rejects unmeasured diagrams instead of exporting blank captures', async () => {
    const html = '<div data-facet-diagram data-facet-ready="false"></div>';
    await expect(generateMarkdownBuffer({ browser, html, format: 'gfm' })).rejects.toThrow(/--live/);
  });

  it('omits code line numbers and escapes Markdown in prose', async () => {
    const html = '<p>*literal*</p><div data-code-language="js"><pre><code><span class="line-number">1</span>run()</code></pre></div>';
    expect((await generateMarkdownBuffer({ browser, html, format: 'gfm' })).toString()).toBe('\\*literal\\*\n\n```js\nrun()\n```\n');
  });

  it('fails when an image cannot be decoded', async () => {
    await expect(generateMarkdownBuffer({ browser, html: '<img alt="Badge" src="data:image/png;base64,bad">', format: 'gfm' })).rejects.toThrow(/Badge/);
  });
});
    await mkdir('.tmp', { recursive: true });

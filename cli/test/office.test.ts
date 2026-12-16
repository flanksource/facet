import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import sharp from 'sharp';
import JSZip from 'jszip';
import { createServer, type ServerHandle } from '../src/server/preview.js';
import { generateDOCX, generatePPTX, generateGFM, generateGFMAzureDevOps } from '../src/generators/office.js';
import { renderWithServer } from '../src/utils/server-render.js';
import { renderFormatMetadata } from '../src/server/render-format.js';
import { officeText } from './office-xml.js';

const root = resolve(import.meta.dirname, '../..');
const examples = join(root, 'examples/office');
const originalPriority = process.env['FACET_LOW_PRIORITY'];

async function assertArtifact(bytes: Buffer, format: 'docx' | 'pptx', marker: string): Promise<void> {
  const zip = await JSZip.loadAsync(bytes);
  const content = Object.values(zip.files).filter((file) => format === 'docx' ? file.name === 'word/document.xml' : /^ppt\/slides\/slide\d+\.xml$/.test(file.name));
  expect(content.length).toBeGreaterThan(0);
  const text = (await Promise.all(content.map((file) => file.async('string')))).map(officeText).join('\n');
  expect(text).toContain(marker);
}

describe('Document CLI/library and render API', { timeout: 180000 }, () => {
  let scratch: string;
  let project: string;
  let server: ServerHandle;
  beforeAll(async () => {
    process.env['FACET_LOW_PRIORITY'] = '0';
    await mkdir(join(root, '.tmp'), { recursive: true });
    scratch = await mkdtemp(join(root, '.tmp/office-test-'));
    project = join(scratch, 'project');
    await mkdir(project);
    for (const file of ['Report.tsx', 'data.json']) await cp(join(examples, file), join(project, file));
    await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'office-fixture', private: true, type: 'module' }));
    await writeFile(join(project, '.gitignore'), '.facet/\n');
    server = await createServer({ port: 0, templatesDir: project, workers: 1, renderTimeout: 180000,
      maxUploadSize: 52428800, cacheMaxSize: 104857600, cacheDir: join(scratch, 'cache'), verbose: false });
  }, 30000);
  afterAll(async () => {
    await server?.stop();
    if (scratch) await rm(scratch, { recursive: true, force: true });
    if (originalPriority === undefined) delete process.env['FACET_LOW_PRIORITY'];
    else process.env['FACET_LOW_PRIORITY'] = originalPriority;
  });

  it.each(['gfm', 'gfm-azure-devops'] as const)('preserves classified content policy across local, remote and cached %s', async format => {
    const template = join(project, 'Review.tsx');
    const logo = await sharp({ create: { width: 12, height: 8, channels: 3, background: 'green' } }).png().toBuffer();
    await writeFile(join(project, 'logo.png'), logo);
    await writeFile(template, `import { Page, Classified } from '@flanksource/facet';
      export default function Review() { return <Page><h1>Report</h1><img src="./logo.png" alt="Logo"/><Classified tier="Internal">Private</Classified>
        <blockquote className="markdown-alert markdown-alert-note">Review</blockquote></Page>; }`);
    const options = { template, outputNameField: 'name', validate: true, verbose: false,
      outputDir: join(scratch, format), redact: { allow: { tier: ['Public'] } } };
    const generate = format === 'gfm' ? generateGFM : generateGFMAzureDevOps;
    await generate(options);
    const local = await readFile(join(options.outputDir, 'Review.md'), 'utf8');
    expect(local).toContain('# Report');
    const filename = local.match(/!\[Logo\]\(\.\/Review\.images\/([a-f0-9]+\.png)\)/)?.[1];
    expect(filename).toBeDefined();
    expect(await readFile(join(options.outputDir, 'Review.images', filename!))).toEqual(logo);
    await generate({ ...options, outputName: 'embedded', inlineImages: true });
    expect(await readFile(join(options.outputDir, 'embedded.md'), 'utf8')).toContain(`![Logo](data:image/png;base64,${logo.toString('base64')})`);
    expect(local).toContain(format === 'gfm' ? '> [!NOTE]' : '> **Note**');
    expect(local).not.toContain('Private');
    await renderWithServer({ server: { url: server.url }, format, options: { ...options, outputName: 'remote' } });
    expect(await readFile(join(options.outputDir, 'remote.md'), 'utf8')).toBe(local.replaceAll('Review.images/', 'remote.images/'));
    expect(await readFile(join(options.outputDir, 'remote.images', filename!))).toEqual(logo);
    const submit = (markdownStyle?: string) => fetch(`${server.url}/render`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '# Review', ext: 'md', format, markdownStyle }) });
    const result = await (await submit()).json() as { url: string };
    expect(await (await submit()).json()).toEqual(result);
    const cached = await fetch(server.url + result.url);
    expect(cached.headers.get('content-type')).toBe('text/markdown');
    expect(cached.headers.get('content-disposition')).toContain('render.md');
    expect(await cached.text()).toContain('# Review');
    expect((await submit('invalid')).status).toBe(400);
    expect(await (await submit('portable')).json()).not.toEqual(result);
    await renderWithServer({ server: { url: server.url }, format, options: { ...options, outputName: 'portable', markdownStyle: 'portable' } });
    const portable = await readFile(join(options.outputDir, 'portable.md'), 'utf8');
    expect(portable).toContain('> **Note**');
    expect(portable).not.toMatch(/Private|style=|\[!NOTE\]/);
  });

  it.each(['docx', 'pptx'] as const)('renders local TSX to editable %s with data-based output naming', async (format) => {
    const outputDir = join(scratch, `local-${format}`);
    await (format === 'docx' ? generateDOCX : generatePPTX)({ template: join(project, 'Report.tsx'), data: join(project, 'data.json'),
      outputDir, outputNameField: 'name', validate: true, verbose: false });
    await assertArtifact(await readFile(join(outputDir, `quarterly-review.${format}`)), format, 'Quarterly review');
  });

  it.each(['docx', 'pptx'] as const)('renders Markdown to %s through the regular API and cache', async (format) => {
    const request = { code: '# API Office report\n\nEditable **content**.\n\n| Name | Value |\n| --- | --- |\n| North | 120 |', ext: 'md', format };
    const submit = () => fetch(`${server.url}/render`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
    const response = await submit();
    expect(response.status, await response.clone().text()).toBe(200);
    const result = await response.json() as { url: string };
    const file = await fetch(`${server.url}${result.url}`);
    expect(file.headers.get('content-type')).toBe(renderFormatMetadata(format).contentType);
    expect(file.headers.get('content-disposition')).toContain(`.${format}`);
    await assertArtifact(Buffer.from(await file.arrayBuffer()), format, 'API Office report');
    const cached = await submit();
    expect(await cached.json()).toEqual(result);
    const cachedFile = await fetch(`${server.url}${result.url}`);
    expect(cachedFile.headers.get('server-timing')).toBe('cache;desc="hit"');
  });

  it.each([
    ['powerpoint-standard', 9144000], ['powerpoint-wide', 12192000],
  ])('renders PowerPoint presets through the API: %s', async (pageSize, width) => {
    const code = `import { Document, Page } from '@flanksource/facet';
      export default function Presentation() { return <Document pageSize="${pageSize}"><Page><h1>Acme presentation</h1></Page></Document>; }`;
    const response = await fetch(`${server.url}/render`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, ext: 'tsx', format: 'pptx' }) });
    expect(response.status, await response.clone().text()).toBe(200);
    const result = await response.json() as { url: string };
    const download = await fetch(`${server.url}${result.url}`);
    const zip = await JSZip.loadAsync(await download.arrayBuffer());
    expect(await zip.file('ppt/presentation.xml')!.async('string')).toContain(`cx="${width}" cy="6858000"`);
    expect(officeText(await zip.file('ppt/slides/slide1.xml')!.async('string'))).toContain('Acme presentation');
  });

  it.each(['docx', 'pptx'] as const)('streams MDX %s progress and an Office download URL', async (format) => {
    const response = await fetch(`${server.url}/render/stream`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '# {props.title}\n\nMDX **editable** text.', ext: 'mdx', format, data: { title: 'Stream Office report' } }) });
    expect(response.status).toBe(200);
    const stream = await response.text();
    expect(stream).not.toContain('event: error');
    expect(stream).toContain(`rendering-${format}`);
    const result = stream.split('\n\n').find((frame) => frame.startsWith('event: result'));
    expect(result).toBeDefined();
    const data = JSON.parse(result!.split('\n').find((line) => line.startsWith('data: '))!.slice(6)) as { url: string; contentType: string };
    expect(data.contentType).toBe(renderFormatMetadata(format).contentType);
    const file = await fetch(`${server.url}${data.url}`);
    await assertArtifact(Buffer.from(await file.arrayBuffer()), format, 'Stream Office report');
  });

  it.each(['docx', 'pptx'] as const)('renders uploaded projects to %s through the remote CLI path', async (format) => {
    const outputDir = join(scratch, `remote-${format}`);
    await renderWithServer({ server: { url: server.url }, format, options: { template: join(project, 'Report.tsx'), data: join(project, 'data.json'),
      outputDir, outputName: 'remote-office', outputNameField: 'name', validate: true, verbose: false } });
    await assertArtifact(await readFile(join(outputDir, `remote-office.${format}`)), format, 'Quarterly review');
  });
});

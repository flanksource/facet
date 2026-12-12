import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { materializePlaygroundAssets, readStaticFile } from './playground-assets.js';

const roots: string[] = [];
function scratch(): string {
  mkdirSync(resolve('../.tmp'), { recursive: true });
  const root = mkdtempSync(resolve('../.tmp/playground-assets-'));
  roots.push(root);
  return root;
}

const files = {
  'playground-form/playground-form.js': 'export const entry = true;',
  'playground-form/playground-form.css': '.island{color:red}',
  'playground-form/assets/chunk-3f9a.js': 'export const lazy = 1;',
  'playground-form/assets/editor.worker-77.js': 'self.onmessage=()=>{}',
  'playground-form/assets/codicon.ttf': 'font-bytes',
  'page-runtime/sw.js': 'self.addEventListener("fetch",()=>{})',
  'page-runtime/bootstrap.html': '<!doctype html>',
};

function fixtureArchive(): { archive: string; cacheRoot: string; sha256: string } {
  const root = scratch();
  const content = join(root, 'content');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(content, name, '..'), { recursive: true });
    writeFileSync(join(content, name), text);
  }
  const archive = join(root, 'playground-assets.tgz');
  execFileSync('tar', ['-czf', archive, '-C', content, '.']);
  return { archive, cacheRoot: join(root, 'cache'), sha256: createHash('sha256').update(readFileSync(archive)).digest('hex') };
}

afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

describe('materializePlaygroundAssets', () => {
  it('unpacks once under a content-hash directory and reuses it without the archive', async () => {
    const options = fixtureArchive();
    const [first, second] = await Promise.all([materializePlaygroundAssets(options), materializePlaygroundAssets(options)]);
    expect(first.root).toBe(join(options.cacheRoot, 'playground-assets', options.sha256));
    expect(second).toEqual(first);
    rmSync(options.archive);
    expect(await materializePlaygroundAssets({ ...options, archive: join(options.cacheRoot, 'gone.tgz') })).toEqual(first);
    expect(readFileSync(join(first.formDir, 'assets/chunk-3f9a.js'), 'utf8')).toBe(files['playground-form/assets/chunk-3f9a.js']);
    expect(readFileSync(join(first.runtimeDir, 'sw.js'), 'utf8')).toBe(files['page-runtime/sw.js']);
  });

  it('rejects an archive whose bytes do not match its content hash', async () => {
    const options = fixtureArchive();
    writeFileSync(options.archive, 'damaged archive');
    await expect(materializePlaygroundAssets({ ...options, sha256: 'a'.repeat(64) })).rejects.toThrow('integrity');
  });

  it('rejects an archive that lacks the playground entry', async () => {
    const root = scratch();
    const content = join(root, 'content');
    mkdirSync(join(content, 'page-runtime'), { recursive: true });
    writeFileSync(join(content, 'page-runtime/sw.js'), 'x');
    const archive = join(root, 'a.tgz');
    execFileSync('tar', ['-czf', archive, '-C', content, '.']);
    const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
    await expect(materializePlaygroundAssets({ archive, cacheRoot: join(root, 'cache'), sha256 })).rejects.toThrow('playground-form.js');
  });
});

describe('readStaticFile', () => {
  async function formDir(): Promise<string> {
    return (await materializePlaygroundAssets(fixtureArchive())).formDir;
  }

  it.each([
    ['playground-form.js', 'text/javascript; charset=utf-8'],
    ['playground-form.css', 'text/css; charset=utf-8'],
    ['assets/chunk-3f9a.js', 'text/javascript; charset=utf-8'],
    ['assets/editor.worker-77.js', 'text/javascript; charset=utf-8'],
    ['assets/codicon.ttf', 'font/ttf'],
  ])('serves %s as %s', async (path, contentType) => {
    const dir = await formDir();
    const file = await readStaticFile(dir, path);
    expect(file?.contentType).toBe(contentType);
    expect(file?.bytes.toString()).toBe(files[`playground-form/${path}` as keyof typeof files]);
  });

  it('serves html with a utf-8 content type', async () => {
    const { runtimeDir } = await materializePlaygroundAssets(fixtureArchive());
    expect((await readStaticFile(runtimeDir, 'bootstrap.html'))?.contentType).toBe('text/html; charset=utf-8');
  });

  it.each([
    ['a missing file', 'assets/missing.js'],
    ['a directory', 'assets'],
    ['an empty path', ''],
    ['parent traversal', '../page-runtime/sw.js'],
    ['nested parent traversal', 'assets/../../page-runtime/sw.js'],
    ['an absolute path', '/etc/passwd'],
    ['a backslash path', 'assets\\..\\..\\page-runtime\\sw.js'],
    ['a NUL byte', 'playground-form.js\0.css'],
  ])('refuses %s', async (_label, path) => {
    expect(await readStaticFile(await formDir(), path)).toBeUndefined();
  });

  it('refuses a symlink that leaves the directory', async () => {
    const dir = await formDir();
    const outside = join(scratch(), 'secret.txt');
    writeFileSync(outside, 'secret');
    symlinkSync(outside, join(dir, 'assets/escape.js'));
    expect(await readStaticFile(dir, 'assets/escape.js')).toBeUndefined();
  });
});

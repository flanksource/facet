import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Page } from 'puppeteer-core';

export interface MarkdownSource {
  root: string;
  entryFile: string;
}

const imageTypes = new Map([
  ['.png', 'png'], ['.jpg', 'jpeg'], ['.jpeg', 'jpeg'], ['.gif', 'gif'],
  ['.avif', 'avif'], ['.webp', 'webp'], ['.svg', 'svg+xml'],
]);

async function localImage(source: MarkdownSource, src: string): Promise<string> {
  const path = decodeURIComponent(src.split(/[?#]/, 1)[0]);
  const type = imageTypes.get(extname(path).toLowerCase());
  if (!type) throw new Error(`Unsupported Markdown image: ${src}`);
  const root = await realpath(source.root);
  const file = await realpath(path.startsWith('/')
    ? resolve(root, '.' + path)
    : resolve(dirname(resolve(source.root, source.entryFile)), path));
  const name = relative(root, file);
  if (isAbsolute(name) || name === '..' || name.startsWith('..' + sep)) throw new Error(`Image outside template project: ${src}`);
  if (!(await stat(file)).isFile()) throw new Error(`Expected an image file: ${src}`);
  return `data:image/${type};base64,${(await readFile(file)).toString('base64')}`;
}

export async function embedLocalImages(page: Page, source: MarkdownSource): Promise<void> {
  const paths = await page.evaluate(() => {
    const images = Array.from(document.images).filter(image => image.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !image.closest('[data-header-type],[data-footer-type],[data-facet-slide-notes]'));
    return [...new Set(images.map(image => image.getAttribute('src')).filter((src): src is string => !!src && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)))];
  });
  if (!paths.length) return;
  const data = await Promise.all(paths.map(async path => [path, await localImage(source, path)] as const));
  await page.evaluate(async entries => {
    const images = new Map(entries);
    await Promise.all(Array.from(document.images, async image => {
      const src = images.get(image.getAttribute('src') ?? '');
      if (!src) return;
      image.src = src;
      await image.decode();
    }));
  }, data);
}

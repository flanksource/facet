import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

// Keep the server response portable. Materialize assets only once the caller
// has chosen the final filename, including for remote CLI renders.
export async function writeMarkdown(path: string, content: Buffer | string): Promise<void> {
  const source = content.toString();
  const tree = unified().use(remarkParse).use(remarkGfm).parse(source);
  const folder = basename(path, '.md') + '.images';
  const directory = join(dirname(path), folder);
  const assets = new Map<string, Buffer>();
  let result = '';
  let offset = 0;
  function visit(node: (typeof tree.children)[number]): void {
    if ('children' in node) node.children.forEach(visit);
    if (!node.position) return;
    const { start, end } = node.position;
    if (node.type === 'html') {
      const fragment = source.slice(start.offset, end.offset);
      for (const img of fragment.matchAll(/<img src="(data:image\/[^"]+)"/g)) {
        materialize(img[1], start.offset! + img.index! + '<img src="'.length);
      }
    }
    if (node.type !== 'image' || /^https?:\/\//i.test(node.url)) return;
    const index = source.lastIndexOf(node.url, end.offset! - node.url.length);
    if (index < start.offset!) throw Error('Missing Markdown image destination');
    materialize(node.url, index);
  }
  function materialize(url: string, start: number) {
    const match = /^data:image\/(png|gif|jpeg|webp|avif);base64,([A-Za-z0-9+/]+=*)$/i.exec(url);
    if (!match || start < offset) throw Error('Invalid embedded Markdown image');
    const bytes = Buffer.from(match[2], 'base64');
    const name = createHash('sha256').update(bytes).digest('hex') + '.' + match[1].toLowerCase();
    assets.set(name, bytes);
    result += source.slice(offset, start) + './' + encodeURIComponent(folder).replaceAll('(', '%28').replaceAll(')', '%29') + '/' + name;
    offset = start + url.length;
  }
  tree.children.forEach(visit);
  if (assets.size) await mkdir(directory, { recursive: true });
  for (const [name, bytes] of assets) await writeFile(join(directory, name), bytes);
  await writeFile(path, result + source.slice(offset));
}

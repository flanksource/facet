/**
 * Runs via page.evaluate in the trusted host, outside the template frame, so it references nothing outside
 * its own body.
 *
 * `rootId` renames the frame's `#root` mount for standalone HTML, whose embedders measure `#facet-root` as
 * the Vite renderer emits it. `pruneUnusedFonts` drops inlined `@font-face` rules whose `unicode-range`
 * covers none of the document's text: the runtime inlines every subset a web font declares (Cyrillic,
 * Greek, Vietnamese, ...) as base64, which multiplies a standalone file's size for glyphs it never shows.
 */
export function prepareSnapshot(snapshot: string, options: { rootId: string | null; pruneUnusedFonts: boolean }): string {
  const document = new DOMParser().parseFromString(snapshot, 'text/html');
  const removable = 'script, iframe, frame, object, embed, link, base, template, meta[http-equiv]';
  document.querySelectorAll(removable).forEach(element => element.remove());
  for (const element of document.querySelectorAll('*')) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith('on') || /^javascript:/i.test(attribute.value.replace(/[\x00-\x20]/g, ''))) {
        element.removeAttributeNode(attribute);
      }
    }
  }
  // The stylesheet's loopback origin, a per-process port: meaningless once its CSS is inlined, and it would
  // make two snapshots of the same render differ.
  document.querySelectorAll('[data-page-runtime-base]').forEach(element => element.removeAttribute('data-page-runtime-base'));
  if (options.rootId !== null) {
    const root = document.getElementById('root');
    if (!root) throw new Error('Page runtime snapshot has no #root mount');
    root.id = options.rootId;
  }
  if (options.pruneUnusedFonts) {
    const text = new Set<number>();
    for (const character of document.body.textContent ?? '') text.add(character.codePointAt(0)!);
    // Printable ASCII is always kept, so a face serving the template's base glyphs never depends on this pass.
    for (let code = 0x20; code < 0x7f; code++) text.add(code);
    const used = (range: string) => range.split(',').some(part => {
      const match = /^\s*U\+([0-9a-f?]+)(?:-([0-9a-f]+))?\s*$/i.exec(part);
      if (!match) return true;
      const start = parseInt(match[1]!.replace(/\?/g, '0'), 16);
      const end = parseInt(match[2] ?? match[1]!.replace(/\?/g, 'f'), 16);
      for (const code of text) if (code >= start && code <= end) return true;
      return false;
    });
    for (const style of document.querySelectorAll('style')) {
      style.textContent = (style.textContent ?? '').replace(/@font-face\s*\{[^{}]*\}/g, face => {
        const range = /unicode-range\s*:\s*([^;}]+)/i.exec(face);
        return !range || used(range[1]!) ? face : '';
      });
    }
  }
  const csp = document.createElement('meta');
  csp.httpEquiv = 'Content-Security-Policy';
  csp.content = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  document.head.prepend(csp);
  return '<!doctype html>\n' + document.documentElement.outerHTML;
}

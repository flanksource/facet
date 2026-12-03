import { describe, expect, it } from 'vitest';
import { combineHTMLAndCSS } from './renderer.js';

// A browser decodes a document with no charset in its first 1024 bytes as
// windows-1252, which turns UTF-8 "·" into "Â·". The charset has to lead the
// head, ahead of inlined CSS that can run to hundreds of kilobytes.
const css = 'body { color: red }';
const charsetFirst = /^<!DOCTYPE html>\s*<html[^>]*>\s*<head[^>]*>\s*<meta charset="utf-8">/i;

describe('combineHTMLAndCSS', () => {
  it.each([
    ['a document with a head', '<!DOCTYPE html><html><head><title>·</title></head><body>·</body></html>'],
    ['a document with no head', '<!DOCTYPE html><html data-facet-notes="show"><body>·</body></html>'],
  ])('leads the head of %s with a utf-8 charset, before the inlined CSS', (_, html) => {
    const combined = combineHTMLAndCSS(html, css);
    expect({ charsetFirst: charsetFirst.test(combined), css: combined.includes(`<style>${css}</style>`) }).toEqual({ charsetFirst: true, css: true });
  });

  it('leads a fragment wrapped into a document with a utf-8 charset', () => {
    expect(combineHTMLAndCSS('<div>·</div>', css)).toMatch(/<head>\s*<meta charset="utf-8">/);
  });

  it.each([
    ['a bare fragment', '<div>·</div>', '<meta charset="utf-8">\n<div>·</div>'],
    ['a bare fragment after a doctype', '<!DOCTYPE html>\n<div>·</div>', '<!DOCTYPE html>\n<meta charset="utf-8">\n<div>·</div>'],
  ])('declares utf-8 for %s when there is no CSS to inline', (_, html, expected) => {
    expect(combineHTMLAndCSS(html, '')).toBe(expected);
  });

  it('keeps the charset a document declares, adding none', () => {
    const html = '<!DOCTYPE html><html><head><meta charSet="UTF-8"/><title>t</title></head><body></body></html>';
    expect(combineHTMLAndCSS(html, css).match(/charset=/gi)).toHaveLength(1);
  });
});

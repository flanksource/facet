import { describe, expect, it } from 'vitest';
import { parseLiveRenderer, selectLiveRenderer } from './live-renderer-select.js';

describe('selectLiveRenderer', () => {
  it.each([
    { name: 'inline HTML', options: { htmlMode: 'inline' as const }, renderer: 'page-runtime' },
    { name: 'inline HTML with the facet theme', options: { htmlMode: 'inline' as const, theme: 'facet' }, renderer: 'page-runtime' },
    { name: 'inline HTML with an installed theme', options: { htmlMode: 'inline' as const, theme: 'acme' }, renderer: 'vite' },
    { name: 'inline HTML asking for Vite', options: { htmlMode: 'inline' as const, requested: 'vite' as const }, renderer: 'vite' },
    { name: 'a PDF, PNG or Office snapshot', options: {}, renderer: 'vite' },
    { name: 'linked HTML', options: { htmlMode: 'linked' as const }, renderer: 'vite' },
  ])('renders $name with $renderer', ({ options, renderer }) => {
    expect(selectLiveRenderer(options).renderer).toBe(renderer);
  });

  it('refuses the page runtime for an installed theme instead of rendering it unthemed', () => {
    expect(() => selectLiveRenderer({ htmlMode: 'inline', requested: 'page-runtime', theme: 'acme' })).toThrow('facet theme only');
  });

  it('refuses the page runtime for output other than inline HTML', () => {
    expect(() => selectLiveRenderer({ requested: 'page-runtime' })).toThrow('inline HTML only');
  });
});

describe('parseLiveRenderer', () => {
  it('rejects an unknown renderer', () => {
    expect(() => parseLiveRenderer('ssr')).toThrow('choose page-runtime or vite');
  });
});

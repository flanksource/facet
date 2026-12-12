// Serves the real built playground assets (pnpm run build:playground).
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { handlePlaygroundForm, PLAYGROUND_FORM_PREFIX } from './routes-fill.js';
import { playgroundAssets } from './playground-assets.js';

const get = (path: string, method = 'GET') => handlePlaygroundForm(new Request(`http://localhost${PLAYGROUND_FORM_PREFIX}${path}`, { method }));

describe('handlePlaygroundForm', () => {
  it('serves the ES module entry and stylesheet with their content types', async () => {
    const entry = await get('playground-form.js');
    expect(entry.status).toBe(200);
    expect(entry.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(await entry.text()).toContain('FacetPlayground');
    const css = await get('playground-form.css');
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8');
  });

  it('serves a lazily loaded chunk next to the entry and a worker below assets/', async () => {
    const { formDir } = await playgroundAssets();
    const chunk = readdirSync(formDir).find(name => name.endsWith('.js') && name !== 'playground-form.js');
    const worker = readdirSync(join(formDir, 'assets')).find(name => name.includes('.worker-'));
    expect({ chunk: !!chunk, worker: !!worker }).toEqual({ chunk: true, worker: true });
    for (const path of [chunk!, `assets/${worker}`]) {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
    }
  });

  it('answers HEAD without a body', async () => {
    const response = await get('playground-form.js', 'HEAD');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
  });

  it.each(['..%2fpage-runtime%2fsw.js', 'assets%2f..%2f..%2fpage-runtime%2fsw.js', '%2e%2e%2f%2e%2e%2fpackage.json', 'assets%5c..%5cplayground-form.js', 'missing.js', 'assets'])('refuses %s', async path => {
    expect((await get(path)).status).toBe(404);
  });

  it('refuses an undecodable path', async () => {
    expect((await get('%E0%A4%A')).status).toBe(400);
  });
});

import { describe, expect, it } from 'vitest';
import { facetForClicky, parseRuntimeSpec, resolveRuntimeSpec } from './npm-spec.js';

const facet = '@flanksource/facet';
const clicky = '@flanksource/clicky-ui';

describe('parseRuntimeSpec', () => {
  it.each([
    ['clicky-ui@0.3.83', { name: 'clicky-ui', package: clicky, range: '0.3.83' }],
    ['@flanksource/clicky-ui@0.3.83', { name: 'clicky-ui', package: clicky, range: '0.3.83' }],
    ['@flanksource/facet@^0.1.80', { name: 'facet', package: facet, range: '^0.1.80' }],
    ['facet@next', { name: 'facet', package: facet, range: 'next' }],
    ['@flanksource/clicky-ui', { name: 'clicky-ui', package: clicky, range: 'latest' }],
  ])('reads %s as an npm spec', (source, expected) => {
    expect(parseRuntimeSpec(source)).toEqual(expected);
  });

  it.each(['facet', 'clicky-ui', './report-runtime', '/abs/runtime', '~/runtime', 'report-runtime'])('leaves %s to the shipped or folder install', source => {
    expect(parseRuntimeSpec(source)).toBeUndefined();
  });

  it.each(['@acme/widgets@1.0.0', 'react@18.3.1', '@acme/widgets'])('rejects the unsupported package spec %s', source => {
    expect(() => parseRuntimeSpec(source)).toThrow(/Unsupported runtime package .*@flanksource\/facet or @flanksource\/clicky-ui/);
  });
});

describe('resolveRuntimeSpec', () => {
  const packument = {
    'dist-tags': { latest: '0.3.83', next: '0.4.0-rc.1' },
    versions: {
      '0.3.82': { version: '0.3.82', peerDependencies: {} },
      '0.3.83': { version: '0.3.83', peerDependencies: { react: '>=18' } },
      '0.4.0-rc.1': { version: '0.4.0-rc.1' },
    },
  };
  const requested: string[] = [];
  const fetchJson = async (url: string) => { requested.push(url); return packument; };

  it.each([
    ['an exact version', '0.3.82', '0.3.82'],
    ['a range, to its highest match', '^0.3.0', '0.3.83'],
    ['a dist-tag', 'next', '0.4.0-rc.1'],
  ])('resolves %s', async (_case, range, version) => {
    expect((await resolveRuntimeSpec({ name: 'clicky-ui', package: clicky, range }, fetchJson)).version).toBe(version);
  });

  it('reads the scoped package document from the npm registry and returns the version manifest', async () => {
    requested.length = 0;
    expect(await resolveRuntimeSpec({ name: 'clicky-ui', package: clicky, range: 'latest' }, fetchJson)).toEqual({ version: '0.3.83', peerDependencies: { react: '>=18' } });
    expect(requested).toEqual(['https://registry.npmjs.org/@flanksource%2Fclicky-ui']);
  });

  it.each([
    ['this CLI\'s Facet when its peer accepts the release', '0.3.82', '0.1.77'],
    ['the highest published Facet whose peer accepts the release', '0.3.74', '0.1.81'],
    ['a published Facet when this CLI is a local build', '0.3.82', '0.1.81', '0.1.99'],
  ])('pairs Clicky UI with %s', async (_case, clickyVersion, expected, currentVersion) => {
    const facets = { versions: {
      '0.1.77': { version: '0.1.77', peerDependencies: { [clicky]: '0.3.82' } },
      '0.1.79': { version: '0.1.79' },
      '0.1.80': { version: '0.1.80', peerDependencies: { [clicky]: '0.3.74' } },
      '0.1.81': { version: '0.1.81', peerDependencies: { [clicky]: '^0.3.70' } },
      '0.2.0-rc.1': { version: '0.2.0-rc.1', peerDependencies: { [clicky]: '*' } },
    } };
    const current = { version: currentVersion ?? '0.1.77', peerDependencies: { [clicky]: '0.3.82' } };
    expect(await facetForClicky({ clickyVersion, current, fetchJson: async () => facets })).toBe(expected);
  });

  it('fails naming every Facet peer range when no Facet accepts the Clicky UI release', async () => {
    const facets = { versions: { '0.1.80': { version: '0.1.80', peerDependencies: { [clicky]: '0.3.74' } } } };
    const current = { version: '0.1.77', peerDependencies: { [clicky]: '0.3.82' } };
    await expect(facetForClicky({ clickyVersion: '0.3.83', current, fetchJson: async () => facets }))
      .rejects.toThrow('No Facet accepts @flanksource/clicky-ui@0.3.83: this CLI\'s Facet 0.1.77 requires 0.3.82, and published Facet peers are 0.1.80 → 0.3.74');
  });

  it('fails naming the package and the published versions when nothing matches', async () => {
    await expect(resolveRuntimeSpec({ name: 'clicky-ui', package: clicky, range: '^9.0.0' }, fetchJson))
      .rejects.toThrow('@flanksource/clicky-ui@^9.0.0 matches no published version (latest 0.3.83)');
  });
});

import { satisfies } from 'semver';
import { describe, expect, it } from 'vitest';
import { projectRequirements } from './build-named.js';
import { clicky, facet } from './layers.js';

describe('projectRequirements', () => {
  it("reads the project's own Facet and Clicky UI ranges from peers, then dependencies", () => {
    expect(projectRequirements({ peerDependencies: { [facet]: '^1.0.0' }, dependencies: { [clicky]: '^2.0.0', react: '^18.0.0' } }))
      .toEqual({ [facet]: '^1.0.0', [clicky]: '^2.0.0' });
  });

  it('declares nothing for a project that names neither library', () => {
    expect(projectRequirements({ dependencies: { react: '^18.0.0' } })).toBeUndefined();
  });

  it('joins the ranges its installed dependencies declare as peers so every one of them must hold', () => {
    const requires = projectRequirements(
      { peerDependencies: { [facet]: '^1.0.0' } },
      [{ peerDependencies: { [facet]: '>=1.2.0', [clicky]: '^2.0.0' } }, { peerDependencies: { react: '^18.0.0' } }],
    );

    expect(requires).toEqual({ [facet]: '^1.0.0 >=1.2.0', [clicky]: '^2.0.0' });
  });

  it('keeps alternatives of an `||` range separate when intersecting, which a plain join would mis-parse', () => {
    const requires = projectRequirements({ peerDependencies: { [facet]: '^1.0.0 || ^2.0.0' } }, [{ peerDependencies: { [facet]: '>=1.2.0' } }]);

    const accepted = Object.fromEntries(['1.1.0', '1.3.0', '2.0.0', '3.0.0'].map(version => [version, satisfies(version, requires![facet]!)]));
    expect(accepted).toEqual({ '1.1.0': false, '1.3.0': true, '2.0.0': true, '3.0.0': false });
  });

  it('fails on a dependency peer range that cannot be parsed', () => {
    expect(() => projectRequirements({ peerDependencies: { [facet]: '^1.0.0' } }, [{ peerDependencies: { [facet]: 'not a range' } }]))
      .toThrow(`Invalid ${facet} range "not a range"`);
  });
});

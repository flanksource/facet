import { satisfies } from 'semver';
import { describe, expect, it } from 'vitest';
import { projectRequirements } from './build-named.js';
import { clicky, facet } from './layers.js';

/** What `checkRequirements` decides for each version: the ranges are matched with prerelease semantics. */
const acceptedBy = (range: string, versions: string[]) => Object.fromEntries(versions.map(version => [version, satisfies(version, range, { includePrerelease: true })]));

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

    expect(Object.keys(requires!)).toEqual([facet, clicky]);
    expect(acceptedBy(requires![facet]!, ['1.1.0', '1.2.0', '1.9.0', '2.0.0'])).toEqual({ '1.1.0': false, '1.2.0': true, '1.9.0': true, '2.0.0': false });
    expect(acceptedBy(requires![clicky]!, ['1.9.0', '2.3.0', '3.0.0'])).toEqual({ '1.9.0': false, '2.3.0': true, '3.0.0': false });
  });

  it('keeps a hyphen range whole when another range is joined to it, instead of reading its parts as separate comparators', () => {
    const requires = projectRequirements({ peerDependencies: { [facet]: '1.0.0 - 2.0.0' } }, [{ peerDependencies: { [facet]: '>=1.2.0' } }]);

    expect(acceptedBy(requires![facet]!, ['1.1.0', '1.5.0', '2.0.0', '2.0.1'])).toEqual({ '1.1.0': false, '1.5.0': true, '2.0.0': true, '2.0.1': false });
  });

  it('joins disjoint hyphen alternatives of several ranges by what every range accepts', () => {
    const requires = projectRequirements({ peerDependencies: { [facet]: '1.0.0 - 1.9.0 || 3.0.0 - 4.0.0' } }, [{ peerDependencies: { [facet]: '>=1.5.0 <3.5.0' } }]);

    expect(acceptedBy(requires![facet]!, ['1.4.0', '1.6.0', '2.5.0', '3.2.0', '3.9.0'])).toEqual({ '1.4.0': false, '1.6.0': true, '2.5.0': false, '3.2.0': true, '3.9.0': false });
  });

  it('expands repeated ranges once, so twenty dependencies declaring the same disjunction stay as small as one', () => {
    const range = '^1.0.0 || ^2.0.0';
    const dependencies = Array.from({ length: 20 }, () => ({ peerDependencies: { [facet]: range } }));

    const requires = projectRequirements({ peerDependencies: { [facet]: range } }, dependencies);

    expect(requires![facet]!.split('||')).toHaveLength(2);
    expect(acceptedBy(requires![facet]!, ['0.9.0', '1.5.0', '2.5.0', '3.0.0'])).toEqual({ '0.9.0': false, '1.5.0': true, '2.5.0': true, '3.0.0': false });
  });

  it('keeps alternatives of an `||` range separate when intersecting, which a plain join would mis-parse', () => {
    const requires = projectRequirements({ peerDependencies: { [facet]: '^1.0.0 || ^2.0.0' } }, [{ peerDependencies: { [facet]: '>=1.2.0' } }]);

    const accepted = Object.fromEntries(['1.1.0', '1.3.0', '2.0.0', '3.0.0'].map(version => [version, satisfies(version, requires![facet]!)]));
    expect(accepted).toEqual({ '1.1.0': false, '1.3.0': true, '2.0.0': true, '3.0.0': false });
  });

  it('discards conjunctions no version satisfies while expanding, so sixteen overlapping two-major ranges stay small', () => {
    const dependencies = Array.from({ length: 16 }, (_, patch) => ({ peerDependencies: { [facet]: `^1.0.${patch} || ^2.0.${patch}` } }));

    const requires = projectRequirements({}, dependencies);

    expect(requires![facet]!.length).toBeLessThan(100);
    expect(acceptedBy(requires![facet]!, ['1.0.14', '1.0.15', '1.9.0', '2.0.14', '2.0.15', '2.9.0', '3.0.15'])).toEqual({ '1.0.14': false, '1.0.15': true, '1.9.0': true, '2.0.14': false, '2.0.15': true, '2.9.0': true, '3.0.15': false });
  });

  it('drops bounds another bound already implies', () => {
    const requires = projectRequirements({ peerDependencies: { [facet]: '>=1.0.0 <5.0.0' } }, [{ peerDependencies: { [facet]: '>=1.2.0 <4.0.0' } }, { peerDependencies: { [facet]: '>1.2.0 <=3.0.0' } }]);

    expect(requires![facet]).toBe('>1.2.0 <=3.0.0');
  });

  it('keeps only the alternatives every range shares', () => {
    const requires = projectRequirements({ peerDependencies: { [facet]: '^1.0.0 || ^3.0.0' } }, [{ peerDependencies: { [facet]: '^2.0.0 || >=3.1.0 <4.0.0' } }]);

    expect(acceptedBy(requires![facet]!, ['1.5.0', '2.5.0', '3.0.5', '3.1.0', '3.9.0', '4.0.0'])).toEqual({ '1.5.0': false, '2.5.0': false, '3.0.5': false, '3.1.0': true, '3.9.0': true, '4.0.0': false });
  });

  it('fails when the ranges have no version in common instead of accepting every version', () => {
    expect(() => projectRequirements({ peerDependencies: { [facet]: '^1.0.0' } }, [{ peerDependencies: { [facet]: '^2.0.0' } }]))
      .toThrow(`No ${facet} version satisfies every declared range: ^1.0.0, ^2.0.0`);
  });

  it('fails on a dependency peer range that cannot be parsed', () => {
    expect(() => projectRequirements({ peerDependencies: { [facet]: '^1.0.0' } }, [{ peerDependencies: { [facet]: 'not a range' } }]))
      .toThrow(`Invalid ${facet} range "not a range"`);
  });
});

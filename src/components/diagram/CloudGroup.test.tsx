import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import CloudGroup, { CLOUD_GROUPS, type CloudProvider } from './CloudGroup';

function dom(element: ReactElement) {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(element);
  return root.firstElementChild as HTMLElement;
}

const KINDS = (Object.keys(CLOUD_GROUPS) as CloudProvider[])
  .flatMap((provider) => Object.keys(CLOUD_GROUPS[provider]).map((kind) => [provider, kind] as const));

describe('CloudGroup', () => {
  it.each(KINDS)('%s %s keeps its default label and arbitrary children', (provider, kind) => {
    const group = dom(<CloudGroup provider={provider} kind={kind as never}><span>API</span></CloudGroup>);
    const preset = (CLOUD_GROUPS[provider] as Record<string, { label: string }>)[kind]!;
    expect(group.textContent).toBe(`${preset.label}API`);
    expect([group.dataset.cloudProvider, group.dataset.cloudGroup]).toEqual([provider, kind]);
  });

  // draw.io's AWS 2021 group styles: a VPC is a solid purple edge, a region a dashed teal one, a private subnet a teal
  // fill with no visible edge.
  it.each([
    ['vpc', 'solid', 'rgb(140, 79, 255)', ''],
    ['region', 'dashed', 'rgb(0, 164, 166)', ''],
    ['private-subnet', 'solid', 'rgb(230, 246, 247)', 'rgb(230, 246, 247)'],
  ] as const)('draws the AWS %s edge and fill as draw.io does', (kind, border, color, fill) => {
    const group = dom(<CloudGroup provider="aws" kind={kind} title="Production" />);
    expect([group.style.borderStyle, group.style.borderColor, group.style.backgroundColor]).toEqual([border, color, fill]);
  });

  it('pins the badge flush to the top-left corner and names the group beside it', () => {
    const group = dom(<CloudGroup provider="gcp" kind="project" title="acme-prod" />);
    const header = group.querySelector<HTMLElement>('[data-cloud-group-header]')!;
    expect(header.querySelector('[data-cloud-group-badge]')).not.toBeNull();
    expect(header.textContent).toBe('acme-prod');
  });

  // AWS group icons are squares filled with the group's colour holding a white glyph; a vendor logo keeps its colours.
  it.each([
    ['aws', 'vpc', 'rgb(140, 79, 255)'],
    ['aws', 'region', 'rgb(0, 164, 166)'],
    ['aws', 'cloud', 'rgb(35, 47, 62)'],
    ['azure', 'cloud', ''],
  ] as const)('fills the %s %s badge square with %s', (provider, kind, fill) => {
    const badge = dom(<CloudGroup provider={provider} kind={kind as never} />).querySelector<HTMLElement>('[data-cloud-group-badge]')!;
    expect([badge.style.backgroundColor, badge.dataset.cloudGroupBadge]).toEqual([fill, fill ? 'filled' : 'logo']);
  });

  it('draws no badge for a group draw.io leaves unmarked', () => {
    expect(dom(<CloudGroup provider="aws" kind="availability-zone" />).querySelector('[data-cloud-group-badge]')).toBeNull();
  });

  it('refuses a kind the provider has no draw.io group for', () => {
    expect(() => dom(<CloudGroup provider="azure" kind={'vpc' as never} />)).toThrow('Unknown azure cloud group: vpc');
  });
});

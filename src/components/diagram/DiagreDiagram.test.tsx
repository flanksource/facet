import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import Arrow from './Arrow';
import BoxNode from './BoxNode';
import DiagreDiagram, { collectGraph, layoutGraph } from './DiagreDiagram';

const gapX = { min: 40, max: 80 };
const gapY = { min: 24, max: 48 };

describe('DiagreDiagram', () => {
  const aligned = {
    direction: 'TB' as const, gapX, gapY, availableWidth: 520, availableHeight: 0,
    nodes: [
      { id: 'first', width: 140, height: 40 }, { id: 'second', width: 100, height: 60 },
      { id: 'shared', width: 90, height: 50 }, { id: 'yes', width: 120, height: 30 },
      { id: 'no', width: 60, height: 40 },
    ],
    edges: [{ from: 'first', to: 'shared' }, { from: 'second', to: 'shared' }],
    alignmentGroups: {
      center: ['first', 'second'],
      groups: [
        { side: 'right' as const, relativeTo: ['first', 'second'], nodes: ['shared'] },
        { side: 'below' as const, relativeTo: ['second'], nodes: ['yes', 'no'] },
      ],
    },
  };

  it.each([420, 520])('centers unequal decisions and their outcome row at width %i', availableWidth => {
    const { positions: p } = layoutGraph({ ...aligned, availableWidth });
    const center = availableWidth / 2;
    expect(p.first.x + 70).toBeCloseTo(center);
    expect(p.second.x + 50).toBeCloseTo(center);
    expect(p.second.y - p.first.y - 40).toBeCloseTo(gapY.min);
    expect(p.shared.y + 25).toBeCloseTo((p.first.y + p.second.y + 60) / 2);
    expect(p.shared.x - p.first.x - 140).toBeCloseTo(availableWidth === 420 ? 50 : 80);
    expect((p.yes.x + p.no.x + 60) / 2).toBeCloseTo(center);
    expect(p.yes.y + 15).toBeCloseTo(p.no.y + 20);
    expect(p.no.y - p.second.y - 60).toBeCloseTo(gapY.min);
  });

  it.each(['missing', 'first'])('rejects invalid group member %s', id => {
    const alignmentGroups = { ...aligned.alignmentGroups, center: [...aligned.alignmentGroups.center, id] };
    expect(() => layoutGraph({ ...aligned, alignmentGroups })).toThrow(id);
  });

  it('rejects overlapping groups on the same side', () => {
    const right = aligned.alignmentGroups.groups[0];
    const groups = [right, { ...right, nodes: ['yes', 'no'] }];
    expect(() => layoutGraph({ ...aligned, alignmentGroups: { ...aligned.alignmentGroups, groups } })).toThrow(/overlap/);
  });

  it('infers direct nodes, arrows, and port endpoints from JSX', () => {
    const graph = collectGraph(
      <>
        <BoxNode id="source" title="Source" />
        <BoxNode id="target" title="Target" ports={[{ id: 'target-api', position: 'left-middle', label: 'API' }]} />
        <Arrow from="source" to="target-api" />
      </>,
    );

    expect(graph.nodes.map(({ id }) => id)).toEqual(['source', 'target']);
    expect(graph.edges).toEqual([{ from: 'source', to: 'target' }]);
  });

  it('keeps horizontal node gaps within responsive bounds', () => {
    const nodes = [
      { id: 'source', width: 100, height: 60 },
      { id: 'target', width: 100, height: 60 },
    ];
    const edges = [{ from: 'source', to: 'target' }];
    const narrow = layoutGraph({ nodes, edges, direction: 'LR', gapX, gapY, availableWidth: 220, availableHeight: 0 });
    const wide = layoutGraph({ nodes, edges, direction: 'LR', gapX, gapY, availableWidth: 400, availableHeight: 0 });

    expect(narrow.positions.target.x - narrow.positions.source.x - 100).toBeCloseTo(gapX.min);
    expect(wide.positions.target.x - wide.positions.source.x - 100).toBeCloseTo(gapX.max);
  });

  it('applies vertical and cross-axis spacing to a branching graph', () => {
    const layout = layoutGraph({
      nodes: [
        { id: 'source', width: 100, height: 60 },
        { id: 'left', width: 100, height: 60 },
        { id: 'right', width: 100, height: 60 },
      ],
      edges: [{ from: 'source', to: 'left' }, { from: 'source', to: 'right' }],
      direction: 'TB',
      gapX,
      gapY,
      availableWidth: 0,
      availableHeight: 180,
    });

    expect(layout.positions.left.y - layout.positions.source.y - 60).toBeGreaterThanOrEqual(gapY.min);
    expect(Math.abs(layout.positions.right.x - layout.positions.left.x) - 100).toBeGreaterThanOrEqual(gapX.min);
  });

  it('rejects nested layout wrappers and missing endpoints', () => {
    expect(() => collectGraph(<div><BoxNode id="source" title="Source" /></div>)).toThrow(/direct/);
    expect(() => collectGraph(<><BoxNode id="source" title="Source" /><Arrow from="source" to="missing" /></>))
      .toThrow(/missing/);
  });

  it('rejects invalid gap bounds instead of silently choosing a default', () => {
    expect(() => renderToStaticMarkup(
      <DiagreDiagram direction="LR" gapX={{ min: 80, max: 40 }} gapY={gapY}>
        {(id) => <BoxNode id={id('source')} title="Source" />}
      </DiagreDiagram>,
    )).toThrow(/gapX/);
  });
});

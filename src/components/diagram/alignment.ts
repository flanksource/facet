import type { DiagramDirection } from './DiagreDiagram';

export interface DiagramAlignmentGroups {
  /** Main row or column, in diagram direction. All nodes must appear exactly once. */
  center: string[];
  /** Groups attach to the bounds of previously placed nodes, in declaration order. */
  groups: {
    nodes: string[];
    side: 'left' | 'right' | 'above' | 'below';
    relativeTo: string[];
  }[];
}

export interface MeasuredNode { id: string; width: number; height: number }
type Rect = MeasuredNode & { x: number; y: number };

function bounds(nodes: Rect[]) {
  if (!nodes.length) throw new Error('DiagreDiagram alignment group needs at least one node');
  const left = Math.min(...nodes.map(n => n.x));
  const right = Math.max(...nodes.map(n => n.x + n.width));
  const top = Math.min(...nodes.map(n => n.y));
  const bottom = Math.max(...nodes.map(n => n.y + n.height));
  return { left, right, top, bottom, x: (left + right) / 2, y: (top + bottom) / 2 };
}

function stack(nodes: MeasuredNode[], direction: DiagramDirection, gap: number) {
  let cursor = 0;
  return nodes.map(node => {
    const vertical = direction === 'TB';
    const x = vertical ? -node.width / 2 : cursor;
    const y = vertical ? cursor : -node.height / 2;
    cursor += (vertical ? node.height : node.width) + gap;
    return { ...node, x, y };
  });
}

export function alignedLayout(options: {
  nodes: MeasuredNode[];
  direction: DiagramDirection;
  alignmentGroups: DiagramAlignmentGroups;
  gapX: number;
  gapY: number;
}) {
  const { nodes, direction, alignmentGroups, gapX, gapY } = options;
  const remaining = new Map(nodes.map(n => [n.id, n]));
  const placed = new Map<string, Rect>();
  function take(id: string) {
    const node = remaining.get(id);
    if (!node) throw new Error(`DiagreDiagram unknown or repeated alignment node: ${id}`);
    remaining.delete(id);
    return node;
  }

  const main = stack(alignmentGroups.center.map(take), direction, direction === 'TB' ? gapY : gapX);
  const origin = bounds(main);
  for (const node of main) placed.set(node.id, node);
  for (const { nodes: ids, side, relativeTo } of alignmentGroups.groups) {
    const anchor = bounds(relativeTo.map(id => {
      const node = placed.get(id);
      if (!node) throw new Error(`DiagreDiagram alignment reference not yet placed: ${id}`);
      return node;
    }));
    const vertical = side === 'left' || side === 'right';
    const group = stack(ids.map(take), vertical ? 'TB' : 'LR', vertical ? gapY : gapX);
    const box = bounds(group);
    const dx = side === 'left' ? anchor.left - gapX - box.right
      : side === 'right' ? anchor.right + gapX - box.left : anchor.x - box.x;
    const dy = side === 'above' ? anchor.top - gapY - box.bottom
      : side === 'below' ? anchor.bottom + gapY - box.top : anchor.y - box.y;
    for (const n of group) placed.set(n.id, { ...n, x: n.x + dx, y: n.y + dy });
  }
  if (remaining.size) throw new Error(`DiagreDiagram unaligned nodes: ${[...remaining.keys()].join(', ')}`);
  return centeredLayout([...placed.values()], direction, origin);
}

function centeredLayout(nodes: Rect[], direction: DiagramDirection, origin: ReturnType<typeof bounds>) {
  const box = bounds(nodes);
  const width = direction === 'TB' ? 2 * Math.max(origin.x - box.left, box.right - origin.x) : box.right - box.left;
  const height = direction === 'LR' ? 2 * Math.max(origin.y - box.top, box.bottom - origin.y) : box.bottom - box.top;
  const left = direction === 'TB' ? origin.x - width / 2 : box.left;
  const top = direction === 'LR' ? origin.y - height / 2 : box.top;
  const positions = Object.fromEntries(nodes.map(n => [n.id, { x: n.x - left, y: n.y - top }]));
  return { width, height, positions };
}

export function checkSeparation(nodes: MeasuredNode[], positions: Record<string, { x: number; y: number }>, gapX: number, gapY: number) {
  for (const [i, a] of nodes.entries()) {
    const p = positions[a.id];
    for (const b of nodes.slice(i + 1)) {
      const q = positions[b.id];
      const dx = Math.max(q.x - p.x - a.width, p.x - q.x - b.width);
      const dy = Math.max(q.y - p.y - a.height, p.y - q.y - b.height);
      if (dx + 1e-6 < gapX && dy + 1e-6 < gapY) {
        throw new Error(`DiagreDiagram alignment groups overlap or violate minimum gaps: ${a.id}, ${b.id}`);
      }
    }
  }
}

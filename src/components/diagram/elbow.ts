import type { LocalRect, Point, PositionedAnchor } from './geometry';

const vertical = (port: PositionedAnchor) => port.position === 'top' || port.position === 'bottom';

function advance(port: PositionedAnchor, distance: number): Point {
  const { x, y, position } = port;
  switch (position) {
    case 'top': return { x, y: y - distance };
    case 'bottom': return { x, y: y + distance };
    case 'left': return { x: x - distance, y };
    case 'right': return { x: x + distance, y };
    default: throw new Error('An elbow needs an edge anchor');
  }
}

function intersects(a: Point, b: Point, box: LocalRect) {
  return Math.max(a.x, b.x) > box.left && Math.min(a.x, b.x) < box.right
    && Math.max(a.y, b.y) > box.top && Math.min(a.y, b.y) < box.bottom;
}

function simplify(points: Point[]): Point[] {
  const result: Point[] = [];
  for (const point of points) {
    const previous = result.at(-1);
    if (previous && previous.x === point.x && previous.y === point.y) continue;
    const before = result.at(-2);
    if (before && previous) {
      const dot = (previous.x - before.x) * (point.x - previous.x) + (previous.y - before.y) * (point.y - previous.y);
      if (dot < 0) return [];
      if (dot > 0) result.pop();
    }
    result.push(point);
  }
  return result;
}

interface RouteOptions {
  start: PositionedAnchor;
  end: PositionedAnchor;
  clearance: number;
  boxes: LocalRect[];
}

/** Try the natural corner first, then the nearest clear lanes along obstacle edges. */
export function elbowRoute({ start, end, clearance, boxes }: RouteOptions): Point[] | undefined {
  const a = advance(start, clearance);
  const b = advance(end, clearance);
  const corner = vertical(start) ? { x: a.x, y: b.y } : { x: b.x, y: a.y };
  const candidates = [[a, corner, b]];
  for (const box of boxes) {
    for (const x of [box.left - clearance, box.right + clearance]) {
      candidates.push([a, { x, y: a.y }, { x, y: b.y }, b]);
    }
    for (const y of [box.top - clearance, box.bottom + clearance]) {
      candidates.push([a, { x: a.x, y }, { x: b.x, y }, b]);
    }
  }
  let best: Point[] | undefined;
  let bestLength = Infinity;
  for (const via of candidates) {
    const path = simplify([start, ...via, end]);
    if (!path.length || path.length > (best?.length ?? Infinity)) continue;
    if (path.slice(1).some((p, i) => boxes.some(box => intersects(path[i], p, box)))) continue;
    const length = path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - path[i].x, p.y - path[i].y), 0);
    if (!best || path.length < best.length || length < bestLength) {
      best = path;
      bestLength = length;
    }
  }
  return best;
}

import type { Page } from 'puppeteer-core';
import type { LintIssue } from './types.js';

type Point = { x: number; y: number };
type Box = Pick<DOMRect, 'top' | 'left' | 'right' | 'bottom'>;
type Finding = Pick<LintIssue, 'severity' | 'message' | 'rule'>;
interface Anchor {
  position: keyof Box | 'middle';
  offset?: Partial<Point>;
  inset?: number;
  alignTo?: string;
  aligned?: Box;
}
interface Route { path: string; start: Anchor; end: Anchor; head: string; tail: string }
interface Connector {
  name: string; source: Box; target: Box; start: Point; end: Point; path: string;
  startAnchor: Anchor; endAnchor: Anchor; scale: number;
  startTip?: Point; endTip?: Point;
  startWings?: Point[]; endWings?: Point[];
}

function expectedPoint(box: Box, anchor: Anchor, scale: number): Point {
  const { position, aligned, inset, offset } = anchor;
  const side = position === 'left' || position === 'right';
  const ref = aligned ?? box;
  const x = side ? box[position] : inset === undefined ? (ref.left + ref.right) / 2 : box.left + inset * scale;
  const y = position === 'top' || position === 'bottom' ? box[position]
    : inset === undefined || !side ? (ref.top + ref.bottom) / 2 : box.top + inset * scale;
  return { x: x + (offset?.x ?? 0) * scale, y: y + (offset?.y ?? 0) * scale };
}

export function checkConnector(edge: Connector): Finding[] {
  const issues: Finding[] = [];
  for (const [part, point, box, anchor, tip, wings] of [
    ['source', edge.start, edge.source, edge.startAnchor, edge.startTip, edge.startWings],
    ['target', edge.end, edge.target, edge.endAnchor, edge.endTip, edge.endWings],
  ] as const) {
    const expected = expectedPoint(box, anchor, edge.scale);
    const distance = (p: Point) => Math.hypot(p.x - expected.x, p.y - expected.y);
    for (const [kind, actual, rule] of [['stroke', point, 'diagram.detached'], ['marker tip', tip, 'diagram.arrowhead']] as const) {
      if (!actual || distance(actual) <= 0.5) continue;
      issues.push({ rule, severity: 'error',
        message: `${edge.name} ${part} ${kind} misses the ${anchor.position} anchor by ${distance(actual).toFixed(2)}px after export.` });
      break;
    }
    if (anchor.position === 'middle' || !wings || distance(point) > 0.5) continue;
    const side = anchor.position === 'left' || anchor.position === 'right';
    const axis = side ? 'x' : 'y';
    const inward = anchor.position === 'left' || anchor.position === 'top' ? 1 : -1;
    const overlap = Math.max(...wings.map(wing => (wing[axis] - expected[axis]) * inward));
    if (overlap > 0.5) issues.push({ rule: 'diagram.arrowhead', severity: 'error',
      message: `${edge.name} marker crosses the ${part} ${anchor.position} anchor by ${overlap.toFixed(2)}px. Use a steeper approach or an elbow.` });
  }
  const legs = edge.path.split(/\s+L\s+/);
  if (legs.length > 2 && legs.at(-1) === legs.at(-2)) {
    issues.push({ rule: 'diagram.arrowhead', severity: 'error',
      message: `${edge.name} ends in a zero-length segment. Use an elbow so the marker follows the last visible segment.` });
  }
  return issues;
}

export async function inspectDiagram(page: Page) {
  const result = await page.evaluate(() => {
    const diagrams = document.querySelectorAll<HTMLElement>('[data-facet-diagram]');
    const edges: Connector[] = [];
    const arrows: string[] = [];
    function alignedAnchor(anchor: Anchor): Anchor {
      if (!anchor.alignTo) return anchor;
      const row = document.getElementById(anchor.alignTo);
      if (!row) throw new Error(`Missing alignment target #${anchor.alignTo}`);
      return { ...anchor, aligned: row.getBoundingClientRect().toJSON() };
    }
    function markerGeometry(path: SVGPathElement, matrix: DOMMatrix, start: boolean, kind: string) {
      const ref = path.getAttribute(start ? 'marker-start' : 'marker-end');
      if (!ref) {
        if (kind !== 'none') throw new Error(`Missing ${kind} marker on ${path.getAttribute('d')}`);
        return;
      }
      const marker = document.getElementById(ref.slice(5, -1));
      if (!(marker instanceof SVGMarkerElement)) throw new Error(`Unresolved arrow marker ${ref}`);
      const shape = marker.firstElementChild;
      if (!(shape instanceof SVGGraphicsElement)) throw new Error(`Missing arrow marker shape ${ref}`);
      const bounds = shape.getBBox();
      const view = marker.viewBox.baseVal;
      const units = marker.markerUnits.baseVal === SVGMarkerElement.SVG_MARKERUNITS_STROKEWIDTH
        ? parseFloat(getComputedStyle(path).strokeWidth) : 1;
      const size = units * Math.min(marker.markerWidth.baseVal.value / view.width, marker.markerHeight.baseVal.value / view.height);
      const length = path.getTotalLength();
      const tip = path.getPointAtLength(start ? 0 : length);
      const near = path.getPointAtLength(start ? Math.min(0.1, length) : Math.max(0, length - 0.1));
      const angle = Math.atan2(tip.y - near.y, tip.x - near.x);
      function project(x: number, y: number): Point {
        const advance = (x - refX) * size;
        const lateral = (y - refY) * size;
        const p = new DOMPoint(tip.x + advance * Math.cos(angle) - lateral * Math.sin(angle),
          tip.y + advance * Math.sin(angle) + lateral * Math.cos(angle)).matrixTransform(matrix);
        return { x: p.x, y: p.y };
      }
      const refX = marker.refX.baseVal.value;
      const refY = marker.refY.baseVal.value;
      const wings = kind === 'arrow1' || kind === 'arrow2'
        ? [project(bounds.x, bounds.y), project(bounds.x, bounds.y + bounds.height)] : undefined;
      return { tip: project(bounds.x + bounds.width, bounds.y + bounds.height / 2), wings };
    }
    let missingBorder = false;
    for (const root of Array.from(diagrams)) {
      for (const box of Array.from(root.querySelectorAll('.border-border'))) {
        if (!getComputedStyle(box).getPropertyValue('--border').trim()) missingBorder = true;
      }
      for (const arrow of Array.from(root.querySelectorAll<HTMLElement>('[data-facet-arrow]'))) {
        if (arrow.closest('[data-facet-diagram]') !== root) continue;
        const { facetFrom, facetTo, facetRoute } = arrow.dataset;
        const path = arrow.querySelector<SVGPathElement>(':scope > svg > path');
        const matrix = path?.getScreenCTM();
        const source = document.getElementById(facetFrom!);
        const target = document.getElementById(facetTo!);
        if (!path || !matrix || !source || !target) throw new Error(`Unresolved exported connector ${facetFrom} → ${facetTo}`);
        if (!facetRoute) throw new Error(`Missing anchor metadata for ${facetFrom} → ${facetTo}. Rebuild or select a Facet runtime with data-facet-route support.`);
        const route: Route = JSON.parse(facetRoute);
        const scale = root.getBoundingClientRect().width / root.offsetWidth;
        if (!Number.isFinite(scale) || scale <= 0) throw new Error('Diagram has no measurable width');
        const describe = (node: HTMLElement) => ({ id: node.id, label: node.innerText.replace(/\s+/g, ' ').trim() });
        arrows.push(JSON.stringify({ from: describe(source), to: describe(target), ...route }));
        const start = path.getPointAtLength(0).matrixTransform(matrix);
        const end = path.getPointAtLength(path.getTotalLength()).matrixTransform(matrix);
        const tail = markerGeometry(path, matrix, true, route.tail);
        const head = markerGeometry(path, matrix, false, route.head);
        edges.push({ name: `${facetFrom} → ${facetTo}`, path: path.getAttribute('d')!,
          startAnchor: alignedAnchor(route.start), endAnchor: alignedAnchor(route.end), scale,
          startTip: tail?.tip, endTip: head?.tip, startWings: tail?.wings, endWings: head?.wings,
          start: { x: start.x, y: start.y }, end: { x: end.x, y: end.y },
          source: source.getBoundingClientRect().toJSON(), target: target.getBoundingClientRect().toJSON() });
      }
    }
    return { edges, missingBorder, arrows };
  });
  const issues = result.edges.flatMap(checkConnector);
  if (result.missingBorder) issues.push({ rule: 'diagram.missing-border', severity: 'error',
    message: 'border-border has no --border token. Check the active Clicky UI base stylesheet.' });
  return { issues, arrows: result.arrows };
}

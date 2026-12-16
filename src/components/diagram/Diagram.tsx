import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { COLORS, type DiagramColors } from './colors';
import { DiagramLayoutProvider } from './context';
import { layoutErrors } from './layoutCheck';
import { measureLayout } from './layoutMeasure';
import { rootScale } from './geometry';

export type IdFn = (name: string) => string;

export interface DiagramProps {
  children: (id: IdFn) => React.ReactNode;
  colors?: DiagramColors;
  className?: string;
  /** Numbers are fixed pixel lanes. Strings are CSS grid tracks. */
  columns?: readonly (number | string)[];
  equalHeights?: (id: IdFn) => readonly (readonly string[])[];
}

const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
const STABLE_FRAMES = 10;
const MAX_FRAMES = 600;

function rectSignature(rect: DOMRect): string {
  return `${rect.x},${rect.y},${rect.width},${rect.height}`;
}

function layoutSignature(root: HTMLDivElement): string {
  const signatures = [rectSignature(root.getBoundingClientRect())];
  for (const element of root.querySelectorAll('[data-facet-arrow-label], [data-facet-arrow] > svg > path')) {
    signatures.push(rectSignature(element.getBoundingClientRect()));
  }
  const endpointIds = new Set<string>();
  for (const arrow of root.querySelectorAll<HTMLElement>('[data-facet-arrow]')) {
    if (arrow.dataset.facetFrom) endpointIds.add(arrow.dataset.facetFrom);
    if (arrow.dataset.facetTo) endpointIds.add(arrow.dataset.facetTo);
  }
  for (const id of endpointIds) {
    const endpoint = root.ownerDocument.getElementById(id);
    signatures.push(endpoint ? `${id}:${rectSignature(endpoint.getBoundingClientRect())}` : `${id}:missing`);
  }
  return signatures.join('|');
}

function arrowsReady(root: HTMLDivElement): boolean {
  return [...root.querySelectorAll<HTMLElement>('[data-facet-arrow]')]
    .every((arrow) => arrow.dataset.facetArrowReady === 'true');
}

function matchHeights(root: HTMLElement, groups: readonly (readonly string[])[]) {
  for (const ids of groups) {
    const elements = ids.map(id => {
      const node = root.ownerDocument.getElementById(id);
      if (!node || !root.contains(node)) throw new Error(`Missing equalHeights node #${id}`);
      return node;
    });
    for (const node of elements) node.style.removeProperty('min-height');
    const height = Math.max(...elements.map(node => node.offsetHeight));
    for (const node of elements) node.style.minHeight = `${height}px`;
  }
}

function reserveCanvas(root: HTMLElement) {
  const bounds = root.getBoundingClientRect();
  const scale = rootScale(root, bounds) || 1;
  const rects = Array.from(root.querySelectorAll('[data-facet-arrow-label], [data-facet-arrow] > svg > path'), node => node.getBoundingClientRect());
  const styles = getComputedStyle(root);
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const sign = side === 'left' || side === 'top' ? -1 : 1;
    const extra = Math.max(0, ...rects.map(rect => sign * (rect[side] - bounds[side])));
    if (!extra) continue;
    const padding = parseFloat(styles.getPropertyValue(`padding-${side}`) || '0');
    root.style.setProperty(`padding-${side}`, `${padding + Math.ceil(extra / scale)}px`);
  }
}

function LayoutSettler({
  rootRef,
  groups,
  onFrame,
  onSettled,
}: {
  rootRef: React.RefObject<HTMLDivElement>;
  groups: readonly (readonly string[])[];
  onFrame: () => void;
  onSettled: () => void;
}) {
  const onFrameRef = useRef(onFrame);
  const onSettledRef = useRef(onSettled);
  onFrameRef.current = onFrame;
  onSettledRef.current = onSettled;

  useEffect(() => {
    let raf = 0;
    let stable = 0;
    let frames = 0;
    let last = '';
    let widthFrozen = false;
    let canvasReserved = false;
    const tick = () => {
      const root = rootRef.current;
      if (!root) return;
      frames += 1;
      if (root.ownerDocument.fonts?.status === 'loading' && frames < MAX_FRAMES) {
        stable = 0;
        raf = requestAnimationFrame(tick);
        return;
      }
      if (groups.length && (!stable || !widthFrozen)) matchHeights(root, groups);
      const signature = layoutSignature(root);
      if (signature === last) {
        stable += 1;
      } else {
        stable = 0;
        last = signature;
      }
      onFrameRef.current();
      if (stable >= STABLE_FRAMES && !widthFrozen) {
        root.style.width = `${root.offsetWidth}px`;
        root.style.marginLeft = 'auto';
        root.style.marginRight = 'auto';
        widthFrozen = true;
        stable = 0;
        last = '';
      } else if (stable >= STABLE_FRAMES && arrowsReady(root) && !canvasReserved) {
        reserveCanvas(root);
        canvasReserved = true;
        stable = 0;
      } else if (stable >= STABLE_FRAMES && arrowsReady(root)) {
        const warnings = layoutErrors(measureLayout(root));
        if (warnings.length > 0) {
          root.dataset.facetWarning = warnings.join('\n');
          console.warn(`Diagram layout warnings:\n${root.dataset.facetWarning}`);
        }
        onSettledRef.current();
        return;
      }
      if (frames >= MAX_FRAMES) {
        root.dataset.facetError = 'Diagram arrows did not resolve to finite geometry';
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [rootRef]);

  return null;
}

export default function Diagram({ children, colors = COLORS, className, columns, equalHeights }: DiagramProps) {
  const prefix = useId();
  const id: IdFn = (name) => `${prefix}-${name}`.replace(/:/g, '');
  const rootRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [version, setVersion] = useState(0);
  const layout = useMemo(() => ({ rootRef, version }), [version]);
  const diagramClassName = clsx('diagram', className);

  if (!isBrowser) {
    return <div className={diagramClassName} data-facet-diagram data-facet-ready="false" />;
  }

  return (
    <div
      ref={rootRef}
      className={diagramClassName}
      data-facet-diagram
      data-facet-ready={ready ? 'true' : 'false'}
      style={{ position: 'relative', ['--facet-diagram-primary' as string]: colors.primary,
        ...(columns && { display: 'grid', alignItems: 'start',
          gridTemplateColumns: columns.map(track => typeof track === 'number' ? `${track}px` : track).join(' ') }),
      }}
    >
      <DiagramLayoutProvider value={layout}>
        {children(id)}
        <LayoutSettler
          rootRef={rootRef}
          groups={equalHeights?.(id) ?? []}
          onFrame={() => setVersion((current) => current + 1)}
          onSettled={() => setReady(true)}
        />
      </DiagramLayoutProvider>
    </div>
  );
}

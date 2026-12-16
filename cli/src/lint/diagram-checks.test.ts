import { describe, it, expect } from 'vitest';
import { checkConnector } from './diagram-checks.js';

describe('exported connector geometry', () => {
  const line = {
    name: 'callback → received', start: { x: 100, y: 100 }, end: { x: 40, y: 180 },
    source: { left: 80, right: 120, top: 40, bottom: 100 },
    target: { left: 0, right: 40, top: 160, bottom: 200 },
    path: 'M 100 100 L 100 180 L 40 180',
    startAnchor: { position: 'bottom' as const }, endAnchor: { position: 'right' as const },
    scale: 1,
  };
  it.each([{ x: 40, y: 165 }, { x: 30, y: 180 }, { x: 0, y: 180 }, { x: 41, y: 180 }])(
    'rejects a displaced tip at %j', end => {
      expect(checkConnector({ ...line, end })).toMatchObject([{ rule: 'diagram.detached' }]);
    });
  it('honours scaled offsets and insets on both axes', () => {
    expect(checkConnector({ ...line, scale: 0.5, end: { x: 42, y: 168 },
      endAnchor: { position: 'right', inset: 20, offset: { x: 4, y: -4 } } })).toEqual([]);
  });
  it('checks the marker tip separately from the end of the stroke', () => {
    expect(checkConnector({ ...line, endTip: { x: 37, y: 180 } })).toMatchObject([{ rule: 'diagram.arrowhead' }]);
  });
  it('detects a wing inside the target even when the tip is seated', () => {
    const endWings = [{ x: 39, y: 186 }, { x: 44, y: 184 }];
    expect(checkConnector({ ...line, endWings })).toMatchObject([{ rule: 'diagram.arrowhead' }]);
    expect(checkConnector({ ...line, endWings: [{ x: 46, y: 183 }, { x: 46, y: 177 }] })).toEqual([]);
  });
  it('accepts a seated elbow', () => expect(checkConnector(line)).toEqual([]));
  it('checks the exported alignment row and preserves middle anchors', () => {
    const endAnchor = { position: 'right' as const, alignTo: 'row', aligned: { ...line.target, bottom: 180 } };
    const startAnchor = { position: 'middle' as const };
    const edge = { ...line, startAnchor, endAnchor, start: { x: 100, y: 70 } };
    expect(checkConnector({ ...edge, end: { x: 40, y: 170 } })).toEqual([]);
    expect(checkConnector(edge)).toMatchObject([{ rule: 'diagram.detached' }]);
  });
  it('reports reflow after export', () => {
    expect(checkConnector({ ...line, start: { x: 100, y: 121 } })).toEqual([
      expect.objectContaining({ rule: 'diagram.detached', severity: 'error' }),
    ]);
  });
  it('detects a duplicate marker endpoint', () => {
    expect(checkConnector({ ...line, path: line.path + ' L 40 180' })).toEqual([
      expect.objectContaining({ rule: 'diagram.arrowhead', severity: 'error' }),
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import rough, {
  evalCubic1D,
  evalQuad1D,
  getBounds,
  layerToPathData,
  OpCode,
  RoughCanvas,
  toSVGString,
} from '../../src/index.js';
import { DrawLayer } from '../../src/core/types.js';

function assertLayerBoundsExact(layer: DrawLayer, bounds: { minX: number; minY: number; maxX: number; maxY: number }): void {
  const { ops, coords } = layer;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let ci = 0;
  const pad = layer.mode === 'stroke' ? (layer.style.width ?? 1) * 0.5 : 0;

  let sMinX = Infinity;
  let sMinY = Infinity;
  let sMaxX = -Infinity;
  let sMaxY = -Infinity;

  const checkPt = (x: number, y: number): void => {
    expect(x - pad).toBeGreaterThanOrEqual(bounds.minX - 1e-6);
    expect(x + pad).toBeLessThanOrEqual(bounds.maxX + 1e-6);
    expect(y - pad).toBeGreaterThanOrEqual(bounds.minY - 1e-6);
    expect(y + pad).toBeLessThanOrEqual(bounds.maxY + 1e-6);
    if (x - pad < sMinX) sMinX = x - pad;
    if (x + pad > sMaxX) sMaxX = x + pad;
    if (y - pad < sMinY) sMinY = y - pad;
    if (y + pad > sMaxY) sMaxY = y + pad;
  };

  for (let i = 0; i < ops.length; i++) {
    switch (ops[i]) {
      case OpCode.MOVE:
        cx = coords[ci++]!;
        cy = coords[ci++]!;
        sx = cx;
        sy = cy;
        break;
      case OpCode.LINE: {
        const x = coords[ci++]!;
        const y = coords[ci++]!;
        checkPt(cx, cy);
        checkPt(x, y);
        cx = x;
        cy = y;
        break;
      }
      case OpCode.QUAD: {
        const qx = coords[ci++]!;
        const qy = coords[ci++]!;
        const x = coords[ci++]!;
        const y = coords[ci++]!;
        for (let k = 0; k <= 64; k++) {
          const t = k / 64;
          checkPt(evalQuad1D(cx, qx, x, t), evalQuad1D(cy, qy, y, t));
        }
        cx = x;
        cy = y;
        break;
      }
      case OpCode.CUBIC: {
        const c1x = coords[ci++]!;
        const c1y = coords[ci++]!;
        const c2x = coords[ci++]!;
        const c2y = coords[ci++]!;
        const x = coords[ci++]!;
        const y = coords[ci++]!;
        for (let k = 0; k <= 64; k++) {
          const t = k / 64;
          checkPt(evalCubic1D(cx, c1x, c2x, x, t), evalCubic1D(cy, c1y, c2y, y, t));
        }
        cx = x;
        cy = y;
        break;
      }
      case OpCode.CLOSE:
        cx = sx;
        cy = sy;
        break;
    }
  }
  expect(Math.abs(sMinX - bounds.minX)).toBeLessThan(0.05);
  expect(Math.abs(sMaxX - bounds.maxX)).toBeLessThan(0.05);
  expect(Math.abs(sMinY - bounds.minY)).toBeLessThan(0.05);
  expect(Math.abs(sMaxY - bounds.maxY)).toBeLessThan(0.05);
}

describe('Phase 2: normal & sketch styles, generator, renderers', () => {
  it('collapses sketch at roughness: 0 to exact native geometry matching normal', () => {
    const gen = rough.generator();
    const rectNormal = gen.rectangle(10, 20, 100, 50, { style: 'normal', seed: 7 });
    const rectZero = gen.rectangle(10, 20, 100, 50, { style: 'sketch', roughness: 0, seed: 7 });
    expect(layerToPathData(rectZero.layers[0]!)).toBe('M10 20L110 20L110 70L10 70Z');
    expect(layerToPathData(rectZero.layers[0]!)).toBe(layerToPathData(rectNormal.layers[0]!));

    const ellZero = gen.ellipse(50, 50, 100, 60, { roughness: 0 });
    expect(ellZero.layers[0]!.ops.length).toBe(6); // M + 4*C + Z
    const b = getBounds(ellZero, { includeStrokeWidth: false });
    expect(b.minX).toBeCloseTo(0, 9);
    expect(b.maxX).toBeCloseTo(100, 9);
    expect(b.minY).toBeCloseTo(20, 9);
    expect(b.maxY).toBeCloseTo(80, 9);
  });

  it('is strictly deterministic for identical seeds including seed: 0', () => {
    const gen = rough.generator();
    const a = gen.ellipse(100, 100, 120, 80, { seed: 0, fill: 'tomato', fillStyle: 'solid' });
    const b = gen.ellipse(100, 100, 120, 80, { seed: 0, fill: 'tomato', fillStyle: 'solid' });
    expect(a.seed).toBe(0);
    expect(toSVGString(a)).toBe(toSVGString(b));

    const c = gen.ellipse(100, 100, 120, 80, { seed: 1, fill: 'tomato', fillStyle: 'solid' });
    expect(toSVGString(a)).not.toBe(toSVGString(c));
  });

  it('respects closeShape on sketch ellipses and preserveVertices on polygons', () => {
    const gen = rough.generator();
    const closedEll = gen.circle(100, 100, 120, { seed: 11, closeShape: true, styleOptions: { strokes: 1 } });
    const ops = closedEll.layers[0]!.ops;
    expect(ops[ops.length - 1]).toBe(OpCode.CLOSE);

    const openEll = gen.circle(100, 100, 120, { seed: 11, closeShape: false, styleOptions: { strokes: 1 } });
    expect(openEll.layers[0]!.ops[openEll.layers[0]!.ops.length - 1]).not.toBe(OpCode.CLOSE);

    const linePinned = gen.line(10, 20, 210, 120, { seed: 5, preserveVertices: true, styleOptions: { strokes: 1 } });
    const coords = linePinned.layers[0]!.coords;
    expect(coords[0]).toBe(10);
    expect(coords[1]).toBe(20);
    expect(coords[coords.length - 2]).toBe(210);
    expect(coords[coords.length - 1]).toBe(120);
  });

  it('splits long sketch lines (>400px) smoothly into 2 C1-continuous cubics', () => {
    const gen = rough.generator();
    const longLine = gen.line(0, 0, 600, 0, { seed: 3, styleOptions: { strokes: 1 } });
    const layer = longLine.layers[0]!;
    expect(Array.from(layer.ops)).toEqual([OpCode.MOVE, OpCode.CUBIC, OpCode.CUBIC]);
    // Check C1 tangent collinearity across midpoint: (M - c2) parallel to (c3 - M)
    const c = layer.coords;
    const c2x = c[4]!;
    const c2y = c[5]!;
    const mx = c[6]!;
    const my = c[7]!;
    const c3x = c[8]!;
    const c3y = c[9]!;
    const v1x = mx - c2x;
    const v1y = my - c2y;
    const v2x = c3x - mx;
    const v2y = c3y - my;
    const cross = Math.abs(v1x * v2y - v1y * v2x);
    expect(cross).toBeLessThan(1e-6);
  });

  it('computes exact sound & tight getBounds() on rough sketch primitives', () => {
    const gen = rough.generator();
    const shapes = [
      gen.line(10, 20, 520, 180, { seed: 1, strokeWidth: 3 }),
      gen.rectangle(30, 40, 160, 90, { seed: 2, strokeWidth: 2 }),
      gen.ellipse(150, 150, 180, 100, { seed: 3, strokeWidth: 4 }),
      gen.arc(100, 100, 120, 120, 0.2, 2.5, true, { seed: 4, strokeWidth: 2 }),
      gen.path('M 10 80 C 40 10, 65 10, 95 80 S 150 150, 180 80', { seed: 5, strokeWidth: 3 }),
    ];
    for (const d of shapes) {
      const b = getBounds(d);
      assertLayerBoundsExact(d.layers[0]!, b);
    }
  });

  it('serializes SVG strings with precision, fill-rule evenodd, dashes, and optional root <svg>', () => {
    const gen = rough.generator();
    const d = gen.path('M 0 0 L 100 0 L 100 100 L 0 100 Z M 25 25 L 75 25 L 75 75 L 25 75 Z', {
      style: 'normal',
      fill: '#3498db',
      fillStyle: 'solid',
      fillRule: 'evenodd',
      stroke: '#111',
      strokeWidth: 2,
      strokeDash: [6, 3],
      strokeDashOffset: 2,
      precision: 1,
    });
    const groupMarkup = toSVGString(d);
    expect(groupMarkup.startsWith('<g>')).toBe(true);
    expect(groupMarkup).toContain('fill-rule="evenodd"');
    expect(groupMarkup).toContain('stroke-dasharray="6 3"');
    expect(groupMarkup).toContain('stroke-dashoffset="2"');

    const fullSvg = toSVGString(d, { width: 100, height: 100, viewBox: '0 0 100 100' });
    expect(fullSvg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(fullSvg).toContain('viewBox="0 0 100 100"');
  });

  it('promotes RoughCanvas layers lazily to Path2D on 2nd draw', () => {
    let path2DCreated = 0;
    let directStrokes = 0;
    let path2DStrokes = 0;

    class MockPath2D {
      constructor() {
        path2DCreated++;
      }
      moveTo() {}
      lineTo() {}
      quadraticCurveTo() {}
      bezierCurveTo() {}
      closePath() {}
    }

    const origPath2D = (globalThis as Record<string, unknown>).Path2D;
    (globalThis as Record<string, unknown>).Path2D = MockPath2D;

    try {
      const mockCtx = {
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        lineDashOffset: 0,
        save() {},
        restore() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        closePath() {},
        setLineDash() {},
        fill() {},
        stroke(p?: unknown) {
          if (p) path2DStrokes++;
          else directStrokes++;
        },
      };
      const mockCanvas = {
        getContext: () => mockCtx,
      } as unknown as HTMLCanvasElement;

      const rc = new RoughCanvas(mockCanvas);
      const drawable = rc.generator.rectangle(10, 10, 100, 50, { seed: 42 });

      // 1st draw: direct replay, zero Path2D allocations
      rc.draw(drawable);
      expect(path2DCreated).toBe(0);
      expect(directStrokes).toBe(1);
      expect(path2DStrokes).toBe(0);

      // 2nd draw: promotes lazily to Path2D
      rc.draw(drawable);
      expect(path2DCreated).toBe(1);
      expect(path2DStrokes).toBe(1);

      // 3rd draw: reuses cached Path2D
      rc.draw(drawable);
      expect(path2DCreated).toBe(1);
      expect(path2DStrokes).toBe(2);

      // prepare() eagerly pre-compiles on 1st draw
      const d2 = rc.generator.circle(50, 50, 40, { seed: 43 });
      rc.prepare(d2);
      expect(path2DCreated).toBe(2);
      rc.draw(d2);
      expect(path2DStrokes).toBe(3);
    } finally {
      if (origPath2D === undefined) {
        delete (globalThis as Record<string, unknown>).Path2D;
      } else {
        (globalThis as Record<string, unknown>).Path2D = origPath2D;
      }
    }
  });
});

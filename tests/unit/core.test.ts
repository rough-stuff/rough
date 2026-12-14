import { describe, expect, it } from 'vitest';
import { OpBufferBuilder, OpCode, validateOpBuffer } from '../../src/core/op-buffer.js';
import { PRNG, hashSeed } from '../../src/core/prng.js';
import {
  AffineMatrix,
  evalCubic1D,
  evalQuad1D,
  pointInContours,
  ramanujanPerimeter,
  signedPolygonArea,
  splitCubic2D,
} from '../../src/core/geometry.js';
import { parseSVGPath } from '../../src/core/path-parser.js';
import { flattenSubpath, simplifyPolyline } from '../../src/core/flatten.js';
import {
  canonicalArc,
  canonicalCurve,
  canonicalEllipse,
  canonicalPath,
  canonicalRectangle,
  canonicalRoundRect,
} from '../../src/core/canonical.js';
import { getBounds, getLayerBounds } from '../../src/core/bounds.js';
import { deserializeDrawable, hitTest, serializeDrawable } from '../../src/core/serialize.js';
import { getFiller, getStyle, registerFiller, registerStyle } from '../../src/core/registry.js';
import { Drawable, DrawLayer, ResolvedOptions } from '../../src/core/types.js';

function dummyOptions(): ResolvedOptions {
  return {
    roughness: 1,
    seed: 42,
    style: 'sketch',
    fillRenderStyle: 'sketch',
    stroke: '#000',
    strokeWidth: 2,
    fillStyle: 'hachure',
    fillWeight: 1,
    fillRule: 'nonzero',
    closeShape: false,
    preserveVertices: false,
    fillOptions: { angle: -41, gap: 8, crossAngle: 90, dashLength: 8, dashGap: 8 },
    styleOptions: {},
  };
}

describe('PRNG (Mulberry32 + SplitMix32)', () => {
  it('is bit-exact deterministic including seed === 0', () => {
    const a = new PRNG(0);
    const b = new PRNG(0);
    const seqA = Array.from({ length: 50 }, () => a.next());
    const seqB = Array.from({ length: 50 }, () => b.next());
    expect(seqA).toEqual(seqB);
    expect(new Set(seqA).size).toBe(50);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('produces independent fork streams regardless of prior draws', () => {
    const p1 = new PRNG(12345);
    const f1 = p1.fork(2);

    const p2 = new PRNG(12345);
    for (let i = 0; i < 100; i++) p2.next();
    const f2 = p2.fork(2);

    expect(f1.next()).toBe(f2.next());
    expect(p1.fork(1).next()).not.toBe(p1.fork(2).next());
    expect(hashSeed(1, 0)).not.toBe(hashSeed(2, 0));
  });

  it('has well-behaved range, signed, and gaussian helpers', () => {
    const p = new PRNG(7);
    let sum = 0;
    let sumSq = 0;
    const N = 2000;
    for (let i = 0; i < N; i++) {
      const r = p.range(-5, 10);
      expect(r).toBeGreaterThanOrEqual(-5);
      expect(r).toBeLessThan(10);
      const s = p.signed(3);
      expect(s).toBeGreaterThanOrEqual(-3);
      expect(s).toBeLessThan(3);
      const g = p.gaussian();
      expect(Math.abs(g)).toBeLessThanOrEqual(3);
      sum += g;
      sumSq += g * g;
    }
    const mean = sum / N;
    const variance = sumSq / N - mean * mean;
    expect(Math.abs(mean)).toBeLessThan(0.1);
    expect(variance).toBeGreaterThan(0.8);
    expect(variance).toBeLessThan(1.2);
  });
});

describe('OpBufferBuilder', () => {
  it('grows dynamically and slices tightly with zero slack', () => {
    const b = new OpBufferBuilder(2, 4);
    b.moveTo(0, 0);
    for (let i = 1; i <= 50; i++) {
      b.lineTo(i, i * 2);
    }
    b.quadTo(10, 20, 30, 40);
    b.cubicTo(1, 2, 3, 4, 5, 6);
    b.closePath();

    const buf = b.build();
    expect(buf.ops.length).toBe(54);
    expect(buf.ops.buffer.byteLength).toBe(54);
    expect(buf.coords.length).toBe(2 + 50 * 2 + 4 + 6);
    expect(buf.coords.buffer.byteLength).toBe(buf.coords.length * 8);
    expect(validateOpBuffer(buf.ops, buf.coords)).toBe(true);
  });
});

describe('Geometry utilities', () => {
  it('computes Ramanujan ellipse perimeter accurately across eccentricities', () => {
    expect(ramanujanPerimeter(10, 10)).toBeCloseTo(2 * Math.PI * 10, 6);
    expect(ramanujanPerimeter(10, 0)).toBe(40);
    expect(ramanujanPerimeter(0, 0)).toBe(0);
    // Numerical integration for rx=100, ry=10
    const rx = 100;
    const ry = 10;
    const steps = 4000;
    let exact = 0;
    for (let i = 0; i < steps; i++) {
      const t = (i + 0.5) * ((Math.PI * 2) / steps);
      exact += Math.hypot(-rx * Math.sin(t), ry * Math.cos(t)) * ((Math.PI * 2) / steps);
    }
    const approx = ramanujanPerimeter(rx, ry);
    expect(Math.abs(approx - exact) / exact).toBeLessThan(1e-4);
  });

  it('distinguishes nonzero vs evenodd on nested contours and self-intersecting star', () => {
    // Two concentric squares with SAME winding (CW)
    const outer = Float64Array.from([0, 0, 100, 0, 100, 100, 0, 100]);
    const innerSame = Float64Array.from([25, 25, 75, 25, 75, 75, 25, 75]);
    const innerOpp = Float64Array.from([25, 25, 25, 75, 75, 75, 75, 25]);

    expect(signedPolygonArea(outer)).toBeGreaterThan(0);
    expect(signedPolygonArea(innerOpp)).toBeLessThan(0);

    // Same winding: center (50,50) is INSIDE for nonzero (winding=2), OUTSIDE for evenodd (parity=0)
    expect(pointInContours(50, 50, [outer, innerSame], 'nonzero')).toBe(true);
    expect(pointInContours(50, 50, [outer, innerSame], 'evenodd')).toBe(false);
    // Ring point (10,50) is inside for both
    expect(pointInContours(10, 50, [outer, innerSame], 'nonzero')).toBe(true);
    expect(pointInContours(10, 50, [outer, innerSame], 'evenodd')).toBe(true);

    // Opposite winding: center is OUTSIDE for both
    expect(pointInContours(50, 50, [outer, innerOpp], 'nonzero')).toBe(false);
    expect(pointInContours(50, 50, [outer, innerOpp], 'evenodd')).toBe(false);

    // 5-point self-intersecting star
    const starPts: number[] = [];
    for (let i = 0; i < 5; i++) {
      const a = ((i * 2) % 5) * ((Math.PI * 2) / 5) - Math.PI / 2;
      starPts.push(50 + 40 * Math.cos(a), 50 + 40 * Math.sin(a));
    }
    const star = Float64Array.from(starPts);
    expect(pointInContours(50, 50, [star], 'nonzero')).toBe(true);
    expect(pointInContours(50, 50, [star], 'evenodd')).toBe(false);
  });

  it('splits cubics cleanly via De Casteljau and transforms with AffineMatrix', () => {
    const [left, right] = splitCubic2D(0, 0, 20, 80, 80, -40, 100, 10, 0.35);
    expect(left[6]).toBeCloseTo(evalCubic1D(0, 20, 80, 100, 0.35), 10);
    expect(left[7]).toBeCloseTo(evalCubic1D(0, 80, -40, 10, 0.35), 10);
    expect(right[0]).toBe(left[6]);
    expect(right[1]).toBe(left[7]);

    const m = new AffineMatrix().translate(10, 20).scale(2, 2);
    expect(m.applyX(5, 3)).toBe(20);
    expect(m.applyY(5, 3)).toBe(26);
    expect(m.averageScale()).toBeCloseTo(2, 10);
  });
});

describe('SVG Path Parser (zero-dependency)', () => {
  it('handles compact arc flags, leading decimals, negative separators, and scientific notation', () => {
    const subpaths = parseSVGPath('M10-20L.5.5e2A10 10 0 0120 20a5,5 0 10-10,0Z');
    expect(subpaths.length).toBe(1);
    const sp = subpaths[0]!;
    expect(sp.closed).toBe(true);
    expect(sp.ops[0]).toBe(OpCode.MOVE);
    expect(sp.coords[0]).toBe(10);
    expect(sp.coords[1]).toBe(-20);
    expect(sp.ops[1]).toBe(OpCode.LINE);
    expect(sp.coords[2]).toBe(0.5);
    expect(sp.coords[3]).toBe(50);
    // Arcs converted to cubic Beziers
    expect(Array.from(sp.ops)).toContain(OpCode.CUBIC);
    expect(sp.ops[sp.ops.length - 1]).toBe(OpCode.CLOSE);
  });

  it('accurately converts circular arcs to cubics matching the circle equation', () => {
    const subpaths = parseSVGPath('M 100 50 A 50 50 0 1 1 0 50 A 50 50 0 1 1 100 50 Z');
    expect(subpaths.length).toBe(1);
    const flat = flattenSubpath(subpaths[0]!, 0.1);
    expect(flat.length).toBeGreaterThan(20);
    for (let i = 0; i < flat.length; i += 2) {
      const r = Math.hypot(flat[i]! - 50, flat[i + 1]! - 50);
      expect(Math.abs(r - 50)).toBeLessThan(0.15);
    }
  });

  it('handles H/V/S/T, implicit repeated commands, and multiple subpaths', () => {
    const subpaths = parseSVGPath('M 0 0 10 0 v 10 H 0 z m 2 2 q 4 -2 8 0 t 8 0 c 2 2 4 2 6 0 s 4 -2 6 0');
    expect(subpaths.length).toBe(2);
    expect(subpaths[0]!.closed).toBe(true);
    expect(subpaths[1]!.closed).toBe(false);
    // Second subpath starts at (0+2, 0+2) = (2, 2)
    expect(subpaths[1]!.coords[0]).toBe(2);
    expect(subpaths[1]!.coords[1]).toBe(2);
  });
});

describe('Flattening & RDP Simplification', () => {
  it('flattens cubic and quadratic curves within tolerance', () => {
    const ell = canonicalEllipse(100, 100, 120, 80);
    const flat = flattenSubpath(ell.subpaths[0]!, 0.25);
    const n = flat.length >> 1;
    expect(n).toBeGreaterThan(16);
    for (let i = 0; i < n; i++) {
      const x = (flat[i * 2]! - 100) / 60;
      const y = (flat[i * 2 + 1]! - 100) / 40;
      expect(Math.abs(x * x + y * y - 1)).toBeLessThan(0.01);
    }
  });

  it('simplifies dense polylines without collapsing closed rings below 3 vertices', () => {
    const ell = canonicalEllipse(0, 0, 200, 200);
    const dense = flattenSubpath(ell.subpaths[0]!, 0.05);
    const simplified = simplifyPolyline(dense, 2, true);
    expect(simplified.length).toBeLessThan(dense.length);
    expect(simplified.length).toBeGreaterThanOrEqual(6);
  });
});

describe('Canonical Shapes', () => {
  it('constructs roundRect, arc, multi-curve, and simplified path cleanly', () => {
    const rr = canonicalRoundRect(10, 20, 100, 60, [15, 5]);
    expect(rr.closed).toBe(true);
    expect(rr.subpaths.length).toBe(1);

    const a = canonicalArc(50, 50, 100, 80, 0, Math.PI * 1.25, true);
    expect(a.closed).toBe(true);
    expect(a.arc?.rx).toBe(50);

    const mc = canonicalCurve([
      [[0, 0], [20, 40], [50, 10], [80, 60]],
      [[100, 0], [120, 30], [140, 10]],
    ]);
    expect(mc.subpaths.length).toBe(2);

    const p = canonicalPath('M 0 0 C 30 100 70 100 100 0', 1);
    expect(p.subpaths.length).toBe(1);
    expect(p.subpaths[0]!.ops[1]).toBe(OpCode.LINE);
  });
});

describe('Exact Analytical Bounding Box (getBounds)', () => {
  it('is sound and tight against dense curve sampling for cubics and quadratics', () => {
    const b = new OpBufferBuilder();
    // Cubic with interior extrema in both X and Y
    b.moveTo(10, 50)
      .cubicTo(-40, 180, 190, -60, 110, 40)
      .quadTo(220, 130, 80, 90);
    const buf = b.build();

    const layer: DrawLayer = {
      role: 'stroke',
      mode: 'stroke',
      ops: buf.ops,
      coords: buf.coords,
      style: { color: '#000', width: 4 },
    };

    const boundsNoWidth = getLayerBounds(layer, false)!;
    const boundsWithWidth = getLayerBounds(layer, true)!;
    expect(boundsWithWidth.minX).toBeCloseTo(boundsNoWidth.minX - 2, 10);
    expect(boundsWithWidth.maxY).toBeCloseTo(boundsNoWidth.maxY + 2, 10);

    // Densely sample both curves (N=256)
    let sMinX = Infinity;
    let sMinY = Infinity;
    let sMaxX = -Infinity;
    let sMaxY = -Infinity;
    const N = 256;
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const cx = evalCubic1D(10, -40, 190, 110, t);
      const cy = evalCubic1D(50, 180, -60, 40, t);
      const qx = evalQuad1D(110, 220, 80, t);
      const qy = evalQuad1D(40, 130, 90, t);
      for (const [x, y] of [[cx, cy], [qx, qy]] as const) {
        expect(x).toBeGreaterThanOrEqual(boundsNoWidth.minX - 1e-9);
        expect(x).toBeLessThanOrEqual(boundsNoWidth.maxX + 1e-9);
        expect(y).toBeGreaterThanOrEqual(boundsNoWidth.minY - 1e-9);
        expect(y).toBeLessThanOrEqual(boundsNoWidth.maxY + 1e-9);
        if (x < sMinX) sMinX = x;
        if (x > sMaxX) sMaxX = x;
        if (y < sMinY) sMinY = y;
        if (y > sMaxY) sMaxY = y;
      }
    }
    expect(Math.abs(sMinX - boundsNoWidth.minX)).toBeLessThan(1e-2);
    expect(Math.abs(sMaxX - boundsNoWidth.maxX)).toBeLessThan(1e-2);
    expect(Math.abs(sMinY - boundsNoWidth.minY)).toBeLessThan(1e-2);
    expect(Math.abs(sMaxY - boundsNoWidth.maxY)).toBeLessThan(1e-2);
  });

  it('does not pad fill layers with strokeWidth and supports role filtering', () => {
    const rect = canonicalRectangle(10, 20, 100, 50);
    const fillLayer: DrawLayer = {
      role: 'fill',
      mode: 'fill',
      ops: rect.subpaths[0]!.ops,
      coords: rect.subpaths[0]!.coords,
      style: { color: 'red', width: 10 },
    };
    const strokeLayer: DrawLayer = {
      role: 'stroke',
      mode: 'stroke',
      ops: rect.subpaths[0]!.ops,
      coords: rect.subpaths[0]!.coords,
      style: { color: '#000', width: 6 },
    };
    const drawable: Drawable = {
      version: 5,
      shape: 'rectangle',
      seed: 1,
      layers: [fillLayer, strokeLayer],
      options: dummyOptions(),
    };

    const fillOnly = getBounds(drawable, { includeStroke: false });
    expect(fillOnly).toEqual({ minX: 10, minY: 20, maxX: 110, maxY: 70, width: 100, height: 50 });

    const full = getBounds(drawable);
    expect(full).toEqual({ minX: 7, minY: 17, maxX: 113, maxY: 73, width: 106, height: 56 });
  });
});

describe('Serialization & hitTest', () => {
  it('round-trips Drawable losslessly through JSON and performs accurate hitTest', () => {
    const rect = canonicalRectangle(10, 10, 80, 60);
    const drawable: Drawable = {
      version: 5,
      shape: 'rectangle',
      seed: 99,
      layers: [
        {
          role: 'fill',
          mode: 'fill',
          ops: rect.subpaths[0]!.ops,
          coords: rect.subpaths[0]!.coords,
          style: { color: 'blue', fillRule: 'nonzero' },
        },
      ],
      options: dummyOptions(),
    };

    const json = JSON.stringify(serializeDrawable(drawable));
    const restored = deserializeDrawable(json);
    expect(restored.version).toBe(5);
    expect(restored.seed).toBe(99);
    expect(restored.layers[0]!.ops).toBeInstanceOf(Uint8Array);
    expect(restored.layers[0]!.coords).toBeInstanceOf(Float64Array);
    expect(Array.from(restored.layers[0]!.coords)).toEqual(Array.from(drawable.layers[0]!.coords));

    expect(hitTest(restored, 50, 40)).toBe(true);
    expect(hitTest(restored, 5, 5)).toBe(false);
    expect(hitTest(restored, 8, 40, 3)).toBe(true);
  });
});

describe('Plugin Registries', () => {
  it('registers, resolves, and passes through inline plugins', () => {
    const customStyle = {
      name: 'test-custom-style',
      renderOutline: () => [],
      renderFill: () => [],
    };
    const customFiller = {
      name: 'test-custom-filler',
      generate: () => [],
    };
    registerStyle(customStyle);
    registerFiller(customFiller);

    expect(getStyle('test-custom-style')).toBe(customStyle);
    expect(getStyle(customStyle)).toBe(customStyle);
    expect(getFiller('test-custom-filler')).toBe(customFiller);
    expect(getFiller(customFiller)).toBe(customFiller);
    expect(() => getStyle('nonexistent-style-xyz')).toThrow();
    expect(() => getFiller('nonexistent-filler-xyz')).toThrow();
  });
});

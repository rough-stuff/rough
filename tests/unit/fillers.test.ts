import { describe, expect, it } from 'vitest';
import rough, {
  createFillRegion,
  dashedFiller,
  dotFiller,
  hachureFiller,
  listFillers,
  parseSVGPath,
  pointInContours,
  scanlineSegments,
  serpentineFiller,
  toSVGString,
  zigzagFiller,
} from '../../src/index.js';
import { PRNG } from '../../src/core/prng.js';
import { resolveOptions } from '../../src/generator.js';

function makeStarContour(cx: number, cy: number, r: number): Float64Array {
  const pts = new Float64Array(10);
  for (let i = 0; i < 5; i++) {
    const a = ((i * 2) % 5) * ((Math.PI * 2) / 5) - Math.PI / 2;
    pts[i * 2] = cx + r * Math.cos(a);
    pts[i * 2 + 1] = cy + r * Math.sin(a);
  }
  return pts;
}

function makeCShapeContour(): Float64Array {
  // Concave C-shape polygon (CW)
  return Float64Array.from([
    0, 0,
    120, 0,
    120, 30,
    35, 30,
    35, 90,
    120, 90,
    120, 120,
    0, 120,
  ]);
}

function makeDonutContours(sameWinding: boolean): Float64Array[] {
  const outer = Float64Array.from([0, 0, 140, 0, 140, 140, 0, 140]);
  const inner = sameWinding
    ? Float64Array.from([40, 40, 100, 40, 100, 100, 40, 100])
    : Float64Array.from([40, 40, 40, 100, 100, 100, 100, 40]);
  return [outer, inner];
}

describe('Analytical Scanline Engine invariants', () => {
  it('never mutates input contours and produces exact interior spans across all angles', () => {
    const cShape = makeCShapeContour();
    const snapshot = Float64Array.from(cShape);
    const angles = [0, 90, -90, 45, -41, 13, 137];

    for (const angle of angles) {
      const segs = scanlineSegments([cShape], 6, angle, 'nonzero');
      expect(segs.length).toBeGreaterThan(0);
      expect(segs.length % 4).toBe(0);
      for (let i = 0; i < segs.length; i += 4) {
        const mx = (segs[i]! + segs[i + 2]!) * 0.5;
        const my = (segs[i + 1]! + segs[i + 3]!) * 0.5;
        expect(pointInContours(mx, my, [cShape], 'nonzero')).toBe(true);
      }
    }

    expect(Array.from(cShape)).toEqual(Array.from(snapshot));
  });

  it('honors nonzero vs evenodd on self-intersecting stars and same-winding donuts', () => {
    const star = makeStarContour(100, 100, 80);
    const starNZ = scanlineSegments([star], 4, 0, 'nonzero');
    const starEO = scanlineSegments([star], 4, 0, 'evenodd');

    // In nonzero, the center pentagon IS covered; in evenodd, NO span crosses (100, 100)
    let nzHitsCenter = false;
    for (let i = 0; i < starNZ.length; i += 4) {
      const mx = (starNZ[i]! + starNZ[i + 2]!) * 0.5;
      const my = (starNZ[i + 1]! + starNZ[i + 3]!) * 0.5;
      expect(pointInContours(mx, my, [star], 'nonzero')).toBe(true);
      if (Math.abs(my - 100) < 5 && segsCoverX(starNZ[i]!, starNZ[i + 2]!, 100)) {
        nzHitsCenter = true;
      }
    }
    expect(nzHitsCenter).toBe(true);

    for (let i = 0; i < starEO.length; i += 4) {
      const mx = (starEO[i]! + starEO[i + 2]!) * 0.5;
      const my = (starEO[i + 1]! + starEO[i + 3]!) * 0.5;
      expect(pointInContours(mx, my, [star], 'evenodd')).toBe(true);
      if (Math.abs(my - 100) < 5) {
        expect(segsCoverX(starEO[i]!, starEO[i + 2]!, 100)).toBe(false);
      }
    }

    // Same-winding concentric donut: center is hollow ONLY under evenodd
    const donutSame = makeDonutContours(true);
    const donutEO = scanlineSegments(donutSame, 5, -41, 'evenodd');
    expect(donutEO.length).toBeGreaterThan(0);
    for (let i = 0; i < donutEO.length; i += 4) {
      const mx = (donutEO[i]! + donutEO[i + 2]!) * 0.5;
      const my = (donutEO[i + 1]! + donutEO[i + 3]!) * 0.5;
      expect(pointInContours(mx, my, donutSame, 'evenodd')).toBe(true);
      // Center hole is [40..100] x [40..100]
      expect(mx > 41 && mx < 99 && my > 41 && my < 99).toBe(false);
    }

    // Opposite-winding donut: center is hollow under BOTH nonzero and evenodd
    const donutOpp = makeDonutContours(false);
    const donutOppNZ = scanlineSegments(donutOpp, 5, 0, 'nonzero');
    for (let i = 0; i < donutOppNZ.length; i += 4) {
      const mx = (donutOppNZ[i]! + donutOppNZ[i + 2]!) * 0.5;
      const my = (donutOppNZ[i + 1]! + donutOppNZ[i + 3]!) * 0.5;
      expect(pointInContours(mx, my, donutOpp, 'nonzero')).toBe(true);
      expect(mx > 41 && mx < 99 && my > 41 && my < 99).toBe(false);
    }
  });

  it('supports fractional gaps (<0.5) and micro-scale 0..1 viewBoxes without rounding drift', () => {
    const unitSquare = Float64Array.from([0, 0, 1, 0, 1, 1, 0, 1]);
    const segs = scanlineSegments([unitSquare], 0.25, 0, 'nonzero');
    // 4 horizontal lines at y = 0.125, 0.375, 0.625, 0.875
    expect(segs.length / 4).toBe(4);
    for (let i = 0; i < segs.length; i += 4) {
      expect(segs[i]).toBeCloseTo(0, 6);
      expect(segs[i + 2]).toBeCloseTo(1, 6);
    }
  });

  it('supports excludeContours (mainInside && !exclInside) for occlusion', () => {
    const rect = Float64Array.from([0, 0, 100, 0, 100, 100, 0, 100]);
    const blocker = Float64Array.from([30, 30, 70, 30, 70, 70, 30, 70]);
    const segs = scanlineSegments([rect], 5, 0, 'nonzero', [blocker]);
    expect(segs.length).toBeGreaterThan(0);
    for (let i = 0; i < segs.length; i += 4) {
      const mx = (segs[i]! + segs[i + 2]!) * 0.5;
      const my = (segs[i + 1]! + segs[i + 3]!) * 0.5;
      expect(pointInContours(mx, my, [rect], 'nonzero')).toBe(true);
      expect(pointInContours(mx, my, [blocker], 'nonzero')).toBe(false);
    }
  });
});

function segsCoverX(x1: number, x2: number, target: number): boolean {
  const lo = Math.min(x1, x2);
  const hi = Math.max(x1, x2);
  return target > lo + 1e-6 && target < hi - 1e-6;
}

describe('Monotone-Chain Fillers (zigzag & serpentine)', () => {
  it('keeps every connecting segment strictly inside concave C-shapes and around donut holes', () => {
    const cases = [
      {
        name: 'C-shape',
        d: 'M 0 0 H 120 V 30 H 35 V 90 H 120 V 120 H 0 Z',
        rule: 'nonzero' as const,
      },
      {
        name: 'Donut (evenodd)',
        d: 'M 0 0 H 140 V 140 H 0 Z M 40 40 H 100 V 100 H 40 Z',
        rule: 'evenodd' as const,
      },
    ];

    for (const c of cases) {
      const subpaths = parseSVGPath(c.d);
      const region = createFillRegion(subpaths, c.rule);
      const contours = region.getContours();
      const opts = resolveOptions(undefined, { fillRule: c.rule, fillOptions: { gap: 8, angle: -41 } });

      for (const filler of [zigzagFiller, serpentineFiller]) {
        const prims = filler.generate(region, {
          options: opts,
          fillOptions: opts.fillOptions,
          prng: new PRNG(42),
          weight: 1,
        });
        expect(prims.length).toBeGreaterThan(0);

        for (const p of prims) {
          if (p.kind === 'polyline') {
            const n = p.points.length >> 1;
            for (let i = 0; i < n - 1; i++) {
              const ax = p.points[i * 2]!;
              const ay = p.points[i * 2 + 1]!;
              const bx = p.points[(i + 1) * 2]!;
              const by = p.points[(i + 1) * 2 + 1]!;
              // Skip boundary-hugging segments of serpentine by checking midpoint slightly shifted only for interior diagonals
              const mx = (ax + bx) * 0.5;
              const my = (ay + by) * 0.5;
              // Never cross into donut center hole or C-shape concave bay!
              if (c.name === 'Donut (evenodd)') {
                expect(mx > 42 && mx < 98 && my > 42 && my < 98).toBe(false);
              } else {
                expect(mx > 37 && mx < 118 && my > 32 && my < 88).toBe(false);
              }
            }
          } else if (p.kind === 'line') {
            const mx = (p.x1 + p.x2) * 0.5;
            const my = (p.y1 + p.y2) * 0.5;
            expect(pointInContours(mx, my, contours, c.rule)).toBe(true);
          }
        }
      }
    }
  });
});

describe('Dots, Dashed & All 7 Built-in Fillers', () => {
  it('dots filler is deterministic, zero-jitter at roughness=0, and obeys evenodd holes', () => {
    const subpaths = parseSVGPath('M 0 0 H 120 V 120 H 0 Z M 35 35 H 85 V 85 H 35 Z');
    const region = createFillRegion(subpaths, 'evenodd');
    const opts0 = resolveOptions(undefined, { roughness: 0, fillRule: 'evenodd', fillOptions: { gap: 10, angle: 0 } });
    const opts1 = resolveOptions(undefined, { roughness: 1, seed: 9, fillRule: 'evenodd', fillOptions: { gap: 10, angle: 0 } });

    const d0a = dotFiller.generate(region, { options: opts0, fillOptions: opts0.fillOptions, prng: new PRNG(1), weight: 1 });
    const d0b = dotFiller.generate(region, { options: opts0, fillOptions: opts0.fillOptions, prng: new PRNG(999), weight: 1 });
    expect(d0a).toEqual(d0b); // zero jitter at roughness=0
    expect(d0a.length).toBeGreaterThan(20);
    for (const p of d0a) {
      if (p.kind === 'ellipse') {
        expect(p.cx > 36 && p.cx < 84 && p.cy > 36 && p.cy < 84).toBe(false);
      }
    }

    const d1a = dotFiller.generate(region, { options: opts1, fillOptions: opts1.fillOptions, prng: new PRNG(9), weight: 1 });
    const d1b = dotFiller.generate(region, { options: opts1, fillOptions: opts1.fillOptions, prng: new PRNG(9), weight: 1 });
    expect(d1a).toEqual(d1b); // strictly deterministic with seed
  });

  it('dashed filler handles vertical (90 deg), horizontal (0 deg), and narrow spans without NaN', () => {
    const subpaths = parseSVGPath('M 0 0 H 12 V 60 H 0 Z');
    const region = createFillRegion(subpaths, 'nonzero');
    for (const angle of [0, 90, -41]) {
      const opts = resolveOptions(undefined, { fillOptions: { gap: 4, angle, dashLength: 8, dashGap: 4 } });
      const prims = dashedFiller.generate(region, { options: opts, fillOptions: opts.fillOptions, prng: new PRNG(1), weight: 1 });
      expect(prims.length).toBeGreaterThan(0);
      for (const p of prims) {
        if (p.kind === 'line') {
          expect(Number.isFinite(p.x1) && Number.isFinite(p.y1) && Number.isFinite(p.x2) && Number.isFinite(p.y2)).toBe(true);
        }
      }
    }
  });

  it('registers all 7 built-in fillers and renders them end-to-end', () => {
    const expected = ['solid', 'hachure', 'cross-hatch', 'zigzag', 'serpentine', 'dots', 'dashed'];
    const registered = listFillers();
    for (const name of expected) {
      expect(registered).toContain(name);
    }

    const gen = rough.generator();
    for (const fillStyle of expected) {
      const d = gen.rectangle(10, 10, 100, 80, {
        seed: 42,
        fill: '#2563eb',
        fillStyle,
        fillOptions: { gap: 8 },
      });
      expect(d.layers.length).toBe(2); // fill + stroke
      expect(toSVGString(d)).toContain('<path');
    }

    // Also verify hachure directly emits lines
    const subpaths = parseSVGPath('M 0 0 H 40 V 40 H 0 Z');
    const opts = resolveOptions(undefined, { fillOptions: { gap: 10, angle: 0 } });
    const lines = hachureFiller.generate(createFillRegion(subpaths, 'nonzero'), {
      options: opts,
      fillOptions: opts.fillOptions,
      prng: new PRNG(1),
      weight: 1,
    });
    expect(lines.length).toBe(4);
  });
});

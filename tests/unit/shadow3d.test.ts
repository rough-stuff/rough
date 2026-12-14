import { describe, expect, it } from 'vitest';
import rough, { getBounds, hitTest, OpCode, toSVGString } from '../../src/index.js';
import { clipSegmentOutsideContours, subtractContoursFromWallQuad } from '../../src/extrude/occlusion.js';

describe('Phase 5: 3D Shadow / Extrusion Engine (shadow3d)', () => {
  it('applies strictly to closed shapes and ignores open shapes', () => {
    const gen = rough.generator();
    const shadow = { depth: 24, angle: 90 };

    const openLine = gen.line(10, 10, 100, 10, { shadow3d: shadow, seed: 1 });
    const openPoly = gen.linearPath([[10, 10], [80, 20], [120, 80]], { shadow3d: shadow, seed: 1 });
    const openArc = gen.arc(100, 100, 100, 80, 0, Math.PI, false, { shadow3d: shadow, seed: 1 });
    const openPath = gen.path('M 10 10 L 80 10 L 80 80', { shadow3d: shadow, seed: 1 });

    for (const d of [openLine, openPoly, openArc, openPath]) {
      expect(d.layers.some((l) => l.role === 'shadow-fill' || l.role === 'shadow-stroke')).toBe(false);
    }

    const closedRect = gen.rectangle(10, 10, 100, 60, { shadow3d: shadow, fill: '#f97316', seed: 1 });
    expect(closedRect.layers.map((l) => l.role)).toEqual([
      'shadow-fill',
      'shadow-stroke',
      'fill',
      'stroke',
    ]);
  });

  it('computes exact analytical silhouette & bottom rim offset on circles and rects at 90° and 45°', () => {
    const gen = rough.generator();

    // Circle centered at (100, 100), diameter 100 (r=50), downward depth 30
    const c90 = gen.circle(100, 100, 100, {
      style: 'normal',
      strokeWidth: 0,
      shadow3d: { depth: 30, angle: 90, fillStyle: 'solid' },
    });
    const bFull = getBounds(c90, { includeStrokeWidth: false });
    const bTop = getBounds(c90, { includeShadow: false, includeStrokeWidth: false });
    expect(bTop.minX).toBeCloseTo(50, 6);
    expect(bTop.maxX).toBeCloseTo(150, 6);
    expect(bTop.minY).toBeCloseTo(50, 6);
    expect(bTop.maxY).toBeCloseTo(150, 6);

    expect(bFull.minX).toBeCloseTo(50, 6);
    expect(bFull.maxX).toBeCloseTo(150, 6);
    expect(bFull.minY).toBeCloseTo(50, 6);
    expect(bFull.maxY).toBeCloseTo(180, 6); // 150 + 30 exact!

    // Oblique 45° extrusion (dx = dy = 20 * sqrt(2) / 2 = 20 when depth = 20*sqrt(2))
    const depth45 = Math.SQRT2 * 20;
    const c45 = gen.circle(100, 100, 100, {
      style: 'normal',
      strokeWidth: 0,
      shadow3d: { depth: depth45, angle: 45, fillStyle: 'solid' },
    });
    const b45 = getBounds(c45, { includeStrokeWidth: false });
    expect(b45.minX).toBeCloseTo(50, 5);
    expect(b45.minY).toBeCloseTo(50, 5);
    expect(b45.maxX).toBeCloseTo(170, 5); // 150 + 20 exact!
    expect(b45.maxY).toBeCloseTo(170, 5); // 150 + 20 exact!
  });

  it('supports all 7 fill styles and all 4 render styles inside shadow3d', () => {
    const gen = rough.generator();
    const fillers = ['hachure', 'solid', 'cross-hatch', 'zigzag', 'serpentine', 'dots', 'dashed'] as const;
    const styles = ['normal', 'sketch', 'marker', 'wobbly'] as const;

    for (const fillStyle of fillers) {
      const d = gen.ellipse(120, 100, 160, 90, {
        seed: 7,
        fill: '#fff',
        fillStyle: 'solid',
        shadow3d: { depth: 24, angle: 90, fillStyle, fill: '#334155' },
      });
      expect(d.layers.some((l) => l.role === 'shadow-fill')).toBe(true);
      expect(d.layers.some((l) => l.role === 'shadow-stroke')).toBe(true);
      expect(toSVGString(d)).toContain('<path');
    }

    for (const style of styles) {
      const pie = gen.arc(150, 120, 200, 120, 0.2, 5.2, true, {
        style,
        strokeWidth: 2,
        seed: 12,
        shadow3d: { depth: 26, angle: 90, curvedShading: true },
      });
      expect(pie.layers.some((l) => l.role === 'shadow-fill')).toBe(true);
      expect(pie.layers.some((l) => l.role === 'shadow-stroke')).toBe(true);
    }
  });

  it('occludes concave C-shape walls and exposes inner donut hole walls faithfully', () => {
    const gen = rough.generator();

    // Concave C-shape with large depth=75 so upper arm wall crashes behind lower arm [35..120]x[90..120]
    const cShape = 'M 0 0 H 120 V 30 H 35 V 90 H 120 V 120 H 0 Z';
    const dC = gen.path(cShape, {
      style: 'normal',
      fill: 'none',
      strokeWidth: 1,
      shadow3d: { depth: 75, angle: 90, fill: '#94a3b8', fillStyle: 'solid' },
    });
    const shadowFillOnly = { ...dC, layers: dC.layers.filter((l) => l.role === 'shadow-fill') };
    // Inside the visible concave gap (80, 60) -> MUST be covered by upper arm's extruded wall!
    expect(hitTest(shadowFillOnly, 80, 60)).toBe(true);
    // Inside the lower arm's top face (80, 100) -> MUST be occluded (NOT covered by upper arm's wall)!
    expect(hitTest(shadowFillOnly, 80, 100)).toBe(false);

    // Same-winding donut under evenodd: top inner rim at y=40 extrudes down to y=60 inside hole [40..100]x[40..100]
    const donut = 'M 0 0 H 140 V 140 H 0 Z M 40 40 H 100 V 100 H 40 Z';
    const dDonut = gen.path(donut, {
      style: 'normal',
      fillRule: 'evenodd',
      fill: 'none',
      shadow3d: { depth: 20, angle: 90, fill: '#64748b', fillStyle: 'solid' },
    });
    const donutShadowFill = { ...dDonut, layers: dDonut.layers.filter((l) => l.role === 'shadow-fill') };
    // Visible inner wall inside hole at (70, 50)
    expect(hitTest(donutShadowFill, 70, 50)).toBe(true);
    // Visible outer bottom wall at (70, 150)
    expect(hitTest(donutShadowFill, 70, 150)).toBe(true);
    // Top face ring at (70, 20) must NOT have shadow bleed
    expect(hitTest(donutShadowFill, 70, 20)).toBe(false);

    // Also check pattern fill (hachure, curvedShading: false) on donut respects evenodd hole
    const dDonutHach = gen.path(donut, {
      style: 'normal',
      fillRule: 'evenodd',
      shadow3d: { depth: 20, angle: 90, fillStyle: 'hachure', curvedShading: false, fillOptions: { gap: 6, angle: 45 } },
    });
    const hachLayer = dDonutHach.layers.find((l) => l.role === 'shadow-fill')!;
    expect(hachLayer.ops.length).toBeGreaterThan(0);
    expect(Array.from(hachLayer.ops)).toContain(OpCode.LINE);
  });

  it('clips segments and subtracts wall quads accurately in occlusion helpers', () => {
    const blocker = Float64Array.from([30, 30, 70, 30, 70, 70, 30, 70]);
    const kept = clipSegmentOutsideContours(0, 50, 100, 50, [blocker], 'nonzero');
    expect(kept.length).toBe(8); // [0..30] and [70..100]
    expect(kept[0]).toBeCloseTo(0, 6);
    expect(kept[2]).toBeCloseTo(30, 6);
    expect(kept[4]).toBeCloseTo(70, 6);
    expect(kept[6]).toBeCloseTo(100, 6);

    const quads = subtractContoursFromWallQuad(0, 0, 100, 0, 0, 100, [blocker], 'nonzero');
    expect(quads.length).toBeGreaterThanOrEqual(4);
  });
});

import { describe, expect, it } from 'vitest';
import rough, {
  fbm1D,
  getBounds,
  hitTest,
  layerToPathData,
  listStyles,
  noise1D,
  OpCode,
  periodicFbm1D,
  toSVGString,
} from '../../src/index.js';

describe('1D Gradient Noise (shared by marker & wobbly)', () => {
  it('is deterministic, smooth, bounded, and strictly periodic across loop seam', () => {
    expect(noise1D(1.25, 42)).toBe(noise1D(1.25, 42));
    expect(noise1D(1.25, 42)).not.toBe(noise1D(1.25, 43));

    for (let i = 0; i < 100; i++) {
      const v = fbm1D(i * 0.13, 7);
      expect(Math.abs(v)).toBeLessThanOrEqual(1.2);
    }

    // Periodic continuity at t=0 vs t=1
    const a = periodicFbm1D(0, 6, 99);
    const b = periodicFbm1D(1, 6, 99);
    expect(a).toBeCloseTo(b, 10);
    const nearEnd = periodicFbm1D(0.9999, 6, 99);
    expect(Math.abs(nearEnd - a)).toBeLessThan(0.01);
  });
});

describe('Marker Rendering Style', () => {
  it('registers all 4 built-in styles', () => {
    const styles = listStyles();
    expect(styles).toEqual(expect.arrayContaining(['normal', 'sketch', 'marker', 'wobbly']));
  });

  it('always emits mode: fill, fillRule: nonzero, C1 QUAD contours', () => {
    const gen = rough.generator();
    const shapes = [
      gen.line(10, 20, 200, 120, { style: 'marker', strokeWidth: 4, seed: 1 }),
      gen.rectangle(20, 20, 140, 90, { style: 'marker', strokeWidth: 4, seed: 2 }),
      gen.circle(100, 100, 100, { style: 'marker', strokeWidth: 4, seed: 3 }),
      gen.arc(100, 100, 120, 120, 0, 2.4, true, { style: 'marker', strokeWidth: 4, seed: 4 }),
    ];

    for (const d of shapes) {
      expect(d.layers.length).toBe(1);
      const layer = d.layers[0]!;
      expect(layer.mode).toBe('fill');
      expect(layer.style.fillRule).toBe('nonzero');
      expect(Array.from(layer.ops)).toContain(OpCode.QUAD);
      expect(layer.ops[layer.ops.length - 1]).toBe(OpCode.CLOSE);
    }
  });

  it('produces crisp wobble-free variable-width marker stroke at roughness: 0', () => {
    const gen = rough.generator();
    // Horizontal line from (0, 50) to (200, 50) at roughness: 0
    const line1 = gen.line(0, 50, 200, 50, { style: 'marker', roughness: 0, strokeWidth: 6, seed: 1 });
    const line2 = gen.line(0, 50, 200, 50, { style: 'marker', roughness: 0, strokeWidth: 6, seed: 999 });
    // Strictly deterministic & seed-independent at roughness: 0 (zero noise)
    expect(layerToPathData(line1.layers[0]!)).toBe(layerToPathData(line2.layers[0]!));

    const b = getBounds(line1);
    // Symmetric vertically around y=50, non-zero marker width > 0
    expect(Math.abs((b.minY + b.maxY) * 0.5 - 50)).toBeLessThan(1e-6);
    expect(b.height).toBeGreaterThan(4);
    expect(b.height).toBeLessThan(12);

    // Closed rectangle at roughness: 0 has hollow interior under nonzero!
    const rect0 = gen.rectangle(20, 20, 100, 80, { style: 'marker', roughness: 0, strokeWidth: 6, seed: 1 });
    expect(hitTest(rect0, 70, 60)).toBe(false); // center is hollow!
    expect(hitTest(rect0, 20, 60)).toBe(true);  // on left edge stroke!
    expect(hitTest(rect0, 70, 20)).toBe(true);  // on top edge stroke!
  });

  it('splits dashed marker outlines into separate individual marker ticks', () => {
    const gen = rough.generator();
    const dashed = gen.line(0, 50, 200, 50, {
      style: 'marker',
      roughness: 0.5,
      strokeWidth: 4,
      strokeDash: [20, 15],
      seed: 12,
    });
    const ops = dashed.layers[0]!.ops;
    let closeCount = 0;
    for (let i = 0; i < ops.length; i++) {
      if (ops[i] === OpCode.CLOSE) closeCount++;
    }
    // 200px / (20+15) = 5.7 -> 6 individual closed dash contours
    expect(closeCount).toBe(6);
  });

  it('handles sharp concave star corners cleanly without miter explosion', () => {
    const star: [number, number][] = [];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
      const r = i % 2 === 0 ? 80 : 25;
      star.push([100 + r * Math.cos(a), 100 + r * Math.sin(a)]);
    }
    const gen = rough.generator();
    const d = gen.polygon(star, { style: 'marker', strokeWidth: 6, roughness: 0.5, seed: 5 });
    const b = getBounds(d);
    // Bounds should stay close to star envelope [20..180] + stroke radius (no runaway miter spikes!)
    expect(b.minX).toBeGreaterThan(5);
    expect(b.maxX).toBeLessThan(195);
    expect(b.minY).toBeGreaterThan(5);
    expect(b.maxY).toBeLessThan(195);
  });
});

describe('Wobbly Rendering Style (xkcd-inspired)', () => {
  it('collapses to exact normal geometry at roughness: 0', () => {
    const gen = rough.generator();
    const norm = gen.rectangle(10, 20, 100, 50, { style: 'normal', seed: 1 });
    const wob0 = gen.rectangle(10, 20, 100, 50, { style: 'wobbly', roughness: 0, seed: 1 });
    expect(layerToPathData(wob0.layers[0]!)).toBe(layerToPathData(norm.layers[0]!));
  });

  it('emits single clean stroked path with round lineCap and lineJoin when roughness > 0', () => {
    const gen = rough.generator();
    const d = gen.rectangle(20, 20, 160, 100, { style: 'wobbly', roughness: 1.2, strokeWidth: 2, seed: 42 });
    expect(d.layers.length).toBe(1);
    const layer = d.layers[0]!;
    expect(layer.mode).toBe('stroke');
    expect(layer.style.lineCap).toBe('round');
    expect(layer.style.lineJoin).toBe('round');
    const svg = toSVGString(d);
    expect(svg).toContain('stroke-linecap="round"');
    expect(svg).toContain('stroke-linejoin="round"');
  });

  it('respects preserveVertices and scales wobble smoothly with roughness', () => {
    const gen = rough.generator();
    const pinned = gen.line(10, 50, 210, 50, { style: 'wobbly', roughness: 1.5, preserveVertices: true, seed: 7 });
    const c = pinned.layers[0]!.coords;
    expect(c[0]).toBeCloseTo(10, 8);
    expect(c[1]).toBeCloseTo(50, 8);
    expect(c[c.length - 2]).toBeCloseTo(210, 8);
    expect(c[c.length - 1]).toBeCloseTo(50, 8);

    const low = getBounds(gen.line(10, 50, 210, 50, { style: 'wobbly', roughness: 0.5, seed: 7 }));
    const high = getBounds(gen.line(10, 50, 210, 50, { style: 'wobbly', roughness: 2.5, seed: 7 }));
    expect(high.height).toBeGreaterThan(low.height);
  });
});

describe('Mixed Outline & Fill Render Styles across all 7 fillers', () => {
  it('supports arbitrary combinations of style x fillRenderStyle x fillStyle', () => {
    const gen = rough.generator();
    const styles = ['normal', 'sketch', 'marker', 'wobbly'] as const;
    const fillers = ['hachure', 'solid', 'cross-hatch', 'zigzag', 'serpentine', 'dots', 'dashed'] as const;

    for (const style of styles) {
      for (const fillRenderStyle of styles) {
        for (const fillStyle of fillers) {
          const d = gen.rectangle(10, 10, 90, 70, {
            style,
            fillRenderStyle,
            fillStyle,
            fill: '#f97316',
            stroke: '#1e293b',
            strokeWidth: 2,
            seed: 42,
            fillOptions: { gap: 10 },
          });
          expect(d.layers.length).toBeGreaterThanOrEqual(2);
          const b = getBounds(d);
          expect(b.width).toBeGreaterThan(80);
          expect(b.height).toBeGreaterThan(60);
        }
      }
    }
  });
});

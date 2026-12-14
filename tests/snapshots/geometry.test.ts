import { describe, expect, it } from 'vitest';
import rough, { getBounds, toSVGString } from '../../src/index.js';

const gen = rough.generator();

describe('Tier 2: Seeded Golden SVG Geometry Snapshots', () => {
  it('matches golden snapshots for every core primitive in sketch & normal styles', () => {
    const primitives = {
      line: gen.line(10, 15, 190, 85, { seed: 1001, precision: 2 }),
      rectangle: gen.rectangle(10, 20, 120, 70, { seed: 1002, precision: 2 }),
      roundRect: gen.roundRect(10, 20, 120, 70, [14, 6], { seed: 1003, precision: 2 }),
      ellipse: gen.ellipse(100, 80, 140, 80, { seed: 1004, precision: 2 }),
      ellipseClosed: gen.ellipse(100, 80, 140, 80, { seed: 1004, closeShape: true, precision: 2 }),
      circleNormal: gen.circle(80, 80, 100, { style: 'normal', seed: 1005, precision: 2 }),
      linearPath: gen.linearPath([[10, 10], [60, 40], [110, 15], [160, 50]], { seed: 1006, precision: 2 }),
      polygon: gen.polygon([[50, 10], [90, 40], [75, 90], [25, 90], [10, 40]], { seed: 1007, precision: 2 }),
      arcOpen: gen.arc(100, 100, 120, 90, 0.2, 2.5, false, { seed: 1008, precision: 2 }),
      arcClosed: gen.arc(100, 100, 120, 90, 0.2, 2.5, true, { seed: 1009, precision: 2 }),
      curve: gen.curve([[10, 50], [45, 10], [95, 80], [140, 25]], { seed: 1010, precision: 2 }),
      path: gen.path('M 10 40 C 35 5, 65 75, 95 40 A 25 25 0 01145 40 Z', { seed: 1011, precision: 2 }),
    };

    const output: Record<string, string> = {};
    for (const [k, d] of Object.entries(primitives)) {
      output[k] = toSVGString(d);
    }
    expect(output).toMatchSnapshot();
  });

  it('matches golden snapshots for all 4 rendering styles (normal, sketch, marker, wobbly)', () => {
    const styles = ['normal', 'sketch', 'marker', 'wobbly'] as const;
    const output: Record<string, string> = {};

    for (const style of styles) {
      output[`${style}-r0-rect`] = toSVGString(
        gen.rectangle(10, 10, 100, 60, { style, roughness: 0, strokeWidth: 3, seed: 2001, precision: 2 }),
      );
      output[`${style}-r1-rect`] = toSVGString(
        gen.rectangle(10, 10, 100, 60, { style, roughness: 1, strokeWidth: 3, seed: 2002, precision: 2 }),
      );
      output[`${style}-r1-circle`] = toSVGString(
        gen.circle(70, 70, 80, { style, roughness: 1, strokeWidth: 3, seed: 2003, precision: 2 }),
      );
    }
    expect(output).toMatchSnapshot();
  });

  it('matches golden snapshots for all 7 fillers (including nonzero vs evenodd donut)', () => {
    const fillers = ['solid', 'hachure', 'cross-hatch', 'zigzag', 'serpentine', 'dots', 'dashed'] as const;
    const donut = 'M 0 0 H 100 V 100 H 0 Z M 30 30 H 70 V 70 H 30 Z';
    const output: Record<string, string> = {};

    for (const fillStyle of fillers) {
      output[`rect-${fillStyle}`] = toSVGString(
        gen.rectangle(10, 10, 80, 60, {
          fill: '#2563eb',
          fillStyle,
          fillOptions: { gap: 10, angle: -41 },
          seed: 3001,
          precision: 2,
        }),
      );
      output[`donut-eo-${fillStyle}`] = toSVGString(
        gen.path(donut, {
          fill: '#f97316',
          fillStyle,
          fillRule: 'evenodd',
          fillOptions: { gap: 10, angle: -41 },
          seed: 3002,
          precision: 2,
        }),
      );
    }
    expect(output).toMatchSnapshot();
  });

  it('matches golden snapshots for shadow3d (3D pie, oblique cylinder, concave C-shape, donut)', () => {
    const shapes = {
      pie3dSketch: gen.arc(120, 100, 160, 100, 0.3, 4.8, true, {
        style: 'sketch',
        fill: '#fef3c7',
        fillStyle: 'solid',
        seed: 4001,
        precision: 2,
        shadow3d: { depth: 24, angle: 90, fillStyle: 'hachure', curvedShading: true, fillOptions: { gap: 10 } },
      }),
      pie3dMarker: gen.arc(120, 100, 160, 100, 0.2, 2.2, true, {
        style: 'marker',
        strokeWidth: 4,
        fill: '#e0f2fe',
        fillStyle: 'solid',
        seed: 4002,
        precision: 2,
        shadow3d: { depth: 22, angle: 90, fillStyle: 'hachure', curvedShading: true, fillOptions: { gap: 12 } },
      }),
      obliqueCylinder: gen.circle(100, 100, 90, {
        style: 'normal',
        fill: '#bfdbfe',
        fillStyle: 'solid',
        seed: 4003,
        precision: 2,
        shadow3d: { depth: 20, angle: 45, fillStyle: 'solid', fill: '#64748b' },
      }),
      concaveC3d: gen.path('M 0 0 H 100 V 25 H 30 V 75 H 100 V 100 H 0 Z', {
        style: 'normal',
        fill: 'none',
        seed: 4004,
        precision: 2,
        shadow3d: { depth: 45, angle: 90, fillStyle: 'solid', fill: '#94a3b8' },
      }),
    };

    const output: Record<string, { svg: string; bounds: ReturnType<typeof getBounds> }> = {};
    for (const [k, d] of Object.entries(shapes)) {
      const b = getBounds(d);
      output[k] = {
        svg: toSVGString(d),
        bounds: {
          minX: Math.round(b.minX * 100) / 100,
          minY: Math.round(b.minY * 100) / 100,
          maxX: Math.round(b.maxX * 100) / 100,
          maxY: Math.round(b.maxY * 100) / 100,
          width: Math.round(b.width * 100) / 100,
          height: Math.round(b.height * 100) / 100,
        },
      };
    }
    expect(output).toMatchSnapshot();
  });
});

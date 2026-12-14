import { bench, describe } from 'vitest';
import rough, {
  deserializeDrawable,
  getBounds,
  hitTest,
  serializeDrawable,
  toSVGString,
} from '../src/index.js';

const gen = rough.generator();

const OCTAGON: [number, number][] = Array.from({ length: 8 }, (_, i) => {
  const a = (i / 8) * Math.PI * 2;
  return [100 + 80 * Math.cos(a), 100 + 80 * Math.sin(a)];
});

describe('v5 New Rendering Styles & Fillers', () => {
  bench('marker: 200 stroked rectangles', () => {
    for (let i = 0; i < 200; i++) {
      gen.rectangle(10, 10, 160, 100, { style: 'marker', strokeWidth: 4, roughness: 1, seed: i + 1 });
    }
  });

  bench('marker: 200 ellipses', () => {
    for (let i = 0; i < 200; i++) {
      gen.ellipse(100, 100, 160, 100, { style: 'marker', strokeWidth: 4, roughness: 1, seed: i + 1 });
    }
  });

  bench('marker: 100 hachured rectangles (fast fill line path)', () => {
    for (let i = 0; i < 100; i++) {
      gen.rectangle(10, 10, 140, 100, {
        style: 'marker',
        strokeWidth: 3,
        roughness: 1,
        seed: i + 1,
        fill: '#2563eb',
        fillStyle: 'hachure',
        fillOptions: { gap: 6 },
      });
    }
  });

  bench('wobbly: 200 stroked rectangles', () => {
    for (let i = 0; i < 200; i++) {
      gen.rectangle(10, 10, 160, 100, { style: 'wobbly', strokeWidth: 2, roughness: 1, seed: i + 1 });
    }
  });

  bench('wobbly: 200 ellipses', () => {
    for (let i = 0; i < 200; i++) {
      gen.ellipse(100, 100, 160, 100, { style: 'wobbly', strokeWidth: 2, roughness: 1, seed: i + 1 });
    }
  });

  bench('serpentine: 200 filled rectangles (gap=6)', () => {
    for (let i = 0; i < 200; i++) {
      gen.rectangle(10, 10, 160, 120, {
        roughness: 1,
        seed: i + 1,
        fill: '#10b981',
        fillStyle: 'serpentine',
        fillOptions: { gap: 6 },
      });
    }
  });

  bench('normal: 1000 exact rectangles + ellipses', () => {
    for (let i = 0; i < 500; i++) {
      gen.rectangle(10, 10, 160, 100, { style: 'normal', fill: '#f97316', fillStyle: 'solid' });
      gen.ellipse(100, 100, 160, 100, { style: 'normal', fill: '#f97316', fillStyle: 'solid' });
    }
  });

  bench('shadow3d: 100 convex 3D pie wedges (curved hachure shading)', () => {
    for (let i = 0; i < 100; i++) {
      gen.arc(150, 120, 200, 120, 0.2, 2.6, true, {
        style: 'sketch',
        fill: '#fef3c7',
        fillStyle: 'solid',
        seed: i + 1,
        shadow3d: { depth: 24, angle: 90, curvedShading: true, fillOptions: { gap: 8 } },
      });
    }
  });

  bench('shadow3d: 50 concave C-shapes + donuts (occlusion)', () => {
    const cShape = 'M 0 0 H 120 V 30 H 35 V 90 H 120 V 120 H 0 Z';
    const donut = 'M 0 0 H 140 V 140 H 0 Z M 40 40 H 100 V 100 H 40 Z';
    for (let i = 0; i < 50; i++) {
      gen.path(cShape, {
        seed: i + 1,
        shadow3d: { depth: 40, angle: 90, fillStyle: 'solid', fill: '#64748b' },
      });
      gen.path(donut, {
        fillRule: 'evenodd',
        seed: i + 100,
        shadow3d: { depth: 20, angle: 90, fillStyle: 'hachure', fillOptions: { gap: 6 } },
      });
    }
  });
});

describe('v5 Core Utilities (getBounds, hitTest, serialize, toSVGString)', () => {
  const sampleSketch = gen.polygon(OCTAGON, { seed: 42, fill: '#2563eb', fillStyle: 'hachure', fillOptions: { gap: 6 } });
  const sampleMarker = gen.ellipse(100, 100, 160, 100, { style: 'marker', strokeWidth: 4, seed: 42 });
  const serialized = serializeDrawable(sampleSketch);

  bench('getBounds() uncached (includeStrokeWidth=false) x 1000', () => {
    for (let i = 0; i < 1000; i++) {
      getBounds(sampleSketch, { includeStrokeWidth: false });
    }
  });

  bench('getBounds() default memoized x 10,000', () => {
    for (let i = 0; i < 10000; i++) {
      getBounds(sampleSketch);
    }
  });

  bench('hitTest() on marker ellipse x 1000', () => {
    for (let i = 0; i < 1000; i++) {
      hitTest(sampleMarker, 180, 100);
    }
  });

  bench('serializeDrawable + deserializeDrawable x 200', () => {
    for (let i = 0; i < 200; i++) {
      deserializeDrawable(serializeDrawable(sampleSketch));
    }
  });

  bench('deserializeDrawable only x 500', () => {
    for (let i = 0; i < 500; i++) {
      deserializeDrawable(serialized);
    }
  });

  bench('toSVGString() headless SSR x 500', () => {
    for (let i = 0; i < 500; i++) {
      toSVGString(sampleSketch, { width: 200, height: 200, precision: 2 });
    }
  });
});

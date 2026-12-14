import { bench, describe } from 'vitest';
import roughV4 from './baselines/rough-v4.6.6.esm.js';
import roughV5 from '../src/index.js';
import { loadUSMapSVGPaths } from './us-map-loader.js';

const gen4 = roughV4.generator();
const gen5 = roughV5.generator();
const usStatePaths = loadUSMapSVGPaths();

const OCTAGON: [number, number][] = Array.from({ length: 8 }, (_, i) => {
  const a = (i / 8) * Math.PI * 2;
  return [100 + 80 * Math.cos(a), 100 + 80 * Math.sin(a)];
});

const CURVE_PTS: [number, number][] = [
  [10, 80],
  [50, 20],
  [100, 120],
  [150, 30],
  [200, 90],
  [250, 10],
];

const SAMPLE_SVG_PATH =
  'M 10 80 C 40 10, 65 10, 95 80 S 150 150, 180 80 Q 210 10, 250 80 T 320 80 L 340 140 L 10 140 Z';

describe('Primitives (stroke only): v4.6.6 vs v5', () => {
  bench('v4.6.6: 1000 lines', () => {
    for (let i = 0; i < 1000; i++) {
      gen4.line(10, 10, 210, 110, { roughness: 1, seed: i + 1 });
    }
  });
  bench('v5:     1000 lines', () => {
    for (let i = 0; i < 1000; i++) {
      gen5.line(10, 10, 210, 110, { roughness: 1, seed: i + 1 });
    }
  });

  bench('v4.6.6: 1000 rectangles', () => {
    for (let i = 0; i < 1000; i++) {
      gen4.rectangle(10, 10, 160, 100, { roughness: 1, seed: i + 1 });
    }
  });
  bench('v5:     1000 rectangles', () => {
    for (let i = 0; i < 1000; i++) {
      gen5.rectangle(10, 10, 160, 100, { roughness: 1, seed: i + 1 });
    }
  });

  bench('v4.6.6: 500 ellipses', () => {
    for (let i = 0; i < 500; i++) {
      gen4.ellipse(100, 100, 160, 100, { roughness: 1, seed: i + 1 });
    }
  });
  bench('v5:     500 ellipses', () => {
    for (let i = 0; i < 500; i++) {
      gen5.ellipse(100, 100, 160, 100, { roughness: 1, seed: i + 1 });
    }
  });

  bench('v4.6.6: 500 polygons (8-gon)', () => {
    for (let i = 0; i < 500; i++) {
      gen4.polygon(OCTAGON, { roughness: 1, seed: i + 1 });
    }
  });
  bench('v5:     500 polygons (8-gon)', () => {
    for (let i = 0; i < 500; i++) {
      gen5.polygon(OCTAGON, { roughness: 1, seed: i + 1 });
    }
  });

  bench('v4.6.6: 500 arcs', () => {
    for (let i = 0; i < 500; i++) {
      gen4.arc(100, 100, 140, 120, 0.2, 3.8, true, { roughness: 1, seed: i + 1 });
    }
  });
  bench('v5:     500 arcs', () => {
    for (let i = 0; i < 500; i++) {
      gen5.arc(100, 100, 140, 120, 0.2, 3.8, true, { roughness: 1, seed: i + 1 });
    }
  });

  bench('v4.6.6: 500 curves', () => {
    for (let i = 0; i < 500; i++) {
      gen4.curve(CURVE_PTS, { roughness: 1, seed: i + 1 });
    }
  });
  bench('v5:     500 curves', () => {
    for (let i = 0; i < 500; i++) {
      gen5.curve(CURVE_PTS, { roughness: 1, seed: i + 1 });
    }
  });
});

describe('Fill Algorithms (v4.6.6 vs v5)', () => {
  for (const fillStyle of ['hachure', 'solid', 'cross-hatch', 'zigzag', 'dots', 'dashed'] as const) {
    bench(`v4.6.6: 200 ${fillStyle} rects (gap=4)`, () => {
      for (let i = 0; i < 200; i++) {
        gen4.rectangle(10, 10, 160, 120, {
          roughness: 1,
          seed: i + 1,
          fill: '#2563eb',
          fillStyle,
          hachureGap: 4,
          hachureAngle: -41,
        });
      }
    });
    bench(`v5:     200 ${fillStyle} rects (gap=4)`, () => {
      for (let i = 0; i < 200; i++) {
        gen5.rectangle(10, 10, 160, 120, {
          roughness: 1,
          seed: i + 1,
          fill: '#2563eb',
          fillStyle,
          fillOptions: { gap: 4, angle: -41 },
        });
      }
    });
  }

  bench('v4.6.6: large dense hachure stress (800x800, gap=2)', () => {
    gen4.rectangle(0, 0, 800, 800, {
      roughness: 0.8,
      seed: 42,
      fill: '#2563eb',
      fillStyle: 'hachure',
      hachureGap: 2,
      hachureAngle: -41,
    });
  });
  bench('v5:     large dense hachure stress (800x800, gap=2)', () => {
    gen5.rectangle(0, 0, 800, 800, {
      roughness: 0.8,
      seed: 42,
      fill: '#2563eb',
      fillStyle: 'hachure',
      fillOptions: { gap: 2, angle: -41 },
    });
  });
});

describe('Real-World Complex SVG Paths (US Map & Serialization): v4.6.6 vs v5', () => {
  bench(`v4.6.6: US Map (${usStatePaths.length} states, hachure)`, () => {
    for (let i = 0; i < usStatePaths.length; i++) {
      gen4.path(usStatePaths[i]!, {
        roughness: 0.65,
        seed: i + 1,
        fill: '#2563eb',
        fillStyle: 'hachure',
        hachureGap: 5,
      });
    }
  });
  bench(`v5:     US Map (${usStatePaths.length} states, hachure)`, () => {
    for (let i = 0; i < usStatePaths.length; i++) {
      gen5.path(usStatePaths[i]!, {
        roughness: 0.65,
        seed: i + 1,
        fill: '#2563eb',
        fillStyle: 'hachure',
        fillOptions: { gap: 5 },
      });
    }
  });

  bench(`v4.6.6: US Map (${usStatePaths.length} states, solid)`, () => {
    for (let i = 0; i < usStatePaths.length; i++) {
      gen4.path(usStatePaths[i]!, {
        roughness: 0.65,
        seed: i + 1,
        fill: '#2563eb',
        fillStyle: 'solid',
      });
    }
  });
  bench(`v5:     US Map (${usStatePaths.length} states, solid)`, () => {
    for (let i = 0; i < usStatePaths.length; i++) {
      gen5.path(usStatePaths[i]!, {
        roughness: 0.65,
        seed: i + 1,
        fill: '#2563eb',
        fillStyle: 'solid',
      });
    }
  });

  const sampleV4 = gen4.path(SAMPLE_SVG_PATH, { roughness: 1, seed: 42, fill: '#f97316', fillStyle: 'solid' });
  const sampleV5 = gen5.path(SAMPLE_SVG_PATH, { roughness: 1, seed: 42, fill: '#f97316', fillStyle: 'solid' });

  bench('v4.6.6: 2000 SVG d serialization (precision=2)', () => {
    for (let i = 0; i < 2000; i++) {
      gen4.opsToPath(sampleV4.sets[1]!, 2);
    }
  });
  bench('v5:     2000 SVG d serialization (precision=2)', () => {
    for (let i = 0; i < 2000; i++) {
      gen5.layerToPathData(sampleV5.layers[1]!, 2);
    }
  });
});

import { FillContext, Filler, FillPrimitive, FillRegion } from '../core/types.js';

/**
 * Dual-angle cross-hatch filler (primary angle + primary + crossAngle, default +90 deg).
 */
export const crossHatchFiller: Filler = {
  name: 'cross-hatch',

  generate(region: FillRegion, ctx: FillContext): FillPrimitive[] {
    const { gap, angle, crossAngle } = ctx.fillOptions;
    const segs1 = region.scanlineSegments(gap, angle);
    const segs2 = region.scanlineSegments(gap, angle + crossAngle);
    const n1 = segs1.length >> 2;
    const n2 = segs2.length >> 2;
    const primitives: FillPrimitive[] = new Array(n1 + n2);

    for (let i = 0; i < n1; i++) {
      const base = i * 4;
      primitives[i] = {
        kind: 'line',
        x1: segs1[base]!,
        y1: segs1[base + 1]!,
        x2: segs1[base + 2]!,
        y2: segs1[base + 3]!,
      };
    }
    for (let i = 0; i < n2; i++) {
      const base = i * 4;
      primitives[n1 + i] = {
        kind: 'line',
        x1: segs2[base]!,
        y1: segs2[base + 1]!,
        x2: segs2[base + 2]!,
        y2: segs2[base + 3]!,
      };
    }
    return primitives;
  },
};

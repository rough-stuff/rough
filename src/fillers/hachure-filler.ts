import { FillContext, Filler, FillPrimitive, FillRegion } from '../core/types.js';

/**
 * Parallel hachure line filler powered by the zero-dependency analytical scanline engine.
 */
export const hachureFiller: Filler = {
  name: 'hachure',

  generate(region: FillRegion, ctx: FillContext): FillPrimitive[] {
    const { gap, angle } = ctx.fillOptions;
    const segs = region.scanlineSegments(gap, angle);
    const count = segs.length >> 2;
    const primitives: FillPrimitive[] = new Array(count);
    for (let i = 0; i < count; i++) {
      const base = i * 4;
      primitives[i] = {
        kind: 'line',
        x1: segs[base]!,
        y1: segs[base + 1]!,
        x2: segs[base + 2]!,
        y2: segs[base + 3]!,
      };
    }
    return primitives;
  },
};

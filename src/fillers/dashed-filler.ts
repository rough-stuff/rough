import { FillContext, Filler, FillPrimitive, FillRegion } from '../core/types.js';

/**
 * Phase-aligned unit-vector dashed hachure filler.
 * Uses direct unit direction vectors (zero Math.atan calls, handles vertical & arbitrary angles cleanly)
 * and aligns dash phase across holes and narrow spans.
 */
export const dashedFiller: Filler = {
  name: 'dashed',

  generate(region: FillRegion, ctx: FillContext): FillPrimitive[] {
    const { gap, angle, dashLength, dashGap } = ctx.fillOptions;
    const segs = region.scanlineSegments(gap, angle);
    const segCount = segs.length >> 2;
    if (segCount === 0) {
      return [];
    }

    const dLen = Math.max(dashLength, 0.1);
    const dGap = Math.max(dashGap, 0.1);
    const period = dLen + dGap;
    const primitives: FillPrimitive[] = [];

    for (let i = 0; i < segCount; i++) {
      const base = i * 4;
      const x1 = segs[base]!;
      const y1 = segs[base + 1]!;
      const x2 = segs[base + 2]!;
      const y2 = segs[base + 3]!;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) {
        continue;
      }

      const ux = dx / len;
      const uy = dy / len;
      const projStart = x1 * ux + y1 * uy;
      const projEnd = projStart + len;

      let p = Math.floor(projStart / period) * period;
      while (p < projEnd) {
        const a = Math.max(p, projStart) - projStart;
        const b = Math.min(p + dLen, projEnd) - projStart;
        if (b - a > 1e-4) {
          primitives.push({
            kind: 'line',
            x1: x1 + ux * a,
            y1: y1 + uy * a,
            x2: x1 + ux * b,
            y2: y1 + uy * b,
          });
        }
        p += period;
      }
    }

    return primitives;
  },
};

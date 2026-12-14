import { FillContext, Filler, FillPrimitive, FillRegion } from '../core/types.js';
import { rotateContours } from './scanline.js';
import { buildMonotoneChains } from './monotone-chains.js';

/**
 * Continuous boundary-connected boustrophedon (serpentine) filler.
 * Sweeps parallel hachure spans in alternating L->R / R->L directions linked smoothly
 * along shared left/right boundary walls while breaking cleanly around holes and concave bays.
 */
export const serpentineFiller: Filler = {
  name: 'serpentine',

  generate(region: FillRegion, ctx: FillContext): FillPrimitive[] {
    const { gap, angle } = ctx.fillOptions;
    const { rows, angleRad } = region.scanlineRows(gap, angle);
    if (rows.length === 0) {
      return [];
    }

    const rotatedContours = rotateContours(region.getContours(), angleRad);
    const rotatedExclude = region.excludeContours
      ? rotateContours(region.excludeContours, angleRad)
      : undefined;

    const chains = buildMonotoneChains(
      rows,
      'serpentine',
      rotatedContours,
      region.fillRule,
      rotatedExclude,
    );

    const cosT = Math.cos(angleRad);
    const sinT = Math.sin(angleRad);
    const primitives: FillPrimitive[] = [];

    for (let c = 0; c < chains.length; c++) {
      const spans = chains[c]!.spans;
      const m = spans.length;
      if (m === 0) {
        continue;
      }
      const pts = new Float64Array(m * 4);
      let wi = 0;
      for (let i = 0; i < m; i++) {
        const s = spans[i]!;
        const ySin = s.y * sinT;
        const yCos = s.y * cosT;
        if ((i & 1) === 0) {
          pts[wi++] = s.x1 * cosT - ySin;
          pts[wi++] = s.x1 * sinT + yCos;
          pts[wi++] = s.x2 * cosT - ySin;
          pts[wi++] = s.x2 * sinT + yCos;
        } else {
          pts[wi++] = s.x2 * cosT - ySin;
          pts[wi++] = s.x2 * sinT + yCos;
          pts[wi++] = s.x1 * cosT - ySin;
          pts[wi++] = s.x1 * sinT + yCos;
        }
      }
      primitives.push({
        kind: 'polyline',
        points: pts,
        closed: false,
      });
    }

    return primitives;
  },
};

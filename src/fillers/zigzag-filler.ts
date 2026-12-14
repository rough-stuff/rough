import { FillContext, Filler, FillPrimitive, FillRegion } from '../core/types.js';
import { rotateContours } from './scanline.js';
import { buildMonotoneChains } from './monotone-chains.js';

/**
 * True continuous diagonal back-and-forth zigzag shading filler.
 * Sweeps at half-gap intervals and tracks monotone chains so strokes stay strictly
 * inside concave polygons and around interior holes.
 */
export const zigzagFiller: Filler = {
  name: 'zigzag',

  generate(region: FillRegion, ctx: FillContext): FillPrimitive[] {
    const { gap, angle } = ctx.fillOptions;
    const stepY = Math.max(gap * 0.5, 1e-4);
    const { rows, angleRad } = region.scanlineRows(stepY, angle);
    if (rows.length === 0) {
      return [];
    }

    const rotatedContours = rotateContours(region.getContours(), angleRad);
    const rotatedExclude = region.excludeContours
      ? rotateContours(region.excludeContours, angleRad)
      : undefined;

    const chains = buildMonotoneChains(
      rows,
      'zigzag',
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
      if (m === 1) {
        const s = spans[0]!;
        const ySin = s.y * sinT;
        const yCos = s.y * cosT;
        primitives.push({
          kind: 'line',
          x1: s.x1 * cosT - ySin,
          y1: s.x1 * sinT + yCos,
          x2: s.x2 * cosT - ySin,
          y2: s.x2 * sinT + yCos,
        });
        continue;
      }

      const pts = new Float64Array(m * 2);
      for (let i = 0; i < m; i++) {
        const s = spans[i]!;
        const rx = (i & 1) === 0 ? s.x1 : s.x2;
        const ry = s.y;
        pts[i * 2] = rx * cosT - ry * sinT;
        pts[i * 2 + 1] = rx * sinT + ry * cosT;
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

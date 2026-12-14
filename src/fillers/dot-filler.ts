import { FillContext, Filler, FillPrimitive, FillRegion } from '../core/types.js';
import { clamp } from '../core/geometry.js';

const HEX_ROW_RATIO = Math.sqrt(3) * 0.5;

/**
 * Scanline-clipped hexagonal lattice dot filler with deterministic seeded jitter.
 * Obeys fillRule ('nonzero' / 'evenodd'), fillOptions.angle, and produces a crisp
 * hexagonal lattice at roughness === 0.
 */
export const dotFiller: Filler = {
  name: 'dots',

  generate(region: FillRegion, ctx: FillContext): FillPrimitive[] {
    const { gap, angle, dotRadius } = ctx.fillOptions;
    const spacing = Math.max(gap, 0.2);
    const rowStep = spacing * HEX_ROW_RATIO;
    const { rows, angleRad } = region.scanlineRows(rowStep, angle);
    if (rows.length === 0) {
      return [];
    }

    const cosT = Math.cos(angleRad);
    const sinT = Math.sin(angleRad);
    const roughness = ctx.options.roughness;
    const jitterMax = roughness > 0 ? 0.35 * spacing * clamp(roughness, 0, 1) : 0;
    const radius = dotRadius !== undefined && dotRadius > 0
      ? dotRadius
      : Math.max(0.8, ctx.weight * 0.9);
    const prng = ctx.prng;

    const primitives: FillPrimitive[] = [];

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r]!;
      const spans = row.spans;
      if (spans.length === 0) {
        continue;
      }
      const phase = (r & 1) === 1 ? spacing * 0.5 : 0;
      const yBase = row.y;

      for (let s = 0; s < spans.length; s++) {
        const span = spans[s]!;
        const xMin = span.x1;
        const xMax = span.x2;
        const kStart = Math.ceil((xMin - phase) / spacing);
        let x = kStart * spacing + phase;

        while (x <= xMax) {
          let rx = x;
          let ry = yBase;
          if (jitterMax > 0) {
            rx = clamp(x + prng.signed(jitterMax), xMin, xMax);
            ry = yBase + prng.signed(jitterMax);
          }
          primitives.push({
            kind: 'ellipse',
            cx: rx * cosT - ry * sinT,
            cy: rx * sinT + ry * cosT,
            rx: radius,
            ry: radius,
            filled: true,
          });
          x += spacing;
        }
      }
    }

    return primitives;
  },
};

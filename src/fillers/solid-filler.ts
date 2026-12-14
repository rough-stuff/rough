import { FillContext, Filler, FillPrimitive, FillRegion } from '../core/types.js';

/**
 * Solid region filler preserving exact analytical subpaths (including cubic/quad curves).
 */
export const solidFiller: Filler = {
  name: 'solid',

  generate(region: FillRegion, _ctx: FillContext): FillPrimitive[] {
    if (region.subpaths.length === 0) {
      return [];
    }
    return [
      {
        kind: 'region',
        subpaths: region.subpaths,
      },
    ];
  },
};

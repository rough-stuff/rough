import {
  CanonicalSubpath,
  FillRegion,
  FillRule,
  ScanlineRow,
} from '../core/types.js';
import { flattenSubpath } from '../core/flatten.js';

export type ScanlineSegmentsFn = (
  contours: readonly Float64Array[],
  gap: number,
  angleDeg: number,
  fillRule: FillRule,
  excludeContours?: readonly Float64Array[],
) => Float64Array;

export type ScanlineRowsFn = (
  contours: readonly Float64Array[],
  gap: number,
  angleDeg: number,
  fillRule: FillRule,
  excludeContours?: readonly Float64Array[],
) => { readonly rows: readonly ScanlineRow[]; readonly angleRad: number };

let scanlineSegmentsImpl: ScanlineSegmentsFn = () => new Float64Array(0);
let scanlineRowsImpl: ScanlineRowsFn = () => ({ rows: [], angleRad: 0 });

/** Internal hook wired by scanline.ts to keep core lean when pattern fillers are not imported. */
export function setScanlineEngine(segmentsFn: ScanlineSegmentsFn, rowsFn: ScanlineRowsFn): void {
  scanlineSegmentsImpl = segmentsFn;
  scanlineRowsImpl = rowsFn;
}

/**
 * Create a FillRegion with lazy flattening so solid fills never pay flattening cost.
 */
export function createFillRegion(
  subpaths: readonly CanonicalSubpath[],
  fillRule: FillRule,
  excludeContours?: readonly Float64Array[],
): FillRegion {
  let cachedContours: Float64Array[] | null = null;
  let cachedFlatness = -1;

  const getContours = (flatness = 0.5): readonly Float64Array[] => {
    if (cachedContours !== null && cachedFlatness === flatness) {
      return cachedContours;
    }
    const contours: Float64Array[] = [];
    for (let i = 0; i < subpaths.length; i++) {
      const flat = flattenSubpath(subpaths[i]!, flatness);
      if (flat.length >= 6) {
        contours.push(flat);
      }
    }
    cachedContours = contours;
    cachedFlatness = flatness;
    return contours;
  };

  return {
    subpaths,
    fillRule,
    excludeContours,
    getContours,
    scanlineSegments(gap: number, angleDeg: number): Float64Array {
      return scanlineSegmentsImpl(getContours(), gap, angleDeg, fillRule, excludeContours);
    },
    scanlineRows(gap: number, angleDeg: number): { readonly rows: readonly ScanlineRow[]; readonly angleRad: number } {
      return scanlineRowsImpl(getContours(), gap, angleDeg, fillRule, excludeContours);
    },
  };
}

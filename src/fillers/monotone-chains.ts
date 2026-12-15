import { FillRule, ScanlineRow, ScanlineSpan } from '../core/types.js';
import { lerp } from '../core/geometry.js';

export type ChainMode = 'zigzag' | 'serpentine';

export interface MonotoneChain {
  readonly spans: ScanlineSpan[];
}

interface BoundedContour {
  readonly pts: Float64Array;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function buildBoundedContours(contours: readonly Float64Array[]): BoundedContour[] {
  const out: BoundedContour[] = [];
  for (let c = 0; c < contours.length; c++) {
    const pts = contours[c]!;
    if (pts.length < 6) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      const x = pts[i]!;
      const y = pts[i + 1]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    out.push({ pts, minX, minY, maxX, maxY });
  }
  return out;
}

function pointInBoundedContours(
  px: number,
  py: number,
  contours: readonly BoundedContour[],
  fillRule: FillRule,
): boolean {
  let winding = 0;
  let parity = 0;
  const useEvenOdd = fillRule === 'evenodd';

  for (let c = 0; c < contours.length; c++) {
    const bc = contours[c]!;
    if (px < bc.minX || px > bc.maxX || py < bc.minY || py > bc.maxY) {
      continue;
    }
    const pts = bc.pts;
    const n = pts.length >> 1;
    let x1 = pts[(n - 1) * 2]!;
    let y1 = pts[(n - 1) * 2 + 1]!;
    for (let i = 0; i < n; i++) {
      const x2 = pts[i * 2]!;
      const y2 = pts[i * 2 + 1]!;
      if (useEvenOdd) {
        if ((y1 > py) !== (y2 > py)) {
          const xInt = x1 + ((py - y1) * (x2 - x1)) / (y2 - y1);
          if (px < xInt) {
            parity ^= 1;
          }
        }
      } else {
        if (y1 <= py) {
          if (y2 > py && (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) > 0) {
            winding++;
          }
        } else if (y2 <= py && (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) < 0) {
          winding--;
        }
      }
      x1 = x2;
      y1 = y2;
    }
  }
  return useEvenOdd ? parity === 1 : winding !== 0;
}

function isSimpleConvex(pts: Float64Array): boolean {
  const n = pts.length >> 1;
  if (n < 3) return true;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const p1 = (i + 1) % n;
    const p2 = (i + 2) % n;
    const dx1 = pts[p1 * 2]! - pts[i * 2]!;
    const dy1 = pts[p1 * 2 + 1]! - pts[i * 2 + 1]!;
    const dx2 = pts[p2 * 2]! - pts[p1 * 2]!;
    const dy2 = pts[p2 * 2 + 1]! - pts[p1 * 2 + 1]!;
    const cross = dx1 * dy2 - dy1 * dx2;
    if (Math.abs(cross) > 1e-6) {
      const s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (s !== sign) return false;
    }
  }
  return true;
}

function segmentStaysInside(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  contours: readonly BoundedContour[],
  fillRule: FillRule,
  excludeContours: readonly BoundedContour[] | null,
): boolean {
  for (let i = 1; i <= 3; i++) {
    const t = i * 0.25;
    const px = lerp(x1, x2, t);
    const py = lerp(y1, y2, t);
    if (!pointInBoundedContours(px, py, contours, fillRule)) {
      return false;
    }
    if (excludeContours !== null && pointInBoundedContours(px, py, excludeContours, fillRule)) {
      return false;
    }
  }
  return true;
}

function canConnectSpans(
  prev: ScanlineSpan,
  curr: ScanlineSpan,
  prevIndexInChain: number,
  mode: ChainMode,
  contours: readonly BoundedContour[],
  fillRule: FillRule,
  excludeContours: readonly BoundedContour[] | null,
  fastConvex: boolean,
): boolean {
  const overlap = Math.min(prev.x2, curr.x2) - Math.max(prev.x1, curr.x1);
  if (overlap <= 1e-6) {
    return false;
  }
  // In a single convex polygon with no exclusions, ANY segment between two interior points
  // is guaranteed by convexity to lie 100% inside the polygon!
  if (fastConvex) {
    return true;
  }

  const prevW = prev.x2 - prev.x1;
  const currW = curr.x2 - curr.x1;
  const eps = Math.min(0.05, Math.min(prevW, currW) * 0.08);
  const even = (prevIndexInChain & 1) === 0;

  if (mode === 'zigzag') {
    const ax = even ? prev.x1 + eps : prev.x2 - eps;
    const bx = even ? curr.x2 - eps : curr.x1 + eps;
    return segmentStaysInside(ax, prev.y, bx, curr.y, contours, fillRule, excludeContours);
  }

  const ax = even ? prev.x2 - eps : prev.x1 + eps;
  const bx = even ? curr.x2 - eps : curr.x1 + eps;
  return segmentStaysInside(ax, prev.y, bx, curr.y, contours, fillRule, excludeContours);
}

/**
 * Group scanline rows into 1-to-1 monotone span chains guaranteed to stay strictly
 * inside concave polygons and around interior holes.
 */
export function buildMonotoneChains(
  rows: readonly ScanlineRow[],
  mode: ChainMode,
  rotatedContours: readonly Float64Array[],
  fillRule: FillRule,
  rotatedExclude?: readonly Float64Array[],
): MonotoneChain[] {
  const hasExclude = rotatedExclude !== undefined && rotatedExclude.length > 0;
  const fastConvex =
    !hasExclude &&
    rotatedContours.length === 1 &&
    isSimpleConvex(rotatedContours[0]!);

  const boundedContours = fastConvex ? [] : buildBoundedContours(rotatedContours);
  const boundedExclude = hasExclude ? buildBoundedContours(rotatedExclude) : null;

  const completed: MonotoneChain[] = [];
  let active: MonotoneChain[] = [];

  for (let r = 0; r < rows.length; r++) {
    const spans = rows[r]!.spans;
    if (spans.length === 0) {
      for (let i = 0; i < active.length; i++) {
        completed.push(active[i]!);
      }
      active = [];
      continue;
    }

    if (active.length === 0) {
      active = spans.map((s) => ({ spans: [s] }));
      continue;
    }

    // Fast path for single-chain to single-span continuation (vast majority of rows)
    if (active.length === 1 && spans.length === 1) {
      const chain = active[0]!;
      const prevSpan = chain.spans[chain.spans.length - 1]!;
      const currSpan = spans[0]!;
      if (
        canConnectSpans(
          prevSpan,
          currSpan,
          chain.spans.length - 1,
          mode,
          boundedContours,
          fillRule,
          boundedExclude,
          fastConvex,
        )
      ) {
        chain.spans.push(currSpan);
      } else {
        completed.push(chain);
        active = [{ spans: [currSpan] }];
      }
      continue;
    }

    const candidates: Array<{ ci: number; si: number; overlap: number }> = [];
    for (let ci = 0; ci < active.length; ci++) {
      const chain = active[ci]!;
      const prevSpan = chain.spans[chain.spans.length - 1]!;
      const prevIdx = chain.spans.length - 1;
      for (let si = 0; si < spans.length; si++) {
        const currSpan = spans[si]!;
        const overlap = Math.min(prevSpan.x2, currSpan.x2) - Math.max(prevSpan.x1, currSpan.x1);
        if (
          overlap > 1e-6 &&
          canConnectSpans(
            prevSpan,
            currSpan,
            prevIdx,
            mode,
            boundedContours,
            fillRule,
            boundedExclude,
            fastConvex,
          )
        ) {
          candidates.push({ ci, si, overlap });
        }
      }
    }

    candidates.sort((a, b) => b.overlap - a.overlap);

    const chainMatched = new Uint8Array(active.length);
    const spanMatched = new Uint8Array(spans.length);
    const nextActive: MonotoneChain[] = [];

    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i]!;
      if (chainMatched[cand.ci] || spanMatched[cand.si]) {
        continue;
      }
      chainMatched[cand.ci] = 1;
      spanMatched[cand.si] = 1;
      const chain = active[cand.ci]!;
      chain.spans.push(spans[cand.si]!);
      nextActive.push(chain);
    }

    for (let ci = 0; ci < active.length; ci++) {
      if (!chainMatched[ci]) {
        completed.push(active[ci]!);
      }
    }

    for (let si = 0; si < spans.length; si++) {
      if (!spanMatched[si]) {
        nextActive.push({ spans: [spans[si]!] });
      }
    }

    active = nextActive;
  }

  for (let i = 0; i < active.length; i++) {
    completed.push(active[i]!);
  }

  return completed;
}

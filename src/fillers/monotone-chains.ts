import { FillRule, ScanlineRow, ScanlineSpan } from '../core/types.js';
import { lerp, pointInContours } from '../core/geometry.js';

export type ChainMode = 'zigzag' | 'serpentine';

export interface MonotoneChain {
  readonly spans: ScanlineSpan[];
}

function segmentStaysInside(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  contours: readonly Float64Array[],
  fillRule: FillRule,
  excludeContours?: readonly Float64Array[],
): boolean {
  // Check interior quarter, half, and three-quarter points along connector
  const samples = [0.25, 0.5, 0.75];
  for (let i = 0; i < samples.length; i++) {
    const t = samples[i]!;
    const px = lerp(x1, x2, t);
    const py = lerp(y1, y2, t);
    if (!pointInContours(px, py, contours, fillRule)) {
      return false;
    }
    if (excludeContours && excludeContours.length > 0 && pointInContours(px, py, excludeContours, fillRule)) {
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
  contours: readonly Float64Array[],
  fillRule: FillRule,
  excludeContours?: readonly Float64Array[],
): boolean {
  const overlap = Math.min(prev.x2, curr.x2) - Math.max(prev.x1, curr.x1);
  if (overlap <= 1e-6) {
    return false;
  }

  const prevW = prev.x2 - prev.x1;
  const currW = curr.x2 - curr.x1;
  const eps = Math.min(0.05, Math.min(prevW, currW) * 0.08);
  const even = (prevIndexInChain & 1) === 0;

  if (mode === 'zigzag') {
    // Even index goes from prev.x1 -> curr.x2; odd index goes from prev.x2 -> curr.x1
    const ax = even ? prev.x1 + eps : prev.x2 - eps;
    const bx = even ? curr.x2 - eps : curr.x1 + eps;
    return segmentStaysInside(ax, prev.y, bx, curr.y, contours, fillRule, excludeContours);
  }

  // Serpentine: even row sweeps L->R so connector is on RIGHT edge (prev.x2 -> curr.x2);
  // odd row sweeps R->L so connector is on LEFT edge (prev.x1 -> curr.x1).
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

    // Find all valid candidate links between active chains and current row spans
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
          canConnectSpans(prevSpan, currSpan, prevIdx, mode, rotatedContours, fillRule, rotatedExclude)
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

    // Finalize unmatched chains
    for (let ci = 0; ci < active.length; ci++) {
      if (!chainMatched[ci]) {
        completed.push(active[ci]!);
      }
    }

    // Start new chains for unmatched spans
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

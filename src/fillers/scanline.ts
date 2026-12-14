import { FillRule, ScanlineRow, ScanlineSpan } from '../core/types.js';

interface Edge {
  ymin: number;
  ymax: number;
  x0: number;
  x: number;
  islope: number;
  dir: number;
  isExclude: boolean;
}

const DEG_TO_RAD = Math.PI / 180;
const HORIZ_EPS = 1e-12;
const SPAN_EPS = 1e-7;

/** Reusable scratch buffer for rotating contour vertices without allocating or mutating inputs. */
let scratchVerts = new Float64Array(512);

function ensureScratch(len: number): Float64Array {
  if (scratchVerts.length < len) {
    let cap = scratchVerts.length * 2;
    while (cap < len) cap *= 2;
    scratchVerts = new Float64Array(cap);
  }
  return scratchVerts;
}

/**
 * Rotate contours by -angleRad (world -> scanline horizontal space) without mutating inputs.
 * Returns newly allocated packed contours (used by monotone chain interior tests).
 */
export function rotateContours(
  contours: readonly Float64Array[],
  angleRad: number,
): Float64Array[] {
  const cosT = Math.cos(angleRad);
  const sinT = Math.sin(angleRad);
  const out: Float64Array[] = new Array(contours.length);
  for (let c = 0; c < contours.length; c++) {
    const src = contours[c]!;
    const dst = new Float64Array(src.length);
    for (let i = 0; i < src.length; i += 2) {
      const x = src[i]!;
      const y = src[i + 1]!;
      dst[i] = x * cosT + y * sinT;
      dst[i + 1] = -x * sinT + y * cosT;
    }
    out[c] = dst;
  }
  return out;
}

function buildEdges(
  contours: readonly Float64Array[],
  cosT: number,
  sinT: number,
  isExclude: boolean,
  edges: Edge[],
  bounds: { minY: number; maxY: number },
): void {
  for (let c = 0; c < contours.length; c++) {
    const pts = contours[c]!;
    const len = pts.length;
    const n = len >> 1;
    if (n < 3) {
      continue;
    }

    const buf = ensureScratch(len);
    for (let i = 0; i < len; i += 2) {
      const x = pts[i]!;
      const y = pts[i + 1]!;
      const rx = x * cosT + y * sinT;
      const ry = -x * sinT + y * cosT;
      buf[i] = rx;
      buf[i + 1] = ry;
      if (!isExclude) {
        if (ry < bounds.minY) bounds.minY = ry;
        if (ry > bounds.maxY) bounds.maxY = ry;
      }
    }

    let ax = buf[(n - 1) * 2]!;
    let ay = buf[(n - 1) * 2 + 1]!;
    for (let i = 0; i < n; i++) {
      const bx = buf[i * 2]!;
      const by = buf[i * 2 + 1]!;
      const dy = by - ay;
      if (Math.abs(dy) >= HORIZ_EPS) {
        const islope = (bx - ax) / dy;
        if (ay < by) {
          edges.push({ ymin: ay, ymax: by, x0: ax, x: ax, islope, dir: 1, isExclude });
        } else {
          edges.push({ ymin: by, ymax: ay, x0: bx, x: bx, islope, dir: -1, isExclude });
        }
      }
      ax = bx;
      ay = by;
    }
  }
}

function sortEdgesByYmin(edges: Edge[]): void {
  edges.sort((a, b) => a.ymin - b.ymin);
}

function insertionSortAetByX(aet: Edge[], len: number): void {
  for (let i = 1; i < len; i++) {
    const key = aet[i]!;
    const kx = key.x;
    let j = i - 1;
    while (j >= 0 && aet[j]!.x > kx) {
      aet[j + 1] = aet[j]!;
      j--;
    }
    aet[j + 1] = key;
  }
}

/**
 * Analytical floating-point scanline sweeper returning world-space line segments
 * packed as Float64Array [x1, y1, x2, y2, ...].
 *
 * - Steps directly by `gap` (O(H / gap), never single-pixel stepping)
 * - Zero mutation of input contours
 * - Full exact 'nonzero' and 'evenodd' support + optional exclusion contours
 * - Supports fractional gaps and arbitrary micro/macro coordinate scales with zero rounding
 */
export function scanlineSegments(
  contours: readonly Float64Array[],
  gap: number,
  angleDeg: number,
  fillRule: FillRule = 'nonzero',
  excludeContours?: readonly Float64Array[],
): Float64Array {
  if (contours.length === 0) {
    return new Float64Array(0);
  }
  const step = Math.max(gap, 1e-4);
  const angleRad = angleDeg * DEG_TO_RAD;
  const cosT = Math.cos(angleRad);
  const sinT = Math.sin(angleRad);

  const edges: Edge[] = [];
  const bounds = { minY: Infinity, maxY: -Infinity };
  buildEdges(contours, cosT, sinT, false, edges, bounds);

  const hasExclude = excludeContours !== undefined && excludeContours.length > 0;
  if (hasExclude) {
    buildEdges(excludeContours, cosT, sinT, true, edges, bounds);
  }

  const edgeCount = edges.length;
  if (edgeCount === 0 || bounds.minY >= bounds.maxY) {
    return new Float64Array(0);
  }

  sortEdgesByYmin(edges);

  const useEvenOdd = fillRule === 'evenodd';
  const aet: Edge[] = [];
  let aetLen = 0;
  let edgeIdx = 0;

  const out: number[] = [];
  let y = bounds.minY + step * 0.5;

  while (y < bounds.maxY) {
    // Compact AET in-place and advance x by step * islope
    let writeIdx = 0;
    for (let i = 0; i < aetLen; i++) {
      const e = aet[i]!;
      if (y < e.ymax) {
        e.x += step * e.islope;
        aet[writeIdx++] = e;
      }
    }
    aetLen = writeIdx;

    // Insert newly active edges using monotonic cursor (O(E) total, zero splice)
    while (edgeIdx < edgeCount) {
      const e = edges[edgeIdx]!;
      if (e.ymin > y) {
        break;
      }
      edgeIdx++;
      if (y < e.ymax) {
        e.x = e.x0 + (y - e.ymin) * e.islope;
        aet[aetLen++] = e;
      }
    }

    if (aetLen >= 2) {
      insertionSortAetByX(aet, aetLen);

      let mainWinding = 0;
      let mainParity = 0;
      let exclWinding = 0;
      let exclParity = 0;
      let active = false;
      let spanStart = 0;

      for (let i = 0; i < aetLen; i++) {
        const e = aet[i]!;
        if (e.isExclude) {
          exclWinding += e.dir;
          exclParity ^= 1;
        } else {
          mainWinding += e.dir;
          mainParity ^= 1;
        }
        const mainIn = useEvenOdd ? mainParity === 1 : mainWinding !== 0;
        const exclIn = hasExclude ? (useEvenOdd ? exclParity === 1 : exclWinding !== 0) : false;
        const nowActive = mainIn && !exclIn;

        if (!active && nowActive) {
          spanStart = e.x;
          active = true;
        } else if (active && !nowActive) {
          const spanEnd = e.x;
          if (spanEnd - spanStart > SPAN_EPS) {
            // Rotate span back to world space by +angleRad
            const ySin = y * sinT;
            const yCos = y * cosT;
            out.push(
              spanStart * cosT - ySin,
              spanStart * sinT + yCos,
              spanEnd * cosT - ySin,
              spanEnd * sinT + yCos,
            );
          }
          active = false;
        }
      }
    }

    y += step;
  }

  return Float64Array.from(out);
}

/**
 * Analytical floating-point scanline sweeper returning structured rows in rotated scanline space
 * along with `angleRad` for downstream algorithms (monotone chains, hexagonal dots).
 */
export function scanlineRows(
  contours: readonly Float64Array[],
  gap: number,
  angleDeg: number,
  fillRule: FillRule = 'nonzero',
  excludeContours?: readonly Float64Array[],
): { readonly rows: readonly ScanlineRow[]; readonly angleRad: number } {
  const angleRad = angleDeg * DEG_TO_RAD;
  if (contours.length === 0) {
    return { rows: [], angleRad };
  }
  const step = Math.max(gap, 1e-4);
  const cosT = Math.cos(angleRad);
  const sinT = Math.sin(angleRad);

  const edges: Edge[] = [];
  const bounds = { minY: Infinity, maxY: -Infinity };
  buildEdges(contours, cosT, sinT, false, edges, bounds);

  const hasExclude = excludeContours !== undefined && excludeContours.length > 0;
  if (hasExclude) {
    buildEdges(excludeContours, cosT, sinT, true, edges, bounds);
  }

  const edgeCount = edges.length;
  if (edgeCount === 0 || bounds.minY >= bounds.maxY) {
    return { rows: [], angleRad };
  }

  sortEdgesByYmin(edges);

  const useEvenOdd = fillRule === 'evenodd';
  const aet: Edge[] = [];
  let aetLen = 0;
  let edgeIdx = 0;

  const rows: ScanlineRow[] = [];
  let y = bounds.minY + step * 0.5;

  while (y < bounds.maxY) {
    let writeIdx = 0;
    for (let i = 0; i < aetLen; i++) {
      const e = aet[i]!;
      if (y < e.ymax) {
        e.x += step * e.islope;
        aet[writeIdx++] = e;
      }
    }
    aetLen = writeIdx;

    while (edgeIdx < edgeCount) {
      const e = edges[edgeIdx]!;
      if (e.ymin > y) {
        break;
      }
      edgeIdx++;
      if (y < e.ymax) {
        e.x = e.x0 + (y - e.ymin) * e.islope;
        aet[aetLen++] = e;
      }
    }

    const spans: ScanlineSpan[] = [];
    if (aetLen >= 2) {
      insertionSortAetByX(aet, aetLen);

      let mainWinding = 0;
      let mainParity = 0;
      let exclWinding = 0;
      let exclParity = 0;
      let active = false;
      let spanStart = 0;

      for (let i = 0; i < aetLen; i++) {
        const e = aet[i]!;
        if (e.isExclude) {
          exclWinding += e.dir;
          exclParity ^= 1;
        } else {
          mainWinding += e.dir;
          mainParity ^= 1;
        }
        const mainIn = useEvenOdd ? mainParity === 1 : mainWinding !== 0;
        const exclIn = hasExclude ? (useEvenOdd ? exclParity === 1 : exclWinding !== 0) : false;
        const nowActive = mainIn && !exclIn;

        if (!active && nowActive) {
          spanStart = e.x;
          active = true;
        } else if (active && !nowActive) {
          const spanEnd = e.x;
          if (spanEnd - spanStart > SPAN_EPS) {
            spans.push({ x1: spanStart, x2: spanEnd, y });
          }
          active = false;
        }
      }
    }

    rows.push({ y, spans });
    y += step;
  }

  return { rows, angleRad };
}

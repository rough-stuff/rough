import { FillRule } from '../core/types.js';
import { lerp, pointInContours } from '../core/geometry.js';

const EPS = 1e-7;

/**
 * Clip a single 2D line segment (x1, y1)-(x2, y2) against closed contours, returning only
 * the sub-segments that lie OUTSIDE the contours under `fillRule`.
 * Output is packed as flat [ax, ay, bx, by, ...].
 */
export function clipSegmentOutsideContours(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  contours: readonly Float64Array[],
  fillRule: FillRule,
): number[] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) {
    return [];
  }

  const ts: number[] = [0, 1];

  for (let c = 0; c < contours.length; c++) {
    const pts = contours[c]!;
    const n = pts.length >> 1;
    if (n < 3) continue;
    let ex1 = pts[(n - 1) * 2]!;
    let ey1 = pts[(n - 1) * 2 + 1]!;
    for (let i = 0; i < n; i++) {
      const ex2 = pts[i * 2]!;
      const ey2 = pts[i * 2 + 1]!;
      const edx = ex2 - ex1;
      const edy = ey2 - ey1;
      const denom = dx * edy - dy * edx;
      if (Math.abs(denom) > 1e-10) {
        const rx = ex1 - x1;
        const ry = ey1 - y1;
        const t = (rx * edy - ry * edx) / denom;
        const u = (rx * dy - ry * dx) / denom;
        if (t > EPS && t < 1 - EPS && u >= -EPS && u <= 1 + EPS) {
          ts.push(t);
        }
      }
      ex1 = ex2;
      ey1 = ey2;
    }
  }

  ts.sort((a, b) => a - b);

  // Deduplicate parameters
  const uniq: number[] = [ts[0]!];
  for (let i = 1; i < ts.length; i++) {
    if (ts[i]! - uniq[uniq.length - 1]! > EPS) {
      uniq.push(ts[i]!);
    }
  }

  const out: number[] = [];
  for (let i = 0; i < uniq.length - 1; i++) {
    const ta = uniq[i]!;
    const tb = uniq[i + 1]!;
    if (tb - ta <= EPS) continue;
    const tm = (ta + tb) * 0.5;
    const mx = x1 + dx * tm;
    const my = y1 + dy * tm;
    if (!pointInContours(mx, my, contours, fillRule)) {
      out.push(x1 + dx * ta, y1 + dy * ta, x1 + dx * tb, y1 + dy * tb);
    }
  }

  return out;
}

/**
 * Clip an open polyline [x0, y0, x1, y1, ...] against closed contours, returning contiguous
 * visible exterior polylines.
 */
export function clipPolylineOutsideContours(
  pts: Float64Array,
  contours: readonly Float64Array[],
  fillRule: FillRule,
): Float64Array[] {
  const n = pts.length >> 1;
  if (n < 2) {
    return [];
  }

  const result: Float64Array[] = [];
  let current: number[] = [];

  const flush = (): void => {
    if (current.length >= 4) {
      result.push(Float64Array.from(current));
    }
    current = [];
  };

  for (let i = 0; i < n - 1; i++) {
    const x1 = pts[i * 2]!;
    const y1 = pts[i * 2 + 1]!;
    const x2 = pts[(i + 1) * 2]!;
    const y2 = pts[(i + 1) * 2 + 1]!;
    const kept = clipSegmentOutsideContours(x1, y1, x2, y2, contours, fillRule);

    if (kept.length === 0) {
      flush();
      continue;
    }

    for (let k = 0; k < kept.length; k += 4) {
      const ax = kept[k]!;
      const ay = kept[k + 1]!;
      const bx = kept[k + 2]!;
      const by = kept[k + 3]!;
      if (current.length >= 2) {
        const lx = current[current.length - 2]!;
        const ly = current[current.length - 1]!;
        if (Math.hypot(ax - lx, ay - ly) < 1e-4) {
          current.push(bx, by);
          continue;
        }
        flush();
      }
      current.push(ax, ay, bx, by);
    }
  }
  flush();
  return result;
}

interface SlabEdge {
  u1: number;
  w1: number;
  u2: number;
  w2: number;
  dir: number;
}

function evalSlabEdgeW(e: SlabEdge, u: number): number {
  const du = e.u2 - e.u1;
  if (Math.abs(du) < 1e-12) return (e.w1 + e.w2) * 0.5;
  return e.w1 + ((u - e.u1) / du) * (e.w2 - e.w1);
}

/**
 * Exact 2D polygon subtraction `WallQuad \ TopFace` for an extruded wall quad
 * [A -> B -> B+v -> A+v] along unit extrusion axis `vUnit = (vx/depth, vy/depth)`.
 * Returns visible world-space quad contours (each a 4-vertex Float64Array) guaranteed
 * never to bleed into the top face on concave shapes or holes.
 */
export function subtractContoursFromWallQuad(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  vx: number,
  vy: number,
  topContours: readonly Float64Array[],
  fillRule: FillRule,
): Float64Array[] {
  const depth = Math.hypot(vx, vy);
  if (depth < 1e-6) {
    return [];
  }
  // Orthonormal basis: eW = unit(v) (extrusion axis), eU = perpendicular (-eWy, eWx)
  const eWx = vx / depth;
  const eWy = vy / depth;
  const eUx = -eWy;
  const eUy = eWx;

  const toU = (x: number, y: number): number => x * eUx + y * eUy;
  const toW = (x: number, y: number): number => x * eWx + y * eWy;
  const toWorldX = (u: number, w: number): number => u * eUx + w * eWx;
  const toWorldY = (u: number, w: number): number => u * eUy + w * eWy;

  let uA = toU(ax, ay);
  let wA = toW(ax, ay);
  let uB = toU(bx, by);
  let wB = toW(bx, by);
  if (Math.abs(uB - uA) < 1e-6) {
    return [];
  }
  if (uA > uB) {
    const tu = uA; uA = uB; uB = tu;
    const tw = wA; wA = wB; wB = tw;
  }

  const wTopAt = (u: number): number => lerp(wA, wB, (u - uA) / (uB - uA));
  const wBotAt = (u: number): number => wTopAt(u) + depth;

  // Collect all non-vertical edges of topContours overlapping [uA, uB]
  const edges: SlabEdge[] = [];
  const critU: number[] = [uA, uB];

  for (let c = 0; c < topContours.length; c++) {
    const pts = topContours[c]!;
    const n = pts.length >> 1;
    if (n < 3) continue;
    let x1 = pts[(n - 1) * 2]!;
    let y1 = pts[(n - 1) * 2 + 1]!;
    let u1 = toU(x1, y1);
    let w1 = toW(x1, y1);

    for (let i = 0; i < n; i++) {
      const x2 = pts[i * 2]!;
      const y2 = pts[i * 2 + 1]!;
      const u2 = toU(x2, y2);
      const w2 = toW(x2, y2);

      if (u1 > uA + EPS && u1 < uB - EPS) {
        critU.push(u1);
      }

      const du = u2 - u1;
      if (Math.abs(du) > 1e-9) {
        const lo = Math.min(u1, u2);
        const hi = Math.max(u1, u2);
        if (hi > uA + EPS && lo < uB - EPS) {
          const edge: SlabEdge = du > 0
            ? { u1, w1, u2, w2, dir: 1 }
            : { u1: u2, w1: w2, u2: u1, w2: w1, dir: -1 };
          edges.push(edge);

          // Check intersections with wTop and wBot lines
          const eSlope = (edge.w2 - edge.w1) / (edge.u2 - edge.u1);
          const wallSlope = (wB - wA) / (uB - uA);
          const dSlope = eSlope - wallSlope;
          if (Math.abs(dSlope) > 1e-9) {
            const uIntTop = (wA - wallSlope * uA - (edge.w1 - eSlope * edge.u1)) / dSlope;
            if (uIntTop > Math.max(uA, edge.u1) + EPS && uIntTop < Math.min(uB, edge.u2) - EPS) {
              critU.push(uIntTop);
            }
            const uIntBot = (wA + depth - wallSlope * uA - (edge.w1 - eSlope * edge.u1)) / dSlope;
            if (uIntBot > Math.max(uA, edge.u1) + EPS && uIntBot < Math.min(uB, edge.u2) - EPS) {
              critU.push(uIntBot);
            }
          }
        }
      }

      x1 = x2;
      y1 = y2;
      u1 = u2;
      w1 = w2;
    }
  }

  // Pairwise edge intersections inside (uA, uB) for self-intersecting contours
  for (let i = 0; i < edges.length; i++) {
    const e1 = edges[i]!;
    const s1 = (e1.w2 - e1.w1) / (e1.u2 - e1.u1);
    for (let j = i + 1; j < edges.length; j++) {
      const e2 = edges[j]!;
      const lo = Math.max(uA, e1.u1, e2.u1);
      const hi = Math.min(uB, e1.u2, e2.u2);
      if (hi - lo <= EPS) continue;
      const s2 = (e2.w2 - e2.w1) / (e2.u2 - e2.u1);
      const ds = s1 - s2;
      if (Math.abs(ds) > 1e-9) {
        const uInt = (e2.w1 - s2 * e2.u1 - (e1.w1 - s1 * e1.u1)) / ds;
        if (uInt > lo + EPS && uInt < hi - EPS) {
          critU.push(uInt);
        }
      }
    }
  }

  critU.sort((a, b) => a - b);
  const uniqU: number[] = [critU[0]!];
  for (let i = 1; i < critU.length; i++) {
    if (critU[i]! - uniqU[uniqU.length - 1]! > EPS) {
      uniqU.push(critU[i]!);
    }
  }

  const useEvenOdd = fillRule === 'evenodd';
  const result: Float64Array[] = [];

  for (let s = 0; s < uniqU.length - 1; s++) {
    const ua = uniqU[s]!;
    const ub = uniqU[s + 1]!;
    if (ub - ua <= EPS) continue;
    const um = (ua + ub) * 0.5;
    const wt = wTopAt(um);
    const wb = wBotAt(um);

    // Collect top-face edge crossings at u = um
    const hits: Array<{ w: number; edge: SlabEdge }> = [];
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i]!;
      if (e.u1 < um && um < e.u2) {
        hits.push({ w: evalSlabEdgeW(e, um), edge: e });
      }
    }
    hits.sort((a, b) => a.w - b.w);

    // Track visible intervals inside [wt, wb] where !topInside
    let winding = 0;
    let parity = 0;
    let curTopEdge: SlabEdge | null = null; // null means wall top line
    let curTopW = wt;
    let wasTopIn = false;

    const emitTrapezoid = (topEdge: SlabEdge | null, botEdge: SlabEdge | null): void => {
      const wa0 = topEdge ? evalSlabEdgeW(topEdge, ua) : wTopAt(ua);
      const wb0 = topEdge ? evalSlabEdgeW(topEdge, ub) : wTopAt(ub);
      const wa1 = botEdge ? evalSlabEdgeW(botEdge, ua) : wBotAt(ua);
      const wb1 = botEdge ? evalSlabEdgeW(botEdge, ub) : wBotAt(ub);
      if ((wa1 - wa0) + (wb1 - wb0) <= EPS) return;
      result.push(Float64Array.from([
        toWorldX(ua, wa0), toWorldY(ua, wa0),
        toWorldX(ub, wb0), toWorldY(ub, wb0),
        toWorldX(ub, wb1), toWorldY(ub, wb1),
        toWorldX(ua, wa1), toWorldY(ua, wa1),
      ]));
    };

    for (let i = 0; i < hits.length; i++) {
      const h = hits[i]!;
      const wHit = h.w;

      if (wHit <= wt + EPS) {
        winding += h.edge.dir;
        parity ^= 1;
        wasTopIn = useEvenOdd ? parity === 1 : winding !== 0;
        continue;
      }
      if (wHit >= wb - EPS) {
        break;
      }

      const prevTopIn = wasTopIn;
      winding += h.edge.dir;
      parity ^= 1;
      wasTopIn = useEvenOdd ? parity === 1 : winding !== 0;

      if (!prevTopIn && wasTopIn) {
        // Leaving visible wall region into top face
        if (wHit - curTopW > EPS) {
          emitTrapezoid(curTopEdge, h.edge);
        }
      } else if (prevTopIn && !wasTopIn) {
        // Emerging from top face into visible wall region
        curTopEdge = h.edge;
        curTopW = wHit;
      }
    }

    if (!wasTopIn && wb - curTopW > EPS) {
      emitTrapezoid(curTopEdge, null);
    }
  }

  return result;
}

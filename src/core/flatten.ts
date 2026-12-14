import { CanonicalSubpath, OpCode } from './types.js';
import { distToSegmentSq } from './geometry.js';

const MAX_SUBDIV_DEPTH = 16;

/**
 * Adaptively flatten a single CanonicalSubpath into a packed Float64Array [x0, y0, x1, y1, ...]
 * using iterative explicit-stack subdivision (zero recursion stack overflow).
 */
export function flattenSubpath(subpath: CanonicalSubpath, flatness = 0.5): Float64Array {
  const { ops, coords } = subpath;
  const opLen = ops.length;
  if (opLen === 0) {
    return new Float64Array(0);
  }

  const tolSq16 = 16 * flatness * flatness;
  const out: number[] = [];
  // Explicit stack for curve subdivision: 9 numbers per cubic (8 coords + depth), 7 per quad (6 coords + depth)
  const stack: number[] = [];

  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let ci = 0;

  const pushPoint = (x: number, y: number): void => {
    const n = out.length;
    if (n >= 2 && out[n - 2] === x && out[n - 1] === y) {
      return;
    }
    out.push(x, y);
  };

  for (let i = 0; i < opLen; i++) {
    const op = ops[i]!;
    switch (op) {
      case OpCode.MOVE: {
        cx = coords[ci++]!;
        cy = coords[ci++]!;
        sx = cx;
        sy = cy;
        pushPoint(cx, cy);
        break;
      }

      case OpCode.LINE: {
        cx = coords[ci++]!;
        cy = coords[ci++]!;
        pushPoint(cx, cy);
        break;
      }

      case OpCode.QUAD: {
        const qx = coords[ci++]!;
        const qy = coords[ci++]!;
        const ex = coords[ci++]!;
        const ey = coords[ci++]!;

        stack.length = 0;
        stack.push(cx, cy, qx, qy, ex, ey, 0);
        while (stack.length > 0) {
          const depth = stack.pop()!;
          const y2 = stack.pop()!;
          const x2 = stack.pop()!;
          const y1 = stack.pop()!;
          const x1 = stack.pop()!;
          const y0 = stack.pop()!;
          const x0 = stack.pop()!;

          const dx = 2 * x1 - x0 - x2;
          const dy = 2 * y1 - y0 - y2;
          if (dx * dx + dy * dy <= tolSq16 || depth >= MAX_SUBDIV_DEPTH) {
            pushPoint(x2, y2);
          } else {
            const x01 = (x0 + x1) * 0.5;
            const y01 = (y0 + y1) * 0.5;
            const x12 = (x1 + x2) * 0.5;
            const y12 = (y1 + y2) * 0.5;
            const mx = (x01 + x12) * 0.5;
            const my = (y01 + y12) * 0.5;
            const nextDepth = depth + 1;
            // Push right first so left is popped first
            stack.push(mx, my, x12, y12, x2, y2, nextDepth);
            stack.push(x0, y0, x01, y01, mx, my, nextDepth);
          }
        }
        cx = ex;
        cy = ey;
        break;
      }

      case OpCode.CUBIC: {
        const c1x = coords[ci++]!;
        const c1y = coords[ci++]!;
        const c2x = coords[ci++]!;
        const c2y = coords[ci++]!;
        const ex = coords[ci++]!;
        const ey = coords[ci++]!;

        stack.length = 0;
        stack.push(cx, cy, c1x, c1y, c2x, c2y, ex, ey, 0);
        while (stack.length > 0) {
          const depth = stack.pop()!;
          const y3 = stack.pop()!;
          const x3 = stack.pop()!;
          const y2 = stack.pop()!;
          const x2 = stack.pop()!;
          const y1 = stack.pop()!;
          const x1 = stack.pop()!;
          const y0 = stack.pop()!;
          const x0 = stack.pop()!;

          const ux = 3 * x1 - 2 * x0 - x3;
          const uy = 3 * y1 - 2 * y0 - y3;
          const vx = 3 * x2 - x0 - 2 * x3;
          const vy = 3 * y2 - y0 - 2 * y3;
          const errSq16 = Math.max(ux * ux, vx * vx) + Math.max(uy * uy, vy * vy);

          if (errSq16 <= tolSq16 || depth >= MAX_SUBDIV_DEPTH) {
            pushPoint(x3, y3);
          } else {
            const x01 = (x0 + x1) * 0.5;
            const y01 = (y0 + y1) * 0.5;
            const x12 = (x1 + x2) * 0.5;
            const y12 = (y1 + y2) * 0.5;
            const x23 = (x2 + x3) * 0.5;
            const y23 = (y2 + y3) * 0.5;
            const x012 = (x01 + x12) * 0.5;
            const y012 = (y01 + y12) * 0.5;
            const x123 = (x12 + x23) * 0.5;
            const y123 = (y12 + y23) * 0.5;
            const mx = (x012 + x123) * 0.5;
            const my = (y012 + y123) * 0.5;
            const nextDepth = depth + 1;
            // Push right first so left is popped first
            stack.push(mx, my, x123, y123, x23, y23, x3, y3, nextDepth);
            stack.push(x0, y0, x01, y01, x012, y012, mx, my, nextDepth);
          }
        }
        cx = ex;
        cy = ey;
        break;
      }

      case OpCode.CLOSE: {
        // For closed polygons, remove trailing duplicate of start point (edge wraps implicitly)
        if (out.length >= 4 && out[out.length - 2] === sx && out[out.length - 1] === sy) {
          out.length -= 2;
        }
        cx = sx;
        cy = sy;
        break;
      }
    }
  }

  // If closed subpath ended back at start without explicit CLOSE, deduplicate closing vertex
  if (subpath.closed && out.length >= 4) {
    const dx = out[out.length - 2]! - out[0]!;
    const dy = out[out.length - 1]! - out[1]!;
    if (dx * dx + dy * dy < 1e-12) {
      out.length -= 2;
    }
  }

  return Float64Array.from(out);
}

/**
 * Iterative Ramer-Douglas-Peucker polyline simplification.
 * Input/output are flat packed Float64Array [x0, y0, x1, y1, ...].
 */
export function simplifyPolyline(
  points: Float64Array,
  tolerance: number,
  closed = false,
): Float64Array {
  const n = points.length >> 1;
  if (n <= 2 || tolerance <= 0) {
    return points;
  }

  const tolSq = tolerance * tolerance;
  const keep = new Uint8Array(n);
  keep[0] = 1;

  // For closed polylines, split at the vertex farthest from vertex 0 so RDP does not collapse the ring
  const stack: number[] = [];
  if (closed) {
    let maxDistSq = -1;
    let splitIdx = -1;
    const x0 = points[0]!;
    const y0 = points[1]!;
    for (let i = 1; i < n; i++) {
      const dx = points[i * 2]! - x0;
      const dy = points[i * 2 + 1]! - y0;
      const dSq = dx * dx + dy * dy;
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        splitIdx = i;
      }
    }
    if (splitIdx <= 0 || maxDistSq <= tolSq) {
      return points;
    }
    keep[splitIdx] = 1;
    stack.push(0, splitIdx);
    stack.push(splitIdx, n); // n wraps to 0
  } else {
    keep[n - 1] = 1;
    stack.push(0, n - 1);
  }

  while (stack.length > 0) {
    const end = stack.pop()!;
    const start = stack.pop()!;
    if (end - start <= 1) {
      continue;
    }

    const ax = points[start * 2]!;
    const ay = points[start * 2 + 1]!;
    const endIdx = end === n ? 0 : end;
    const bx = points[endIdx * 2]!;
    const by = points[endIdx * 2 + 1]!;

    let maxD = -1;
    let maxIdx = -1;
    for (let i = start + 1; i < end; i++) {
      const d = distToSegmentSq(points[i * 2]!, points[i * 2 + 1]!, ax, ay, bx, by);
      if (d > maxD) {
        maxD = d;
        maxIdx = i;
      }
    }

    if (maxD > tolSq && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push(start, maxIdx);
      stack.push(maxIdx, end);
    }
  }

  let keptCount = 0;
  for (let i = 0; i < n; i++) {
    if (keep[i]) {
      keptCount++;
    }
  }

  // Never collapse a closed ring to fewer than 3 vertices
  if (closed && keptCount < 3) {
    return points;
  }

  const result = new Float64Array(keptCount * 2);
  let wi = 0;
  for (let i = 0; i < n; i++) {
    if (keep[i]) {
      result[wi++] = points[i * 2]!;
      result[wi++] = points[i * 2 + 1]!;
    }
  }
  return result;
}

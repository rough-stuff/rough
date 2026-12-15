import {
  CanonicalShape,
  CanonicalSubpath,
  DrawLayer,
  FillPrimitive,
  FillRule,
  OpCode,
  PRNGHandle,
  ResolvedFillOptions,
  ResolvedOptions,
  Shadow3DOptions,
} from '../core/types.js';
import { OpBufferBuilder } from '../core/op-buffer.js';
import {
  pointInContours,
  signedPolygonArea,
  splitCubic2D,
  splitQuad2D,
} from '../core/geometry.js';
import { flattenSubpath } from '../core/flatten.js';
import { getFiller, getStyle } from '../core/registry.js';
import { createFillRegion } from '../fillers/region.js';
import {
  clipPolylineOutsideContours,
  clipSegmentOutsideContours,
  subtractContoursFromWallQuad,
} from './occlusion.js';

const DEG_TO_RAD = Math.PI / 180;
const ROOT_EPS = 1e-6;
const FRONT_EPS = 1e-7;
const CREASE_COS_THRESHOLD = Math.cos((25 * Math.PI) / 180);

type Seg =
  | { kind: 'line'; x0: number; y0: number; x1: number; y1: number }
  | { kind: 'quad'; x0: number; y0: number; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'cubic'; x0: number; y0: number; x1: number; y1: number; x2: number; y2: number; x3: number; y3: number };

interface WallStrip {
  segments: Seg[];
  depthScore: number;
}

function segStart(s: Seg): [number, number] {
  return [s.x0, s.y0];
}

function segEnd(s: Seg): [number, number] {
  if (s.kind === 'line') return [s.x1, s.y1];
  if (s.kind === 'quad') return [s.x2, s.y2];
  return [s.x3, s.y3];
}

function segStartTangent(s: Seg): [number, number] {
  let dx: number;
  let dy: number;
  if (s.kind === 'line') {
    dx = s.x1 - s.x0;
    dy = s.y1 - s.y0;
  } else if (s.kind === 'quad') {
    dx = s.x1 - s.x0;
    dy = s.y1 - s.y0;
    if (dx * dx + dy * dy < 1e-12) {
      dx = s.x2 - s.x0;
      dy = s.y2 - s.y0;
    }
  } else {
    dx = s.x1 - s.x0;
    dy = s.y1 - s.y0;
    if (dx * dx + dy * dy < 1e-12) {
      dx = s.x2 - s.x0;
      dy = s.y2 - s.y0;
    }
    if (dx * dx + dy * dy < 1e-12) {
      dx = s.x3 - s.x0;
      dy = s.y3 - s.y0;
    }
  }
  const len = Math.hypot(dx, dy);
  return len > 1e-9 ? [dx / len, dy / len] : [1, 0];
}

function segEndTangent(s: Seg): [number, number] {
  let dx: number;
  let dy: number;
  if (s.kind === 'line') {
    dx = s.x1 - s.x0;
    dy = s.y1 - s.y0;
  } else if (s.kind === 'quad') {
    dx = s.x2 - s.x1;
    dy = s.y2 - s.y1;
    if (dx * dx + dy * dy < 1e-12) {
      dx = s.x2 - s.x0;
      dy = s.y2 - s.y0;
    }
  } else {
    dx = s.x3 - s.x2;
    dy = s.y3 - s.y2;
    if (dx * dx + dy * dy < 1e-12) {
      dx = s.x3 - s.x1;
      dy = s.y3 - s.y1;
    }
    if (dx * dx + dy * dy < 1e-12) {
      dx = s.x3 - s.x0;
      dy = s.y3 - s.y0;
    }
  }
  const len = Math.hypot(dx, dy);
  return len > 1e-9 ? [dx / len, dy / len] : [1, 0];
}

function reverseSeg(s: Seg): Seg {
  if (s.kind === 'line') {
    return { kind: 'line', x0: s.x1, y0: s.y1, x1: s.x0, y1: s.y0 };
  }
  if (s.kind === 'quad') {
    return { kind: 'quad', x0: s.x2, y0: s.y2, x1: s.x1, y1: s.y1, x2: s.x0, y2: s.y0 };
  }
  return {
    kind: 'cubic',
    x0: s.x3, y0: s.y3,
    x1: s.x2, y1: s.y2,
    x2: s.x1, y2: s.y1,
    x3: s.x0, y3: s.y0,
  };
}

function extractSubpathSegments(subpath: CanonicalSubpath): Seg[] {
  const { ops, coords } = subpath;
  const segs: Seg[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let ci = 0;

  for (let i = 0; i < ops.length; i++) {
    switch (ops[i]) {
      case OpCode.MOVE:
        cx = coords[ci++]!;
        cy = coords[ci++]!;
        sx = cx;
        sy = cy;
        break;
      case OpCode.LINE: {
        const x = coords[ci++]!;
        const y = coords[ci++]!;
        if (Math.hypot(x - cx, y - cy) > 1e-7) {
          segs.push({ kind: 'line', x0: cx, y0: cy, x1: x, y1: y });
        }
        cx = x;
        cy = y;
        break;
      }
      case OpCode.QUAD: {
        const qx = coords[ci++]!;
        const qy = coords[ci++]!;
        const x = coords[ci++]!;
        const y = coords[ci++]!;
        segs.push({ kind: 'quad', x0: cx, y0: cy, x1: qx, y1: qy, x2: x, y2: y });
        cx = x;
        cy = y;
        break;
      }
      case OpCode.CUBIC: {
        const c1x = coords[ci++]!;
        const c1y = coords[ci++]!;
        const c2x = coords[ci++]!;
        const c2y = coords[ci++]!;
        const x = coords[ci++]!;
        const y = coords[ci++]!;
        segs.push({ kind: 'cubic', x0: cx, y0: cy, x1: c1x, y1: c1y, x2: c2x, y2: c2y, x3: x, y3: y });
        cx = x;
        cy = y;
        break;
      }
      case OpCode.CLOSE:
        if (Math.hypot(cx - sx, cy - sy) > 1e-7) {
          segs.push({ kind: 'line', x0: cx, y0: cy, x1: sx, y1: sy });
        }
        cx = sx;
        cy = sy;
        break;
    }
  }

  // Ensure closed ring closes cleanly even without explicit CLOSE op
  if (segs.length > 0 && Math.hypot(cx - sx, cy - sy) > 1e-7) {
    segs.push({ kind: 'line', x0: cx, y0: cy, x1: sx, y1: sy });
  }
  return segs;
}

function reverseSegments(segs: Seg[]): Seg[] {
  const out: Seg[] = new Array(segs.length);
  for (let i = 0; i < segs.length; i++) {
    out[i] = reverseSeg(segs[segs.length - 1 - i]!);
  }
  return out;
}

/**
 * Evaluate outward-normal dot v at parameter t = 0.5.
 * For CW outer contours (and CCW holes), outward normal is (+B'_y, -B'_x),
 * so N · v > 0 <=> B'_y * vx - B'_x * vy > 0.
 */
function segFrontDotMid(s: Seg, vx: number, vy: number): number {
  if (s.kind === 'line') {
    return (s.y1 - s.y0) * vx - (s.x1 - s.x0) * vy;
  }
  if (s.kind === 'quad') {
    // At t = 0.5, B'(0.5) = (P2 - P0)
    return (s.y2 - s.y0) * vx - (s.x2 - s.x0) * vy;
  }
  // At t = 0.5, B'(0.5) = 0.75 * [(P1-P0) + 2(P2-P1) + (P3-P2)] = 0.75 * (P3 + P2 - P1 - P0)
  const dx = s.x3 + s.x2 - s.x1 - s.x0;
  const dy = s.y3 + s.y2 - s.y1 - s.y0;
  return dy * vx - dx * vy;
}

/**
 * Analytically split a segment at all exact silhouette tangent roots where B'_y(t)*vx - B'_x(t)*vy = 0.
 */
function splitSegAtSilhouetteRoots(s: Seg, vx: number, vy: number): Seg[] {
  if (s.kind === 'line') {
    return [s];
  }

  if (s.kind === 'quad') {
    const d0 = (s.y1 - s.y0) * vx - (s.x1 - s.x0) * vy;
    const d1 = (s.y2 - s.y1) * vx - (s.x2 - s.x1) * vy;
    const denom = d0 - d1;
    if (Math.abs(denom) > 1e-12) {
      const t = d0 / denom;
      if (t > ROOT_EPS && t < 1 - ROOT_EPS) {
        const [L, R] = splitQuad2D(s.x0, s.y0, s.x1, s.y1, s.x2, s.y2, t);
        return [
          { kind: 'quad', x0: L[0], y0: L[1], x1: L[2], y1: L[3], x2: L[4], y2: L[5] },
          { kind: 'quad', x0: R[0], y0: R[1], x1: R[2], y1: R[3], x2: R[4], y2: R[5] },
        ];
      }
    }
    return [s];
  }

  // Cubic: f(t) = 3 * (a*t^2 + 2*b*t + c) = 0
  const d0 = (s.y1 - s.y0) * vx - (s.x1 - s.x0) * vy;
  const d1 = (s.y2 - s.y1) * vx - (s.x2 - s.x1) * vy;
  const d2 = (s.y3 - s.y2) * vx - (s.x3 - s.x2) * vy;
  const a = d0 - 2 * d1 + d2;
  const b = d1 - d0;
  const c = d0;

  const roots: number[] = [];
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) {
      const t = -c / (2 * b);
      if (t > ROOT_EPS && t < 1 - ROOT_EPS) {
        roots.push(t);
      }
    }
  } else {
    const disc = b * b - a * c;
    if (disc >= 0) {
      const sqrtDisc = Math.sqrt(disc);
      const t1 = (-b - sqrtDisc) / a;
      const t2 = (-b + sqrtDisc) / a;
      if (t1 > ROOT_EPS && t1 < 1 - ROOT_EPS) roots.push(t1);
      if (disc > 0 && t2 > ROOT_EPS && t2 < 1 - ROOT_EPS) roots.push(t2);
    }
  }

  if (roots.length === 0) {
    return [s];
  }
  roots.sort((u, v) => u - v);

  const out: Seg[] = [];
  let cur: Seg = s;
  let prevT = 0;
  for (let i = 0; i < roots.length; i++) {
    const r = roots[i]!;
    const localT = (r - prevT) / (1 - prevT);
    if (localT > ROOT_EPS && localT < 1 - ROOT_EPS) {
      const [L, R] = splitCubic2D(cur.x0, cur.y0, cur.x1, cur.y1, cur.x2, cur.y2, cur.x3, cur.y3, localT);
      out.push({ kind: 'cubic', x0: L[0], y0: L[1], x1: L[2], y1: L[3], x2: L[4], y2: L[5], x3: L[6], y3: L[7] });
      cur = { kind: 'cubic', x0: R[0], y0: R[1], x1: R[2], y1: R[3], x2: R[4], y2: R[5], x3: R[6], y3: R[7] };
      prevT = r;
    }
  }
  out.push(cur);
  return out;
}

function isConvexContour(contour: Float64Array): boolean {
  const n = contour.length >> 1;
  if (n < 3) return true;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const p0 = i;
    const p1 = (i + 1) % n;
    const p2 = (i + 2) % n;
    const dx1 = contour[p1 * 2]! - contour[p0 * 2]!;
    const dy1 = contour[p1 * 2 + 1]! - contour[p0 * 2 + 1]!;
    const dx2 = contour[p2 * 2]! - contour[p1 * 2]!;
    const dy2 = contour[p2 * 2 + 1]! - contour[p1 * 2 + 1]!;
    const cross = dx1 * dy2 - dy1 * dx2;
    if (Math.abs(cross) > 1e-5) {
      if (sign === 0) {
        sign = cross > 0 ? 1 : -1;
      } else if ((cross > 0 ? 1 : -1) !== sign) {
        return false;
      }
    }
  }
  return true;
}

function isShapeStrictlyConvex(shape: CanonicalShape, contours: readonly Float64Array[]): boolean {
  if (contours.length !== 1) {
    return false;
  }
  if (
    shape.kind === 'rectangle' ||
    shape.kind === 'roundRect' ||
    shape.kind === 'ellipse' ||
    shape.kind === 'circle'
  ) {
    return true;
  }
  if (shape.kind === 'arc' && shape.arc) {
    return shape.arc.stop - shape.arc.start <= Math.PI + 1e-5;
  }
  return isConvexContour(contours[0]!);
}

function appendSegToBuilder(b: OpBufferBuilder, s: Seg, dx: number, dy: number): void {
  if (s.kind === 'line') {
    b.lineTo(s.x1 + dx, s.y1 + dy);
  } else if (s.kind === 'quad') {
    b.quadTo(s.x1 + dx, s.y1 + dy, s.x2 + dx, s.y2 + dy);
  } else {
    b.cubicTo(
      s.x1 + dx, s.y1 + dy,
      s.x2 + dx, s.y2 + dy,
      s.x3 + dx, s.y3 + dy,
    );
  }
}

function buildWallRegionSubpath(strip: WallStrip, vx: number, vy: number): CanonicalSubpath {
  const segs = strip.segments;
  const b = new OpBufferBuilder(segs.length * 2 + 4, segs.length * 12 + 8);
  const [sx, sy] = segStart(segs[0]!);
  const [ex, ey] = segEnd(segs[segs.length - 1]!);

  b.moveTo(sx, sy);
  for (let i = 0; i < segs.length; i++) {
    appendSegToBuilder(b, segs[i]!, 0, 0);
  }
  b.lineTo(ex + vx, ey + vy);
  for (let i = segs.length - 1; i >= 0; i--) {
    appendSegToBuilder(b, reverseSeg(segs[i]!), vx, vy);
  }
  b.closePath();

  const built = b.build();
  return { ops: built.ops, coords: built.coords, closed: true };
}

function buildBottomRimSubpath(strip: WallStrip, vx: number, vy: number): CanonicalSubpath {
  const segs = strip.segments;
  const b = new OpBufferBuilder(segs.length + 1, segs.length * 6 + 2);
  const [sx, sy] = segStart(segs[0]!);
  b.moveTo(sx + vx, sy + vy);
  for (let i = 0; i < segs.length; i++) {
    appendSegToBuilder(b, segs[i]!, vx, vy);
  }
  const built = b.build();
  return { ops: built.ops, coords: built.coords, closed: false };
}

function polylineToOpenSubpath(pts: Float64Array): CanonicalSubpath {
  const n = pts.length >> 1;
  const b = new OpBufferBuilder(n, n * 2);
  b.moveTo(pts[0]!, pts[1]!);
  for (let i = 1; i < n; i++) {
    b.lineTo(pts[i * 2]!, pts[i * 2 + 1]!);
  }
  const built = b.build();
  return { ops: built.ops, coords: built.coords, closed: false };
}

function contourToClosedSubpath(pts: Float64Array): CanonicalSubpath {
  const n = pts.length >> 1;
  const b = new OpBufferBuilder(n + 1, n * 2);
  b.moveTo(pts[0]!, pts[1]!);
  for (let i = 1; i < n; i++) {
    b.lineTo(pts[i * 2]!, pts[i * 2 + 1]!);
  }
  b.closePath();
  const built = b.build();
  return { ops: built.ops, coords: built.coords, closed: true };
}

/**
 * Generate extrusion-aligned curved/foreshortened hachure shading ticks matching pie1.jpg / pie2.jpg.
 * Uniform arc-length sampling along curved top rims naturally compresses vertical shading lines
 * near curved silhouettes.
 */
function generateCurvedWallShading(
  strip: WallStrip,
  vx: number,
  vy: number,
  gap: number,
  isConvex: boolean,
  topContours: readonly Float64Array[],
  fillRule: FillRule,
): FillPrimitive[] {
  const step = Math.max(gap, 1.0);
  const segs = strip.segments;
  const b = new OpBufferBuilder(segs.length + 1, segs.length * 6 + 2);
  const [sx, sy] = segStart(segs[0]!);
  b.moveTo(sx, sy);
  for (let i = 0; i < segs.length; i++) {
    appendSegToBuilder(b, segs[i]!, 0, 0);
  }
  const built = b.build();
  const topFlat = flattenSubpath({ ops: built.ops, coords: built.coords, closed: false }, 0.5);
  const n = topFlat.length >> 1;
  if (n < 2) {
    return [];
  }

  // Compute cumulative arc length along the strip's top curve
  const cumLen = new Float64Array(n);
  let totalLen = 0;
  for (let i = 0; i < n - 1; i++) {
    totalLen += Math.hypot(
      topFlat[(i + 1) * 2]! - topFlat[i * 2]!,
      topFlat[(i + 1) * 2 + 1]! - topFlat[i * 2 + 1]!,
    );
    cumLen[i + 1] = totalLen;
  }
  if (totalLen < step * 0.5) {
    return [];
  }

  const depth = Math.hypot(vx, vy);
  if (depth < 1e-6) {
    return [];
  }
  // Unit axis perpendicular to extrusion vector v; strictly increasing along every front-facing strip.
  // Enforcing a minimum perpendicular advance preserves ~4x curved foreshortening while preventing
  // grazing straight walls from collapsing into solid ink smudges.
  const perpX = -vy / depth;
  const perpY = vx / depth;
  const startPerp = topFlat[0]! * perpX + topFlat[1]! * perpY;
  const endPerp = topFlat[(n - 1) * 2]! * perpX + topFlat[(n - 1) * 2 + 1]! * perpY;
  const minPerpGap = step * 0.25;
  const edgeMargin = minPerpGap * 0.5;
  if (endPerp - startPerp <= minPerpGap) {
    return [];
  }

  const out: FillPrimitive[] = [];
  let segIdx = 0;
  let lastPerp = -Infinity;

  for (let s = step * 0.5; s < totalLen - step * 0.25; s += step) {
    while (segIdx < n - 2 && cumLen[segIdx + 1]! < s) {
      segIdx++;
    }
    const s0 = cumLen[segIdx]!;
    const s1 = cumLen[segIdx + 1]!;
    const t = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
    const px = topFlat[segIdx * 2]! + (topFlat[(segIdx + 1) * 2]! - topFlat[segIdx * 2]!) * t;
    const py = topFlat[segIdx * 2 + 1]! + (topFlat[(segIdx + 1) * 2 + 1]! - topFlat[segIdx * 2 + 1]!) * t;

    const perp = px * perpX + py * perpY;
    if (perp - startPerp < edgeMargin || endPerp - perp < edgeMargin) {
      continue;
    }
    if (perp - lastPerp < minPerpGap) {
      continue;
    }
    lastPerp = perp;

    const x1 = px;
    const y1 = py;
    const x2 = px + vx;
    const y2 = py + vy;

    if (isConvex) {
      out.push({ kind: 'line', x1, y1, x2, y2 });
    } else {
      const clipped = clipSegmentOutsideContours(x1, y1, x2, y2, topContours, fillRule);
      for (let k = 0; k < clipped.length; k += 4) {
        out.push({
          kind: 'line',
          x1: clipped[k]!,
          y1: clipped[k + 1]!,
          x2: clipped[k + 2]!,
          y2: clipped[k + 3]!,
        });
      }
    }
  }

  return out;
}

/**
 * Generate 3D extrusion shadow layers (`shadow-fill` and `shadow-stroke`) for any closed shape.
 */
export function generateShadow3DLayers(
  shape: CanonicalShape,
  resolved: ResolvedOptions,
  shadow3d: Readonly<Shadow3DOptions>,
  prng: PRNGHandle,
): DrawLayer[] {
  if (
    !shape.closed ||
    !Number.isFinite(shadow3d.depth) ||
    shadow3d.depth <= 0 ||
    shape.subpaths.length === 0
  ) {
    return [];
  }

  const depth = shadow3d.depth;
  const angleDeg = shadow3d.angle !== undefined && Number.isFinite(shadow3d.angle) ? shadow3d.angle : 90;
  const angleRad = angleDeg * DEG_TO_RAD;
  const vx = depth * Math.cos(angleRad);
  const vy = depth * Math.sin(angleRad);

  // Flatten all subpaths for orientation classification & concave occlusion
  const rawContours: Float64Array[] = [];
  const rawAreas: number[] = [];
  for (let i = 0; i < shape.subpaths.length; i++) {
    const flat = flattenSubpath(shape.subpaths[i]!, 0.5);
    rawContours.push(flat);
    rawAreas.push(signedPolygonArea(flat));
  }

  const validTopContours = rawContours.filter((c) => c.length >= 6);
  if (validTopContours.length === 0) {
    return [];
  }

  const isConvex = isShapeStrictlyConvex(shape, validTopContours);
  const fillRule = resolved.fillRule;

  // Normalize orientations: outer contours -> CW (area > 0), holes -> CCW (area < 0)
  const strips: WallStrip[] = [];

  for (let i = 0; i < shape.subpaths.length; i++) {
    const contour = rawContours[i]!;
    if (contour.length < 6) continue;
    const area = rawAreas[i]!;
    if (Math.abs(area) < 1e-6) continue;

    // Count how many other contours strictly contain this contour's first point
    const testX = contour[0]!;
    const testY = contour[1]!;
    let nestDepth = 0;
    let sameWindingParent = false;

    for (let j = 0; j < rawContours.length; j++) {
      if (j === i || rawContours[j]!.length < 6) continue;
      if (pointInContours(testX, testY, [rawContours[j]!], 'evenodd')) {
        nestDepth++;
        if ((rawAreas[j]! > 0) === (area > 0)) {
          sameWindingParent = true;
        }
      }
    }

    // Under nonzero, a nested contour with the same winding as its enclosing parent is NOT a hole
    if (fillRule === 'nonzero' && nestDepth > 0 && sameWindingParent) {
      continue;
    }

    const isHole = (nestDepth & 1) === 1;
    const wantCW = !isHole;
    let segs = extractSubpathSegments(shape.subpaths[i]!);
    if ((area > 0) !== wantCW) {
      segs = reverseSegments(segs);
    }

    // Split every segment analytically at exact silhouette tangent roots
    const splitSegs: Seg[] = [];
    for (let k = 0; k < segs.length; k++) {
      const pieces = splitSegAtSilhouetteRoots(segs[k]!, vx, vy);
      for (let p = 0; p < pieces.length; p++) {
        splitSegs.push(pieces[p]!);
      }
    }

    const m = splitSegs.length;
    if (m === 0) continue;

    const isFront = new Uint8Array(m);
    let anyFront = false;
    let anyBack = false;
    for (let k = 0; k < m; k++) {
      if (segFrontDotMid(splitSegs[k]!, vx, vy) > FRONT_EPS) {
        isFront[k] = 1;
        anyFront = true;
      } else {
        anyBack = true;
      }
    }
    if (!anyFront) continue;

    // Group contiguous runs of front-facing segments (handling wrap-around across index 0)
    let startIdx = 0;
    if (anyBack) {
      // Find first back-facing segment so no strip wraps awkwardly across startIdx
      for (let k = 0; k < m; k++) {
        if (!isFront[k]) {
          startIdx = (k + 1) % m;
          break;
        }
      }
    }

    let currentRun: Seg[] = [];
    const flushRun = (): void => {
      if (currentRun.length === 0) return;
      let sumProj = 0;
      for (let r = 0; r < currentRun.length; r++) {
        const [ax, ay] = segStart(currentRun[r]!);
        const [bx, by] = segEnd(currentRun[r]!);
        sumProj += ((ax + bx) * 0.5) * vx + ((ay + by) * 0.5) * vy;
      }
      strips.push({
        segments: currentRun,
        depthScore: sumProj / currentRun.length,
      });
      currentRun = [];
    };

    for (let step = 0; step < m; step++) {
      const idx = (startIdx + step) % m;
      if (isFront[idx]) {
        currentRun.push(splitSegs[idx]!);
      } else {
        flushRun();
      }
    }
    flushRun();
  }

  if (strips.length === 0) {
    return [];
  }

  // Painter's sort back-to-front along extrusion direction v
  strips.sort((a, b) => a.depthScore - b.depthScore);

  // Resolve shadow3d styling & fill parameters
  const shadowFillColor = shadow3d.fill ?? (resolved.stroke !== 'none' ? resolved.stroke : '#000');
  const shadowFillStyle = shadow3d.fillStyle ?? 'hachure';
  const shadowFillRenderStyle = shadow3d.fillRenderStyle ?? resolved.fillRenderStyle;
  const shadowStrokeColor = shadow3d.stroke ?? resolved.stroke;
  const shadowStrokeWidth = shadow3d.strokeWidth ?? resolved.strokeWidth;
  const shadowFillWeight = shadow3d.fillWeight ?? resolved.fillWeight;
  const curvedShading = shadow3d.curvedShading ?? true;

  const defaultWallGap = Math.max(2, shadowStrokeWidth * 3.5);
  const rawWallFillOpts = shadow3d.fillOptions;
  const wallGap = rawWallFillOpts?.gap !== undefined && rawWallFillOpts.gap > 0
    ? rawWallFillOpts.gap
    : defaultWallGap;
  const wallAngle = rawWallFillOpts?.angle ?? angleDeg;
  const wallFillOptions: ResolvedFillOptions = {
    ...(rawWallFillOpts ?? {}),
    angle: wallAngle,
    gap: wallGap,
    crossAngle: rawWallFillOpts?.crossAngle ?? 90,
    dashLength: rawWallFillOpts?.dashLength ?? wallGap,
    dashGap: rawWallFillOpts?.dashGap ?? wallGap,
  };

  const layers: DrawLayer[] = [];

  // 1) Shadow Wall Fill Layer (`shadow-fill`)
  const hasShadowFill =
    shadowFillColor !== 'none' &&
    shadowFillColor !== 'transparent' &&
    shadowFillColor !== '';

  if (hasShadowFill) {
    const fillPrimitives: FillPrimitive[] = [];
    const useCurvedShading =
      curvedShading &&
      shadowFillStyle === 'hachure' &&
      rawWallFillOpts?.angle === undefined;

    if (useCurvedShading) {
      for (let i = 0; i < strips.length; i++) {
        const prims = generateCurvedWallShading(
          strips[i]!,
          vx,
          vy,
          wallGap,
          isConvex,
          validTopContours,
          fillRule,
        );
        for (let k = 0; k < prims.length; k++) {
          fillPrimitives.push(prims[k]!);
        }
      }
    } else if (shadowFillStyle === 'solid' && !isConvex) {
      // Exact wall \ topFace subtraction so solid walls never bleed through concave/transparent/holed tops
      const subtractedSubpaths: CanonicalSubpath[] = [];
      for (let i = 0; i < strips.length; i++) {
        const strip = strips[i]!;
        const rimSubpath = buildBottomRimSubpath(strip, 0, 0); // unshifted top curve
        const topFlat = flattenSubpath(rimSubpath, 0.75);
        const m = topFlat.length >> 1;
        for (let k = 0; k < m - 1; k++) {
          const quads = subtractContoursFromWallQuad(
            topFlat[k * 2]!,
            topFlat[k * 2 + 1]!,
            topFlat[(k + 1) * 2]!,
            topFlat[(k + 1) * 2 + 1]!,
            vx,
            vy,
            validTopContours,
            fillRule,
          );
          for (let q = 0; q < quads.length; q++) {
            subtractedSubpaths.push(contourToClosedSubpath(quads[q]!));
          }
        }
      }
      if (subtractedSubpaths.length > 0) {
        fillPrimitives.push({ kind: 'region', subpaths: subtractedSubpaths });
      }
    } else {
      const filler = getFiller(shadowFillStyle);
      const excludeContours = isConvex ? undefined : validTopContours;
      for (let i = 0; i < strips.length; i++) {
        const wallSubpath = buildWallRegionSubpath(strips[i]!, vx, vy);
        // Pass top shape's fillRule so excludeContours matches evenodd/nonzero donut holes faithfully
        const wallRegion = createFillRegion([wallSubpath], fillRule, excludeContours);
        const prims = filler.generate(wallRegion, {
          options: resolved,
          fillOptions: wallFillOptions,
          prng: prng.fork(1000 + i),
          weight: shadowFillWeight,
        });
        for (let k = 0; k < prims.length; k++) {
          fillPrimitives.push(prims[k]!);
        }
      }
    }

    if (fillPrimitives.length > 0) {
      const fillRenderer = getStyle(shadowFillRenderStyle);
      const fillLayers = fillRenderer.renderFill(fillPrimitives, {
        options: resolved,
        prng: prng.fork(2000),
        role: 'shadow-fill',
        color: shadowFillColor,
        width: shadowFillWeight,
        fillRule: 'nonzero',
        ...(resolved.fillDash ? { dash: resolved.fillDash } : {}),
        ...(resolved.fillDashOffset !== undefined ? { dashOffset: resolved.fillDashOffset } : {}),
      });
      for (let i = 0; i < fillLayers.length; i++) {
        layers.push(fillLayers[i]!);
      }
    }
  }

  // 2) Shadow Wall Outlines (`shadow-stroke`): bottom rim + silhouette drops + sharp corner creases
  const hasShadowStroke =
    shadowStrokeColor !== 'none' &&
    shadowStrokeColor !== 'transparent' &&
    shadowStrokeColor !== '';

  if (hasShadowStroke) {
    const strokeSubpaths: CanonicalSubpath[] = [];

    const addVerticalEdge = (x: number, y: number): void => {
      const x2 = x + vx;
      const y2 = y + vy;
      if (isConvex) {
        const b = new OpBufferBuilder(2, 4);
        b.moveTo(x, y).lineTo(x2, y2);
        const built = b.build();
        strokeSubpaths.push({ ops: built.ops, coords: built.coords, closed: false });
      } else {
        const clipped = clipSegmentOutsideContours(x, y, x2, y2, validTopContours, fillRule);
        for (let k = 0; k < clipped.length; k += 4) {
          const b = new OpBufferBuilder(2, 4);
          b.moveTo(clipped[k]!, clipped[k + 1]!).lineTo(clipped[k + 2]!, clipped[k + 3]!);
          const built = b.build();
          strokeSubpaths.push({ ops: built.ops, coords: built.coords, closed: false });
        }
      }
    };

    for (let i = 0; i < strips.length; i++) {
      const strip = strips[i]!;
      const segs = strip.segments;

      // Bottom projected rim (C + v)
      const rimSubpath = buildBottomRimSubpath(strip, vx, vy);
      if (isConvex) {
        strokeSubpaths.push(rimSubpath);
      } else {
        const flatRim = flattenSubpath(rimSubpath, 0.5);
        const visibleRims = clipPolylineOutsideContours(flatRim, validTopContours, fillRule);
        for (let r = 0; r < visibleRims.length; r++) {
          strokeSubpaths.push(polylineToOpenSubpath(visibleRims[r]!));
        }
      }

      // Silhouette vertical drop lines at strip start & end
      const [sx, sy] = segStart(segs[0]!);
      const [ex, ey] = segEnd(segs[segs.length - 1]!);
      addVerticalEdge(sx, sy);
      if (Math.hypot(ex - sx, ey - sy) > 1e-4) {
        addVerticalEdge(ex, ey);
      }

      // Vertical crease lines at sharp convex corners (>25 deg) inside the strip
      for (let k = 0; k < segs.length - 1; k++) {
        const [t1x, t1y] = segEndTangent(segs[k]!);
        const [t2x, t2y] = segStartTangent(segs[k + 1]!);
        if (t1x * t2x + t1y * t2y < CREASE_COS_THRESHOLD) {
          const [cx, cy] = segEnd(segs[k]!);
          addVerticalEdge(cx, cy);
        }
      }
    }

    if (strokeSubpaths.length > 0) {
      const outlineRenderer = getStyle(resolved.style);
      const shadowOutlineShape: CanonicalShape = {
        kind: 'path',
        closed: false,
        subpaths: strokeSubpaths,
      };
      const strokeLayers = outlineRenderer.renderOutline(shadowOutlineShape, {
        options: resolved,
        prng: prng.fork(3000),
        role: 'shadow-stroke',
        color: shadowStrokeColor,
        width: shadowStrokeWidth,
        fillRule: 'nonzero',
        ...(resolved.strokeDash ? { dash: resolved.strokeDash } : {}),
        ...(resolved.strokeDashOffset !== undefined ? { dashOffset: resolved.strokeDashOffset } : {}),
      });
      for (let i = 0; i < strokeLayers.length; i++) {
        layers.push(strokeLayers[i]!);
      }
    }
  }

  return layers;
}

import { CanonicalShape, CanonicalSubpath, Point } from './types.js';
import { OpBufferBuilder } from './op-buffer.js';
import { CIRCLE_KAPPA, emitCatmullRomPoints, HALF_PI, TWO_PI } from './geometry.js';
import { parseSVGPath } from './path-parser.js';
import { flattenSubpath, simplifyPolyline } from './flatten.js';

const LINE_OPS = new Uint8Array([0, 1]); // MOVE, LINE
const RECT_OPS = new Uint8Array([0, 1, 1, 1, 4]); // MOVE, LINE, LINE, LINE, CLOSE
const ELLIPSE_OPS = new Uint8Array([0, 3, 3, 3, 3, 4]); // MOVE, 4x CUBIC, CLOSE

export function canonicalLine(x1: number, y1: number, x2: number, y2: number): CanonicalShape {
  const coords = new Float64Array(4);
  coords[0] = x1;
  coords[1] = y1;
  coords[2] = x2;
  coords[3] = y2;
  return {
    kind: 'line',
    closed: false,
    subpaths: [{ ops: LINE_OPS, coords, closed: false }],
  };
}

export function canonicalRectangle(x: number, y: number, width: number, height: number): CanonicalShape {
  const coords = new Float64Array(8);
  coords[0] = x;
  coords[1] = y;
  coords[2] = x + width;
  coords[3] = y;
  coords[4] = x + width;
  coords[5] = y + height;
  coords[6] = x;
  coords[7] = y + height;
  return {
    kind: 'rectangle',
    closed: true,
    subpaths: [{ ops: RECT_OPS, coords, closed: true }],
  };
}

export function canonicalRoundRect(
  x: number,
  y: number,
  width: number,
  height: number,
  radii: number | readonly number[] = 0,
): CanonicalShape {
  const w = width;
  const h = height;
  const absW = Math.abs(w);
  const absH = Math.abs(h);
  const x0 = w >= 0 ? x : x + w;
  const y0 = h >= 0 ? y : y + h;

  let tl = 0;
  let tr = 0;
  let br = 0;
  let bl = 0;
  if (typeof radii === 'number') {
    tl = tr = br = bl = Math.max(0, radii);
  } else if (radii.length === 1) {
    tl = tr = br = bl = Math.max(0, radii[0] ?? 0);
  } else if (radii.length === 2) {
    tl = br = Math.max(0, radii[0] ?? 0);
    tr = bl = Math.max(0, radii[1] ?? 0);
  } else if (radii.length === 3) {
    tl = Math.max(0, radii[0] ?? 0);
    tr = bl = Math.max(0, radii[1] ?? 0);
    br = Math.max(0, radii[2] ?? 0);
  } else if (radii.length >= 4) {
    tl = Math.max(0, radii[0] ?? 0);
    tr = Math.max(0, radii[1] ?? 0);
    br = Math.max(0, radii[2] ?? 0);
    bl = Math.max(0, radii[3] ?? 0);
  }

  if (tl === 0 && tr === 0 && br === 0 && bl === 0) {
    const rect = canonicalRectangle(x0, y0, absW, absH);
    return { ...rect, kind: 'roundRect' };
  }

  // Canvas2D corner radii clamping
  let f = 1;
  if (tl + tr > 0) f = Math.min(f, absW / (tl + tr));
  if (bl + br > 0) f = Math.min(f, absW / (bl + br));
  if (tl + bl > 0) f = Math.min(f, absH / (tl + bl));
  if (tr + br > 0) f = Math.min(f, absH / (tr + br));
  tl *= f;
  tr *= f;
  br *= f;
  bl *= f;

  const k = CIRCLE_KAPPA;
  const x1 = x0 + absW;
  const y1 = y0 + absH;
  const b = new OpBufferBuilder(10, 34);
  b.moveTo(x0 + tl, y0);
  b.lineTo(x1 - tr, y0);
  if (tr > 0) {
    b.cubicTo(x1 - tr + tr * k, y0, x1, y0 + tr - tr * k, x1, y0 + tr);
  }
  b.lineTo(x1, y1 - br);
  if (br > 0) {
    b.cubicTo(x1, y1 - br + br * k, x1 - br + br * k, y1, x1 - br, y1);
  }
  b.lineTo(x0 + bl, y1);
  if (bl > 0) {
    b.cubicTo(x0 + bl - bl * k, y1, x0, y1 - bl + bl * k, x0, y1 - bl);
  }
  b.lineTo(x0, y0 + tl);
  if (tl > 0) {
    b.cubicTo(x0, y0 + tl - tl * k, x0 + tl - tl * k, y0, x0 + tl, y0);
  }
  b.closePath();

  const { ops, coords } = b.build();
  return {
    kind: 'roundRect',
    closed: true,
    subpaths: [{ ops, coords, closed: true }],
  };
}

export function buildExactEllipseBuffer(cx: number, cy: number, rx: number, ry: number): { ops: Uint8Array; coords: Float64Array } {
  const kx = rx * CIRCLE_KAPPA;
  const ky = ry * CIRCLE_KAPPA;
  const coords = new Float64Array(26);
  coords[0] = cx + rx; coords[1] = cy;
  coords[2] = cx + rx; coords[3] = cy + ky; coords[4] = cx + kx; coords[5] = cy + ry; coords[6] = cx; coords[7] = cy + ry;
  coords[8] = cx - kx; coords[9] = cy + ry; coords[10] = cx - rx; coords[11] = cy + ky; coords[12] = cx - rx; coords[13] = cy;
  coords[14] = cx - rx; coords[15] = cy - ky; coords[16] = cx - kx; coords[17] = cy - ry; coords[18] = cx; coords[19] = cy - ry;
  coords[20] = cx + kx; coords[21] = cy - ry; coords[22] = cx + rx; coords[23] = cy - ky; coords[24] = cx + rx; coords[25] = cy;
  return { ops: ELLIPSE_OPS, coords };
}

export function canonicalEllipse(
  cx: number,
  cy: number,
  width: number,
  height: number,
  isCircle = false,
): CanonicalShape {
  const rx = Math.abs(width * 0.5);
  const ry = Math.abs(height * 0.5);
  const { ops, coords } = buildExactEllipseBuffer(cx, cy, rx, ry);
  return {
    kind: isCircle ? 'circle' : 'ellipse',
    closed: true,
    subpaths: [{ ops, coords, closed: true }],
    ellipse: { cx, cy, rx, ry },
  };
}

export function canonicalLinearPath(points: readonly Point[], closed = false): CanonicalShape {
  const n = points.length;
  if (n < 2) {
    return { kind: closed ? 'polygon' : 'linearPath', closed, subpaths: [] };
  }
  const b = new OpBufferBuilder(n + (closed ? 1 : 0), n * 2);
  b.moveTo(points[0]![0], points[0]![1]);
  for (let i = 1; i < n; i++) {
    b.lineTo(points[i]![0], points[i]![1]);
  }
  if (closed) {
    b.closePath();
  }
  const { ops, coords } = b.build();
  return {
    kind: closed ? 'polygon' : 'linearPath',
    closed,
    subpaths: [{ ops, coords, closed }],
  };
}

export function canonicalPolygon(points: readonly Point[]): CanonicalShape {
  return canonicalLinearPath(points, true);
}

export function canonicalArc(
  cx: number,
  cy: number,
  width: number,
  height: number,
  start: number,
  stop: number,
  closed = false,
): CanonicalShape {
  const rx = Math.abs(width * 0.5);
  const ry = Math.abs(height * 0.5);

  if (!Number.isFinite(start) || !Number.isFinite(stop)) {
    return {
      kind: 'arc',
      closed,
      subpaths: [],
      arc: { cx, cy, rx, ry, start: 0, stop: 0, closed },
    };
  }

  let strt = start;
  let stp = stop;
  if (strt < 0) {
    const shift = Math.ceil(-strt / TWO_PI) * TWO_PI;
    strt += shift;
    stp += shift;
  }
  if (stp - strt > TWO_PI) {
    strt = 0;
    stp = TWO_PI;
  }
  const sweep = stp - strt;
  if (sweep <= 0 || (rx === 0 && ry === 0)) {
    return {
      kind: 'arc',
      closed,
      subpaths: [],
      arc: { cx, cy, rx, ry, start: strt, stop: stp, closed },
    };
  }

  const segCount = Math.max(1, Math.ceil(sweep / HALF_PI));
  const delta = sweep / segCount;
  const alpha = (4 / 3) * Math.tan(delta * 0.25);

  const b = new OpBufferBuilder(segCount + 4, (segCount + 2) * 6);
  let a1 = strt;
  let cos1 = Math.cos(a1);
  let sin1 = Math.sin(a1);
  b.moveTo(cx + rx * cos1, cy + ry * sin1);

  for (let i = 0; i < segCount; i++) {
    const a2 = i === segCount - 1 ? stp : a1 + delta;
    const cos2 = Math.cos(a2);
    const sin2 = Math.sin(a2);

    const c1x = cx + rx * (cos1 - alpha * sin1);
    const c1y = cy + ry * (sin1 + alpha * cos1);
    const c2x = cx + rx * (cos2 + alpha * sin2);
    const c2y = cy + ry * (sin2 - alpha * cos2);
    const ex = cx + rx * cos2;
    const ey = cy + ry * sin2;

    b.cubicTo(c1x, c1y, c2x, c2y, ex, ey);
    a1 = a2;
    cos1 = cos2;
    sin1 = sin2;
  }

  if (closed) {
    if (sweep < TWO_PI - 1e-9) {
      b.lineTo(cx, cy);
    }
    b.closePath();
  }

  const { ops, coords } = b.build();
  return {
    kind: 'arc',
    closed,
    subpaths: [{ ops, coords, closed }],
    arc: { cx, cy, rx, ry, start: strt, stop: stp, closed },
  };
}

function isPointList(input: readonly Point[] | readonly (readonly Point[])[]): input is readonly Point[] {
  if (input.length === 0) {
    return true;
  }
  return typeof (input[0] as readonly unknown[])[0] === 'number';
}

export function canonicalCurve(
  inputPoints: readonly Point[] | readonly (readonly Point[])[],
  closed = false,
): CanonicalShape {
  if (inputPoints.length === 0) {
    return { kind: 'curve', closed, subpaths: [] };
  }
  const lists: readonly (readonly Point[])[] = isPointList(inputPoints) ? [inputPoints] : inputPoints;
  const subpaths: CanonicalSubpath[] = [];
  for (let i = 0; i < lists.length; i++) {
    const pts = lists[i]!;
    if (pts.length < 2) {
      continue;
    }
    const b = new OpBufferBuilder(pts.length + 2, pts.length * 6);
    emitCatmullRomPoints(b, pts, closed, 0);
    const { ops, coords } = b.build();
    subpaths.push({ ops, coords, closed });
  }
  return {
    kind: 'curve',
    closed,
    subpaths,
  };
}

export function canonicalPath(d: string, simplification?: number): CanonicalShape {
  if (!d) {
    return { kind: 'path', closed: false, subpaths: [] };
  }
  const parsed = parseSVGPath(d);
  let subpaths: CanonicalSubpath[] = parsed;

  if (simplification !== undefined && simplification > 0) {
    subpaths = [];
    for (let i = 0; i < parsed.length; i++) {
      const sp = parsed[i]!;
      const flat = flattenSubpath(sp, Math.max(0.25, simplification * 0.5));
      const simp = simplifyPolyline(flat, simplification, sp.closed);
      const n = simp.length >> 1;
      if (n < 2) {
        continue;
      }
      const b = new OpBufferBuilder(n + (sp.closed ? 1 : 0), n * 2);
      b.moveTo(simp[0]!, simp[1]!);
      for (let j = 1; j < n; j++) {
        b.lineTo(simp[j * 2]!, simp[j * 2 + 1]!);
      }
      if (sp.closed) {
        b.closePath();
      }
      const { ops, coords } = b.build();
      subpaths.push({ ops, coords, closed: sp.closed });
    }
  }

  let hasClosed = false;
  for (let i = 0; i < subpaths.length; i++) {
    if (subpaths[i]!.closed) {
      hasClosed = true;
      break;
    }
  }

  return {
    kind: 'path',
    closed: hasClosed,
    subpaths,
  };
}

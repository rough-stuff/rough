import { FillRule, Point } from './types.js';
import { OpBufferBuilder } from './op-buffer.js';

/** Magic constant for exact 4-segment cubic Bezier approximation of a unit circle: (4/3)*(sqrt(2)-1). */
export const CIRCLE_KAPPA = 0.5522847498307936;

export const TWO_PI = Math.PI * 2;
export const HALF_PI = Math.PI / 2;

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function hypot2(dx: number, dy: number): number {
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Ramanujan's second approximation for ellipse perimeter.
 * Accurate to <0.0004% across all eccentricities, including degenerate axes.
 */
export function ramanujanPerimeter(rx: number, ry: number): number {
  const a = Math.abs(rx);
  const b = Math.abs(ry);
  const sum = a + b;
  if (sum === 0) {
    return 0;
  }
  if (a === 0 || b === 0) {
    return 4 * sum;
  }
  const diff = a - b;
  const h = (diff * diff) / (sum * sum);
  return Math.PI * sum * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
}

/** Evaluate 1D quadratic Bezier at parameter t. */
export function evalQuad1D(p0: number, p1: number, p2: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * p0 + 2 * mt * t * p1 + t * t * p2;
}

/** Evaluate 1D cubic Bezier at parameter t. */
export function evalCubic1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return mt2 * mt * p0 + 3 * mt2 * t * p1 + 3 * mt * t2 * p2 + t2 * t * p3;
}

/** Evaluate 1D cubic Bezier derivative at parameter t. */
export function evalCubicDeriv1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const mt = 1 - t;
  return 3 * (mt * mt * (p1 - p0) + 2 * mt * t * (p2 - p1) + t * t * (p3 - p2));
}

/** De Casteljau split of a 2D cubic Bezier at t into [left(8 nums), right(8 nums)]. */
export function splitCubic2D(
  x0: number, y0: number,
  x1: number, y1: number,
  x2: number, y2: number,
  x3: number, y3: number,
  t: number,
): [
  [number, number, number, number, number, number, number, number],
  [number, number, number, number, number, number, number, number],
] {
  const x01 = lerp(x0, x1, t);
  const y01 = lerp(y0, y1, t);
  const x12 = lerp(x1, x2, t);
  const y12 = lerp(y1, y2, t);
  const x23 = lerp(x2, x3, t);
  const y23 = lerp(y2, y3, t);

  const x012 = lerp(x01, x12, t);
  const y012 = lerp(y01, y12, t);
  const x123 = lerp(x12, x23, t);
  const y123 = lerp(y12, y23, t);

  const mx = lerp(x012, x123, t);
  const my = lerp(y012, y123, t);

  return [
    [x0, y0, x01, y01, x012, y012, mx, my],
    [mx, my, x123, y123, x23, y23, x3, y3],
  ];
}

/** De Casteljau split of a 2D quadratic Bezier at t. */
export function splitQuad2D(
  x0: number, y0: number,
  x1: number, y1: number,
  x2: number, y2: number,
  t: number,
): [
  [number, number, number, number, number, number],
  [number, number, number, number, number, number],
] {
  const x01 = lerp(x0, x1, t);
  const y01 = lerp(y0, y1, t);
  const x12 = lerp(x1, x2, t);
  const y12 = lerp(y1, y2, t);
  const mx = lerp(x01, x12, t);
  const my = lerp(y01, y12, t);
  return [
    [x0, y0, x01, y01, mx, my],
    [mx, my, x12, y12, x2, y2],
  ];
}

/**
 * Emit a Catmull-Rom spline through flat packed points [x0, y0, x1, y1, ...] as cubic Beziers
 * into an OpBufferBuilder.
 * @param tension Default 0 (standard uniform Catmull-Rom, s = 1 - tension).
 */
export function emitCatmullRomPacked(
  builder: OpBufferBuilder,
  pts: Float64Array,
  closed: boolean,
  tension = 0,
): void {
  const n = pts.length >> 1;
  if (n < 2) {
    return;
  }
  const s = (1 - tension) / 6;
  builder.moveTo(pts[0]!, pts[1]!);
  if (n === 2) {
    builder.lineTo(pts[2]!, pts[3]!);
    if (closed) {
      builder.closePath();
    }
    return;
  }

  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const i0 = closed ? (i - 1 + n) % n : Math.max(0, i - 1);
    const i1 = i;
    const i2 = closed ? (i + 1) % n : i + 1;
    const i3 = closed ? (i + 2) % n : Math.min(n - 1, i + 2);

    const x0 = pts[i0 * 2]!;
    const y0 = pts[i0 * 2 + 1]!;
    const x1 = pts[i1 * 2]!;
    const y1 = pts[i1 * 2 + 1]!;
    const x2 = pts[i2 * 2]!;
    const y2 = pts[i2 * 2 + 1]!;
    const x3 = pts[i3 * 2]!;
    const y3 = pts[i3 * 2 + 1]!;

    const c1x = x1 + (x2 - x0) * s;
    const c1y = y1 + (y2 - y0) * s;
    const c2x = x2 - (x3 - x1) * s;
    const c2y = y2 - (y3 - y1) * s;
    builder.cubicTo(c1x, c1y, c2x, c2y, x2, y2);
  }
  if (closed) {
    builder.closePath();
  }
}

/**
 * Emit a Catmull-Rom spline from Point[] into an OpBufferBuilder.
 */
export function emitCatmullRomPoints(
  builder: OpBufferBuilder,
  points: readonly Point[],
  closed: boolean,
  tension = 0,
): void {
  const n = points.length;
  if (n < 2) {
    return;
  }
  const packed = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const p = points[i]!;
    packed[i * 2] = p[0];
    packed[i * 2 + 1] = p[1];
  }
  emitCatmullRomPacked(builder, packed, closed, tension);
}

/**
 * Signed area of a closed polygon contour stored as flat [x0, y0, x1, y1, ...].
 * Positive = clockwise in screen coordinates (Y-down), negative = counter-clockwise.
 */
export function signedPolygonArea(contour: Float64Array): number {
  const n = contour.length >> 1;
  if (n < 3) {
    return 0;
  }
  let area2 = 0;
  let xPrev = contour[(n - 1) * 2]!;
  let yPrev = contour[(n - 1) * 2 + 1]!;
  for (let i = 0; i < n; i++) {
    const x = contour[i * 2]!;
    const y = contour[i * 2 + 1]!;
    area2 += xPrev * y - x * yPrev;
    xPrev = x;
    yPrev = y;
  }
  return area2 * 0.5;
}

/**
 * Exact point-in-polygon test supporting both 'nonzero' winding and 'evenodd' parity
 * across multi-contour packed Float64Array polygons.
 */
export function pointInContours(
  px: number,
  py: number,
  contours: readonly Float64Array[],
  fillRule: FillRule,
): boolean {
  let winding = 0;
  let parity = 0;

  for (let c = 0; c < contours.length; c++) {
    const pts = contours[c]!;
    const n = pts.length >> 1;
    if (n < 3) {
      continue;
    }
    let x1 = pts[(n - 1) * 2]!;
    let y1 = pts[(n - 1) * 2 + 1]!;
    for (let i = 0; i < n; i++) {
      const x2 = pts[i * 2]!;
      const y2 = pts[i * 2 + 1]!;

      if (fillRule === 'evenodd') {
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

  return fillRule === 'evenodd' ? parity === 1 : winding !== 0;
}

/** Squared Euclidean distance from point (px, py) to line segment (x1, y1)-(x2, y2). */
export function distToSegmentSq(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ex = px - x1;
    const ey = py - y1;
    return ex * ex + ey * ey;
  }
  const t = clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1);
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

/** 2x3 Affine transform matrix [a, b, c, d, e, f] matching Canvas2D DOMMatrix2DInit. */
export class AffineMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;

  constructor(a = 1, b = 0, c = 0, d = 1, e = 0, f = 0) {
    this.a = a;
    this.b = b;
    this.c = c;
    this.d = d;
    this.e = e;
    this.f = f;
  }

  clone(): AffineMatrix {
    return new AffineMatrix(this.a, this.b, this.c, this.d, this.e, this.f);
  }

  reset(): this {
    this.a = 1;
    this.b = 0;
    this.c = 0;
    this.d = 1;
    this.e = 0;
    this.f = 0;
    return this;
  }

  set(a: number, b: number, c: number, d: number, e: number, f: number): this {
    this.a = a;
    this.b = b;
    this.c = c;
    this.d = d;
    this.e = e;
    this.f = f;
    return this;
  }

  multiply(a: number, b: number, c: number, d: number, e: number, f: number): this {
    const ma = this.a;
    const mb = this.b;
    const mc = this.c;
    const md = this.d;
    const me = this.e;
    const mf = this.f;
    this.a = ma * a + mc * b;
    this.b = mb * a + md * b;
    this.c = ma * c + mc * d;
    this.d = mb * c + md * d;
    this.e = ma * e + mc * f + me;
    this.f = mb * e + md * f + mf;
    return this;
  }

  translate(tx: number, ty: number): this {
    return this.multiply(1, 0, 0, 1, tx, ty);
  }

  scale(sx: number, sy: number): this {
    return this.multiply(sx, 0, 0, sy, 0, 0);
  }

  rotate(angleRad: number): this {
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);
    return this.multiply(cos, sin, -sin, cos, 0, 0);
  }

  applyX(x: number, y: number): number {
    return this.a * x + this.c * y + this.e;
  }

  applyY(x: number, y: number): number {
    return this.b * x + this.d * y + this.f;
  }

  /** Average isotropic scale factor (useful for keeping roughness/flatness zoom-invariant). */
  averageScale(): number {
    const sx = Math.sqrt(this.a * this.a + this.b * this.b);
    const sy = Math.sqrt(this.c * this.c + this.d * this.d);
    return (sx + sy) * 0.5;
  }
}

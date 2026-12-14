import { CanonicalSubpath, OpCode } from '../core/types.js';
import { OpBufferBuilder } from '../core/op-buffer.js';
import { AffineMatrix, CIRCLE_KAPPA, clamp, HALF_PI, TWO_PI } from '../core/geometry.js';
import { parseSVGPath } from '../core/path-parser.js';

/**
 * Inspectable Path2D-compatible helper class for RoughContext2D.
 * Captures exact Canvas2D path commands into CanonicalSubpath buffers so Rough.js can
 * stylize and fill custom paths without losing analytical curve geometry.
 */
export class RoughPath2D {
  private subpaths: CanonicalSubpath[] = [];
  private builder = new OpBufferBuilder(16, 64);
  private hasSubpath = false;
  private cx = 0;
  private cy = 0;
  private sx = 0;
  private sy = 0;

  constructor(path?: RoughPath2D | string) {
    if (typeof path === 'string') {
      const parsed = parseSVGPath(path);
      for (let i = 0; i < parsed.length; i++) {
        this.subpaths.push(parsed[i]!);
      }
    } else if (path instanceof RoughPath2D) {
      const src = path.getSubpaths();
      for (let i = 0; i < src.length; i++) {
        const sp = src[i]!;
        this.subpaths.push({
          ops: sp.ops.slice(),
          coords: sp.coords.slice(),
          closed: sp.closed,
        });
      }
    }
  }

  reset(): void {
    this.subpaths.length = 0;
    this.builder.reset();
    this.hasSubpath = false;
    this.cx = 0;
    this.cy = 0;
    this.sx = 0;
    this.sy = 0;
  }

  private flushOpen(): void {
    if (this.hasSubpath && this.builder.opCount > 1) {
      const built = this.builder.build();
      this.subpaths.push({ ops: built.ops, coords: built.coords, closed: false });
      this.builder = new OpBufferBuilder(16, 64);
    } else if (this.hasSubpath) {
      this.builder.reset();
    }
    this.hasSubpath = false;
  }

  private ensureSubpath(x: number, y: number): void {
    if (!this.hasSubpath) {
      this.moveTo(x, y);
    }
  }

  moveTo(x: number, y: number): void {
    this.flushOpen();
    this.builder.moveTo(x, y);
    this.hasSubpath = true;
    this.cx = x;
    this.cy = y;
    this.sx = x;
    this.sy = y;
  }

  lineTo(x: number, y: number): void {
    if (!this.hasSubpath) {
      this.moveTo(x, y);
      return;
    }
    this.builder.lineTo(x, y);
    this.cx = x;
    this.cy = y;
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.ensureSubpath(cpx, cpy);
    this.builder.quadTo(cpx, cpy, x, y);
    this.cx = x;
    this.cy = y;
  }

  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
    this.ensureSubpath(cp1x, cp1y);
    this.builder.cubicTo(cp1x, cp1y, cp2x, cp2y, x, y);
    this.cx = x;
    this.cy = y;
  }

  closePath(): void {
    if (!this.hasSubpath) {
      return;
    }
    if (this.builder.opCount > 1) {
      this.builder.closePath();
      const built = this.builder.build();
      this.subpaths.push({ ops: built.ops, coords: built.coords, closed: true });
      this.builder = new OpBufferBuilder(16, 64);
    } else {
      this.builder.reset();
    }
    this.hasSubpath = false;
    this.cx = this.sx;
    this.cy = this.sy;
    // Per Canvas2D spec, closePath opens a new subpath at (sx, sy)
    this.builder.moveTo(this.sx, this.sy);
    this.hasSubpath = true;
  }

  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise = false,
  ): void {
    if (radius < 0) {
      throw new RangeError(`The radius provided (${radius}) is negative.`);
    }
    this.ellipse(x, y, radius, radius, 0, startAngle, endAngle, counterclockwise);
  }

  ellipse(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise = false,
  ): void {
    if (rx < 0 || ry < 0) {
      throw new RangeError('Ellipse radii must be non-negative.');
    }

    const cosR = Math.cos(rotation);
    const sinR = Math.sin(rotation);
    const ptX = (a: number): number => cx + rx * Math.cos(a) * cosR - ry * Math.sin(a) * sinR;
    const ptY = (a: number): number => cy + rx * Math.cos(a) * sinR + ry * Math.sin(a) * cosR;

    const startX = ptX(startAngle);
    const startY = ptY(startAngle);
    if (!this.hasSubpath) {
      this.moveTo(startX, startY);
    } else {
      this.lineTo(startX, startY);
    }

    let delta = endAngle - startAngle;
    if (!counterclockwise) {
      if (delta >= TWO_PI) {
        delta = TWO_PI;
      } else if (delta < 0) {
        delta = ((delta % TWO_PI) + TWO_PI) % TWO_PI;
        if (delta === 0 && endAngle !== startAngle) {
          delta = TWO_PI;
        }
      }
    } else {
      if (delta <= -TWO_PI) {
        delta = -TWO_PI;
      } else if (delta > 0) {
        delta = ((delta % TWO_PI) - TWO_PI) % TWO_PI;
        if (delta === 0 && endAngle !== startAngle) {
          delta = -TWO_PI;
        }
      }
    }

    if (Math.abs(delta) < 1e-9 || (rx === 0 && ry === 0)) {
      return;
    }

    const segCount = Math.max(1, Math.ceil(Math.abs(delta) / HALF_PI));
    const step = delta / segCount;
    const alpha = (4 / 3) * Math.tan(step * 0.25);

    let a1 = startAngle;
    let cos1 = Math.cos(a1);
    let sin1 = Math.sin(a1);

    for (let i = 0; i < segCount; i++) {
      const a2 = a1 + step;
      const cos2 = Math.cos(a2);
      const sin2 = Math.sin(a2);

      const lx1 = rx * (cos1 - alpha * sin1);
      const ly1 = ry * (sin1 + alpha * cos1);
      const lx2 = rx * (cos2 + alpha * sin2);
      const ly2 = ry * (sin2 - alpha * cos2);
      const lx3 = rx * cos2;
      const ly3 = ry * sin2;

      const c1x = cx + lx1 * cosR - ly1 * sinR;
      const c1y = cy + lx1 * sinR + ly1 * cosR;
      const c2x = cx + lx2 * cosR - ly2 * sinR;
      const c2y = cy + lx2 * sinR + ly2 * cosR;
      const ex = cx + lx3 * cosR - ly3 * sinR;
      const ey = cy + lx3 * sinR + ly3 * cosR;

      this.builder.cubicTo(c1x, c1y, c2x, c2y, ex, ey);
      this.cx = ex;
      this.cy = ey;

      a1 = a2;
      cos1 = cos2;
      sin1 = sin2;
    }
  }

  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void {
    if (radius < 0) {
      throw new RangeError(`The radius provided (${radius}) is negative.`);
    }
    this.ensureSubpath(x1, y1);
    const x0 = this.cx;
    const y0 = this.cy;

    const dx1 = x0 - x1;
    const dy1 = y0 - y1;
    const dx2 = x2 - x1;
    const dy2 = y2 - y1;
    const l1 = Math.hypot(dx1, dy1);
    const l2 = Math.hypot(dx2, dy2);

    if (radius === 0 || l1 < 1e-9 || l2 < 1e-9) {
      this.lineTo(x1, y1);
      return;
    }

    const ux1 = dx1 / l1;
    const uy1 = dy1 / l1;
    const ux2 = dx2 / l2;
    const uy2 = dy2 / l2;
    const cross = ux1 * uy2 - uy1 * ux2;
    if (Math.abs(cross) < 1e-9) {
      this.lineTo(x1, y1);
      return;
    }

    const dot = clamp(ux1 * ux2 + uy1 * uy2, -1, 1);
    const halfAngle = Math.acos(dot) * 0.5;
    const tanDist = radius / Math.tan(halfAngle);

    const t1x = x1 + ux1 * tanDist;
    const t1y = y1 + uy1 * tanDist;
    const t2x = x1 + ux2 * tanDist;
    const t2y = y1 + uy2 * tanDist;

    // Center lies along angle bisector at distance radius / sin(halfAngle)
    const bx = ux1 + ux2;
    const by = uy1 + uy2;
    const bLen = Math.hypot(bx, by);
    const centerDist = radius / Math.sin(halfAngle);
    const centerX = x1 + (bx / bLen) * centerDist;
    const centerY = y1 + (by / bLen) * centerDist;

    const startAngle = Math.atan2(t1y - centerY, t1x - centerX);
    const endAngle = Math.atan2(t2y - centerY, t2x - centerX);
    const ccw = cross > 0;

    this.lineTo(t1x, t1y);
    this.arc(centerX, centerY, radius, startAngle, endAngle, ccw);
  }

  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }

  roundRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radii: number | DOMPointInit | Iterable<number | DOMPointInit> = 0,
  ): void {
    const extract = (r: number | DOMPointInit | undefined): number => {
      if (r === undefined) return 0;
      if (typeof r === 'number') return Math.max(0, r);
      return Math.max(0, r.x ?? 0);
    };

    let tl = 0;
    let tr = 0;
    let br = 0;
    let bl = 0;
    if (typeof radii === 'number') {
      tl = tr = br = bl = Math.max(0, radii);
    } else if (typeof (radii as Iterable<number | DOMPointInit>)[Symbol.iterator] === 'function') {
      const arr = Array.from(radii as Iterable<number | DOMPointInit>);
      if (arr.length === 1) {
        tl = tr = br = bl = extract(arr[0]);
      } else if (arr.length === 2) {
        tl = br = extract(arr[0]);
        tr = bl = extract(arr[1]);
      } else if (arr.length === 3) {
        tl = extract(arr[0]);
        tr = bl = extract(arr[1]);
        br = extract(arr[2]);
      } else if (arr.length >= 4) {
        tl = extract(arr[0]);
        tr = extract(arr[1]);
        br = extract(arr[2]);
        bl = extract(arr[3]);
      }
    } else {
      tl = tr = br = bl = extract(radii as DOMPointInit);
    }

    const absW = Math.abs(w);
    const absH = Math.abs(h);
    const x0 = w >= 0 ? x : x + w;
    const y0 = h >= 0 ? y : y + h;

    if (tl === 0 && tr === 0 && br === 0 && bl === 0) {
      this.rect(x0, y0, absW, absH);
      return;
    }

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

    this.moveTo(x0 + tl, y0);
    this.lineTo(x1 - tr, y0);
    if (tr > 0) this.bezierCurveTo(x1 - tr + tr * k, y0, x1, y0 + tr - tr * k, x1, y0 + tr);
    this.lineTo(x1, y1 - br);
    if (br > 0) this.bezierCurveTo(x1, y1 - br + br * k, x1 - br + br * k, y1, x1 - br, y1);
    this.lineTo(x0 + bl, y1);
    if (bl > 0) this.bezierCurveTo(x0 + bl - bl * k, y1, x0, y1 - bl + bl * k, x0, y1 - bl);
    this.lineTo(x0, y0 + tl);
    if (tl > 0) this.bezierCurveTo(x0, y0 + tl - tl * k, x0 + tl - tl * k, y0, x0 + tl, y0);
    this.closePath();
  }

  addPath(path: RoughPath2D, transform?: DOMMatrix2DInit): void {
    const m = transform
      ? new AffineMatrix(
        transform.a ?? 1,
        transform.b ?? 0,
        transform.c ?? 0,
        transform.d ?? 1,
        transform.e ?? 0,
        transform.f ?? 0,
      )
      : null;

    const src = path.getSubpaths();
    for (let i = 0; i < src.length; i++) {
      const sp = src[i]!;
      if (!m) {
        this.subpaths.push({ ops: sp.ops.slice(), coords: sp.coords.slice(), closed: sp.closed });
      } else {
        const coords = new Float64Array(sp.coords.length);
        for (let k = 0; k < coords.length; k += 2) {
          const x = sp.coords[k]!;
          const y = sp.coords[k + 1]!;
          coords[k] = m.applyX(x, y);
          coords[k + 1] = m.applyY(x, y);
        }
        this.subpaths.push({ ops: sp.ops.slice(), coords, closed: sp.closed });
      }
    }
  }

  get hasAnyPoint(): boolean {
    return this.subpaths.length > 0 || (this.hasSubpath && this.builder.opCount > 0);
  }

  /** Transform all captured subpaths AND any in-progress subpath in-place by matrix `m`. */
  transformInPlace(m: AffineMatrix): void {
    const transformCoords = (coords: Float64Array, len: number): void => {
      for (let i = 0; i < len; i += 2) {
        const x = coords[i]!;
        const y = coords[i + 1]!;
        coords[i] = m.applyX(x, y);
        coords[i + 1] = m.applyY(x, y);
      }
    };
    for (let i = 0; i < this.subpaths.length; i++) {
      const sp = this.subpaths[i]!;
      const next = sp.coords.slice();
      transformCoords(next, next.length);
      this.subpaths[i] = { ops: sp.ops, coords: next, closed: sp.closed };
    }
    if (this.hasSubpath && this.builder.opCount > 0) {
      const built = this.builder.build();
      const next = built.coords.slice();
      transformCoords(next, next.length);
      this.builder = new OpBufferBuilder(Math.max(16, built.ops.length * 2), Math.max(64, next.length * 2));
      this.builder.append(built.ops, next);
      const ncx = m.applyX(this.cx, this.cy);
      const ncy = m.applyY(this.cx, this.cy);
      const nsx = m.applyX(this.sx, this.sy);
      const nsy = m.applyY(this.sx, this.sy);
      this.cx = ncx;
      this.cy = ncy;
      this.sx = nsx;
      this.sy = nsy;
    }
  }

  /** Return all captured subpaths (including any currently open subpath). */
  getSubpaths(): CanonicalSubpath[] {
    const result = this.subpaths.slice();
    if (this.hasSubpath && this.builder.opCount > 1) {
      const built = this.builder.build();
      result.push({ ops: built.ops, coords: built.coords, closed: false });
    }
    return result;
  }

  /** Replay all captured subpaths onto a native CanvasRenderingContext2D (e.g. for clip()). */
  replayToContext(ctx: CanvasRenderingContext2D): void {
    const sps = this.getSubpaths();
    ctx.beginPath();
    for (let s = 0; s < sps.length; s++) {
      const { ops, coords } = sps[s]!;
      let ci = 0;
      for (let i = 0; i < ops.length; i++) {
        switch (ops[i]) {
          case OpCode.MOVE:
            ctx.moveTo(coords[ci++]!, coords[ci++]!);
            break;
          case OpCode.LINE:
            ctx.lineTo(coords[ci++]!, coords[ci++]!);
            break;
          case OpCode.QUAD:
            ctx.quadraticCurveTo(coords[ci++]!, coords[ci++]!, coords[ci++]!, coords[ci++]!);
            break;
          case OpCode.CUBIC:
            ctx.bezierCurveTo(
              coords[ci++]!,
              coords[ci++]!,
              coords[ci++]!,
              coords[ci++]!,
              coords[ci++]!,
              coords[ci++]!,
            );
            break;
          case OpCode.CLOSE:
            ctx.closePath();
            break;
        }
      }
    }
  }
}

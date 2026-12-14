import {
  ArcGeometry,
  CanonicalShape,
  CanonicalSubpath,
  DrawLayer,
  FillPrimitive,
  OpCode,
  PRNGHandle,
  RenderStyle,
  StyleRenderContext,
} from '../core/types.js';
import { OpBufferBuilder } from '../core/op-buffer.js';
import {
  CIRCLE_KAPPA,
  clamp,
  emitCatmullRomPacked,
  HALF_PI,
  ramanujanPerimeter,
  TWO_PI,
} from '../core/geometry.js';
import { normalStyle } from './normal-style.js';

/** Smooth C-infinity hyperbolic length saturation: approaches 0 linearly for tiny segments, saturates cleanly for long spans. */
function lineSigma(length: number, roughness: number, width: number): number {
  const aMax = 2.0 * Math.max(1, Math.sqrt(Math.max(0.5, width)) / 1.5);
  return roughness * aMax * (length / (length + 80));
}

/** Sublinear sqrt(L) bowing curve matching wrist/forearm arc deflection without exploding on long lines. */
function lineBowing(length: number, roughness: number, bowingScale: number): number {
  return roughness * bowingScale * 0.22 * Math.sqrt(length) * (length / (length + 40));
}

function emitSketchLine(
  builder: OpBufferBuilder,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  roughness: number,
  bowingScale: number,
  width: number,
  preserveVertices: boolean,
  passScale: number,
  prng: PRNGHandle,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) {
    return;
  }

  const sigma = lineSigma(len, roughness, width) * passScale;
  const bowAmp = lineBowing(len, roughness, bowingScale) * passScale;
  const invLen = 1 / len;
  const ux = dx * invLen;
  const uy = dy * invLen;
  const nx = -uy;
  const ny = ux;

  const sx = preserveVertices ? x1 : x1 + prng.signed(sigma);
  const sy = preserveVertices ? y1 : y1 + prng.signed(sigma);
  const ex = preserveVertices ? x2 : x2 + prng.signed(sigma);
  const ey = preserveVertices ? y2 : y2 + prng.signed(sigma);

  builder.moveTo(sx, sy);

  // Split very long spans (>400px) into 2 C1-joined cubic segments for natural long-stroke feel
  if (len > 400) {
    const tm = 0.45 + prng.next() * 0.1;
    const midBow = prng.signed(bowAmp);
    const mx = x1 + dx * tm + nx * midBow + prng.signed(sigma * 0.7);
    const my = y1 + dy * tm + ny * midBow + prng.signed(sigma * 0.7);

    const tilt = prng.signed(0.05 * clamp(roughness, 0, 2.5) * passScale);
    const tx = ux + nx * tilt;
    const ty = uy + ny * tilt;

    const l1 = len * tm;
    const l2 = len * (1 - tm);
    const bow1 = prng.signed(bowAmp * 0.55);
    const bow2 = prng.signed(bowAmp * 0.55);

    const c1x = sx + (mx - sx) * (0.28 + prng.next() * 0.1) + nx * bow1 + prng.signed(sigma * 0.8);
    const c1y = sy + (my - sy) * (0.28 + prng.next() * 0.1) + ny * bow1 + prng.signed(sigma * 0.8);
    const c2x = mx - tx * (l1 * 0.32);
    const c2y = my - ty * (l1 * 0.32);
    builder.cubicTo(c1x, c1y, c2x, c2y, mx, my);

    const c3x = mx + tx * (l2 * 0.32);
    const c3y = my + ty * (l2 * 0.32);
    const c4x = mx + (ex - mx) * (0.62 + prng.next() * 0.1) + nx * bow2 + prng.signed(sigma * 0.8);
    const c4y = my + (ey - my) * (0.62 + prng.next() * 0.1) + ny * bow2 + prng.signed(sigma * 0.8);
    builder.cubicTo(c3x, c3y, c4x, c4y, ex, ey);
    return;
  }

  const bow = prng.signed(bowAmp);
  const t1 = 0.22 + prng.next() * 0.15;
  const t2 = 0.63 + prng.next() * 0.15;

  const c1x = x1 + dx * t1 + nx * bow + prng.signed(sigma);
  const c1y = y1 + dy * t1 + ny * bow + prng.signed(sigma);
  const c2x = x1 + dx * t2 + nx * bow + prng.signed(sigma);
  const c2y = y1 + dy * t2 + ny * bow + prng.signed(sigma);
  builder.cubicTo(c1x, c1y, c2x, c2y, ex, ey);
}

function emitSketchEllipse(
  builder: OpBufferBuilder,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  roughness: number,
  width: number,
  closeShape: boolean,
  preserveVertices: boolean,
  passScale: number,
  prng: PRNGHandle,
  isFillDot = false,
): void {
  if (rx < 1e-6 && ry < 1e-6) {
    return;
  }

  // Fast organic 4-cubic ink dot path for tiny filled dots (e.g. 'dots' pattern fill)
  if (isFillDot && rx < 6 && ry < 6) {
    const jScale = Math.min(0.18 * roughness, 0.35);
    const rxE = rx * (1 + prng.signed(jScale));
    const ryE = ry * (1 + prng.signed(jScale));
    const kx = rxE * CIRCLE_KAPPA;
    const ky = ryE * CIRCLE_KAPPA;
    const dx = prng.signed(rxE * jScale * 0.5);
    const dy = prng.signed(ryE * jScale * 0.5);
    builder
      .moveTo(cx + rxE + dx, cy + dy)
      .cubicTo(cx + rxE, cy + ky, cx + kx, cy + ryE, cx - dx, cy + ryE + dy)
      .cubicTo(cx - kx, cy + ryE, cx - rxE, cy + ky, cx - rxE - dx, cy - dy)
      .cubicTo(cx - rxE, cy - ky, cx - kx, cy - ryE, cx + dx, cy - ryE - dy)
      .cubicTo(cx + kx, cy - ryE, cx + rxE, cy - ky, cx + rxE + dx, cy + dy)
      .closePath();
    return;
  }

  const perimeter = ramanujanPerimeter(rx, ry);
  const steps = Math.max(10, Math.min(64, Math.ceil(perimeter / 22)));

  const rClamp = clamp(roughness, 0, 3);
  const scaleVar = preserveVertices ? 0 : 0.02 * rClamp * passScale;
  const rxEff = rx * (1 + prng.signed(scaleVar));
  const ryEff = ry * (1 + prng.signed(scaleVar));

  const minR = Math.max(8, Math.min(rxEff, ryEff));
  const baseRadial = Math.min(0.065 * roughness, (2.2 * roughness) / minR) * passScale;

  // 3 seeded Fourier harmonics pre-decomposed into cos/sin coefficients (zero trig calls inside loop!)
  const a1 = prng.range(0.3, 0.7) * baseRadial;
  const p1 = prng.next() * TWO_PI;
  const c1a = a1 * Math.cos(p1);
  const s1a = -a1 * Math.sin(p1);

  const a2 = prng.range(0.18, 0.45) * baseRadial;
  const p2 = prng.next() * TWO_PI;
  const c2a = a2 * Math.cos(p2);
  const s2a = -a2 * Math.sin(p2);

  const a3 = prng.range(0.08, 0.25) * baseRadial;
  const p3 = prng.next() * TWO_PI;
  const c3a = a3 * Math.cos(p3);
  const s3a = -a3 * Math.sin(p3);

  const segLen = perimeter / steps;
  const microSigma = Math.min(minR * 0.025, lineSigma(segLen, roughness, width) * 0.28) * passScale;
  const startAngle = -HALF_PI + prng.signed(0.55);

  if (closeShape || isFillDot) {
    const pts = new Float64Array(steps * 2);
    const stepAngle = TWO_PI / steps;
    const dCos = Math.cos(stepAngle);
    const dSin = Math.sin(stepAngle);
    let cosT = Math.cos(startAngle);
    let sinT = Math.sin(startAngle);
    for (let i = 0; i < steps; i++) {
      const cos2 = 2 * cosT * cosT - 1;
      const sin2 = 2 * sinT * cosT;
      const cos3 = 4 * cosT * cosT * cosT - 3 * cosT;
      const sin3 = 3 * sinT - 4 * sinT * sinT * sinT;
      const radial = 1 + c1a * cosT + s1a * sinT + c2a * cos2 + s2a * sin2 + c3a * cos3 + s3a * sin3;
      pts[i * 2] = cx + rxEff * radial * cosT + prng.signed(microSigma);
      pts[i * 2 + 1] = cy + ryEff * radial * sinT + prng.signed(microSigma);
      const nextCos = cosT * dCos - sinT * dSin;
      sinT = sinT * dCos + cosT * dSin;
      cosT = nextCos;
    }
    emitCatmullRomPacked(builder, pts, true);
    return;
  }

  // Open natural hand-drawn seam: smooth tangential overlap (~65%) or subtle natural gap (~35%)
  const useOverlap = prng.next() < 0.65;
  const seamDelta = useOverlap
    ? prng.range(0.06, 0.22) * clamp(roughness, 0.35, 1.8)
    : -prng.range(0.03, 0.11) * clamp(roughness, 0.35, 1.5);
  const span = TWO_PI + seamDelta;
  const count = steps + 1;
  const driftSlope = prng.signed(0.04 * rClamp * passScale);
  const pts = new Float64Array(count * 2);

  const stepAngle = span / steps;
  const dCos = Math.cos(stepAngle);
  const dSin = Math.sin(stepAngle);
  let cosT = Math.cos(startAngle);
  let sinT = Math.sin(startAngle);
  const invSteps = 1 / steps;

  for (let i = 0; i < count; i++) {
    const t = i * invSteps;
    const cos2 = 2 * cosT * cosT - 1;
    const sin2 = 2 * sinT * cosT;
    const cos3 = 4 * cosT * cosT * cosT - 3 * cosT;
    const sin3 = 3 * sinT - 4 * sinT * sinT * sinT;
    const radial =
      1 +
      c1a * cosT + s1a * sinT +
      c2a * cos2 + s2a * sin2 +
      c3a * cos3 + s3a * sin3 +
      (t - 0.5) * driftSlope;
    pts[i * 2] = cx + rxEff * radial * cosT + prng.signed(microSigma);
    pts[i * 2 + 1] = cy + ryEff * radial * sinT + prng.signed(microSigma);
    const nextCos = cosT * dCos - sinT * dSin;
    sinT = sinT * dCos + cosT * dSin;
    cosT = nextCos;
  }
  emitCatmullRomPacked(builder, pts, false);
}

function emitSketchArc(
  builder: OpBufferBuilder,
  arc: ArcGeometry,
  roughness: number,
  bowingScale: number,
  width: number,
  preserveVertices: boolean,
  passScale: number,
  prng: PRNGHandle,
): void {
  const { cx, cy, rx, ry, start, stop, closed } = arc;
  const sweep = stop - start;
  if (sweep <= 0 || (rx < 1e-6 && ry < 1e-6)) {
    return;
  }

  const fullPerim = ramanujanPerimeter(rx, ry);
  const arcLen = fullPerim * (sweep / TWO_PI);
  const steps = Math.max(4, Math.min(64, Math.ceil(arcLen / 18)));
  const minR = Math.max(8, Math.min(rx, ry));
  const baseRadial = Math.min(0.055 * roughness, (1.8 * roughness) / minR) * passScale;

  const a1 = prng.range(0.25, 0.6) * baseRadial;
  const p1 = prng.next() * TWO_PI;
  const a2 = prng.range(0.15, 0.35) * baseRadial;
  const p2 = prng.next() * TWO_PI;
  const microSigma = Math.min(minR * 0.025, lineSigma(arcLen / steps, roughness, width) * 0.3) * passScale;

  const count = steps + 1;
  const pts = new Float64Array(count * 2);
  for (let i = 0; i < count; i++) {
    const t = i / steps;
    const isEndpoint = i === 0 || i === steps;
    const th = start + t * sweep;
    if (isEndpoint && preserveVertices) {
      pts[i * 2] = cx + rx * Math.cos(th);
      pts[i * 2 + 1] = cy + ry * Math.sin(th);
    } else {
      const env = isEndpoint ? 0.35 : 1;
      const radial = 1 + (a1 * Math.cos(th + p1) + a2 * Math.cos(2 * th + p2)) * env;
      pts[i * 2] = cx + rx * radial * Math.cos(th) + prng.signed(microSigma);
      pts[i * 2 + 1] = cy + ry * radial * Math.sin(th) + prng.signed(microSigma);
    }
  }
  emitCatmullRomPacked(builder, pts, false);

  if (closed && sweep < TWO_PI - 1e-6) {
    const sx = cx + rx * Math.cos(start);
    const sy = cy + ry * Math.sin(start);
    const ex = cx + rx * Math.cos(stop);
    const ey = cy + ry * Math.sin(stop);
    emitSketchLine(builder, cx, cy, sx, sy, roughness, bowingScale, width, preserveVertices, passScale, prng);
    emitSketchLine(builder, cx, cy, ex, ey, roughness, bowingScale, width, preserveVertices, passScale, prng);
  }
}

function emitSketchSubpathStroke(
  builder: OpBufferBuilder,
  subpath: CanonicalSubpath,
  roughness: number,
  bowingScale: number,
  width: number,
  preserveVertices: boolean,
  passScale: number,
  prng: PRNGHandle,
): void {
  const { ops, coords } = subpath;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let drawX = 0;
  let drawY = 0;
  let needMove = true;
  let ci = 0;

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    switch (op) {
      case OpCode.MOVE: {
        cx = coords[ci++]!;
        cy = coords[ci++]!;
        sx = cx;
        sy = cy;
        drawX = cx;
        drawY = cy;
        needMove = true;
        break;
      }

      case OpCode.LINE: {
        const x = coords[ci++]!;
        const y = coords[ci++]!;
        emitSketchLine(builder, cx, cy, x, y, roughness, bowingScale, width, preserveVertices, passScale, prng);
        cx = x;
        cy = y;
        drawX = x;
        drawY = y;
        needMove = true;
        break;
      }

      case OpCode.QUAD: {
        const qx = coords[ci++]!;
        const qy = coords[ci++]!;
        const x = coords[ci++]!;
        const y = coords[ci++]!;
        const chord = Math.hypot(x - cx, y - cy);
        const sigma = lineSigma(chord, roughness, width) * passScale;
        if (needMove) {
          drawX = preserveVertices ? cx : cx + prng.signed(sigma * 0.5);
          drawY = preserveVertices ? cy : cy + prng.signed(sigma * 0.5);
          builder.moveTo(drawX, drawY);
          needMove = false;
        }
        const ex = preserveVertices ? x : x + prng.signed(sigma * 0.5);
        const ey = preserveVertices ? y : y + prng.signed(sigma * 0.5);
        builder.quadTo(qx + prng.signed(sigma), qy + prng.signed(sigma), ex, ey);
        cx = x;
        cy = y;
        drawX = ex;
        drawY = ey;
        break;
      }

      case OpCode.CUBIC: {
        const c1x = coords[ci++]!;
        const c1y = coords[ci++]!;
        const c2x = coords[ci++]!;
        const c2y = coords[ci++]!;
        const x = coords[ci++]!;
        const y = coords[ci++]!;
        const chord = Math.hypot(x - cx, y - cy);
        const sigma = lineSigma(chord, roughness, width) * passScale;
        if (needMove) {
          drawX = preserveVertices ? cx : cx + prng.signed(sigma * 0.5);
          drawY = preserveVertices ? cy : cy + prng.signed(sigma * 0.5);
          builder.moveTo(drawX, drawY);
          needMove = false;
        }
        const ex = preserveVertices ? x : x + prng.signed(sigma * 0.5);
        const ey = preserveVertices ? y : y + prng.signed(sigma * 0.5);
        builder.cubicTo(
          c1x + prng.signed(sigma),
          c1y + prng.signed(sigma),
          c2x + prng.signed(sigma),
          c2y + prng.signed(sigma),
          ex,
          ey,
        );
        cx = x;
        cy = y;
        drawX = ex;
        drawY = ey;
        break;
      }

      case OpCode.CLOSE: {
        if (Math.hypot(cx - sx, cy - sy) > 1e-6) {
          emitSketchLine(builder, cx, cy, sx, sy, roughness, bowingScale, width, preserveVertices, passScale, prng);
        }
        cx = sx;
        cy = sy;
        drawX = sx;
        drawY = sy;
        needMove = true;
        break;
      }
    }
  }
}

function emitSketchSolidRegion(
  builder: OpBufferBuilder,
  subpaths: readonly CanonicalSubpath[],
  roughness: number,
  width: number,
  preserveVertices: boolean,
  prng: PRNGHandle,
): void {
  const passScale = 0.65;
  for (let s = 0; s < subpaths.length; s++) {
    const { ops, coords } = subpaths[s]!;
    let cx = 0;
    let cy = 0;
    let sx = 0;
    let sy = 0;
    let ci = 0;

    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      switch (op) {
        case OpCode.MOVE: {
          cx = coords[ci++]!;
          cy = coords[ci++]!;
          sx = cx;
          sy = cy;
          const jitter = preserveVertices ? 0 : Math.min(1.5 * roughness, 3) * passScale;
          builder.moveTo(cx + prng.signed(jitter), cy + prng.signed(jitter));
          break;
        }
        case OpCode.LINE: {
          const x = coords[ci++]!;
          const y = coords[ci++]!;
          const len = Math.hypot(x - cx, y - cy);
          const sigma = lineSigma(len, roughness, width) * passScale;
          const ex = preserveVertices ? x : x + prng.signed(sigma * 0.7);
          const ey = preserveVertices ? y : y + prng.signed(sigma * 0.7);
          if (len > 20) {
            const mx = (cx + x) * 0.5 + prng.signed(sigma * 0.7);
            const my = (cy + y) * 0.5 + prng.signed(sigma * 0.7);
            builder.quadTo(mx, my, ex, ey);
          } else {
            builder.lineTo(ex, ey);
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
          const len = Math.hypot(x - cx, y - cy);
          const sigma = lineSigma(len, roughness, width) * passScale;
          builder.quadTo(
            qx + prng.signed(sigma),
            qy + prng.signed(sigma),
            preserveVertices ? x : x + prng.signed(sigma * 0.6),
            preserveVertices ? y : y + prng.signed(sigma * 0.6),
          );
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
          const len = Math.hypot(x - cx, y - cy);
          const sigma = lineSigma(len, roughness, width) * passScale;
          builder.cubicTo(
            c1x + prng.signed(sigma),
            c1y + prng.signed(sigma),
            c2x + prng.signed(sigma),
            c2y + prng.signed(sigma),
            preserveVertices ? x : x + prng.signed(sigma * 0.6),
            preserveVertices ? y : y + prng.signed(sigma * 0.6),
          );
          cx = x;
          cy = y;
          break;
        }
        case OpCode.CLOSE: {
          builder.closePath();
          cx = sx;
          cy = sy;
          break;
        }
      }
    }
  }
}

/**
 * Evolved Rough.js v5 signature multi-pass sketch rendering style.
 * Collapses identically to exact native geometry when roughness <= 0.
 */
export const sketchStyle: RenderStyle = {
  name: 'sketch',

  renderOutline(shape: CanonicalShape, ctx: StyleRenderContext): DrawLayer[] {
    const roughness = ctx.options.roughness;
    if (roughness <= 0) {
      return normalStyle.renderOutline(shape, ctx);
    }

    const strokes = ctx.options.styleOptions.strokes ?? 2;
    const bowingScale = ctx.options.styleOptions.bowing ?? 1;
    const preserveVertices = ctx.options.preserveVertices;
    const closeShape = ctx.options.closeShape;
    const width = ctx.width;

    const passCount = strokes === 1 ? 1 : 2;
    const estOps = shape.ellipse || shape.arc
      ? 36 * passCount
      : Math.max(8, shape.subpaths.reduce((acc, s) => acc + s.ops.length, 0) * 2 * passCount);
    const builder = new OpBufferBuilder(estOps, estOps * 4);

    for (let pass = 0; pass < passCount; pass++) {
      const prng = pass === 0 ? ctx.prng : ctx.prng.fork(101 + pass);
      const passScale = pass === 0 ? 1.0 : 0.55;

      if (shape.ellipse) {
        emitSketchEllipse(
          builder,
          shape.ellipse.cx,
          shape.ellipse.cy,
          shape.ellipse.rx,
          shape.ellipse.ry,
          roughness,
          width,
          closeShape,
          preserveVertices,
          passScale,
          prng,
          false,
        );
      } else if (shape.arc) {
        emitSketchArc(
          builder,
          shape.arc,
          roughness,
          bowingScale,
          width,
          preserveVertices,
          passScale,
          prng,
        );
      } else {
        const subpaths = shape.subpaths;
        for (let s = 0; s < subpaths.length; s++) {
          emitSketchSubpathStroke(
            builder,
            subpaths[s]!,
            roughness,
            bowingScale,
            width,
            preserveVertices,
            passScale,
            prng,
          );
        }
      }
    }

    if (builder.isEmpty) {
      return [];
    }

    const built = builder.build();
    return [
      {
        role: ctx.role,
        mode: 'stroke',
        ops: built.ops,
        coords: built.coords,
        style: {
          color: ctx.color,
          width,
          ...(ctx.dash ? { dash: ctx.dash } : {}),
          ...(ctx.dashOffset !== undefined ? { dashOffset: ctx.dashOffset } : {}),
        },
      },
    ];
  },

  renderFill(primitives: readonly FillPrimitive[], ctx: StyleRenderContext): DrawLayer[] {
    if (primitives.length === 0) {
      return [];
    }
    const roughness = ctx.options.roughness;
    if (roughness <= 0) {
      return normalStyle.renderFill(primitives, ctx);
    }

    const strokes = ctx.options.styleOptions.strokes ?? 2;
    const bowingScale = ctx.options.styleOptions.bowing ?? 1;
    const preserveVertices = ctx.options.preserveVertices;
    const width = ctx.width;
    const passCount = strokes === 1 ? 1 : 2;
    const pass1Prng = ctx.prng;
    const pass2Prng = ctx.prng.fork(202);

    const fillBuilder = new OpBufferBuilder(32, 128);
    const strokeBuilder = new OpBufferBuilder(64, 256);

    for (let i = 0; i < primitives.length; i++) {
      const p = primitives[i]!;
      switch (p.kind) {
        case 'region': {
          emitSketchSolidRegion(fillBuilder, p.subpaths, roughness, width, preserveVertices, pass1Prng);
          break;
        }
        case 'line': {
          emitSketchLine(
            strokeBuilder,
            p.x1,
            p.y1,
            p.x2,
            p.y2,
            roughness,
            bowingScale,
            width,
            preserveVertices,
            1.0,
            pass1Prng,
          );
          if (passCount === 2) {
            emitSketchLine(
              strokeBuilder,
              p.x1,
              p.y1,
              p.x2,
              p.y2,
              roughness,
              bowingScale,
              width,
              preserveVertices,
              0.55,
              pass2Prng,
            );
          }
          break;
        }
        case 'polyline': {
          const pts = p.points;
          const n = pts.length >> 1;
          if (n >= 2) {
            // Single continuous sketchy stroke for continuous patterns (zigzag / serpentine)
            for (let k = 0; k < n - 1; k++) {
              emitSketchLine(
                strokeBuilder,
                pts[k * 2]!,
                pts[k * 2 + 1]!,
                pts[(k + 1) * 2]!,
                pts[(k + 1) * 2 + 1]!,
                roughness,
                bowingScale,
                width,
                preserveVertices,
                0.85,
                pass1Prng,
              );
            }
            if (p.closed && n >= 3) {
              emitSketchLine(
                strokeBuilder,
                pts[(n - 1) * 2]!,
                pts[(n - 1) * 2 + 1]!,
                pts[0]!,
                pts[1]!,
                roughness,
                bowingScale,
                width,
                preserveVertices,
                0.85,
                pass1Prng,
              );
            }
          }
          break;
        }
        case 'ellipse': {
          if (p.filled) {
            emitSketchEllipse(
              fillBuilder,
              p.cx,
              p.cy,
              p.rx,
              p.ry,
              roughness,
              width,
              true,
              preserveVertices,
              0.7,
              pass1Prng,
              true,
            );
          } else {
            emitSketchEllipse(
              strokeBuilder,
              p.cx,
              p.cy,
              p.rx,
              p.ry,
              roughness,
              width,
              ctx.options.closeShape,
              preserveVertices,
              1.0,
              pass1Prng,
              false,
            );
            if (passCount === 2) {
              emitSketchEllipse(
                strokeBuilder,
                p.cx,
                p.cy,
                p.rx,
                p.ry,
                roughness,
                width,
                ctx.options.closeShape,
                preserveVertices,
                0.55,
                pass2Prng,
                false,
              );
            }
          }
          break;
        }
      }
    }

    const layers: DrawLayer[] = [];
    if (!fillBuilder.isEmpty) {
      const built = fillBuilder.build();
      layers.push({
        role: ctx.role,
        mode: 'fill',
        ops: built.ops,
        coords: built.coords,
        style: {
          color: ctx.color,
          fillRule: ctx.fillRule,
        },
      });
    }
    if (!strokeBuilder.isEmpty) {
      const built = strokeBuilder.build();
      layers.push({
        role: ctx.role,
        mode: 'stroke',
        ops: built.ops,
        coords: built.coords,
        style: {
          color: ctx.color,
          width,
          ...(ctx.dash ? { dash: ctx.dash } : {}),
          ...(ctx.dashOffset !== undefined ? { dashOffset: ctx.dashOffset } : {}),
        },
      });
    }
    return layers;
  },
};

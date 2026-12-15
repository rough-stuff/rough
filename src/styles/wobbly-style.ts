import {
  CanonicalShape,
  DrawLayer,
  FillPrimitive,
  PRNGHandle,
  RenderStyle,
  StyleRenderContext,
} from '../core/types.js';
import { OpBufferBuilder } from '../core/op-buffer.js';
import { clamp, emitCatmullRomPacked, ramanujanPerimeter, TWO_PI } from '../core/geometry.js';
import { flattenSubpath } from '../core/flatten.js';
import { normalStyle } from './normal-style.js';
import { fbm1D, periodicFbm1D } from './noise.js';

const CORNER_COS_THRESHOLD = Math.cos((35 * Math.PI) / 180);
const LINE_PTS_BUF = new Float64Array(4);

interface PolySpan {
  readonly pts: Float64Array;
  readonly closed: boolean;
}

/**
 * Split a polyline into smooth sub-chains at sharp corners (>35 deg) so rectangular/polygonal
 * corners stay crisp in wobbly (xkcd) style while curves remain continuous.
 */
function splitAtSharpCorners(pts: Float64Array, closed: boolean): PolySpan[] {
  const n = pts.length >> 1;
  if (n < 2) {
    return [];
  }
  if (n === 2) {
    return [{ pts, closed: false }];
  }

  const cornerIndices: number[] = [];
  const count = closed ? n : n - 1;
  for (let i = closed ? 0 : 1; i < count; i++) {
    const prev = (i - 1 + n) % n;
    const next = (i + 1) % n;
    const dx1 = pts[i * 2]! - pts[prev * 2]!;
    const dy1 = pts[i * 2 + 1]! - pts[prev * 2 + 1]!;
    const dx2 = pts[next * 2]! - pts[i * 2]!;
    const dy2 = pts[next * 2 + 1]! - pts[i * 2 + 1]!;
    const l1 = Math.hypot(dx1, dy1);
    const l2 = Math.hypot(dx2, dy2);
    if (l1 > 1e-6 && l2 > 1e-6) {
      const dot = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
      if (dot < CORNER_COS_THRESHOLD) {
        cornerIndices.push(i);
      }
    }
  }

  if (cornerIndices.length === 0) {
    return [{ pts, closed }];
  }

  const spans: PolySpan[] = [];
  if (closed) {
    const m = cornerIndices.length;
    for (let c = 0; c < m; c++) {
      const start = cornerIndices[c]!;
      const end = cornerIndices[(c + 1) % m]!;
      const out: number[] = [];
      let idx = start;
      out.push(pts[idx * 2]!, pts[idx * 2 + 1]!);
      while (idx !== end) {
        idx = (idx + 1) % n;
        out.push(pts[idx * 2]!, pts[idx * 2 + 1]!);
      }
      if (out.length >= 4) {
        spans.push({ pts: Float64Array.from(out), closed: false });
      }
    }
  } else {
    let prevIdx = 0;
    for (let c = 0; c < cornerIndices.length; c++) {
      const endIdx = cornerIndices[c]!;
      const segLen = endIdx - prevIdx + 1;
      if (segLen >= 2) {
        spans.push({ pts: pts.slice(prevIdx * 2, (endIdx + 1) * 2), closed: false });
      }
      prevIdx = endIdx;
    }
    if (n - prevIdx >= 2) {
      spans.push({ pts: pts.slice(prevIdx * 2, n * 2), closed: false });
    }
  }

  return spans;
}

/**
 * Resample a polyline uniformly by arc length, displace points along smooth unit normals using
 * 2-octave 1D gradient noise, and emit a compact Catmull-Rom cubic spline.
 */
function emitWobblySpan(
  builder: OpBufferBuilder,
  pts: Float64Array,
  closed: boolean,
  roughness: number,
  wavelength: number,
  preserveVertices: boolean,
  ampScale: number,
  prng: PRNGHandle,
  cornerOffsets?: Map<string, [number, number]>,
  continueSubpath = false,
): void {
  const n = pts.length >> 1;
  if (n < 2) {
    return;
  }

  // Build cumulative arc-length table
  const segCount = closed ? n : n - 1;
  const cumLen = new Float64Array(segCount + 1);
  let totalLen = 0;
  for (let i = 0; i < segCount; i++) {
    const i2 = (i + 1) % n;
    const dx = pts[i2 * 2]! - pts[i * 2]!;
    const dy = pts[i2 * 2 + 1]! - pts[i * 2 + 1]!;
    totalLen += Math.hypot(dx, dy);
    cumLen[i + 1] = totalLen;
  }
  if (totalLen < 1e-4) {
    return;
  }

  // Mild seeded wavelength jitter per span so parallel/adjacent lines never look like identical sine waves
  const wl = Math.max(8, wavelength * prng.range(0.78, 1.24));
  const step = clamp(wl * 0.28, 4, 12);
  const sampleCount = closed
    ? Math.max(8, Math.round(totalLen / step))
    : Math.max(2, Math.ceil(totalLen / step) + 1);

  const baseAmp = roughness * 2.0 * ampScale * (totalLen / (totalLen + 24));
  const noiseSeed = (prng.next() * 0xffffffff) | 0;
  const noiseOffset = prng.range(0, 1000);
  const cornerTaper = Math.min(totalLen * 0.25, wl * 0.45);
  const cycles = Math.max(3, Math.round(totalLen / wl));

  // Optional subtle shared corner offset (keeps rectangular corners connected when !preserveVertices)
  const getCornerJitter = (x: number, y: number): [number, number] => {
    if (preserveVertices || !cornerOffsets) {
      return [0, 0];
    }
    const key = `${Math.round(x * 100)},${Math.round(y * 100)}`;
    let off = cornerOffsets.get(key);
    if (!off) {
      const j = Math.min(baseAmp * 0.4, 2.0 * roughness);
      off = [prng.signed(j), prng.signed(j)];
      cornerOffsets.set(key, off);
    }
    return off;
  };

  const startOff = !closed ? getCornerJitter(pts[0]!, pts[1]!) : [0, 0];
  const endOff = !closed ? getCornerJitter(pts[(n - 1) * 2]!, pts[(n - 1) * 2 + 1]!) : [0, 0];

  const out = new Float64Array(sampleCount * 2);
  let segIdx = 0;

  for (let k = 0; k < sampleCount; k++) {
    const s = closed ? (k / sampleCount) * totalLen : (k / (sampleCount - 1)) * totalLen;
    while (segIdx < segCount - 1 && cumLen[segIdx + 1]! < s) {
      segIdx++;
    }
    const s0 = cumLen[segIdx]!;
    const s1 = cumLen[segIdx + 1]!;
    const segLen = s1 - s0;
    const t = segLen > 1e-9 ? clamp((s - s0) / segLen, 0, 1) : 0;

    const i1 = segIdx;
    const i2 = (segIdx + 1) % n;
    const x1 = pts[i1 * 2]!;
    const y1 = pts[i1 * 2 + 1]!;
    const x2 = pts[i2 * 2]!;
    const y2 = pts[i2 * 2 + 1]!;

    const px = x1 + (x2 - x1) * t;
    const py = y1 + (y2 - y1) * t;

    let nx = 0;
    let ny = 0;
    if (segLen > 1e-9) {
      nx = -(y2 - y1) / segLen;
      ny = (x2 - x1) / segLen;
    }

    let disp = 0;
    if (closed) {
      const nVal = periodicFbm1D(k / sampleCount, cycles, noiseSeed);
      disp = nVal * baseAmp;
    } else {
      const env = cornerTaper > 1e-6
        ? clamp(Math.min(s / cornerTaper, (totalLen - s) / cornerTaper), 0, 1)
        : 1;
      const nVal = fbm1D(s / wl + noiseOffset, noiseSeed);
      disp = nVal * baseAmp * env;
    }

    let jx = 0;
    let jy = 0;
    if (!closed) {
      const u = s / totalLen;
      jx = startOff[0]! * (1 - u) + endOff[0]! * u;
      jy = startOff[1]! * (1 - u) + endOff[1]! * u;
    }

    out[k * 2] = px + nx * disp + jx;
    out[k * 2 + 1] = py + ny * disp + jy;
  }

  if (!continueSubpath) {
    emitCatmullRomPacked(builder, out, closed, 0.1);
    return;
  }

  // Emit cubic segments continuing an already-open closed region subpath (no intermediate MOVE)
  const m = out.length >> 1;
  if (m === 2) {
    builder.lineTo(out[2]!, out[3]!);
    return;
  }
  const sFactor = (1 - 0.1) / 6;
  for (let i = 0; i < m - 1; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = i;
    const i2 = i + 1;
    const i3 = Math.min(m - 1, i + 2);
    const x0 = out[i0 * 2]!;
    const y0 = out[i0 * 2 + 1]!;
    const x1 = out[i1 * 2]!;
    const y1 = out[i1 * 2 + 1]!;
    const x2 = out[i2 * 2]!;
    const y2 = out[i2 * 2 + 1]!;
    const x3 = out[i3 * 2]!;
    const y3 = out[i3 * 2 + 1]!;
    builder.cubicTo(
      x1 + (x2 - x0) * sFactor,
      y1 + (y2 - y0) * sFactor,
      x2 - (x3 - x1) * sFactor,
      y2 - (y3 - y1) * sFactor,
      x2,
      y2,
    );
  }
}

function emitWobblyDot(
  builder: OpBufferBuilder,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  roughness: number,
  prng: PRNGHandle,
): void {
  const perim = ramanujanPerimeter(rx, ry);
  const steps = Math.max(8, Math.min(24, Math.ceil(perim / 6)));
  const seed = (prng.next() * 0xffffffff) | 0;
  const amp = Math.min(Math.min(rx, ry) * 0.2, 0.9 * roughness);
  const pts = new Float64Array(steps * 2);
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    const th = t * TWO_PI;
    const w = periodicFbm1D(t, 3, seed) * amp;
    pts[i * 2] = cx + (rx + w) * Math.cos(th);
    pts[i * 2 + 1] = cy + (ry + w) * Math.sin(th);
  }
  emitCatmullRomPacked(builder, pts, true, 0);
}

/**
 * xkcd-inspired single clean wavy stroke rendering style.
 * Displaces arc-length-resampled curves along normals using 2-octave smooth gradient noise,
 * rendered with round caps/joins. Collapses to exact normal geometry at roughness <= 0.
 */
export const wobblyStyle: RenderStyle = {
  name: 'wobbly',

  renderOutline(shape: CanonicalShape, ctx: StyleRenderContext): DrawLayer[] {
    const roughness = ctx.options.roughness;
    if (roughness <= 0) {
      return normalStyle.renderOutline(shape, ctx);
    }

    const wavelength = ctx.options.styleOptions.wavelength ?? 32;
    const preserveVertices = ctx.options.preserveVertices;
    const builder = new OpBufferBuilder(32, 128);
    const cornerOffsets = new Map<string, [number, number]>();

    const subpaths = shape.subpaths;
    for (let s = 0; s < subpaths.length; s++) {
      const sp = subpaths[s]!;
      const flat = flattenSubpath(sp, 0.5);
      const spans = splitAtSharpCorners(flat, sp.closed);
      for (let i = 0; i < spans.length; i++) {
        const span = spans[i]!;
        emitWobblySpan(
          builder,
          span.pts,
          span.closed,
          roughness,
          wavelength,
          preserveVertices,
          1.0,
          ctx.prng,
          cornerOffsets,
        );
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
          width: ctx.width,
          lineCap: 'round',
          lineJoin: 'round',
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

    const wavelength = ctx.options.styleOptions.wavelength ?? 32;
    const preserveVertices = ctx.options.preserveVertices;
    const fillBuilder = new OpBufferBuilder(32, 128);
    const strokeBuilder = new OpBufferBuilder(64, 256);

    for (let i = 0; i < primitives.length; i++) {
      const p = primitives[i]!;
      switch (p.kind) {
        case 'region': {
          const cornerOffsets = new Map<string, [number, number]>();
          for (let s = 0; s < p.subpaths.length; s++) {
            const sp = p.subpaths[s]!;
            const flat = flattenSubpath(sp, 0.6);
            const spans = splitAtSharpCorners(flat, true);
            if (spans.length === 1 && spans[0]!.closed) {
              emitWobblySpan(
                fillBuilder,
                spans[0]!.pts,
                true,
                roughness,
                wavelength,
                preserveVertices,
                0.65,
                ctx.prng,
                cornerOffsets,
              );
            } else if (spans.length > 0) {
              let started = false;
              for (let k = 0; k < spans.length; k++) {
                const beforeOps = fillBuilder.opCount;
                emitWobblySpan(
                  fillBuilder,
                  spans[k]!.pts,
                  false,
                  roughness,
                  wavelength,
                  preserveVertices,
                  0.65,
                  ctx.prng,
                  cornerOffsets,
                  started,
                );
                if (fillBuilder.opCount > beforeOps) {
                  started = true;
                }
              }
              if (started) {
                fillBuilder.closePath();
              }
            }
          }
          break;
        }
        case 'line': {
          LINE_PTS_BUF[0] = p.x1;
          LINE_PTS_BUF[1] = p.y1;
          LINE_PTS_BUF[2] = p.x2;
          LINE_PTS_BUF[3] = p.y2;
          emitWobblySpan(strokeBuilder, LINE_PTS_BUF, false, roughness, wavelength, preserveVertices, 0.85, ctx.prng);
          break;
        }
        case 'polyline': {
          const spans = splitAtSharpCorners(p.points, p.closed);
          const cornerOffsets = new Map<string, [number, number]>();
          for (let k = 0; k < spans.length; k++) {
            const span = spans[k]!;
            emitWobblySpan(
              strokeBuilder,
              span.pts,
              span.closed,
              roughness,
              wavelength,
              preserveVertices,
              0.8,
              ctx.prng,
              cornerOffsets,
            );
          }
          break;
        }
        case 'ellipse': {
          if (p.filled) {
            emitWobblyDot(fillBuilder, p.cx, p.cy, p.rx, p.ry, roughness, ctx.prng);
          } else {
            const perim = ramanujanPerimeter(p.rx, p.ry);
            const steps = Math.max(16, Math.min(64, Math.ceil(perim / 10)));
            const pts = new Float64Array(steps * 2);
            for (let k = 0; k < steps; k++) {
              const th = (k / steps) * TWO_PI;
              pts[k * 2] = p.cx + p.rx * Math.cos(th);
              pts[k * 2 + 1] = p.cy + p.ry * Math.sin(th);
            }
            emitWobblySpan(strokeBuilder, pts, true, roughness, wavelength, preserveVertices, 1.0, ctx.prng);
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
          width: ctx.width,
          lineCap: 'round',
          lineJoin: 'round',
          ...(ctx.dash ? { dash: ctx.dash } : {}),
          ...(ctx.dashOffset !== undefined ? { dashOffset: ctx.dashOffset } : {}),
        },
      });
    }
    return layers;
  },
};

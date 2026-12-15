import {
  CanonicalShape,
  DrawLayer,
  FillPrimitive,
  PRNGHandle,
  RenderStyle,
  StyleRenderContext,
} from '../core/types.js';
import { OpBufferBuilder } from '../core/op-buffer.js';
import { clamp, HALF_PI, ramanujanPerimeter, TWO_PI } from '../core/geometry.js';
import { flattenSubpath } from '../core/flatten.js';
import { fbm1D, periodicFbm1D } from './noise.js';

const SHARP_CORNER_COS = Math.cos((45 * Math.PI) / 180);
const FAST_MARKER_CONTOUR = new Float64Array(24);

/**
 * Emit a closed polygon contour as C1-continuous quadratic midpoint Beziers (OpCode.QUAD).
 */
function emitClosedMidpointQuads(builder: OpBufferBuilder, pts: ArrayLike<number>): void {
  const n = pts.length >> 1;
  if (n < 3) {
    return;
  }
  const lastX = pts[(n - 1) * 2]!;
  const lastY = pts[(n - 1) * 2 + 1]!;
  const firstX = pts[0]!;
  const firstY = pts[1]!;
  const startMx = (lastX + firstX) * 0.5;
  const startMy = (lastY + firstY) * 0.5;

  builder.moveTo(startMx, startMy);
  for (let i = 0; i < n; i++) {
    const cx = pts[i * 2]!;
    const cy = pts[i * 2 + 1]!;
    const next = (i + 1) % n;
    const mx = (cx + pts[next * 2]!) * 0.5;
    const my = (cy + pts[next * 2 + 1]!) * 0.5;
    builder.quadTo(cx, cy, mx, my);
  }
  builder.closePath();
}

/**
 * Remove near-duplicate consecutive vertices from a flat polyline.
 */
function dedupePolyline(pts: Float64Array, closed: boolean): Float64Array {
  const n = pts.length >> 1;
  if (n < 2) {
    return pts;
  }
  const out: number[] = [pts[0]!, pts[1]!];
  for (let i = 1; i < n; i++) {
    const x = pts[i * 2]!;
    const y = pts[i * 2 + 1]!;
    const dx = x - out[out.length - 2]!;
    const dy = y - out[out.length - 1]!;
    if (dx * dx + dy * dy > 1e-6) {
      out.push(x, y);
    }
  }
  if (closed && out.length >= 6) {
    const dx = out[out.length - 2]! - out[0]!;
    const dy = out[out.length - 1]! - out[1]!;
    if (dx * dx + dy * dy <= 1e-6) {
      out.length -= 2;
    }
  }
  return Float64Array.from(out);
}

/**
 * Split a flattened polyline by a dash pattern [on, off, ...] so each dash becomes
 * an individual variable-width marker stroke.
 */
function splitByDash(
  pts: Float64Array,
  closed: boolean,
  dash: readonly number[],
  dashOffset: number,
): Float64Array[] {
  const cleanDash: number[] = [];
  let patternSum = 0;
  for (let i = 0; i < dash.length; i++) {
    const v = Math.max(0, dash[i]!);
    cleanDash.push(v);
    patternSum += v;
  }
  if (cleanDash.length === 0 || patternSum <= 1e-6) {
    return [pts];
  }
  if (cleanDash.length % 2 === 1) {
    // Canvas2D spec: odd dash arrays are duplicated
    const origLen = cleanDash.length;
    for (let i = 0; i < origLen; i++) {
      cleanDash.push(cleanDash[i]!);
      patternSum += cleanDash[i]!;
    }
  }

  const n = pts.length >> 1;
  if (n < 2) {
    return [];
  }
  const segCount = closed ? n : n - 1;
  let offset = ((dashOffset % patternSum) + patternSum) % patternSum;
  let dashIdx = 0;
  while (offset >= cleanDash[dashIdx]!) {
    offset -= cleanDash[dashIdx]!;
    dashIdx = (dashIdx + 1) % cleanDash.length;
  }
  let remaining = cleanDash[dashIdx]! - offset;
  let drawing = (dashIdx & 1) === 0;

  const pieces: Float64Array[] = [];
  let cur: number[] = [];

  for (let s = 0; s < segCount; s++) {
    const i1 = s;
    const i2 = (s + 1) % n;
    let x1 = pts[i1 * 2]!;
    let y1 = pts[i1 * 2 + 1]!;
    const x2 = pts[i2 * 2]!;
    const y2 = pts[i2 * 2 + 1]!;
    let segRem = Math.hypot(x2 - x1, y2 - y1);
    if (segRem < 1e-6) {
      continue;
    }
    const ux = (x2 - x1) / segRem;
    const uy = (y2 - y1) / segRem;

    while (segRem > 1e-6) {
      const step = Math.min(segRem, remaining);
      const nx = x1 + ux * step;
      const ny = y1 + uy * step;
      if (drawing) {
        if (cur.length === 0) {
          cur.push(x1, y1);
        }
        cur.push(nx, ny);
      }
      x1 = nx;
      y1 = ny;
      segRem -= step;
      remaining -= step;

      if (remaining <= 1e-6) {
        if (drawing && cur.length >= 4) {
          pieces.push(Float64Array.from(cur));
          cur = [];
        }
        dashIdx = (dashIdx + 1) % cleanDash.length;
        drawing = (dashIdx & 1) === 0;
        remaining = cleanDash[dashIdx]!;
      }
    }
  }
  if (drawing && cur.length >= 4) {
    pieces.push(Float64Array.from(cur));
  }
  return pieces;
}

/**
 * Resample polyline for smooth marker pressure & centerline modulation while strictly preserving
 * every sharp corner vertex so geometric corners (rectangles, stars, pie wedges) remain crisp.
 */
function prepareMarkerSpine(
  rawPts: Float64Array,
  closed: boolean,
  roughness: number,
  preserveVertices: boolean,
  prng: PRNGHandle,
): { pts: Float64Array; cumLen: Float64Array; totalLen: number; isCorner: Uint8Array } {
  const base = dedupePolyline(rawPts, closed);
  const n = base.length >> 1;
  if (n < 2) {
    return { pts: base, cumLen: new Float64Array(0), totalLen: 0, isCorner: new Uint8Array(0) };
  }

  // Detect sharp corners on original vertices
  const origCorner = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) {
      origCorner[i] = 1;
      continue;
    }
    const prev = (i - 1 + n) % n;
    const next = (i + 1) % n;
    const dx1 = base[i * 2]! - base[prev * 2]!;
    const dy1 = base[i * 2 + 1]! - base[prev * 2 + 1]!;
    const dx2 = base[next * 2]! - base[i * 2]!;
    const dy2 = base[next * 2 + 1]! - base[i * 2 + 1]!;
    const l1 = Math.hypot(dx1, dy1);
    const l2 = Math.hypot(dx2, dy2);
    if (l1 > 1e-6 && l2 > 1e-6) {
      const dot = (dx1 * dx2 + dy1 * dy2) / (l1 * l2);
      if (dot < SHARP_CORNER_COS) {
        origCorner[i] = 1;
      }
    }
  }

  // Subdivide long segments so pressure & drift vary smoothly along straight edges too
  const maxStep = 14;
  const subPts: number[] = [];
  const subCorner: number[] = [];
  const segCount = closed ? n : n - 1;

  for (let i = 0; i < segCount; i++) {
    const i2 = (i + 1) % n;
    const x1 = base[i * 2]!;
    const y1 = base[i * 2 + 1]!;
    const x2 = base[i2 * 2]!;
    const y2 = base[i2 * 2 + 1]!;
    const len = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(1, Math.ceil(len / maxStep));

    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      subPts.push(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t);
      subCorner.push(k === 0 ? origCorner[i]! : 0);
    }
  }
  if (!closed) {
    subPts.push(base[(n - 1) * 2]!, base[(n - 1) * 2 + 1]!);
    subCorner.push(origCorner[n - 1]!);
  }

  const m = subPts.length >> 1;
  const pts = Float64Array.from(subPts);
  const isCorner = Uint8Array.from(subCorner);

  // Compute cumulative arc length
  const finalSegs = closed ? m : m - 1;
  const cumLen = new Float64Array(finalSegs + 1);
  let totalLen = 0;
  for (let i = 0; i < finalSegs; i++) {
    const i2 = (i + 1) % m;
    totalLen += Math.hypot(pts[i2 * 2]! - pts[i * 2]!, pts[i2 * 2 + 1]! - pts[i * 2 + 1]!);
    cumLen[i + 1] = totalLen;
  }

  // Apply low-frequency lateral centerline drift strictly when roughness > 0
  if (roughness > 0 && totalLen > 1e-4) {
    const driftAmp = roughness * 1.35 * (totalLen / (totalLen + 60));
    const wl = 56;
    const driftSeed = (prng.next() * 0xffffffff) | 0;
    const driftOffset = prng.range(0, 1000);
    const cycles = Math.max(2, Math.round(totalLen / wl));

    // Compute smooth per-vertex normals before displacing
    const displaced = new Float64Array(pts.length);
    for (let i = 0; i < m; i++) {
      const s = cumLen[i]!;
      const px = pts[i * 2]!;
      const py = pts[i * 2 + 1]!;

      if (preserveVertices && isCorner[i]) {
        displaced[i * 2] = px;
        displaced[i * 2 + 1] = py;
        continue;
      }

      const prev = closed ? (i - 1 + m) % m : Math.max(0, i - 1);
      const next = closed ? (i + 1) % m : Math.min(m - 1, i + 1);
      const tx = pts[next * 2]! - pts[prev * 2]!;
      const ty = pts[next * 2 + 1]! - pts[prev * 2 + 1]!;
      const tLen = Math.hypot(tx, ty);
      if (tLen < 1e-6) {
        displaced[i * 2] = px;
        displaced[i * 2 + 1] = py;
        continue;
      }
      const nx = -ty / tLen;
      const ny = tx / tLen;

      let nVal: number;
      if (closed) {
        nVal = periodicFbm1D(s / totalLen, cycles, driftSeed);
      } else {
        nVal = fbm1D(s / wl + driftOffset, driftSeed);
      }

      // Slightly dampen drift at sharp corners so corners remain crisp yet organic
      const cornerFactor = isCorner[i] ? 0.45 : 1.0;
      const d = nVal * driftAmp * cornerFactor;
      displaced[i * 2] = px + nx * d;
      displaced[i * 2 + 1] = py + ny * d;
    }

    // Optional subtle start/end overshoot on open strokes when roughness > 0 and !preserveVertices
    if (!closed && !preserveVertices && m >= 2) {
      const overshoot = roughness * 1.1 * (totalLen / (totalLen + 80));
      const os1 = prng.range(-0.2, 0.7) * overshoot;
      const os2 = prng.range(-0.2, 0.7) * overshoot;
      const dx0 = displaced[2]! - displaced[0]!;
      const dy0 = displaced[3]! - displaced[1]!;
      const l0 = Math.hypot(dx0, dy0);
      if (l0 > 1e-6) {
        displaced[0] = displaced[0]! - (dx0 / l0) * os1;
        displaced[1] = displaced[1]! - (dy0 / l0) * os1;
      }
      const last = (m - 1) * 2;
      const dxE = displaced[last]! - displaced[last - 2]!;
      const dyE = displaced[last + 1]! - displaced[last - 1]!;
      const lE = Math.hypot(dxE, dyE);
      if (lE > 1e-6) {
        displaced[last] = displaced[last]! + (dxE / lE) * os2;
        displaced[last + 1] = displaced[last + 1]! + (dyE / lE) * os2;
      }
    }

    return { pts: displaced, cumLen, totalLen, isCorner };
  }

  return { pts, cumLen, totalLen, isCorner };
}

function appendArcPoints(
  out: number[],
  cx: number,
  cy: number,
  n1x: number,
  n1y: number,
  n2x: number,
  n2y: number,
  radius: number,
  steps: number,
): void {
  const a1 = Math.atan2(n1y, n1x);
  const a2 = Math.atan2(n2y, n2x);
  let delta = a2 - a1;
  while (delta > Math.PI) delta -= TWO_PI;
  while (delta < -Math.PI) delta += TWO_PI;

  for (let k = 0; k <= steps; k++) {
    const a = a1 + (delta * k) / steps;
    out.push(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
  }
}

function appendInnerMiterOrBevel(
  out: number[],
  px: number,
  py: number,
  tInX: number,
  tInY: number,
  tOutX: number,
  tOutY: number,
  nInX: number,
  nInY: number,
  nOutX: number,
  nOutY: number,
  radius: number,
  maxMiterDist: number,
): void {
  // Solve intersection of inner offset rays:
  // (P + nIn*r) + t * tIn = (P + nOut*r) + u * tOut
  const denom = tInX * tOutY - tInY * tOutX;
  if (Math.abs(denom) > 1e-5) {
    const rx = (nOutX - nInX) * radius;
    const ry = (nOutY - nInY) * radius;
    const t = (rx * tOutY - ry * tOutX) / denom;
    const ix = px + nInX * radius + t * tInX;
    const iy = py + nInY * radius + t * tInY;
    const distFromP = Math.hypot(ix - px, iy - py);
    if (distFromP <= Math.max(radius * 1.15, maxMiterDist)) {
      out.push(ix, iy);
      return;
    }
  }
  // Safe clamped bevel fallback (prevents any inner bowtie or spike on acute corners)
  const avgX = nInX + nOutX;
  const avgY = nInY + nOutY;
  const avgLen = Math.hypot(avgX, avgY);
  if (avgLen > 1e-6) {
    const d = Math.min(radius, maxMiterDist * 0.65);
    out.push(px + (avgX / avgLen) * d, py + (avgY / avgLen) * d);
  } else {
    out.push(px + nInX * radius, py + nInY * radius);
  }
}

/**
 * Generate variable-width pressure-sensitive marker contour(s) from a single polyline spine.
 */
function emitMarkerPolyline(
  builder: OpBufferBuilder,
  rawPts: Float64Array,
  closed: boolean,
  width: number,
  roughness: number,
  thinning: number,
  taperStartOpt: number | boolean,
  taperEndOpt: number | boolean,
  preserveVertices: boolean,
  prng: PRNGHandle,
): void {
  const { pts, cumLen, totalLen } = prepareMarkerSpine(rawPts, closed, roughness, preserveVertices, prng);
  const n = pts.length >> 1;
  if (n < 2 || totalLen < 1e-4) {
    return;
  }

  const baseR = Math.max(0.35, width * 0.5);
  const thin = clamp(thinning, 0, 0.85);

  // Resolve start/end taper lengths for open strokes (closed shapes have seamless continuous width)
  const resolveTaper = (opt: number | boolean, asym: number): number => {
    if (closed || opt === false) return 0;
    const baseTaper = typeof opt === 'number' ? Math.max(0, opt) : Math.min(totalLen * 0.25, Math.max(8, width * 3.5));
    return baseTaper * asym;
  };
  const taperStart = resolveTaper(taperStartOpt, roughness > 0 ? prng.range(0.75, 1.25) : 1);
  const taperEnd = resolveTaper(taperEndOpt, roughness > 0 ? prng.range(0.75, 1.25) : 1);

  const pressSeed = (prng.next() * 0xffffffff) | 0;
  const edgeSeed = (prng.next() * 0xffffffff) | 0;
  const edgeSeedR = (edgeSeed ^ 0x517cc1b7) | 0;
  const pressOffset = prng.range(0, 1000);
  const pressCycles = Math.max(2, Math.round(totalLen / 48));
  const edgeCycles = Math.max(4, Math.round(totalLen / 14));
  const edgeTextureAmp = roughness > 1.2 ? Math.min(0.16, (roughness - 1.2) * 0.08) : 0;

  // Precompute segment unit tangents & lengths
  const segCount = closed ? n : n - 1;
  const segTx = new Float64Array(segCount);
  const segTy = new Float64Array(segCount);
  const segLen = new Float64Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const i2 = (i + 1) % n;
    const dx = pts[i2 * 2]! - pts[i * 2]!;
    const dy = pts[i2 * 2 + 1]! - pts[i * 2 + 1]!;
    const l = Math.hypot(dx, dy);
    segLen[i] = l;
    if (l > 1e-9) {
      segTx[i] = dx / l;
      segTy[i] = dy / l;
    } else {
      segTx[i] = 1;
      segTy[i] = 0;
    }
  }

  // Compute left & right radii per vertex
  const leftR = new Float64Array(n);
  const rightR = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const s = cumLen[i]!;
    const u = s / totalLen;

    // Curvature estimate for subtle marker pooling/thinning
    let curv = 0;
    if (closed || (i > 0 && i < n - 1)) {
      const sIn = (i - 1 + segCount) % segCount;
      const sOut = i % segCount;
      const dot = clamp(segTx[sIn]! * segTx[sOut]! + segTy[sIn]! * segTy[sOut]!, -1, 1);
      curv = 1 - dot; // 0 = straight, 1 = 90 deg corner
    }

    // Deterministic smooth pressure envelope (wobble-free even at roughness === 0!)
    let pressure: number;
    if (closed) {
      // Smooth periodic calligraphic pressure variation
      const nibWave = Math.sin(u * TWO_PI + 0.55) * 0.22 + Math.cos(u * TWO_PI * 2 - 0.3) * 0.08;
      pressure = 1 + thin * (nibWave + Math.min(0.18, curv * 0.22));
    } else {
      // Slight belly in the mid-stroke, natural lift at ends
      const arch = Math.sin(u * Math.PI);
      pressure = 1 + thin * ((arch - 0.5) * 0.38 + Math.min(0.16, curv * 0.2));
    }

    // Organic hand pressure fluctuation when roughness > 0
    if (roughness > 0) {
      const pNoise = closed
        ? periodicFbm1D(u, pressCycles, pressSeed)
        : fbm1D(s / 44 + pressOffset, pressSeed);
      pressure += pNoise * Math.min(0.45, roughness * (0.16 + thin * 0.25));
    }

    // Apply open start/end taper smoothly (cosine ease)
    let taperFactor = 1;
    if (!closed) {
      if (taperStart > 1e-6 && s < taperStart) {
        const t = s / taperStart;
        taperFactor *= 0.12 + 0.88 * Math.sin(t * HALF_PI);
      }
      const distEnd = totalLen - s;
      if (taperEnd > 1e-6 && distEnd < taperEnd) {
        const t = distEnd / taperEnd;
        taperFactor *= 0.12 + 0.88 * Math.sin(t * HALF_PI);
      }
    }

    const r = Math.max(0.15, baseR * clamp(pressure, 0.3, 1.55) * taperFactor);

    if (edgeTextureAmp > 0) {
      const eL = (closed
        ? periodicFbm1D(u, edgeCycles, edgeSeed)
        : fbm1D(s / 14 + pressOffset * 0.5, edgeSeed)) * edgeTextureAmp;
      const eR = (closed
        ? periodicFbm1D(u, edgeCycles, edgeSeedR)
        : fbm1D(s / 14 + pressOffset * 0.5 + 31.7, edgeSeedR)) * edgeTextureAmp;
      leftR[i] = Math.max(0.12, r * (1 + eL));
      rightR[i] = Math.max(0.12, r * (1 + eR));
    } else {
      leftR[i] = r;
      rightR[i] = r;
    }
  }

  // Offset spine into left (+N) and right (-N) rails with rounded outer arcs & clamped inner miters
  const leftPts: number[] = [];
  const rightPts: number[] = [];

  for (let i = 0; i < n; i++) {
    const px = pts[i * 2]!;
    const py = pts[i * 2 + 1]!;
    const rL = leftR[i]!;
    const rR = rightR[i]!;

    if (!closed && i === 0) {
      const nx = -segTy[0]!;
      const ny = segTx[0]!;
      leftPts.push(px + nx * rL, py + ny * rL);
      rightPts.push(px - nx * rR, py - ny * rR);
      continue;
    }
    if (!closed && i === n - 1) {
      const lastSeg = segCount - 1;
      const nx = -segTy[lastSeg]!;
      const ny = segTx[lastSeg]!;
      leftPts.push(px + nx * rL, py + ny * rL);
      rightPts.push(px - nx * rR, py - ny * rR);
      continue;
    }

    const sIn = (i - 1 + segCount) % segCount;
    const sOut = i % segCount;
    const tInX = segTx[sIn]!;
    const tInY = segTy[sIn]!;
    const tOutX = segTx[sOut]!;
    const tOutY = segTy[sOut]!;

    const nInX = -tInY;
    const nInY = tInX;
    const nOutX = -tOutY;
    const nOutY = tOutX;

    const dot = tInX * tOutX + tInY * tOutY;

    if (dot >= SHARP_CORNER_COS) {
      // Smooth join
      const bx = nInX + nOutX;
      const by = nInY + nOutY;
      const bLen = Math.hypot(bx, by);
      if (bLen > 1e-6) {
        const ux = bx / bLen;
        const uy = by / bLen;
        const cosHalf = Math.max(0.7, ux * nOutX + uy * nOutY);
        const miterScale = Math.min(1.4, 1 / cosHalf);
        leftPts.push(px + ux * rL * miterScale, py + uy * rL * miterScale);
        rightPts.push(px - ux * rR * miterScale, py - uy * rR * miterScale);
      } else {
        leftPts.push(px + nOutX * rL, py + nOutY * rL);
        rightPts.push(px - nOutX * rR, py - nOutY * rR);
      }
    } else {
      // Sharp corner: rounded circular arc on OUTER side, clamped miter/bevel on INNER side
      const cross = tInX * tOutY - tInY * tOutX;
      const maxInner = Math.min(segLen[sIn]!, segLen[sOut]!) * 0.8;

      if (cross > 0) {
        // +N (left) is INNER, -N (right) is OUTER
        appendInnerMiterOrBevel(leftPts, px, py, tInX, tInY, tOutX, tOutY, nInX, nInY, nOutX, nOutY, rL, maxInner);
        appendArcPoints(rightPts, px, py, -nInX, -nInY, -nOutX, -nOutY, rR, 3);
      } else {
        // +N (left) is OUTER, -N (right) is INNER
        appendArcPoints(leftPts, px, py, nInX, nInY, nOutX, nOutY, rL, 3);
        appendInnerMiterOrBevel(rightPts, px, py, tInX, tInY, tOutX, tOutY, -nInX, -nInY, -nOutX, -nOutY, rR, maxInner);
      }
    }
  }

  if (closed) {
    // Emit two opposing-winding closed loops (outer + reversed inner) -> exact hollow ring under nonzero!
    emitClosedMidpointQuads(builder, leftPts);
    const revRight: number[] = new Array(rightPts.length);
    const rn = rightPts.length >> 1;
    for (let i = 0; i < rn; i++) {
      const src = (rn - 1 - i) * 2;
      revRight[i * 2] = rightPts[src]!;
      revRight[i * 2 + 1] = rightPts[src + 1]!;
    }
    emitClosedMidpointQuads(builder, revRight);
    return;
  }

  // Open stroke: stitch left rail -> end cap -> reversed right rail -> start cap into one closed contour
  const contour: number[] = [];
  for (let i = 0; i < leftPts.length; i++) {
    contour.push(leftPts[i]!);
  }

  // End cap
  const ex = pts[(n - 1) * 2]!;
  const ey = pts[(n - 1) * 2 + 1]!;
  const lastSeg = segCount - 1;
  const endTx = segTx[lastSeg]!;
  const endTy = segTy[lastSeg]!;
  const endR = (leftR[n - 1]! + rightR[n - 1]!) * 0.5;
  if (taperEnd > 1e-6) {
    contour.push(ex + endTx * endR * 1.1, ey + endTy * endR * 1.1);
  } else {
    // Rounded semicircular nib cap
    const nEx = -endTy;
    const nEy = endTx;
    contour.push(
      ex + (nEx * 0.707 + endTx * 0.707) * endR,
      ey + (nEy * 0.707 + endTy * 0.707) * endR,
      ex + endTx * endR,
      ey + endTy * endR,
      ex + (-nEx * 0.707 + endTx * 0.707) * endR,
      ey + (-nEy * 0.707 + endTy * 0.707) * endR,
    );
  }

  // Reversed right rail
  const rn = rightPts.length >> 1;
  for (let i = rn - 1; i >= 0; i--) {
    contour.push(rightPts[i * 2]!, rightPts[i * 2 + 1]!);
  }

  // Start cap
  const sx = pts[0]!;
  const sy = pts[1]!;
  const startTx = segTx[0]!;
  const startTy = segTy[0]!;
  const startR = (leftR[0]! + rightR[0]!) * 0.5;
  if (taperStart > 1e-6) {
    contour.push(sx - startTx * startR * 1.1, sy - startTy * startR * 1.1);
  } else {
    const nSx = -startTy;
    const nSy = startTx;
    contour.push(
      sx + (-nSx * 0.707 - startTx * 0.707) * startR,
      sy + (-nSy * 0.707 - startTy * 0.707) * startR,
      sx - startTx * startR,
      sy - startTy * startR,
      sx + (nSx * 0.707 - startTx * 0.707) * startR,
      sy + (nSy * 0.707 - startTy * 0.707) * startR,
    );
  }

  emitClosedMidpointQuads(builder, contour);
}

/**
 * Optimized 5-sample tapered ink builder for pattern-fill lines (hachure, cross-hatch, dashed)
 * so densely hatched marker shapes remain 60fps-fast with zero per-line allocations.
 */
function emitFastMarkerLine(
  builder: OpBufferBuilder,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  width: number,
  roughness: number,
  thinning: number,
  prng: PRNGHandle,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1e-5) {
    return;
  }
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const baseR = Math.max(0.25, width * 0.5);
  const thin = clamp(thinning, 0, 0.85);
  const bowAmp = roughness > 0 ? roughness * 0.9 * (len / (len + 50)) : 0;
  const bow = bowAmp > 0 ? prng.signed(bowAmp) : 0;
  const pShift = roughness > 0 ? prng.signed(0.18 * roughness) : 0;

  const r0 = baseR * Math.max(0.2, 0.55 - thin * 0.25);
  const r1 = baseR * clamp(1.0 + thin * 0.15 + pShift, 0.4, 1.45);
  const r2 = baseR * clamp(1.05 + thin * 0.2 - pShift * 0.5, 0.4, 1.5);
  const r3 = baseR * clamp(0.95 + thin * 0.1 + pShift * 0.6, 0.4, 1.45);
  const r4 = baseR * Math.max(0.2, 0.5 - thin * 0.25);

  const p1x = x1 + dx * 0.25 + nx * (bow * 0.7);
  const p1y = y1 + dy * 0.25 + ny * (bow * 0.7);
  const p2x = x1 + dx * 0.5 + nx * bow;
  const p2y = y1 + dy * 0.5 + ny * bow;
  const p3x = x1 + dx * 0.75 + nx * (bow * 0.7);
  const p3y = y1 + dy * 0.75 + ny * (bow * 0.7);

  // 12-point tapered lozenge outline emitted directly as C1 midpoint quads (zero per-line allocation)
  const c = FAST_MARKER_CONTOUR;
  c[0] = x1 - ux * r0; c[1] = y1 - uy * r0;
  c[2] = x1 + nx * r0; c[3] = y1 + ny * r0;
  c[4] = p1x + nx * r1; c[5] = p1y + ny * r1;
  c[6] = p2x + nx * r2; c[7] = p2y + ny * r2;
  c[8] = p3x + nx * r3; c[9] = p3y + ny * r3;
  c[10] = x2 + nx * r4; c[11] = y2 + ny * r4;
  c[12] = x2 + ux * r4; c[13] = y2 + uy * r4;
  c[14] = x2 - nx * r4; c[15] = y2 - ny * r4;
  c[16] = p3x - nx * r3; c[17] = p3y - ny * r3;
  c[18] = p2x - nx * r2; c[19] = p2y - ny * r2;
  c[20] = p1x - nx * r1; c[21] = p1y - ny * r1;
  c[22] = x1 - nx * r0; c[23] = y1 - ny * r0;
  emitClosedMidpointQuads(builder, c);
}

function emitMarkerDot(
  builder: OpBufferBuilder,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  roughness: number,
  thinning: number,
  prng: PRNGHandle,
): void {
  const perim = ramanujanPerimeter(rx, ry);
  const steps = Math.max(8, Math.min(20, Math.ceil(perim / 6)));
  const squash = 1 + (roughness > 0 ? prng.signed(0.12 * clamp(roughness, 0, 1.5)) : 0) + thinning * 0.08;
  const tilt = roughness > 0 ? prng.next() * Math.PI : 0.4;
  const cosA = Math.cos(tilt);
  const sinA = Math.sin(tilt);
  const seed = (prng.next() * 0xffffffff) | 0;
  const wobble = roughness > 0 ? Math.min(Math.min(rx, ry) * 0.14, 0.5 * roughness) : 0;

  const contour: number[] = new Array(steps * 2);
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    const th = t * TWO_PI;
    const n = wobble > 0 ? periodicFbm1D(t, 3, seed) * wobble : 0;
    const lx = (rx * squash + n) * Math.cos(th);
    const ly = (ry / squash + n) * Math.sin(th);
    contour[i * 2] = cx + lx * cosA - ly * sinA;
    contour[i * 2 + 1] = cy + lx * sinA + ly * cosA;
  }
  emitClosedMidpointQuads(builder, contour);
}

/**
 * Pressure-sensitive variable-width inked marker rendering style.
 * Always emits filled closed contours (mode: 'fill', fillRule: 'nonzero') using C1 quadratic
 * midpoint Beziers with rounded outer corner arcs and clamped inner miters.
 * At roughness === 0, produces a crisp wobble-free variable-width marker stroke.
 */
export const markerStyle: RenderStyle = {
  name: 'marker',

  renderOutline(shape: CanonicalShape, ctx: StyleRenderContext): DrawLayer[] {
    const subpaths = shape.subpaths;
    if (subpaths.length === 0) {
      return [];
    }

    const roughness = ctx.options.roughness;
    const thinning = ctx.options.styleOptions.thinning ?? 0.35;
    const taperStart = ctx.options.styleOptions.taperStart ?? true;
    const taperEnd = ctx.options.styleOptions.taperEnd ?? true;
    const preserveVertices = ctx.options.preserveVertices;
    // Scale marker visual width slightly so default strokeWidth=1 reads clearly as an inked nib
    const width = Math.max(0.75, ctx.width * 1.15);

    const builder = new OpBufferBuilder(64, 256);

    for (let s = 0; s < subpaths.length; s++) {
      const sp = subpaths[s]!;
      const flat = flattenSubpath(sp, 0.45);
      if (flat.length < 4) {
        continue;
      }

      if (ctx.dash && ctx.dash.length > 0) {
        const dashes = splitByDash(flat, sp.closed, ctx.dash, ctx.dashOffset ?? 0);
        for (let d = 0; d < dashes.length; d++) {
          emitMarkerPolyline(
            builder,
            dashes[d]!,
            false,
            width,
            roughness,
            thinning,
            taperStart,
            taperEnd,
            preserveVertices,
            ctx.prng,
          );
        }
      } else {
        emitMarkerPolyline(
          builder,
          flat,
          sp.closed,
          width,
          roughness,
          thinning,
          taperStart,
          taperEnd,
          preserveVertices,
          ctx.prng,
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
        mode: 'fill',
        ops: built.ops,
        coords: built.coords,
        style: {
          color: ctx.color,
          fillRule: 'nonzero',
        },
      },
    ];
  },

  renderFill(primitives: readonly FillPrimitive[], ctx: StyleRenderContext): DrawLayer[] {
    if (primitives.length === 0) {
      return [];
    }

    const roughness = ctx.options.roughness;
    const thinning = ctx.options.styleOptions.thinning ?? 0.35;
    const preserveVertices = ctx.options.preserveVertices;
    const width = Math.max(0.6, ctx.width * 1.15);

    const regionBuilder = new OpBufferBuilder(32, 128);
    const inkBuilder = new OpBufferBuilder(64, 256);

    for (let i = 0; i < primitives.length; i++) {
      const p = primitives[i]!;
      switch (p.kind) {
        case 'region': {
          // Solid marker wash preserves fillRule ('nonzero' or 'evenodd')
          for (let s = 0; s < p.subpaths.length; s++) {
            const sp = p.subpaths[s]!;
            if (roughness <= 0) {
              regionBuilder.append(sp.ops, sp.coords);
            } else {
              const flat = flattenSubpath(sp, 0.5);
              const { pts } = prepareMarkerSpine(flat, true, roughness * 0.65, preserveVertices, ctx.prng);
              if (pts.length >= 6) {
                emitClosedMidpointQuads(regionBuilder, pts);
              }
            }
          }
          break;
        }
        case 'line': {
          emitFastMarkerLine(
            inkBuilder,
            p.x1,
            p.y1,
            p.x2,
            p.y2,
            width,
            roughness,
            thinning,
            ctx.prng,
          );
          break;
        }
        case 'polyline': {
          emitMarkerPolyline(
            inkBuilder,
            p.points,
            p.closed,
            width,
            roughness,
            thinning,
            true,
            true,
            preserveVertices,
            ctx.prng,
          );
          break;
        }
        case 'ellipse': {
          if (p.filled) {
            emitMarkerDot(inkBuilder, p.cx, p.cy, p.rx, p.ry, roughness, thinning, ctx.prng);
          } else {
            const perim = ramanujanPerimeter(p.rx, p.ry);
            const steps = Math.max(16, Math.min(64, Math.ceil(perim / 10)));
            const pts = new Float64Array(steps * 2);
            for (let k = 0; k < steps; k++) {
              const th = (k / steps) * TWO_PI;
              pts[k * 2] = p.cx + p.rx * Math.cos(th);
              pts[k * 2 + 1] = p.cy + p.ry * Math.sin(th);
            }
            emitMarkerPolyline(
              inkBuilder,
              pts,
              true,
              width,
              roughness,
              thinning,
              false,
              false,
              preserveVertices,
              ctx.prng,
            );
          }
          break;
        }
      }
    }

    const layers: DrawLayer[] = [];
    if (!regionBuilder.isEmpty) {
      const built = regionBuilder.build();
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
    if (!inkBuilder.isEmpty) {
      const built = inkBuilder.build();
      layers.push({
        role: ctx.role,
        mode: 'fill',
        ops: built.ops,
        coords: built.coords,
        style: {
          color: ctx.color,
          fillRule: 'nonzero',
        },
      });
    }
    return layers;
  },
};

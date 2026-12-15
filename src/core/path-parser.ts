import { CanonicalSubpath } from './types.js';
import { OpBufferBuilder } from './op-buffer.js';
import { clamp, HALF_PI, TWO_PI } from './geometry.js';

const EPS = 1e-9;

function isWhitespaceOrComma(code: number): boolean {
  return code <= 32 || code === 44; // space/tab/newline/ctrl or ','
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isCommandLetter(code: number): boolean {
  // M/m, L/l, H/h, V/v, C/c, S/s, Q/q, T/t, A/a, Z/z
  switch (code) {
    case 77: case 109: // M m
    case 76: case 108: // L l
    case 72: case 104: // H h
    case 86: case 118: // V v
    case 67: case 99:  // C c
    case 83: case 115: // S s
    case 81: case 113: // Q q
    case 84: case 116: // T t
    case 65: case 97:  // A a
    case 90: case 122: // Z z
      return true;
    default:
      return false;
  }
}

function canStartNumber(code: number): boolean {
  return isDigit(code) || code === 45 || code === 43 || code === 46; // 0-9, -, +, .
}

function vectorAngle(ux: number, uy: number, vx: number, vy: number): number {
  const dot = ux * vx + uy * vy;
  const len = Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
  if (len === 0) {
    return 0;
  }
  const cos = clamp(dot / len, -1, 1);
  const angle = Math.acos(cos);
  return ux * vy - uy * vx < 0 ? -angle : angle;
}

/**
 * W3C SVG 1.1/2.0 Appendix F.6.5/F.6.6 elliptical arc to cubic Bezier conversion.
 * Splits arcs into segments <= 90 deg for high accuracy.
 */
export function emitArcToCubics(
  builder: OpBufferBuilder,
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  angleDeg: number,
  largeArcFlag: number,
  sweepFlag: number,
  x2: number,
  y2: number,
): void {
  if (Math.abs(x1 - x2) < EPS && Math.abs(y1 - y2) < EPS) {
    return;
  }
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < EPS || ry < EPS) {
    builder.lineTo(x2, y2);
    return;
  }

  const phi = (angleDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  // Step 1: Compute (x1', y1')
  const dx2 = (x1 - x2) * 0.5;
  const dy2 = (y1 - y2) * 0.5;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  // Correct out-of-range radii
  const x1p2 = x1p * x1p;
  const y1p2 = y1p * y1p;
  let rx2 = rx * rx;
  let ry2 = ry * ry;
  const lambda = x1p2 / rx2 + y1p2 / ry2;
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
    rx2 = rx * rx;
    ry2 = ry * ry;
  }

  // Step 2: Compute (cx', cy')
  const num = Math.max(0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2);
  const den = rx2 * y1p2 + ry2 * x1p2;
  const coef = (largeArcFlag === sweepFlag ? -1 : 1) * Math.sqrt(den > 0 ? num / den : 0);
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;

  // Step 3: Compute (cx, cy)
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) * 0.5;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) * 0.5;

  // Step 4: Compute theta1 and dTheta
  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;

  const theta1 = vectorAngle(1, 0, ux, uy);
  let dTheta = vectorAngle(ux, uy, vx, vy);
  if (sweepFlag === 0 && dTheta > 0) {
    dTheta -= TWO_PI;
  } else if (sweepFlag === 1 && dTheta < 0) {
    dTheta += TWO_PI;
  }

  const segCount = Math.max(1, Math.ceil(Math.abs(dTheta) / HALF_PI));
  const delta = dTheta / segCount;
  const alpha = (4 / 3) * Math.tan(delta * 0.25);

  let a1 = theta1;
  let cos1 = Math.cos(a1);
  let sin1 = Math.sin(a1);

  for (let i = 0; i < segCount; i++) {
    const a2 = a1 + delta;
    const cos2 = Math.cos(a2);
    const sin2 = Math.sin(a2);

    const p1x = cos1 - alpha * sin1;
    const p1y = sin1 + alpha * cos1;
    const p2x = cos2 + alpha * sin2;
    const p2y = sin2 - alpha * cos2;

    const c1x = cx + cosPhi * (rx * p1x) - sinPhi * (ry * p1y);
    const c1y = cy + sinPhi * (rx * p1x) + cosPhi * (ry * p1y);
    const c2x = cx + cosPhi * (rx * p2x) - sinPhi * (ry * p2y);
    const c2y = cy + sinPhi * (rx * p2x) + cosPhi * (ry * p2y);

    const ex = i === segCount - 1 ? x2 : cx + cosPhi * (rx * cos2) - sinPhi * (ry * sin2);
    const ey = i === segCount - 1 ? y2 : cy + sinPhi * (rx * cos2) + cosPhi * (ry * sin2);

    builder.cubicTo(c1x, c1y, c2x, c2y, ex, ey);
    a1 = a2;
    cos1 = cos2;
    sin1 = sin2;
  }
}

/**
 * Single-pass O(N) SVG 1.1/2.0 path parser, absolutizer, and normalizer.
 * Converts all commands (M/L/H/V/C/S/Q/T/A/Z, relative & absolute, compact arc flags,
 * implicit repeated parameters, scientific notation, leading decimals) directly into
 * CanonicalSubpath buffers containing only absolute MOVE, LINE, QUAD, CUBIC, CLOSE.
 */
export function parseSVGPath(d: string): CanonicalSubpath[] {
  const len = d.length;
  if (len === 0) {
    return [];
  }

  let idx = 0;

  const skipSeparators = (): void => {
    while (idx < len && isWhitespaceOrComma(d.charCodeAt(idx))) {
      idx++;
    }
  };

  const readNumber = (): number => {
    skipSeparators();
    if (idx >= len) {
      return NaN;
    }
    const start = idx;
    let sign = 1;
    let ch = d.charCodeAt(idx);
    if (ch === 45) { // '-'
      sign = -1;
      idx++;
    } else if (ch === 43) { // '+'
      idx++;
    }

    let intPart = 0;
    let digits = 0;
    while (idx < len) {
      ch = d.charCodeAt(idx);
      if (ch >= 48 && ch <= 57) {
        intPart = intPart * 10 + (ch - 48);
        digits++;
        idx++;
      } else {
        break;
      }
    }

    let fracPart = 0;
    let fracScale = 1;
    if (idx < len && d.charCodeAt(idx) === 46) { // '.'
      idx++;
      while (idx < len) {
        ch = d.charCodeAt(idx);
        if (ch >= 48 && ch <= 57) {
          fracPart = fracPart * 10 + (ch - 48);
          fracScale *= 10;
          digits++;
          idx++;
        } else {
          break;
        }
      }
    }

    if (digits === 0) {
      return NaN;
    }

    // Check scientific notation
    let hasExp = false;
    if (idx < len) {
      ch = d.charCodeAt(idx);
      if (ch === 101 || ch === 69) { // 'e' or 'E'
        let expIdx = idx + 1;
        if (expIdx < len) {
          const nextCh = d.charCodeAt(expIdx);
          if (nextCh === 43 || nextCh === 45) {
            expIdx++;
          }
          if (expIdx < len && isDigit(d.charCodeAt(expIdx))) {
            hasExp = true;
            idx = expIdx + 1;
            while (idx < len && isDigit(d.charCodeAt(idx))) {
              idx++;
            }
          }
        }
      }
    }

    if (hasExp || digits > 15) {
      return Number(d.slice(start, idx));
    }
    return sign * (intPart + fracPart / fracScale);
  };

  const readFlag = (): number => {
    skipSeparators();
    if (idx >= len) {
      return NaN;
    }
    const ch = d.charCodeAt(idx);
    if (ch === 48) { // '0'
      idx++;
      return 0;
    }
    if (ch === 49) { // '1'
      idx++;
      return 1;
    }
    return NaN;
  };

  const subpaths: CanonicalSubpath[] = [];
  let builder = new OpBufferBuilder(16, 64);
  let hasSubpath = false;
  let closed = false;

  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCmd = 0;
  let lastCubicX = 0;
  let lastCubicY = 0;
  let lastQuadX = 0;
  let lastQuadY = 0;

  const flushSubpath = (): void => {
    if (hasSubpath && builder.opCount > 1) {
      const built = builder.build();
      subpaths.push({ ops: built.ops, coords: built.coords, closed });
      builder = new OpBufferBuilder(16, 64);
    } else if (hasSubpath) {
      builder.reset();
    }
    hasSubpath = false;
    closed = false;
  };

  const ensureSubpathStarted = (): void => {
    if (!hasSubpath) {
      builder.moveTo(cx, cy);
      sx = cx;
      sy = cy;
      hasSubpath = true;
      closed = false;
    }
  };

  let cmd = 0;

  while (idx < len) {
    skipSeparators();
    if (idx >= len) {
      break;
    }

    const ch = d.charCodeAt(idx);
    if (isCommandLetter(ch)) {
      cmd = ch;
      idx++;
    } else if (cmd === 0 || !canStartNumber(ch)) {
      // Malformed token — advance safely to prevent infinite loop
      idx++;
      continue;
    }

    const loopStartIdx = idx;
    switch (cmd) {
      case 77: // M
      case 109: { // m
        const rel = cmd === 109;
        const x = readNumber();
        const y = readNumber();
        if (Number.isNaN(x) || Number.isNaN(y)) {
          break;
        }
        flushSubpath();
        cx = rel ? cx + x : x;
        cy = rel ? cy + y : y;
        sx = cx;
        sy = cy;
        builder.moveTo(cx, cy);
        hasSubpath = true;
        closed = false;
        lastCmd = cmd;
        // Subsequent coordinate pairs become implicit L / l
        cmd = rel ? 108 : 76;
        break;
      }

      case 76: // L
      case 108: { // l
        const rel = cmd === 108;
        const x = readNumber();
        const y = readNumber();
        if (Number.isNaN(x) || Number.isNaN(y)) {
          break;
        }
        ensureSubpathStarted();
        cx = rel ? cx + x : x;
        cy = rel ? cy + y : y;
        builder.lineTo(cx, cy);
        lastCmd = cmd;
        break;
      }

      case 72: // H
      case 104: { // h
        const rel = cmd === 104;
        const x = readNumber();
        if (Number.isNaN(x)) {
          break;
        }
        ensureSubpathStarted();
        cx = rel ? cx + x : x;
        builder.lineTo(cx, cy);
        lastCmd = cmd;
        break;
      }

      case 86: // V
      case 118: { // v
        const rel = cmd === 118;
        const y = readNumber();
        if (Number.isNaN(y)) {
          break;
        }
        ensureSubpathStarted();
        cy = rel ? cy + y : y;
        builder.lineTo(cx, cy);
        lastCmd = cmd;
        break;
      }

      case 67: // C
      case 99: { // c
        const rel = cmd === 99;
        const x1 = readNumber();
        const y1 = readNumber();
        const x2 = readNumber();
        const y2 = readNumber();
        const x = readNumber();
        const y = readNumber();
        if (Number.isNaN(y)) {
          break;
        }
        ensureSubpathStarted();
        const ax1 = rel ? cx + x1 : x1;
        const ay1 = rel ? cy + y1 : y1;
        const ax2 = rel ? cx + x2 : x2;
        const ay2 = rel ? cy + y2 : y2;
        const ax = rel ? cx + x : x;
        const ay = rel ? cy + y : y;
        builder.cubicTo(ax1, ay1, ax2, ay2, ax, ay);
        lastCubicX = ax2;
        lastCubicY = ay2;
        cx = ax;
        cy = ay;
        lastCmd = cmd;
        break;
      }

      case 83: // S
      case 115: { // s
        const rel = cmd === 115;
        const x2 = readNumber();
        const y2 = readNumber();
        const x = readNumber();
        const y = readNumber();
        if (Number.isNaN(y)) {
          break;
        }
        ensureSubpathStarted();
        const prevWasCubic = lastCmd === 67 || lastCmd === 99 || lastCmd === 83 || lastCmd === 115;
        const ax1 = prevWasCubic ? 2 * cx - lastCubicX : cx;
        const ay1 = prevWasCubic ? 2 * cy - lastCubicY : cy;
        const ax2 = rel ? cx + x2 : x2;
        const ay2 = rel ? cy + y2 : y2;
        const ax = rel ? cx + x : x;
        const ay = rel ? cy + y : y;
        builder.cubicTo(ax1, ay1, ax2, ay2, ax, ay);
        lastCubicX = ax2;
        lastCubicY = ay2;
        cx = ax;
        cy = ay;
        lastCmd = cmd;
        break;
      }

      case 81: // Q
      case 113: { // q
        const rel = cmd === 113;
        const x1 = readNumber();
        const y1 = readNumber();
        const x = readNumber();
        const y = readNumber();
        if (Number.isNaN(y)) {
          break;
        }
        ensureSubpathStarted();
        const ax1 = rel ? cx + x1 : x1;
        const ay1 = rel ? cy + y1 : y1;
        const ax = rel ? cx + x : x;
        const ay = rel ? cy + y : y;
        builder.quadTo(ax1, ay1, ax, ay);
        lastQuadX = ax1;
        lastQuadY = ay1;
        cx = ax;
        cy = ay;
        lastCmd = cmd;
        break;
      }

      case 84: // T
      case 116: { // t
        const rel = cmd === 116;
        const x = readNumber();
        const y = readNumber();
        if (Number.isNaN(y)) {
          break;
        }
        ensureSubpathStarted();
        const prevWasQuad = lastCmd === 81 || lastCmd === 113 || lastCmd === 84 || lastCmd === 116;
        const ax1 = prevWasQuad ? 2 * cx - lastQuadX : cx;
        const ay1 = prevWasQuad ? 2 * cy - lastQuadY : cy;
        const ax = rel ? cx + x : x;
        const ay = rel ? cy + y : y;
        builder.quadTo(ax1, ay1, ax, ay);
        lastQuadX = ax1;
        lastQuadY = ay1;
        cx = ax;
        cy = ay;
        lastCmd = cmd;
        break;
      }

      case 65: // A
      case 97: { // a
        const rel = cmd === 97;
        const rx = readNumber();
        const ry = readNumber();
        const xRot = readNumber();
        const largeArc = readFlag();
        const sweep = readFlag();
        const x = readNumber();
        const y = readNumber();
        if (Number.isNaN(y) || Number.isNaN(largeArc) || Number.isNaN(sweep)) {
          break;
        }
        ensureSubpathStarted();
        const ax = rel ? cx + x : x;
        const ay = rel ? cy + y : y;
        emitArcToCubics(builder, cx, cy, rx, ry, xRot, largeArc, sweep, ax, ay);
        cx = ax;
        cy = ay;
        lastCmd = cmd;
        break;
      }

      case 90: // Z
      case 122: { // z
        if (hasSubpath) {
          builder.closePath();
          closed = true;
          flushSubpath();
        }
        cx = sx;
        cy = sy;
        lastCmd = cmd;
        cmd = 0;
        break;
      }
    }

    // Guarantee forward progress on any malformed command parameters (e.g. invalid arc flag '2')
    if (idx === loopStartIdx) {
      idx++;
      cmd = 0;
    }
  }

  flushSubpath();
  return subpaths;
}

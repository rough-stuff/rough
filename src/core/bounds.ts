import { Bounds, BoundsOptions, Drawable, DrawLayer, OpCode } from './types.js';
import { evalCubic1D, evalQuad1D } from './geometry.js';

const defaultBoundsCache = new WeakMap<Drawable, Bounds>();

const EMPTY_BOUNDS: Bounds = Object.freeze({
  minX: 0,
  minY: 0,
  maxX: 0,
  maxY: 0,
  width: 0,
  height: 0,
});

function layerIncluded(layer: DrawLayer, includeShadow: boolean, includeFill: boolean, includeStroke: boolean): boolean {
  switch (layer.role) {
    case 'shadow-fill':
    case 'shadow-stroke':
      return includeShadow;
    case 'fill':
      return includeFill;
    case 'stroke':
      return includeStroke;
  }
}

/**
 * Compute the exact analytical bounding box of a single DrawLayer.
 * Returns null if the layer has no drawable segments.
 */
export function getLayerBounds(layer: DrawLayer, includeStrokeWidth = true): Bounds | null {
  const { ops, coords } = layer;
  const opLen = ops.length;
  if (opLen === 0) {
    return null;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let hasGeom = false;

  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let ci = 0;

  const expandPt = (x: number, y: number): void => {
    hasGeom = true;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  const expandQuad1D = (p0: number, p1: number, p2: number, isX: boolean): void => {
    const curMin = isX ? minX : minY;
    const curMax = isX ? maxX : maxY;
    // Convex-hull fast skip: if control point is already inside [curMin, curMax], curve cannot exceed it
    if (p1 >= curMin && p1 <= curMax) {
      return;
    }
    const denom = p0 - 2 * p1 + p2;
    if (Math.abs(denom) > 1e-12) {
      const t = (p0 - p1) / denom;
      if (t > 0 && t < 1) {
        const v = evalQuad1D(p0, p1, p2, t);
        if (isX) {
          if (v < minX) minX = v;
          if (v > maxX) maxX = v;
        } else {
          if (v < minY) minY = v;
          if (v > maxY) maxY = v;
        }
      }
    }
  };

  const expandCubic1D = (p0: number, p1: number, p2: number, p3: number, isX: boolean): void => {
    const curMin = isX ? minX : minY;
    const curMax = isX ? maxX : maxY;
    // Convex-hull fast skip (>80% of segments skip solving)
    if (p1 >= curMin && p1 <= curMax && p2 >= curMin && p2 <= curMax) {
      return;
    }
    const a = -p0 + 3 * p1 - 3 * p2 + p3;
    const bh = p0 - 2 * p1 + p2;
    const c = p1 - p0;

    if (Math.abs(a) < 1e-12) {
      if (Math.abs(bh) > 1e-12) {
        const t = -c / (2 * bh);
        if (t > 0 && t < 1) {
          const v = evalCubic1D(p0, p1, p2, p3, t);
          if (isX) {
            if (v < minX) minX = v;
            if (v > maxX) maxX = v;
          } else {
            if (v < minY) minY = v;
            if (v > maxY) maxY = v;
          }
        }
      }
      return;
    }

    const disc = bh * bh - a * c;
    if (disc < 0) {
      return;
    }
    const sqrtDisc = Math.sqrt(disc);
    const invA = 1 / a;
    const t1 = (-bh + sqrtDisc) * invA;
    if (t1 > 0 && t1 < 1) {
      const v = evalCubic1D(p0, p1, p2, p3, t1);
      if (isX) {
        if (v < minX) minX = v;
        if (v > maxX) maxX = v;
      } else {
        if (v < minY) minY = v;
        if (v > maxY) maxY = v;
      }
    }
    if (disc > 0) {
      const t2 = (-bh - sqrtDisc) * invA;
      if (t2 > 0 && t2 < 1) {
        const v = evalCubic1D(p0, p1, p2, p3, t2);
        if (isX) {
          if (v < minX) minX = v;
          if (v > maxX) maxX = v;
        } else {
          if (v < minY) minY = v;
          if (v > maxY) maxY = v;
        }
      }
    }
  };

  for (let i = 0; i < opLen; i++) {
    const op = ops[i]!;
    switch (op) {
      case OpCode.MOVE: {
        cx = coords[ci++]!;
        cy = coords[ci++]!;
        sx = cx;
        sy = cy;
        break;
      }

      case OpCode.LINE: {
        const x = coords[ci++]!;
        const y = coords[ci++]!;
        expandPt(cx, cy);
        expandPt(x, y);
        cx = x;
        cy = y;
        break;
      }

      case OpCode.QUAD: {
        const qx = coords[ci++]!;
        const qy = coords[ci++]!;
        const x = coords[ci++]!;
        const y = coords[ci++]!;
        expandPt(cx, cy);
        expandPt(x, y);
        expandQuad1D(cx, qx, x, true);
        expandQuad1D(cy, qy, y, false);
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
        expandPt(cx, cy);
        expandPt(x, y);
        expandCubic1D(cx, c1x, c2x, x, true);
        expandCubic1D(cy, c1y, c2y, y, false);
        cx = x;
        cy = y;
        break;
      }

      case OpCode.CLOSE: {
        if (hasGeom && (cx !== sx || cy !== sy)) {
          expandPt(sx, sy);
        }
        cx = sx;
        cy = sy;
        break;
      }
    }
  }

  if (!hasGeom) {
    return null;
  }

  // Only stroked layers require half-strokeWidth padding; filled layers (solid, marker contours)
  // already encode exact outer geometry.
  if (includeStrokeWidth && layer.mode === 'stroke') {
    const pad = (layer.style.width ?? 1) * 0.5;
    if (pad > 0) {
      minX -= pad;
      minY -= pad;
      maxX += pad;
      maxY += pad;
    }
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

/**
 * Compute the exact analytical bounding box of a Drawable across its selected layers.
 * Results for default options are memoized via WeakMap.
 */
export function getBounds(drawable: Drawable, options?: BoundsOptions): Bounds {
  const isDefault =
    options === undefined ||
    (options.includeShadow === undefined &&
      options.includeFill === undefined &&
      options.includeStroke === undefined &&
      options.includeStrokeWidth === undefined);

  if (isDefault) {
    const cached = defaultBoundsCache.get(drawable);
    if (cached !== undefined) {
      return cached;
    }
  }

  const includeShadow = options?.includeShadow ?? true;
  const includeFill = options?.includeFill ?? true;
  const includeStroke = options?.includeStroke ?? true;
  const includeStrokeWidth = options?.includeStrokeWidth ?? true;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;

  const layers = drawable.layers;
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    if (!layerIncluded(layer, includeShadow, includeFill, includeStroke)) {
      continue;
    }
    const lb = getLayerBounds(layer, includeStrokeWidth);
    if (lb === null) {
      continue;
    }
    found = true;
    if (lb.minX < minX) minX = lb.minX;
    if (lb.minY < minY) minY = lb.minY;
    if (lb.maxX > maxX) maxX = lb.maxX;
    if (lb.maxY > maxY) maxY = lb.maxY;
  }

  const result: Bounds = found
    ? {
      minX,
      minY,
      maxX,
      maxY,
      width: maxX - minX,
      height: maxY - minY,
    }
    : EMPTY_BOUNDS;

  if (isDefault) {
    defaultBoundsCache.set(drawable, result);
  }
  return result;
}

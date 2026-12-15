import {
  CanonicalSubpath,
  Drawable,
  DrawLayer,
  LayerStyle,
  OpCode,
  ResolvedOptions,
  SerializedDrawable,
  SerializedDrawLayer,
} from './types.js';
import { OP_ARITY, validateOpBuffer } from './op-buffer.js';
import { getBounds } from './bounds.js';
import { flattenSubpath } from './flatten.js';
import { distToSegmentSq, pointInContours } from './geometry.js';

function serializeStyle(style: LayerStyle): SerializedDrawLayer['style'] {
  const color = typeof style.color === 'string' ? style.color : 'none';
  const out: {
    color: string;
    width?: number;
    fillRule?: LayerStyle['fillRule'];
    lineCap?: CanvasLineCap;
    lineJoin?: CanvasLineJoin;
    dash?: number[];
    dashOffset?: number;
  } = { color };
  if (style.width !== undefined) out.width = style.width;
  if (style.fillRule !== undefined) out.fillRule = style.fillRule;
  if (style.lineCap !== undefined) out.lineCap = style.lineCap;
  if (style.lineJoin !== undefined) out.lineJoin = style.lineJoin;
  if (style.dash !== undefined) out.dash = Array.from(style.dash);
  if (style.dashOffset !== undefined) out.dashOffset = style.dashOffset;
  return out;
}

function serializeShadow3D(shadow3d: NonNullable<ResolvedOptions['shadow3d']>): Record<string, unknown> {
  return {
    depth: shadow3d.depth,
    ...(shadow3d.angle !== undefined ? { angle: shadow3d.angle } : {}),
    ...(shadow3d.fill !== undefined ? { fill: typeof shadow3d.fill === 'string' ? shadow3d.fill : 'none' } : {}),
    ...(shadow3d.fillStyle !== undefined
      ? { fillStyle: typeof shadow3d.fillStyle === 'string' ? shadow3d.fillStyle : shadow3d.fillStyle.name }
      : {}),
    ...(shadow3d.fillRenderStyle !== undefined
      ? {
        fillRenderStyle:
          typeof shadow3d.fillRenderStyle === 'string' ? shadow3d.fillRenderStyle : shadow3d.fillRenderStyle.name,
      }
      : {}),
    ...(shadow3d.fillWeight !== undefined ? { fillWeight: shadow3d.fillWeight } : {}),
    ...(shadow3d.fillOptions ? { fillOptions: { ...shadow3d.fillOptions } } : {}),
    ...(shadow3d.stroke !== undefined ? { stroke: typeof shadow3d.stroke === 'string' ? shadow3d.stroke : 'none' } : {}),
    ...(shadow3d.strokeWidth !== undefined ? { strokeWidth: shadow3d.strokeWidth } : {}),
    ...(shadow3d.curvedShading !== undefined ? { curvedShading: shadow3d.curvedShading } : {}),
  };
}

function serializeOptions(options: ResolvedOptions): Record<string, unknown> {
  return {
    roughness: options.roughness,
    seed: options.seed,
    style: typeof options.style === 'string' ? options.style : options.style.name,
    fillRenderStyle: typeof options.fillRenderStyle === 'string' ? options.fillRenderStyle : options.fillRenderStyle.name,
    stroke: typeof options.stroke === 'string' ? options.stroke : 'none',
    strokeWidth: options.strokeWidth,
    ...(options.strokeDash ? { strokeDash: Array.from(options.strokeDash) } : {}),
    ...(options.strokeDashOffset !== undefined ? { strokeDashOffset: options.strokeDashOffset } : {}),
    ...(options.fill !== undefined ? { fill: typeof options.fill === 'string' ? options.fill : 'none' } : {}),
    fillStyle: typeof options.fillStyle === 'string' ? options.fillStyle : options.fillStyle.name,
    fillWeight: options.fillWeight,
    fillRule: options.fillRule,
    ...(options.fillDash ? { fillDash: Array.from(options.fillDash) } : {}),
    ...(options.fillDashOffset !== undefined ? { fillDashOffset: options.fillDashOffset } : {}),
    closeShape: options.closeShape,
    preserveVertices: options.preserveVertices,
    ...(options.simplification !== undefined ? { simplification: options.simplification } : {}),
    ...(options.precision !== undefined ? { precision: options.precision } : {}),
    fillOptions: { ...options.fillOptions },
    styleOptions: { ...options.styleOptions },
    ...(options.shadow3d ? { shadow3d: serializeShadow3D(options.shadow3d) } : {}),
  };
}

/**
 * Convert a v5 Drawable (with Uint8Array/Float64Array buffers) into a JSON-safe plain object.
 */
export function serializeDrawable(drawable: Drawable): SerializedDrawable {
  const layers: SerializedDrawLayer[] = drawable.layers.map((layer) => ({
    role: layer.role,
    mode: layer.mode,
    ops: Array.from(layer.ops),
    coords: Array.from(layer.coords),
    style: serializeStyle(layer.style),
  }));

  return {
    version: 5,
    shape: drawable.shape,
    seed: drawable.seed,
    layers,
    options: serializeOptions(drawable.options),
  };
}

/**
 * Reconstruct a v5 Drawable (with typed arrays) from a JSON-serialized representation.
 */
export function deserializeDrawable(data: SerializedDrawable | string): Drawable {
  const parsed: SerializedDrawable = typeof data === 'string' ? JSON.parse(data) : data;
  if (!parsed || parsed.version !== 5 || !Array.isArray(parsed.layers)) {
    throw new Error('Invalid serialized Rough.js v5 Drawable.');
  }

  const layers: DrawLayer[] = parsed.layers.map((layer, idx) => {
    if (!layer || !Array.isArray(layer.ops) || !Array.isArray(layer.coords) || !layer.style || typeof layer.style !== 'object') {
      throw new Error(`Malformed serialized layer at index ${idx}.`);
    }
    const ops = Uint8Array.from(layer.ops);
    const coords = Float64Array.from(layer.coords);
    if (!validateOpBuffer(ops, coords)) {
      throw new Error(`Corrupt command buffer in layer ${idx}.`);
    }
    const style: LayerStyle = {
      color: layer.style.color,
      ...(layer.style.width !== undefined ? { width: layer.style.width } : {}),
      ...(layer.style.fillRule !== undefined ? { fillRule: layer.style.fillRule } : {}),
      ...(layer.style.lineCap !== undefined ? { lineCap: layer.style.lineCap } : {}),
      ...(layer.style.lineJoin !== undefined ? { lineJoin: layer.style.lineJoin } : {}),
      ...(layer.style.dash !== undefined ? { dash: Array.from(layer.style.dash) } : {}),
      ...(layer.style.dashOffset !== undefined ? { dashOffset: layer.style.dashOffset } : {}),
    };
    return {
      role: layer.role,
      mode: layer.mode,
      ops,
      coords,
      style,
    };
  });

  return {
    version: 5,
    shape: parsed.shape,
    seed: parsed.seed,
    layers,
    options: parsed.options as unknown as ResolvedOptions,
  };
}

function splitLayerSubpaths(layer: DrawLayer): CanonicalSubpath[] {
  const { ops, coords } = layer;
  const subpaths: CanonicalSubpath[] = [];
  let startOp = -1;
  let startCoord = 0;
  let ci = 0;

  const flush = (endOp: number, endCoord: number, closed: boolean): void => {
    if (startOp >= 0 && endOp > startOp) {
      subpaths.push({
        ops: ops.subarray(startOp, endOp),
        coords: coords.subarray(startCoord, endCoord),
        closed,
      });
    }
    startOp = -1;
  };

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op === OpCode.MOVE) {
      if (startOp >= 0) {
        flush(i, ci, false);
      }
      startOp = i;
      startCoord = ci;
      ci += 2;
    } else if (op === OpCode.CLOSE) {
      flush(i + 1, ci, true);
    } else {
      ci += OP_ARITY[op]!;
    }
  }
  if (startOp >= 0) {
    flush(ops.length, ci, false);
  }
  return subpaths;
}

/**
 * Hit-test point (x, y) against a Drawable's filled and stroked layers.
 */
export function hitTest(drawable: Drawable, x: number, y: number, tolerance = 0): boolean {
  const bounds = getBounds(drawable);
  if (
    x < bounds.minX - tolerance ||
    x > bounds.maxX + tolerance ||
    y < bounds.minY - tolerance ||
    y > bounds.maxY + tolerance
  ) {
    return false;
  }

  const layers = drawable.layers;
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i]!;
    if (layer.style.color === 'none' || layer.style.color === '') {
      continue;
    }
    const subpaths = splitLayerSubpaths(layer);
    if (subpaths.length === 0) {
      continue;
    }

    if (layer.mode === 'fill') {
      const contours: Float64Array[] = [];
      for (let s = 0; s < subpaths.length; s++) {
        const flat = flattenSubpath(subpaths[s]!, 0.5);
        if (flat.length >= 6) {
          contours.push(flat);
        }
      }
      if (contours.length > 0 && pointInContours(x, y, contours, layer.style.fillRule ?? 'nonzero')) {
        return true;
      }
      if (tolerance > 0) {
        const tolSq = tolerance * tolerance;
        for (let c = 0; c < contours.length; c++) {
          const pts = contours[c]!;
          const n = pts.length >> 1;
          for (let k = 0; k < n; k++) {
            const next = (k + 1) % n;
            if (distToSegmentSq(x, y, pts[k * 2]!, pts[k * 2 + 1]!, pts[next * 2]!, pts[next * 2 + 1]!) <= tolSq) {
              return true;
            }
          }
        }
      }
    } else {
      const hitRadius = (layer.style.width ?? 1) * 0.5 + tolerance;
      const hitRadiusSq = hitRadius * hitRadius;
      for (let s = 0; s < subpaths.length; s++) {
        const sp = subpaths[s]!;
        const flat = flattenSubpath(sp, 0.5);
        const n = flat.length >> 1;
        if (n < 2) {
          continue;
        }
        for (let k = 0; k < n - 1; k++) {
          if (distToSegmentSq(x, y, flat[k * 2]!, flat[k * 2 + 1]!, flat[(k + 1) * 2]!, flat[(k + 1) * 2 + 1]!) <= hitRadiusSq) {
            return true;
          }
        }
        if (sp.closed && n >= 3) {
          if (distToSegmentSq(x, y, flat[(n - 1) * 2]!, flat[(n - 1) * 2 + 1]!, flat[0]!, flat[1]!) <= hitRadiusSq) {
            return true;
          }
        }
      }
    }
  }

  return false;
}

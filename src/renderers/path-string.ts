import { Drawable, DrawLayer, OpCode, PathInfo } from '../core/types.js';

/**
 * Serialize a DrawLayer's typed command buffer into a compact SVG `d` path string.
 * Uses Math.round(v * scale) / scale instead of toFixed() for ~8-10x faster serialization.
 */
export function layerToPathData(
  layer: { readonly ops: Uint8Array; readonly coords: Float64Array },
  precision?: number,
): string {
  const { ops, coords } = layer;
  const opLen = ops.length;
  if (opLen === 0) {
    return '';
  }

  const useRound = precision !== undefined && Number.isFinite(precision) && precision >= 0;
  const scale = useRound ? Math.pow(10, Math.min(Math.floor(precision), 12)) : 1;
  const chunks = new Array<string>(opLen);
  let ci = 0;

  if (useRound) {
    // Divide by exact integer power of 10 (not * (1 / scale)) to avoid IEEE-754 double rounding artifacts
    const fmt = (v: number): number => {
      const r = Math.round(v * scale) / scale;
      return r === 0 ? 0 : r;
    };
    for (let i = 0; i < opLen; i++) {
      switch (ops[i]) {
        case OpCode.MOVE:
          chunks[i] = `M${fmt(coords[ci++]!)} ${fmt(coords[ci++]!)}`;
          break;
        case OpCode.LINE:
          chunks[i] = `L${fmt(coords[ci++]!)} ${fmt(coords[ci++]!)}`;
          break;
        case OpCode.QUAD:
          chunks[i] = `Q${fmt(coords[ci++]!)} ${fmt(coords[ci++]!)} ${fmt(coords[ci++]!)} ${fmt(coords[ci++]!)}`;
          break;
        case OpCode.CUBIC:
          chunks[i] = `C${fmt(coords[ci++]!)} ${fmt(coords[ci++]!)} ${fmt(coords[ci++]!)} ${fmt(coords[ci++]!)} ${fmt(coords[ci++]!)} ${fmt(coords[ci++]!)}`;
          break;
        case OpCode.CLOSE:
          chunks[i] = 'Z';
          break;
      }
    }
  } else {
    for (let i = 0; i < opLen; i++) {
      switch (ops[i]) {
        case OpCode.MOVE:
          chunks[i] = `M${coords[ci++]!} ${coords[ci++]!}`;
          break;
        case OpCode.LINE:
          chunks[i] = `L${coords[ci++]!} ${coords[ci++]!}`;
          break;
        case OpCode.QUAD:
          chunks[i] = `Q${coords[ci++]!} ${coords[ci++]!} ${coords[ci++]!} ${coords[ci++]!}`;
          break;
        case OpCode.CUBIC:
          chunks[i] = `C${coords[ci++]!} ${coords[ci++]!} ${coords[ci++]!} ${coords[ci++]!} ${coords[ci++]!} ${coords[ci++]!}`;
          break;
        case OpCode.CLOSE:
          chunks[i] = 'Z';
          break;
      }
    }
  }

  return chunks.join('');
}

/**
 * Convert a Drawable into an array of SVG-ready PathInfo descriptors.
 */
export function drawableToPaths(drawable: Drawable, precision?: number): PathInfo[] {
  const prec = precision ?? drawable.options.precision;
  const result: PathInfo[] = [];
  const layers = drawable.layers;

  for (let i = 0; i < layers.length; i++) {
    const layer: DrawLayer = layers[i]!;
    if (layer.ops.length === 0) {
      continue;
    }
    const color = typeof layer.style.color === 'string' ? layer.style.color : 'none';
    if (color === 'none' || color === '') {
      continue;
    }
    const d = layerToPathData(layer, prec);
    if (!d) {
      continue;
    }
    if (layer.mode === 'fill') {
      result.push({
        d,
        role: layer.role,
        mode: 'fill',
        stroke: 'none',
        strokeWidth: 0,
        fill: color,
        ...(layer.style.fillRule ? { fillRule: layer.style.fillRule } : {}),
      });
    } else {
      result.push({
        d,
        role: layer.role,
        mode: 'stroke',
        stroke: color,
        strokeWidth: layer.style.width ?? 1,
        fill: 'none',
        ...(layer.style.lineCap ? { lineCap: layer.style.lineCap } : {}),
        ...(layer.style.lineJoin ? { lineJoin: layer.style.lineJoin } : {}),
        ...(layer.style.dash ? { dash: layer.style.dash } : {}),
        ...(layer.style.dashOffset !== undefined ? { dashOffset: layer.style.dashOffset } : {}),
      });
    }
  }

  return result;
}

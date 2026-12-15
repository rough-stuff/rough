import {
  Drawable,
  DrawLayer,
  FillerName,
  FillOptions,
  FillRule,
  LayerStyle,
  RoughOptions,
  ShapeKind,
  StyleOptions,
} from '../core/types.js';
import { OpBufferBuilder } from '../core/op-buffer.js';
import { resolveOptions } from '../generator.js';

export interface V4Options {
  maxRandomnessOffset?: number;
  roughness?: number;
  bowing?: number;
  stroke?: string;
  strokeWidth?: number;
  curveFitting?: number;
  curveTightness?: number;
  curveStepCount?: number;
  fill?: string;
  fillStyle?: string;
  fillWeight?: number;
  hachureAngle?: number;
  hachureGap?: number;
  simplification?: number;
  dashOffset?: number;
  dashGap?: number;
  zigzagOffset?: number;
  seed?: number;
  strokeLineDash?: number[];
  strokeLineDashOffset?: number;
  fillLineDash?: number[];
  fillLineDashOffset?: number;
  disableMultiStroke?: boolean;
  disableMultiStrokeFill?: boolean;
  preserveVertices?: boolean;
  fixedDecimalPlaceDigits?: number;
  fillShapeRoughnessGain?: number;
}

export interface V4Op {
  op: 'move' | 'bcurveTo' | 'lineTo';
  data: number[];
}

export interface V4OpSet {
  type: 'path' | 'fillPath' | 'fillSketch';
  ops: V4Op[];
  size?: [number, number];
  path?: string;
}

export interface V4Drawable {
  shape: string;
  options: V4Options;
  sets: V4OpSet[];
}

const VALID_SHAPES = new Set<ShapeKind>([
  'line',
  'rectangle',
  'roundRect',
  'ellipse',
  'circle',
  'linearPath',
  'polygon',
  'arc',
  'curve',
  'path',
]);

function mapV4FillStyle(fillStyle: string | undefined): FillerName | undefined {
  if (!fillStyle) return undefined;
  if (fillStyle === 'zigzag-line') {
    return 'zigzag';
  }
  return fillStyle as FillerName;
}

/**
 * Convert Rough.js v4 `hachureAngle` (where 0° = vertical, 90° = horizontal, line slope = tan(90° - h))
 * into v5 `fillOptions.angle` (standard mathematical orientation: 0° = horizontal, 90° = vertical),
 * normalized to (-90, 90].
 */
function convertV4HachureAngle(hachureAngle: number): number {
  let a = (((90 - hachureAngle) % 180) + 180) % 180;
  if (a > 90) {
    a -= 180;
  }
  return a === 0 ? 0 : a;
}

/**
 * Migrate a Rough.js v4 options object into clean v5 RoughOptions.
 */
export function migrateV4Options(v4: V4Options | undefined): RoughOptions {
  if (!v4) {
    return {};
  }

  const out: RoughOptions = {};
  if (v4.roughness !== undefined) out.roughness = v4.roughness;
  // In v4, seed === 0 meant unseeded random; preserve strictly positive deterministic seeds
  if (v4.seed !== undefined && v4.seed > 0) out.seed = v4.seed;
  if (v4.stroke !== undefined) out.stroke = v4.stroke;
  if (v4.strokeWidth !== undefined) out.strokeWidth = v4.strokeWidth;
  if (v4.strokeLineDash !== undefined) out.strokeDash = v4.strokeLineDash.slice();
  if (v4.strokeLineDashOffset !== undefined) out.strokeDashOffset = v4.strokeLineDashOffset;
  if (v4.fill !== undefined) out.fill = v4.fill;

  const mappedFillStyle = mapV4FillStyle(v4.fillStyle);
  if (mappedFillStyle !== undefined) out.fillStyle = mappedFillStyle;

  if (v4.fillWeight !== undefined && v4.fillWeight >= 0) out.fillWeight = v4.fillWeight;
  if (v4.fillLineDash !== undefined) out.fillDash = v4.fillLineDash.slice();
  if (v4.fillLineDashOffset !== undefined) out.fillDashOffset = v4.fillLineDashOffset;
  if (v4.preserveVertices !== undefined) out.preserveVertices = v4.preserveVertices;
  if (v4.fixedDecimalPlaceDigits !== undefined) out.precision = v4.fixedDecimalPlaceDigits;

  // v4 simplification was (0..1) where smaller meant simpler; map to v5 pixel tolerance
  if (v4.simplification !== undefined && v4.simplification > 0 && v4.simplification < 1) {
    out.simplification = (1 - v4.simplification) * 4;
  }

  const fillOptions: FillOptions = {};
  let hasFillOpts = false;
  if (v4.hachureAngle !== undefined && Number.isFinite(v4.hachureAngle)) {
    fillOptions.angle = convertV4HachureAngle(v4.hachureAngle);
    hasFillOpts = true;
  }
  if (v4.hachureGap !== undefined && v4.hachureGap > 0) {
    fillOptions.gap = v4.hachureGap;
    hasFillOpts = true;
  }
  if (v4.dashOffset !== undefined && v4.dashOffset > 0) {
    fillOptions.dashLength = v4.dashOffset;
    hasFillOpts = true;
  }
  if (v4.dashGap !== undefined && v4.dashGap > 0) {
    fillOptions.dashGap = v4.dashGap;
    hasFillOpts = true;
  }
  if (hasFillOpts) {
    out.fillOptions = fillOptions;
  }

  const styleOptions: StyleOptions = {};
  let hasStyleOpts = false;
  if (v4.bowing !== undefined && v4.bowing !== 1) {
    styleOptions.bowing = v4.bowing;
    hasStyleOpts = true;
  }
  if (v4.disableMultiStroke) {
    styleOptions.strokes = 1;
    hasStyleOpts = true;
  }
  if (hasStyleOpts) {
    out.styleOptions = styleOptions;
  }

  return out;
}

/**
 * Migrate a Rough.js v4 Drawable (OpSet[] with move/lineTo/bcurveTo) losslessly into
 * a v5 Drawable (typed Uint8Array + Float64Array DrawLayer[]).
 */
export function migrateV4Drawable(v4: V4Drawable): Drawable {
  if (!v4 || !Array.isArray(v4.sets)) {
    throw new Error('Invalid Rough.js v4 Drawable.');
  }

  const migratedOpts = migrateV4Options(v4.options);
  const resolved = resolveOptions(undefined, migratedOpts);
  const shape: ShapeKind = VALID_SHAPES.has(v4.shape as ShapeKind) ? (v4.shape as ShapeKind) : 'path';

  const layers: DrawLayer[] = [];

  for (let i = 0; i < v4.sets.length; i++) {
    const set = v4.sets[i]!;
    const opsList = set.ops || [];
    if (opsList.length === 0) {
      continue;
    }

    const builder = new OpBufferBuilder(opsList.length, opsList.length * 4);
    for (let k = 0; k < opsList.length; k++) {
      const item = opsList[k]!;
      const d = item.data;
      switch (item.op) {
        case 'move':
          builder.moveTo(d[0] ?? 0, d[1] ?? 0);
          break;
        case 'lineTo':
          builder.lineTo(d[0] ?? 0, d[1] ?? 0);
          break;
        case 'bcurveTo':
          builder.cubicTo(
            d[0] ?? 0,
            d[1] ?? 0,
            d[2] ?? 0,
            d[3] ?? 0,
            d[4] ?? 0,
            d[5] ?? 0,
          );
          break;
      }
    }

    const built = builder.build();
    if (built.ops.length === 0) {
      continue;
    }

    if (set.type === 'fillPath') {
      const rule: FillRule =
        shape === 'curve' || shape === 'polygon' || shape === 'path' ? 'evenodd' : 'nonzero';
      const style: LayerStyle = {
        color: v4.options?.fill || 'none',
        fillRule: rule,
      };
      layers.push({
        role: 'fill',
        mode: 'fill',
        ops: built.ops,
        coords: built.coords,
        style,
      });
    } else if (set.type === 'fillSketch') {
      const style: LayerStyle = {
        color: v4.options?.fill || 'none',
        width: resolved.fillWeight,
        ...(resolved.fillDash ? { dash: resolved.fillDash } : {}),
        ...(resolved.fillDashOffset !== undefined ? { dashOffset: resolved.fillDashOffset } : {}),
      };
      layers.push({
        role: 'fill',
        mode: 'stroke',
        ops: built.ops,
        coords: built.coords,
        style,
      });
    } else {
      const style: LayerStyle = {
        color: v4.options?.stroke ?? '#000',
        width: resolved.strokeWidth,
        ...(resolved.strokeDash ? { dash: resolved.strokeDash } : {}),
        ...(resolved.strokeDashOffset !== undefined ? { dashOffset: resolved.strokeDashOffset } : {}),
      };
      layers.push({
        role: 'stroke',
        mode: 'stroke',
        ops: built.ops,
        coords: built.coords,
        style,
      });
    }
  }

  return {
    version: 5,
    shape,
    seed: resolved.seed,
    layers,
    options: resolved,
  };
}

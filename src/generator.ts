import {
  CanonicalShape,
  Config,
  Drawable,
  DrawLayer,
  PathInfo,
  Point,
  PRNGHandle,
  ResolvedFillOptions,
  ResolvedOptions,
  RoughOptions,
  Shadow3DOptions,
} from './core/types.js';
import { PRNG, randomSeed } from './core/prng.js';
import { getFiller, getStyle } from './core/registry.js';
import {
  canonicalArc,
  canonicalCurve,
  canonicalEllipse,
  canonicalLine,
  canonicalLinearPath,
  canonicalPath,
  canonicalPolygon,
  canonicalRectangle,
  canonicalRoundRect,
} from './core/canonical.js';
import { createFillRegion } from './fillers/region.js';
import { drawableToPaths, layerToPathData } from './renderers/path-string.js';

export type Shadow3DEngineFn = (
  shape: CanonicalShape,
  resolved: ResolvedOptions,
  shadow3d: Readonly<Shadow3DOptions>,
  prng: PRNGHandle,
) => DrawLayer[];

let shadow3DEngine: Shadow3DEngineFn | null = null;

/** Internal hook wired by index.ts to attach the 3D extrusion engine while keeping roughjs/core lean. */
export function setShadow3DEngine(fn: Shadow3DEngineFn): void {
  shadow3DEngine = fn;
}

const NO_PAINT = 'none';

const DEFAULT_FILL_OPTIONS: ResolvedFillOptions = Object.freeze({
  angle: -41,
  gap: 4,
  crossAngle: 90,
  dashLength: 4,
  dashGap: 4,
});

const EMPTY_STYLE_OPTIONS: Readonly<Record<string, unknown>> = Object.freeze({});

function isDrawablePaint(paint: unknown): boolean {
  return paint !== undefined && paint !== null && paint !== '' && paint !== NO_PAINT && paint !== 'transparent';
}

export function resolveOptions(base: RoughOptions | undefined, override: RoughOptions | undefined): ResolvedOptions {
  const strokeWidth = override?.strokeWidth ?? base?.strokeWidth ?? 1;
  const rawFillWeight = override?.fillWeight ?? base?.fillWeight;
  const fillWeight = rawFillWeight !== undefined && rawFillWeight >= 0
    ? rawFillWeight
    : strokeWidth * 0.5;
  const style = override?.style ?? base?.style ?? 'sketch';
  const fillRenderStyle = override?.fillRenderStyle ?? base?.fillRenderStyle ?? style;

  const baseFillOpts = base?.fillOptions;
  const overFillOpts = override?.fillOptions;
  let fillOptions: ResolvedFillOptions;
  if (!baseFillOpts && !overFillOpts && strokeWidth === 1) {
    fillOptions = DEFAULT_FILL_OPTIONS;
  } else {
    const rawFillOpts = baseFillOpts && overFillOpts
      ? { ...baseFillOpts, ...overFillOpts }
      : (overFillOpts ?? baseFillOpts);
    const defaultGap = Math.max(0.1, strokeWidth * 4);
    const gap = rawFillOpts?.gap !== undefined && rawFillOpts.gap > 0 ? rawFillOpts.gap : defaultGap;
    fillOptions = rawFillOpts
      ? {
        ...rawFillOpts,
        angle: rawFillOpts.angle ?? -41,
        gap,
        crossAngle: rawFillOpts.crossAngle ?? 90,
        dashLength: rawFillOpts.dashLength !== undefined && rawFillOpts.dashLength > 0 ? rawFillOpts.dashLength : gap,
        dashGap: rawFillOpts.dashGap !== undefined && rawFillOpts.dashGap > 0 ? rawFillOpts.dashGap : gap,
      }
      : {
        angle: -41,
        gap,
        crossAngle: 90,
        dashLength: gap,
        dashGap: gap,
      };
  }

  const baseStyleOpts = base?.styleOptions;
  const overStyleOpts = override?.styleOptions;
  const styleOptions = baseStyleOpts && overStyleOpts
    ? { ...baseStyleOpts, ...overStyleOpts }
    : (overStyleOpts ?? baseStyleOpts ?? EMPTY_STYLE_OPTIONS);

  const shadow3d = override?.shadow3d ?? base?.shadow3d;
  const rawSeed = override?.seed ?? base?.seed;
  const seed = rawSeed !== undefined ? (rawSeed >>> 0) : randomSeed();

  const strokeDash = override?.strokeDash ?? base?.strokeDash;
  const strokeDashOffset = override?.strokeDashOffset ?? base?.strokeDashOffset;
  const fill = override?.fill !== undefined ? override.fill : base?.fill;
  const fillDash = override?.fillDash ?? base?.fillDash;
  const fillDashOffset = override?.fillDashOffset ?? base?.fillDashOffset;
  const simplification = override?.simplification ?? base?.simplification;
  const precision = override?.precision ?? base?.precision;

  return {
    roughness: override?.roughness ?? base?.roughness ?? 1,
    seed,
    style,
    fillRenderStyle,
    stroke: override?.stroke ?? base?.stroke ?? '#000',
    strokeWidth,
    ...(strokeDash ? { strokeDash } : {}),
    ...(strokeDashOffset !== undefined ? { strokeDashOffset } : {}),
    ...(fill !== undefined ? { fill } : {}),
    fillStyle: override?.fillStyle ?? base?.fillStyle ?? 'hachure',
    fillWeight,
    fillRule: override?.fillRule ?? base?.fillRule ?? 'nonzero',
    ...(fillDash ? { fillDash } : {}),
    ...(fillDashOffset !== undefined ? { fillDashOffset } : {}),
    closeShape: override?.closeShape ?? base?.closeShape ?? false,
    preserveVertices: override?.preserveVertices ?? base?.preserveVertices ?? false,
    ...(simplification !== undefined ? { simplification } : {}),
    ...(precision !== undefined ? { precision } : {}),
    fillOptions,
    styleOptions,
    ...(shadow3d ? { shadow3d } : {}),
  };
}

/**
 * Core unidirectional 4-stage shape generator:
 * Stage 1 (CanonicalShape) -> Stage 2 (Fillers) -> Stage 3 (RenderStyles) -> Drawable v5.
 */
export class RoughGenerator {
  private readonly baseOptions: RoughOptions | undefined;
  readonly defaultOptions: ResolvedOptions;

  constructor(config?: Config) {
    this.baseOptions = config?.options;
    this.defaultOptions = resolveOptions(this.baseOptions, undefined);
  }

  static newSeed(): number {
    return randomSeed();
  }

  private generate(shape: CanonicalShape, options?: RoughOptions): Drawable {
    const resolved = resolveOptions(this.baseOptions, options);
    const prng = new PRNG(resolved.seed);
    const layers: DrawLayer[] = [];

    // Stage 1b: Optional 3D Shadow / Extrusion (strictly closed shapes, drawn behind top face)
    if (
      shape.closed &&
      resolved.shadow3d &&
      Number.isFinite(resolved.shadow3d.depth) &&
      resolved.shadow3d.depth > 0 &&
      shadow3DEngine !== null
    ) {
      const shadowLayers = shadow3DEngine(shape, resolved, resolved.shadow3d, prng.fork(4));
      for (let i = 0; i < shadowLayers.length; i++) {
        layers.push(shadowLayers[i]!);
      }
    }

    const fillable =
      shape.subpaths.length > 0 &&
      (shape.closed || shape.kind === 'path' || shape.kind === 'curve');

    // Stage 2 + 3a: Fill
    if (fillable && isDrawablePaint(resolved.fill)) {
      const filler = getFiller(resolved.fillStyle);
      const fillRenderer = getStyle(resolved.fillRenderStyle);
      const region = createFillRegion(shape.subpaths, resolved.fillRule);
      const primitives = filler.generate(region, {
        options: resolved,
        fillOptions: resolved.fillOptions,
        prng: prng.fork(2),
        weight: resolved.fillWeight,
      });
      if (primitives.length > 0) {
        const fillLayers = fillRenderer.renderFill(primitives, {
          options: resolved,
          prng: prng.fork(3),
          role: 'fill',
          color: resolved.fill!,
          width: resolved.fillWeight,
          fillRule: resolved.fillRule,
          ...(resolved.fillDash ? { dash: resolved.fillDash } : {}),
          ...(resolved.fillDashOffset !== undefined ? { dashOffset: resolved.fillDashOffset } : {}),
        });
        for (let i = 0; i < fillLayers.length; i++) {
          layers.push(fillLayers[i]!);
        }
      }
    }

    // Stage 3b: Outline
    if (shape.subpaths.length > 0 && isDrawablePaint(resolved.stroke)) {
      const outlineRenderer = getStyle(resolved.style);
      const strokeLayers = outlineRenderer.renderOutline(shape, {
        options: resolved,
        prng: prng.fork(1),
        role: 'stroke',
        color: resolved.stroke,
        width: resolved.strokeWidth,
        fillRule: resolved.fillRule,
        ...(resolved.strokeDash ? { dash: resolved.strokeDash } : {}),
        ...(resolved.strokeDashOffset !== undefined ? { dashOffset: resolved.strokeDashOffset } : {}),
      });
      for (let i = 0; i < strokeLayers.length; i++) {
        layers.push(strokeLayers[i]!);
      }
    }

    return {
      version: 5,
      shape: shape.kind,
      seed: resolved.seed,
      layers,
      options: resolved,
    };
  }

  line(x1: number, y1: number, x2: number, y2: number, options?: RoughOptions): Drawable {
    return this.generate(canonicalLine(x1, y1, x2, y2), options);
  }

  rectangle(x: number, y: number, width: number, height: number, options?: RoughOptions): Drawable {
    return this.generate(canonicalRectangle(x, y, width, height), options);
  }

  roundRect(
    x: number,
    y: number,
    width: number,
    height: number,
    radii: number | readonly number[] = 0,
    options?: RoughOptions,
  ): Drawable {
    return this.generate(canonicalRoundRect(x, y, width, height, radii), options);
  }

  ellipse(x: number, y: number, width: number, height: number, options?: RoughOptions): Drawable {
    return this.generate(canonicalEllipse(x, y, width, height, false), options);
  }

  circle(x: number, y: number, diameter: number, options?: RoughOptions): Drawable {
    return this.generate(canonicalEllipse(x, y, diameter, diameter, true), options);
  }

  linearPath(points: readonly Point[], options?: RoughOptions): Drawable {
    return this.generate(canonicalLinearPath(points, false), options);
  }

  polygon(points: readonly Point[], options?: RoughOptions): Drawable {
    return this.generate(canonicalPolygon(points), options);
  }

  arc(
    x: number,
    y: number,
    width: number,
    height: number,
    start: number,
    stop: number,
    closed = false,
    options?: RoughOptions,
  ): Drawable {
    return this.generate(canonicalArc(x, y, width, height, start, stop, closed), options);
  }

  curve(points: readonly Point[] | readonly (readonly Point[])[], options?: RoughOptions): Drawable {
    const closeShape = options?.closeShape ?? this.baseOptions?.closeShape ?? false;
    return this.generate(canonicalCurve(points, closeShape), options);
  }

  path(d: string, options?: RoughOptions): Drawable {
    const simplification = options?.simplification ?? this.baseOptions?.simplification;
    return this.generate(canonicalPath(d, simplification), options);
  }

  toPaths(drawable: Drawable, precision?: number): PathInfo[] {
    return drawableToPaths(drawable, precision);
  }

  layerToPathData(layer: { readonly ops: Uint8Array; readonly coords: Float64Array }, precision?: number): string {
    return layerToPathData(layer, precision);
  }
}

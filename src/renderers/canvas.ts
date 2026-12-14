import { Config, Drawable, DrawLayer, OpCode, Point, ResolvedOptions, RoughOptions } from '../core/types.js';
import { RoughGenerator } from '../generator.js';

type CanvasTarget = HTMLCanvasElement | OffscreenCanvas;
type CanvasCtx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const seenLayers = new WeakSet<DrawLayer>();
const path2DCache = new WeakMap<DrawLayer, Path2D>();
const EMPTY_DASH: number[] = [];

function buildPath2D(layer: DrawLayer): Path2D {
  const path = new Path2D();
  const { ops, coords } = layer;
  let ci = 0;
  for (let i = 0; i < ops.length; i++) {
    switch (ops[i]) {
      case OpCode.MOVE:
        path.moveTo(coords[ci++]!, coords[ci++]!);
        break;
      case OpCode.LINE:
        path.lineTo(coords[ci++]!, coords[ci++]!);
        break;
      case OpCode.QUAD:
        path.quadraticCurveTo(coords[ci++]!, coords[ci++]!, coords[ci++]!, coords[ci++]!);
        break;
      case OpCode.CUBIC:
        path.bezierCurveTo(
          coords[ci++]!,
          coords[ci++]!,
          coords[ci++]!,
          coords[ci++]!,
          coords[ci++]!,
          coords[ci++]!,
        );
        break;
      case OpCode.CLOSE:
        path.closePath();
        break;
    }
  }
  return path;
}

function replayLayerDirect(ctx: CanvasCtx, layer: DrawLayer): void {
  const { ops, coords } = layer;
  let ci = 0;
  ctx.beginPath();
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

export class RoughCanvas {
  private readonly gen: RoughGenerator;
  private readonly canvas: CanvasTarget;
  private readonly ctx: CanvasCtx;

  constructor(canvas: CanvasTarget, config?: Config) {
    this.canvas = canvas;
    const ctx = this.canvas.getContext('2d') as CanvasCtx | null;
    if (!ctx) {
      throw new Error('RoughCanvas: unable to acquire 2D rendering context.');
    }
    this.ctx = ctx;
    this.gen = new RoughGenerator(config);
  }

  get generator(): RoughGenerator {
    return this.gen;
  }

  getDefaultOptions(): ResolvedOptions {
    return this.gen.defaultOptions;
  }

  /**
   * Eagerly compile and cache Path2D objects for all layers of a Drawable
   * so even the first animation frame hits the fast Path2D path.
   */
  prepare(drawable: Drawable): void {
    if (typeof Path2D === 'undefined') {
      return;
    }
    const layers = drawable.layers;
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i]!;
      if (layer.ops.length > 0 && !path2DCache.has(layer)) {
        path2DCache.set(layer, buildPath2D(layer));
        seenLayers.add(layer);
      }
    }
  }

  /**
   * Draw a Drawable onto the canvas.
   * Uses direct typed-array replay on first draw (zero Path2D allocation for one-shot shapes)
   * and lazily promotes to cached Path2D on the 2nd+ draw (~5-15x faster redraws).
   */
  draw(drawable: Drawable): void {
    const layers = drawable.layers;
    const len = layers.length;
    if (len === 0) {
      return;
    }

    const ctx = this.ctx;
    const canPath2D = typeof Path2D !== 'undefined';

    ctx.save();
    let dashDirty = false;
    let lastCap: CanvasLineCap | undefined;
    let lastJoin: CanvasLineJoin | undefined;

    for (let i = 0; i < len; i++) {
      const layer = layers[i]!;
      if (layer.ops.length === 0) {
        continue;
      }
      const style = layer.style;
      if (style.color === 'none' || style.color === '') {
        continue;
      }

      let cachedPath: Path2D | undefined;
      if (canPath2D) {
        cachedPath = path2DCache.get(layer);
        if (cachedPath === undefined) {
          if (seenLayers.has(layer)) {
            cachedPath = buildPath2D(layer);
            path2DCache.set(layer, cachedPath);
          } else {
            seenLayers.add(layer);
          }
        }
      }

      if (layer.mode === 'fill') {
        ctx.fillStyle = style.color;
        const rule = style.fillRule ?? 'nonzero';
        if (cachedPath !== undefined) {
          ctx.fill(cachedPath, rule);
        } else {
          replayLayerDirect(ctx, layer);
          ctx.fill(rule);
        }
      } else {
        ctx.strokeStyle = style.color;
        ctx.lineWidth = style.width ?? 1;

        const cap = style.lineCap ?? 'butt';
        if (cap !== lastCap) {
          ctx.lineCap = cap;
          lastCap = cap;
        }
        const join = style.lineJoin ?? 'miter';
        if (join !== lastJoin) {
          ctx.lineJoin = join;
          lastJoin = join;
        }

        if (style.dash && style.dash.length > 0) {
          ctx.setLineDash(style.dash as number[]);
          ctx.lineDashOffset = style.dashOffset ?? 0;
          dashDirty = true;
        } else if (dashDirty) {
          ctx.setLineDash(EMPTY_DASH);
          ctx.lineDashOffset = 0;
          dashDirty = false;
        }

        if (cachedPath !== undefined) {
          ctx.stroke(cachedPath);
        } else {
          replayLayerDirect(ctx, layer);
          ctx.stroke();
        }
      }
    }

    ctx.restore();
  }

  line(x1: number, y1: number, x2: number, y2: number, options?: RoughOptions): Drawable {
    const d = this.gen.line(x1, y1, x2, y2, options);
    this.draw(d);
    return d;
  }

  rectangle(x: number, y: number, width: number, height: number, options?: RoughOptions): Drawable {
    const d = this.gen.rectangle(x, y, width, height, options);
    this.draw(d);
    return d;
  }

  roundRect(
    x: number,
    y: number,
    width: number,
    height: number,
    radii: number | readonly number[],
    options?: RoughOptions,
  ): Drawable {
    const d = this.gen.roundRect(x, y, width, height, radii, options);
    this.draw(d);
    return d;
  }

  ellipse(x: number, y: number, width: number, height: number, options?: RoughOptions): Drawable {
    const d = this.gen.ellipse(x, y, width, height, options);
    this.draw(d);
    return d;
  }

  circle(x: number, y: number, diameter: number, options?: RoughOptions): Drawable {
    const d = this.gen.circle(x, y, diameter, options);
    this.draw(d);
    return d;
  }

  linearPath(points: readonly Point[], options?: RoughOptions): Drawable {
    const d = this.gen.linearPath(points, options);
    this.draw(d);
    return d;
  }

  polygon(points: readonly Point[], options?: RoughOptions): Drawable {
    const d = this.gen.polygon(points, options);
    this.draw(d);
    return d;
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
    const d = this.gen.arc(x, y, width, height, start, stop, closed, options);
    this.draw(d);
    return d;
  }

  curve(points: readonly Point[] | readonly (readonly Point[])[], options?: RoughOptions): Drawable {
    const d = this.gen.curve(points, options);
    this.draw(d);
    return d;
  }

  path(d: string, options?: RoughOptions): Drawable {
    const drawing = this.gen.path(d, options);
    this.draw(drawing);
    return drawing;
  }
}

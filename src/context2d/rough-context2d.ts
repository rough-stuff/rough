import {
  CanonicalShape,
  CanonicalSubpath,
  Drawable,
  FillRule,
  OpCode,
  RoughOptions,
} from '../core/types.js';
import { AffineMatrix } from '../core/geometry.js';
import { hashSeed, PRNG, randomSeed } from '../core/prng.js';
import { getFiller, getStyle } from '../core/registry.js';
import { resolveOptions } from '../generator.js';
import { createFillRegion } from '../fillers/region.js';
import { generateShadow3DLayers } from '../extrude/shadow3d.js';
import { RoughPath2D } from './rough-path2d.js';

interface SavedState {
  ctm: AffineMatrix;
  roughOptions: RoughOptions;
  dash: number[];
  dashOffset: number;
}

function replayLayer(ctx: CanvasRenderingContext2D, ops: Uint8Array, coords: Float64Array): void {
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

function transformSubpath(sp: CanonicalSubpath, m: AffineMatrix): CanonicalSubpath {
  const coords = new Float64Array(sp.coords.length);
  for (let i = 0; i < coords.length; i += 2) {
    const x = sp.coords[i]!;
    const y = sp.coords[i + 1]!;
    coords[i] = m.applyX(x, y);
    coords[i + 1] = m.applyY(x, y);
  }
  return { ops: sp.ops, coords, closed: sp.closed };
}

/**
 * Drop-in HTML CanvasRenderingContext2D adapter that draws rough shapes using Rough.js v5.
 * Swap a single line — `const ctx = new RoughContext2D(canvas.getContext('2d')!, opts)` —
 * and existing Canvas2D code renders hand-drawn while preserving CTM transforms, gradients,
 * patterns, save/restore state stacks, clipping, images, and text.
 */
export class RoughContext2D {
  private readonly ctx: CanvasRenderingContext2D;
  private roughOptions: RoughOptions;
  private ctm = new AffineMatrix();
  private stateStack: SavedState[] = [];
  private dash: number[] = [];
  private dashOffsetValue = 0;

  private path = new RoughPath2D();
  private pathStartCtm = new AffineMatrix();
  private pathMixedCtm = false;

  private baseSeed: number;
  private drawCounter = 0;

  constructor(ctx: CanvasRenderingContext2D, options: RoughOptions = {}) {
    this.ctx = ctx;
    this.roughOptions = { ...options };
    this.baseSeed = options.seed !== undefined ? (options.seed >>> 0) : randomSeed();
  }

  /** Access the underlying native CanvasRenderingContext2D. */
  get nativeContext(): CanvasRenderingContext2D {
    return this.ctx;
  }

  get canvas(): HTMLCanvasElement {
    return this.ctx.canvas;
  }

  /** Update Rough.js rendering options (tracked across save()/restore()). */
  setRoughOptions(options: Partial<RoughOptions>): void {
    this.roughOptions = { ...this.roughOptions, ...options };
    if (options.seed !== undefined) {
      this.baseSeed = options.seed >>> 0;
      this.drawCounter = 0;
    }
  }

  getRoughOptions(): Readonly<RoughOptions> {
    return this.roughOptions;
  }

  /** Set a fixed base seed and reset the per-draw sequence counter. */
  setSeed(seed: number): void {
    this.baseSeed = seed >>> 0;
    this.drawCounter = 0;
  }

  /**
   * Call at the start of each requestAnimationFrame tick to eliminate frame-to-frame
   * line-boil flicker in animated Canvas2D scenes.
   */
  resetFrameSeed(): void {
    this.drawCounter = 0;
  }

  private nextDrawSeed(): number {
    return hashSeed(this.baseSeed, this.drawCounter++);
  }

  private ctmMatches(a: AffineMatrix, b: AffineMatrix): boolean {
    return a.a === b.a && a.b === b.b && a.c === b.c && a.d === b.d && a.e === b.e && a.f === b.f;
  }

  private promotePathToDeviceSpaceIfStarted(): void {
    if (!this.pathMixedCtm && this.path.hasAnyPoint) {
      this.path.transformInPlace(this.pathStartCtm);
      this.pathMixedCtm = true;
    } else if (!this.pathMixedCtm) {
      this.pathStartCtm = this.ctm.clone();
    }
  }

  // --- State Stack ---

  save(): void {
    this.stateStack.push({
      ctm: this.ctm.clone(),
      roughOptions: { ...this.roughOptions },
      dash: this.dash.slice(),
      dashOffset: this.dashOffsetValue,
    });
    this.ctx.save();
  }

  restore(): void {
    const prev = this.stateStack.pop();
    if (prev) {
      this.promotePathToDeviceSpaceIfStarted();
      this.ctm = prev.ctm;
      this.roughOptions = prev.roughOptions;
      this.dash = prev.dash;
      this.dashOffsetValue = prev.dashOffset;
      if (!this.pathMixedCtm) {
        this.pathStartCtm = this.ctm.clone();
      }
    }
    this.ctx.restore();
  }

  reset(): void {
    this.stateStack.length = 0;
    this.ctm.reset();
    this.dash = [];
    this.dashOffsetValue = 0;
    this.beginPath();
    if (typeof (this.ctx as unknown as { reset?: () => void }).reset === 'function') {
      (this.ctx as unknown as { reset: () => void }).reset();
    }
  }

  // --- Transform Stack (CTM) ---

  translate(x: number, y: number): void {
    this.promotePathToDeviceSpaceIfStarted();
    this.ctm.translate(x, y);
    if (!this.pathMixedCtm) this.pathStartCtm = this.ctm.clone();
    this.ctx.translate(x, y);
  }

  scale(x: number, y: number): void {
    this.promotePathToDeviceSpaceIfStarted();
    this.ctm.scale(x, y);
    if (!this.pathMixedCtm) this.pathStartCtm = this.ctm.clone();
    this.ctx.scale(x, y);
  }

  rotate(angle: number): void {
    this.promotePathToDeviceSpaceIfStarted();
    this.ctm.rotate(angle);
    if (!this.pathMixedCtm) this.pathStartCtm = this.ctm.clone();
    this.ctx.rotate(angle);
  }

  transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.promotePathToDeviceSpaceIfStarted();
    this.ctm.multiply(a, b, c, d, e, f);
    if (!this.pathMixedCtm) this.pathStartCtm = this.ctm.clone();
    this.ctx.transform(a, b, c, d, e, f);
  }

  setTransform(
    aOrMatrix?: number | DOMMatrix2DInit,
    b?: number,
    c?: number,
    d?: number,
    e?: number,
    f?: number,
  ): void {
    this.promotePathToDeviceSpaceIfStarted();
    if (typeof aOrMatrix === 'number') {
      this.ctm.set(aOrMatrix, b ?? 0, c ?? 0, d ?? 1, e ?? 0, f ?? 0);
      this.ctx.setTransform(aOrMatrix, b ?? 0, c ?? 0, d ?? 1, e ?? 0, f ?? 0);
    } else if (aOrMatrix) {
      this.ctm.set(
        aOrMatrix.a ?? 1,
        aOrMatrix.b ?? 0,
        aOrMatrix.c ?? 0,
        aOrMatrix.d ?? 1,
        aOrMatrix.e ?? 0,
        aOrMatrix.f ?? 0,
      );
      this.ctx.setTransform(aOrMatrix);
    } else {
      this.ctm.reset();
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    if (!this.pathMixedCtm) this.pathStartCtm = this.ctm.clone();
  }

  resetTransform(): void {
    this.setTransform(1, 0, 0, 1, 0, 0);
  }

  getTransform(): DOMMatrix {
    if (typeof this.ctx.getTransform === 'function') {
      return this.ctx.getTransform();
    }
    const m = this.ctm;
    return { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f } as DOMMatrix;
  }

  // --- Path Builder ---

  beginPath(): void {
    this.path.reset();
    this.pathMixedCtm = false;
    this.pathStartCtm = this.ctm.clone();
    this.ctx.beginPath();
  }

  moveTo(x: number, y: number): void {
    if (this.pathMixedCtm) {
      this.path.moveTo(this.ctm.applyX(x, y), this.ctm.applyY(x, y));
    } else {
      this.path.moveTo(x, y);
    }
    this.ctx.moveTo(x, y);
  }

  lineTo(x: number, y: number): void {
    if (this.pathMixedCtm) {
      this.path.lineTo(this.ctm.applyX(x, y), this.ctm.applyY(x, y));
    } else {
      this.path.lineTo(x, y);
    }
    this.ctx.lineTo(x, y);
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    if (this.pathMixedCtm) {
      this.path.quadraticCurveTo(
        this.ctm.applyX(cpx, cpy),
        this.ctm.applyY(cpx, cpy),
        this.ctm.applyX(x, y),
        this.ctm.applyY(x, y),
      );
    } else {
      this.path.quadraticCurveTo(cpx, cpy, x, y);
    }
    this.ctx.quadraticCurveTo(cpx, cpy, x, y);
  }

  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
    if (this.pathMixedCtm) {
      this.path.bezierCurveTo(
        this.ctm.applyX(cp1x, cp1y),
        this.ctm.applyY(cp1x, cp1y),
        this.ctm.applyX(cp2x, cp2y),
        this.ctm.applyY(cp2x, cp2y),
        this.ctm.applyX(x, y),
        this.ctm.applyY(x, y),
      );
    } else {
      this.path.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x, y);
    }
    this.ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x, y);
  }

  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise = false): void {
    if (this.pathMixedCtm) {
      const tmp = new RoughPath2D();
      tmp.arc(x, y, radius, startAngle, endAngle, counterclockwise);
      this.path.addPath(tmp, this.ctm);
    } else {
      this.path.arc(x, y, radius, startAngle, endAngle, counterclockwise);
    }
    this.ctx.arc(x, y, radius, startAngle, endAngle, counterclockwise);
  }

  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void {
    if (this.pathMixedCtm) {
      this.path.arcTo(
        this.ctm.applyX(x1, y1),
        this.ctm.applyY(x1, y1),
        this.ctm.applyX(x2, y2),
        this.ctm.applyY(x2, y2),
        radius * this.ctm.averageScale(),
      );
    } else {
      this.path.arcTo(x1, y1, x2, y2, radius);
    }
    this.ctx.arcTo(x1, y1, x2, y2, radius);
  }

  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise = false,
  ): void {
    if (this.pathMixedCtm) {
      const tmp = new RoughPath2D();
      tmp.ellipse(x, y, radiusX, radiusY, rotation, startAngle, endAngle, counterclockwise);
      this.path.addPath(tmp, this.ctm);
    } else {
      this.path.ellipse(x, y, radiusX, radiusY, rotation, startAngle, endAngle, counterclockwise);
    }
    this.ctx.ellipse(x, y, radiusX, radiusY, rotation, startAngle, endAngle, counterclockwise);
  }

  rect(x: number, y: number, w: number, h: number): void {
    if (this.pathMixedCtm) {
      const tmp = new RoughPath2D();
      tmp.rect(x, y, w, h);
      this.path.addPath(tmp, this.ctm);
    } else {
      this.path.rect(x, y, w, h);
    }
    this.ctx.rect(x, y, w, h);
  }

  roundRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radii?: number | DOMPointInit | Iterable<number | DOMPointInit>,
  ): void {
    if (this.pathMixedCtm) {
      const tmp = new RoughPath2D();
      tmp.roundRect(x, y, w, h, radii);
      this.path.addPath(tmp, this.ctm);
    } else {
      this.path.roundRect(x, y, w, h, radii);
    }
    if (typeof this.ctx.roundRect === 'function') {
      const normalizedRadii =
        radii !== undefined &&
        typeof radii === 'object' &&
        Symbol.iterator in radii &&
        !Array.isArray(radii)
          ? Array.from(radii)
          : (radii as number | DOMPointInit | (number | DOMPointInit)[] | undefined);
      this.ctx.roundRect(x, y, w, h, normalizedRadii);
    }
  }

  closePath(): void {
    this.path.closePath();
    this.ctx.closePath();
  }

  // --- Internal Rough Drawing Execution ---

  private renderLayersToNative(drawable: Drawable, inDeviceSpace: boolean): void {
    const ctx = this.ctx;
    ctx.save();
    if (inDeviceSpace) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    let dashDirty = false;
    for (let i = 0; i < drawable.layers.length; i++) {
      const layer = drawable.layers[i]!;
      if (layer.ops.length === 0) continue;
      const st = layer.style;
      if (st.color === 'none' || st.color === '') continue;

      replayLayer(ctx, layer.ops, layer.coords);
      if (layer.mode === 'fill') {
        ctx.fillStyle = st.color;
        ctx.fill(st.fillRule ?? 'nonzero');
      } else {
        ctx.strokeStyle = st.color;
        ctx.lineWidth = st.width ?? 1;
        if (st.lineCap) ctx.lineCap = st.lineCap;
        if (st.lineJoin) ctx.lineJoin = st.lineJoin;
        if (st.dash && st.dash.length > 0) {
          ctx.setLineDash(st.dash as number[]);
          ctx.lineDashOffset = st.dashOffset ?? 0;
          dashDirty = true;
        } else if (dashDirty) {
          ctx.setLineDash([]);
          ctx.lineDashOffset = 0;
          dashDirty = false;
        }
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawSubpaths(
    subpaths: readonly CanonicalSubpath[],
    action: 'fill' | 'stroke',
    fillRule: FillRule,
    inDeviceSpace: boolean,
  ): void {
    if (subpaths.length === 0) {
      return;
    }

    const scale = inDeviceSpace ? Math.max(0.1, this.ctm.averageScale()) : 1;
    const drawSeed = this.nextDrawSeed();
    const baseOpts: RoughOptions = {
      ...this.roughOptions,
      seed: drawSeed,
      fillRule,
      stroke: action === 'stroke' ? this.ctx.strokeStyle : 'none',
      strokeWidth: (this.ctx.lineWidth || 1) * scale,
      fill: action === 'fill' ? this.ctx.fillStyle : 'none',
      ...(action === 'stroke' && this.dash.length > 0
        ? { strokeDash: this.dash.map((d) => d * scale), strokeDashOffset: this.dashOffsetValue * scale }
        : {}),
    };

    const resolved = resolveOptions(undefined, baseOpts);
    const prng = new PRNG(resolved.seed);
    let anyClosed = false;
    for (let i = 0; i < subpaths.length; i++) {
      if (subpaths[i]!.closed) {
        anyClosed = true;
        break;
      }
    }

    const shape: CanonicalShape = {
      kind: 'path',
      closed: anyClosed || action === 'fill',
      subpaths,
    };

    const layers = [];

    // Support shadow3d on fill() calls when configured in roughOptions
    if (action === 'fill' && resolved.shadow3d && resolved.shadow3d.depth > 0) {
      const shadowLayers = generateShadow3DLayers(shape, resolved, resolved.shadow3d, prng.fork(4));
      for (let i = 0; i < shadowLayers.length; i++) {
        layers.push(shadowLayers[i]!);
      }
    }

    if (action === 'fill') {
      const filler = getFiller(resolved.fillStyle);
      const fillRenderer = getStyle(resolved.fillRenderStyle);
      const region = createFillRegion(subpaths, fillRule);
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
          color: this.ctx.fillStyle,
          width: resolved.fillWeight,
          fillRule,
          ...(resolved.fillDash ? { dash: resolved.fillDash } : {}),
          ...(resolved.fillDashOffset !== undefined ? { dashOffset: resolved.fillDashOffset } : {}),
        });
        for (let i = 0; i < fillLayers.length; i++) {
          layers.push(fillLayers[i]!);
        }
      }
    } else {
      const outlineRenderer = getStyle(resolved.style);
      const strokeLayers = outlineRenderer.renderOutline(shape, {
        options: resolved,
        prng: prng.fork(1),
        role: 'stroke',
        color: this.ctx.strokeStyle,
        width: resolved.strokeWidth,
        fillRule,
        ...(resolved.strokeDash ? { dash: resolved.strokeDash } : {}),
        ...(resolved.strokeDashOffset !== undefined ? { dashOffset: resolved.strokeDashOffset } : {}),
      });
      for (let i = 0; i < strokeLayers.length; i++) {
        layers.push(strokeLayers[i]!);
      }
    }

    const drawable: Drawable = {
      version: 5,
      shape: 'path',
      seed: resolved.seed,
      layers,
      options: resolved,
    };
    this.renderLayersToNative(drawable, inDeviceSpace);
  }

  private collectCurrentPath(): { subpaths: CanonicalSubpath[]; inDeviceSpace: boolean } {
    const sps = this.path.getSubpaths();
    if (this.pathMixedCtm) {
      return { subpaths: sps, inDeviceSpace: true };
    }
    if (this.ctmMatches(this.pathStartCtm, this.ctm)) {
      return { subpaths: sps, inDeviceSpace: false };
    }
    return {
      subpaths: sps.map((sp) => transformSubpath(sp, this.pathStartCtm)),
      inDeviceSpace: true,
    };
  }

  // --- Drawing Operations ---

  fill(pathOrRule?: RoughPath2D | Path2D | CanvasFillRule, fillRule?: CanvasFillRule): void {
    if (pathOrRule instanceof RoughPath2D) {
      this.drawSubpaths(pathOrRule.getSubpaths(), 'fill', fillRule ?? 'nonzero', false);
      return;
    }
    if (typeof Path2D !== 'undefined' && pathOrRule instanceof Path2D) {
      // Opaque native Path2D falls back gracefully to native ctx
      this.ctx.fill(pathOrRule, fillRule ?? 'nonzero');
      return;
    }
    const rule: FillRule = (typeof pathOrRule === 'string' ? pathOrRule : 'nonzero') as FillRule;
    const { subpaths, inDeviceSpace } = this.collectCurrentPath();
    this.drawSubpaths(subpaths, 'fill', rule, inDeviceSpace);
  }

  stroke(path?: RoughPath2D | Path2D): void {
    if (path instanceof RoughPath2D) {
      this.drawSubpaths(path.getSubpaths(), 'stroke', 'nonzero', false);
      return;
    }
    if (typeof Path2D !== 'undefined' && path instanceof Path2D) {
      this.ctx.stroke(path);
      return;
    }
    const { subpaths, inDeviceSpace } = this.collectCurrentPath();
    this.drawSubpaths(subpaths, 'stroke', 'nonzero', inDeviceSpace);
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    const tmp = new RoughPath2D();
    tmp.rect(x, y, w, h);
    this.drawSubpaths(tmp.getSubpaths(), 'fill', 'nonzero', false);
  }

  strokeRect(x: number, y: number, w: number, h: number): void {
    const tmp = new RoughPath2D();
    tmp.rect(x, y, w, h);
    this.drawSubpaths(tmp.getSubpaths(), 'stroke', 'nonzero', false);
  }

  clearRect(x: number, y: number, w: number, h: number): void {
    this.ctx.clearRect(x, y, w, h);
  }

  // --- Native Passthroughs (Clip, Text, Images, Gradients, Patterns, Line Dash, Hit Test) ---

  clip(pathOrRule?: RoughPath2D | Path2D | CanvasFillRule, fillRule?: CanvasFillRule): void {
    if (pathOrRule instanceof RoughPath2D) {
      pathOrRule.replayToContext(this.ctx);
      this.ctx.clip(fillRule ?? 'nonzero');
      return;
    }
    if (typeof Path2D !== 'undefined' && pathOrRule instanceof Path2D) {
      this.ctx.clip(pathOrRule, fillRule ?? 'nonzero');
      return;
    }
    this.ctx.clip((pathOrRule as CanvasFillRule | undefined) ?? 'nonzero');
  }

  setLineDash(segments: number[]): void {
    this.dash = segments.slice();
    this.ctx.setLineDash(segments);
  }

  getLineDash(): number[] {
    return this.dash.slice();
  }

  isPointInPath(x: number, y: number, fillRule?: CanvasFillRule): boolean;
  isPointInPath(path: Path2D, x: number, y: number, fillRule?: CanvasFillRule): boolean;
  isPointInPath(a: Path2D | number, b: number, c?: number | CanvasFillRule, d?: CanvasFillRule): boolean {
    if (typeof a === 'number') {
      return this.ctx.isPointInPath(a, b, c as CanvasFillRule | undefined);
    }
    return this.ctx.isPointInPath(a, b, c as number, d);
  }

  isPointInStroke(x: number, y: number): boolean;
  isPointInStroke(path: Path2D, x: number, y: number): boolean;
  isPointInStroke(a: Path2D | number, b: number, c?: number): boolean {
    if (typeof a === 'number') {
      return this.ctx.isPointInStroke(a, b);
    }
    return this.ctx.isPointInStroke(a, b, c!);
  }

  fillText(text: string, x: number, y: number, maxWidth?: number): void {
    this.ctx.fillText(text, x, y, maxWidth);
  }

  strokeText(text: string, x: number, y: number, maxWidth?: number): void {
    this.ctx.strokeText(text, x, y, maxWidth);
  }

  measureText(text: string): TextMetrics {
    return this.ctx.measureText(text);
  }

  drawImage(image: CanvasImageSource, dx: number, dy: number): void;
  drawImage(image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void;
  drawImage(
    image: CanvasImageSource,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  drawImage(...args: unknown[]): void {
    (this.ctx.drawImage as (...a: unknown[]) => void)(...args);
  }

  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
    return this.ctx.createLinearGradient(x0, y0, x1, y1);
  }

  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): CanvasGradient {
    return this.ctx.createRadialGradient(x0, y0, r0, x1, y1, r1);
  }

  createConicGradient(startAngle: number, x: number, y: number): CanvasGradient {
    return this.ctx.createConicGradient(startAngle, x, y);
  }

  createPattern(image: CanvasImageSource, repetition: string | null): CanvasPattern | null {
    return this.ctx.createPattern(image, repetition);
  }

  createImageData(sw: number, sh: number, settings?: ImageDataSettings): ImageData;
  createImageData(imagedata: ImageData): ImageData;
  createImageData(...args: unknown[]): ImageData {
    return (this.ctx.createImageData as (...a: unknown[]) => ImageData)(...args);
  }

  getImageData(sx: number, sy: number, sw: number, sh: number, settings?: ImageDataSettings): ImageData {
    return this.ctx.getImageData(sx, sy, sw, sh, settings);
  }

  putImageData(imagedata: ImageData, dx: number, dy: number): void;
  putImageData(
    imagedata: ImageData,
    dx: number,
    dy: number,
    dirtyX: number,
    dirtyY: number,
    dirtyWidth: number,
    dirtyHeight: number,
  ): void;
  putImageData(...args: unknown[]): void {
    (this.ctx.putImageData as (...a: unknown[]) => void)(...args);
  }

  drawFocusIfNeeded(element: Element): void;
  drawFocusIfNeeded(path: Path2D, element: Element): void;
  drawFocusIfNeeded(...args: unknown[]): void {
    (this.ctx.drawFocusIfNeeded as (...a: unknown[]) => void)(...args);
  }

  getContextAttributes(): CanvasRenderingContext2DSettings {
    return this.ctx.getContextAttributes();
  }

  // --- Forwarded Style & Context Properties ---

  get fillStyle(): string | CanvasGradient | CanvasPattern { return this.ctx.fillStyle; }
  set fillStyle(v: string | CanvasGradient | CanvasPattern) { this.ctx.fillStyle = v; }

  get strokeStyle(): string | CanvasGradient | CanvasPattern { return this.ctx.strokeStyle; }
  set strokeStyle(v: string | CanvasGradient | CanvasPattern) { this.ctx.strokeStyle = v; }

  get lineWidth(): number { return this.ctx.lineWidth; }
  set lineWidth(v: number) { this.ctx.lineWidth = v; }

  get lineCap(): CanvasLineCap { return this.ctx.lineCap; }
  set lineCap(v: CanvasLineCap) { this.ctx.lineCap = v; }

  get lineJoin(): CanvasLineJoin { return this.ctx.lineJoin; }
  set lineJoin(v: CanvasLineJoin) { this.ctx.lineJoin = v; }

  get miterLimit(): number { return this.ctx.miterLimit; }
  set miterLimit(v: number) { this.ctx.miterLimit = v; }

  get lineDashOffset(): number { return this.dashOffsetValue; }
  set lineDashOffset(v: number) {
    this.dashOffsetValue = v;
    this.ctx.lineDashOffset = v;
  }

  get globalAlpha(): number { return this.ctx.globalAlpha; }
  set globalAlpha(v: number) { this.ctx.globalAlpha = v; }

  get globalCompositeOperation(): GlobalCompositeOperation { return this.ctx.globalCompositeOperation; }
  set globalCompositeOperation(v: GlobalCompositeOperation) { this.ctx.globalCompositeOperation = v; }

  get shadowBlur(): number { return this.ctx.shadowBlur; }
  set shadowBlur(v: number) { this.ctx.shadowBlur = v; }

  get shadowColor(): string { return this.ctx.shadowColor; }
  set shadowColor(v: string) { this.ctx.shadowColor = v; }

  get shadowOffsetX(): number { return this.ctx.shadowOffsetX; }
  set shadowOffsetX(v: number) { this.ctx.shadowOffsetX = v; }

  get shadowOffsetY(): number { return this.ctx.shadowOffsetY; }
  set shadowOffsetY(v: number) { this.ctx.shadowOffsetY = v; }

  get font(): string { return this.ctx.font; }
  set font(v: string) { this.ctx.font = v; }

  get textAlign(): CanvasTextAlign { return this.ctx.textAlign; }
  set textAlign(v: CanvasTextAlign) { this.ctx.textAlign = v; }

  get textBaseline(): CanvasTextBaseline { return this.ctx.textBaseline; }
  set textBaseline(v: CanvasTextBaseline) { this.ctx.textBaseline = v; }

  get direction(): CanvasDirection { return this.ctx.direction; }
  set direction(v: CanvasDirection) { this.ctx.direction = v; }

  get filter(): string { return this.ctx.filter; }
  set filter(v: string) { this.ctx.filter = v; }

  get imageSmoothingEnabled(): boolean { return this.ctx.imageSmoothingEnabled; }
  set imageSmoothingEnabled(v: boolean) { this.ctx.imageSmoothingEnabled = v; }

  get imageSmoothingQuality(): ImageSmoothingQuality { return this.ctx.imageSmoothingQuality; }
  set imageSmoothingQuality(v: ImageSmoothingQuality) { this.ctx.imageSmoothingQuality = v; }
}

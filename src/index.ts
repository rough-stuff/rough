import { Config, RoughOptions } from './core/types.js';
import { RoughCanvas } from './renderers/canvas.js';
import { RoughSVG, toSVGString } from './renderers/svg.js';
import { RoughGenerator } from './generator.js';
import { RoughContext2D, RoughPath2D } from './context2d/index.js';
import { getBounds } from './core/bounds.js';
import { deserializeDrawable, hitTest, serializeDrawable } from './core/serialize.js';
import { registerFiller, registerStyle } from './core/registry.js';
import { registerBuiltins } from './register-builtins.js';

export * from './core.js';
export { validateOpBuffer } from './core/op-buffer.js';
export { hashSeed } from './core/prng.js';
export {
  CIRCLE_KAPPA,
  AffineMatrix,
  ramanujanPerimeter,
  evalQuad1D,
  evalCubic1D,
  evalCubicDeriv1D,
  splitCubic2D,
  splitQuad2D,
  emitCatmullRomPacked,
  emitCatmullRomPoints,
  signedPolygonArea,
  pointInContours,
  distToSegmentSq,
} from './core/geometry.js';
export { parseSVGPath, emitArcToCubics } from './core/path-parser.js';
export { flattenSubpath, simplifyPolyline } from './core/flatten.js';
export {
  canonicalLine,
  canonicalRectangle,
  canonicalRoundRect,
  canonicalEllipse,
  canonicalLinearPath,
  canonicalPolygon,
  canonicalArc,
  canonicalCurve,
  canonicalPath,
  buildExactEllipseBuffer,
} from './core/canonical.js';
export { serializeDrawable, deserializeDrawable, hitTest } from './core/serialize.js';
export { scanlineSegments, scanlineRows, rotateContours } from './fillers/scanline.js';
export { buildMonotoneChains } from './fillers/monotone-chains.js';
export { hachureFiller } from './fillers/hachure-filler.js';
export { crossHatchFiller } from './fillers/cross-hatch-filler.js';
export { zigzagFiller } from './fillers/zigzag-filler.js';
export { serpentineFiller } from './fillers/serpentine-filler.js';
export { dotFiller } from './fillers/dot-filler.js';
export { dashedFiller } from './fillers/dashed-filler.js';
export { noise1D, fbm1D, periodicNoise1D, periodicFbm1D } from './styles/noise.js';
export { markerStyle } from './styles/marker-style.js';
export { wobblyStyle } from './styles/wobbly-style.js';
export { generateShadow3DLayers } from './extrude/shadow3d.js';
export { RoughContext2D, RoughPath2D, createRoughContext2D } from './context2d/index.js';

// Register all built-in fillers, rendering styles, analytical scanline & 3D extrusion engines
registerBuiltins();

const rough = {
  canvas(canvas: HTMLCanvasElement | OffscreenCanvas, config?: Config): RoughCanvas {
    return new RoughCanvas(canvas, config);
  },

  svg(svg: SVGSVGElement, config?: Config): RoughSVG {
    return new RoughSVG(svg, config);
  },

  generator(config?: Config): RoughGenerator {
    return new RoughGenerator(config);
  },

  context2d(ctx: CanvasRenderingContext2D, options?: RoughOptions): RoughContext2D {
    return new RoughContext2D(ctx, options);
  },

  RoughPath2D,

  newSeed(): number {
    return RoughGenerator.newSeed();
  },

  getBounds,
  hitTest,
  toSVGString,
  serializeDrawable,
  deserializeDrawable,
  registerStyle,
  registerFiller,
};

export default rough;

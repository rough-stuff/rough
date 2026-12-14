// Lean core subpath export (`roughjs/core`) — registers only normal + sketch styles and solid filler
// so consumers can tree-shake extra styles/fillers or supply inline plugins.

export * from './core/types.js';
export { OpBufferBuilder, OP_ARITY } from './core/op-buffer.js';
export { PRNG, randomSeed } from './core/prng.js';
export { getBounds, getLayerBounds } from './core/bounds.js';
export {
  registerStyle,
  getStyle,
  hasStyle,
  listStyles,
  registerFiller,
  getFiller,
  hasFiller,
  listFillers,
} from './core/registry.js';
export { layerToPathData, drawableToPaths } from './renderers/path-string.js';
export { RoughCanvas } from './renderers/canvas.js';
export { RoughSVG, toSVGString } from './renderers/svg.js';
export type { SVGStringAttributes } from './renderers/svg.js';
export { RoughGenerator, resolveOptions } from './generator.js';
export { normalStyle } from './styles/normal-style.js';
export { sketchStyle } from './styles/sketch-style.js';
export { solidFiller } from './fillers/solid-filler.js';
export { createFillRegion } from './fillers/region.js';

import { registerFiller, registerStyle } from './core/registry.js';
import { normalStyle } from './styles/normal-style.js';
import { sketchStyle } from './styles/sketch-style.js';
import { solidFiller } from './fillers/solid-filler.js';

registerStyle(normalStyle);
registerStyle(sketchStyle);
registerFiller(solidFiller);

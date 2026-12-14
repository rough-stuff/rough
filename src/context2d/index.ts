import { RoughOptions } from '../core/types.js';
import { registerBuiltins } from '../register-builtins.js';
import { RoughContext2D } from './rough-context2d.js';

registerBuiltins();

export { RoughContext2D } from './rough-context2d.js';
export { RoughPath2D } from './rough-path2d.js';

/** Convenience factory wrapping a native CanvasRenderingContext2D in a drop-in RoughContext2D. */
export function createRoughContext2D(
  ctx: CanvasRenderingContext2D,
  options?: RoughOptions,
): RoughContext2D {
  return new RoughContext2D(ctx, options);
}

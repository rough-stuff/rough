import { registerFiller, registerStyle } from './core/registry.js';
import { setScanlineEngine } from './fillers/region.js';
import { scanlineRows, scanlineSegments } from './fillers/scanline.js';
import { solidFiller } from './fillers/solid-filler.js';
import { hachureFiller } from './fillers/hachure-filler.js';
import { crossHatchFiller } from './fillers/cross-hatch-filler.js';
import { zigzagFiller } from './fillers/zigzag-filler.js';
import { serpentineFiller } from './fillers/serpentine-filler.js';
import { dotFiller } from './fillers/dot-filler.js';
import { dashedFiller } from './fillers/dashed-filler.js';
import { normalStyle } from './styles/normal-style.js';
import { sketchStyle } from './styles/sketch-style.js';
import { markerStyle } from './styles/marker-style.js';
import { wobblyStyle } from './styles/wobbly-style.js';
import { setShadow3DEngine } from './generator.js';
import { generateShadow3DLayers } from './extrude/shadow3d.js';

let initialized = false;

/** Idempotently register all built-in Rough.js v5 styles, fillers, scanline & 3D engines. */
export function registerBuiltins(): void {
  if (initialized) {
    return;
  }
  initialized = true;
  setScanlineEngine(scanlineSegments, scanlineRows);
  setShadow3DEngine(generateShadow3DLayers);
  registerStyle(normalStyle);
  registerStyle(sketchStyle);
  registerStyle(markerStyle);
  registerStyle(wobblyStyle);
  registerFiller(solidFiller);
  registerFiller(hachureFiller);
  registerFiller(crossHatchFiller);
  registerFiller(zigzagFiller);
  registerFiller(serpentineFiller);
  registerFiller(dotFiller);
  registerFiller(dashedFiller);
}

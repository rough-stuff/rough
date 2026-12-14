---
name: roughjs
description: >-
  Use Rough.js v5 to draw hand-drawn, sketchy, marker-inked, or wobbly graphics on HTML5 Canvas,
  SVG, headless SSR, or via the drop-in RoughContext2D adapter. Covers v5 options, styles, fillers,
  3D shadow extrusion, exact bounding boxes, custom plugins, and v4-to-v5 migration guardrails.
---

# Rough.js v5 Coding Guide

## Core Usage Patterns

### 1. Canvas & SVG
```ts
import rough, { getBounds, toSVGString } from 'roughjs';

// Canvas 2D (supports HTMLCanvasElement & OffscreenCanvas; lazy Path2D caching on 2nd+ draw)
const rc = rough.canvas(canvas);
const shape = rc.rectangle(20, 20, 160, 100, {
  style: 'sketch',            // 'sketch' | 'normal' | 'marker' | 'wobbly'
  fillRenderStyle: 'sketch',  // optional independent style for fill
  fill: '#f97316',
  fillStyle: 'hachure',       // 'hachure' | 'solid' | 'cross-hatch' | 'zigzag' | 'serpentine' | 'dots' | 'dashed'
  fillRule: 'nonzero',        // 'nonzero' (default) | 'evenodd'
  roughness: 1,
  strokeWidth: 2,
  seed: 42,                   // 0 is a valid deterministic seed; omit for random
  fillOptions: { gap: 8, angle: -41 },
});

// Exact bounding box (works accurately on sketch, marker contours, wobbly, and shadow3d)
const bounds = getBounds(shape);

// Headless SSR / Node SVG (no DOM needed)
const svgMarkup = toSVGString(shape, { width: 200, height: 140, precision: 2 });
```

### 2. Rendering Styles
- `'sketch'` (default): multi-pass hand-drawn Rough.js aesthetic; collapses to exact `'normal'` at `roughness: 0`. Use `closeShape: true` for seamlessly closed ellipses and `styleOptions: { strokes: 1 }` for single-pass strokes.
- `'normal'`: exact native lines, 4-cubic ellipses, and analytical curves (zero randomness).
- `'marker'`: pressure-sensitive variable-width inked contours (`mode: 'fill'`, `fillRule: 'nonzero'`, smooth rounded outer corners). At `roughness: 0`, renders a crisp wobble-free variable-width marker stroke. Tune with `styleOptions: { thinning: 0.35, taperStart: true, taperEnd: true }`.
- `'wobbly'`: xkcd-inspired single clean wavy stroke with round caps/joins; collapses to `'normal'` at `roughness: 0`. Tune with `styleOptions: { wavelength: 32 }`.

### 3. 3D Shadow / Extrusion (`shadow3d`)
Applies to closed shapes (`rectangle`, `roundRect`, `ellipse`, `circle`, `polygon`, closed `arc`, closed `path`):
```ts
rc.arc(200, 150, 260, 170, 0.2, 4.4, true, {
  style: 'marker',
  strokeWidth: 3.5,
  fill: '#fef3c7',
  fillStyle: 'solid',
  seed: 7,
  shadow3d: {
    depth: 24,
    angle: 90,           // straight down (default)
    fillStyle: 'hachure',
    curvedShading: true, // foreshortened vertical shading on curved walls
    fillOptions: { gap: 9 },
  },
});
```

### 4. Drop-in `CanvasRenderingContext2D` (`roughjs/context2d`)
```ts
import { createRoughContext2D } from 'roughjs/context2d';

const ctx = createRoughContext2D(canvas.getContext('2d')!, {
  style: 'sketch',
  fillStyle: 'hachure',
  roughness: 1,
  seed: 42,
});
// In requestAnimationFrame loops, call ctx.resetFrameSeed() at frame start to prevent line boil!
ctx.resetFrameSeed();
ctx.fillStyle = '#3b82f6';
ctx.fillRect(10, 10, 100, 60);
```

### 5. Retainment, Caching & Persistence
- Reuse `Drawable` objects from `rough.generator()` across frames; `RoughCanvas.draw(drawable)` auto-promotes layers to `Path2D` on the 2nd draw (or call `rc.prepare(drawable)` upfront).
- Persist drawables to JSON with `serializeDrawable(d)` and restore typed arrays with `deserializeDrawable(json)`.

---

## Anti-Hallucination Guardrails (DO NOT emit removed v4 APIs!)

Never pass these removed v4 flat options — use the v5 equivalents instead:
- DO NOT use `hachureGap` or `hachureAngle` → USE `fillOptions: { gap, angle }` (`0°` horizontal, `90°` vertical, `-41°` diagonal).
- DO NOT use `dashOffset` or `dashGap` → USE `fillOptions: { dashLength, dashGap }`.
- DO NOT use `bowing` or `disableMultiStroke` at top level → USE `styleOptions: { bowing, strokes: 1 }`.
- DO NOT use `strokeLineDash` / `fillLineDash` → USE `strokeDash` / `fillDash`.
- DO NOT use `fixedDecimalPlaceDigits` → USE `precision`.
- DO NOT use `fillStyle: 'zigzag-line'` → USE `fillStyle: 'zigzag'` or `'serpentine'`.
- DO NOT read `drawable.sets` → v5 uses `drawable.layers` (`Uint8Array` `ops` + `Float64Array` `coords`). If loading legacy v4 data, convert with `migrateV4Drawable()` / `migrateV4Options()` from `roughjs/migrate`.

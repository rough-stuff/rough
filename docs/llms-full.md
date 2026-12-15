# Rough.js v5 — Complete API & Recipe Reference

Zero-dependency hand-drawn graphics library for HTML5 Canvas 2D, SVG DOM, OffscreenCanvas, and headless SSR/Node/Workers.

---

## 1. Entry Points & Imports

```ts
// Main entry (all 4 styles, all 7 fillers, shadow3d, RoughContext2D, utilities)
import rough, {
  RoughCanvas,
  RoughSVG,
  RoughGenerator,
  RoughContext2D,
  RoughPath2D,
  getBounds,
  hitTest,
  toSVGString,
  serializeDrawable,
  deserializeDrawable,
  registerStyle,
  registerFiller,
  OpBufferBuilder,
  OpCode,
} from 'roughjs';

// Lean core (normal + sketch + solid + plugin registries)
import { RoughGenerator, RoughCanvas, normalStyle, sketchStyle } from 'roughjs/core';

// Drop-in CanvasRenderingContext2D adapter
import { RoughContext2D, RoughPath2D, createRoughContext2D } from 'roughjs/context2d';

// v4 -> v5 migration utilities
import { migrateV4Options, migrateV4Drawable } from 'roughjs/migrate';
```

Factory helpers on default export `rough`:
- `rough.canvas(canvas: HTMLCanvasElement | OffscreenCanvas, config?: { options?: RoughOptions }): RoughCanvas`
- `rough.svg(svg: SVGSVGElement, config?: { options?: RoughOptions }): RoughSVG`
- `rough.generator(config?: { options?: RoughOptions }): RoughGenerator`
- `rough.context2d(ctx: CanvasRenderingContext2D, options?: RoughOptions): RoughContext2D`
- `rough.newSeed(): number`

---

## 2. Primitives

Available on `RoughGenerator` (returns `Drawable`), `RoughCanvas` (draws + returns `Drawable`), and `RoughSVG` (returns `SVGGElement`):

| Method | Signature | Closed? |
| :--- | :--- | :---: |
| `line` | `(x1, y1, x2, y2, options?)` | No |
| `rectangle` | `(x, y, width, height, options?)` | Yes |
| `roundRect` | `(x, y, width, height, radii: number \| number[], options?)` | Yes |
| `ellipse` | `(cx, cy, width, height, options?)` | Yes |
| `circle` | `(cx, cy, diameter, options?)` | Yes |
| `linearPath` | `(points: [number, number][], options?)` | No |
| `polygon` | `(points: [number, number][], options?)` | Yes |
| `arc` | `(cx, cy, width, height, startRad, stopRad, closed?, options?)` | `closed` |
| `curve` | `(points: Point[] \| Point[][], options?)` | `options.closeShape` |
| `path` | `(d: string, options?)` | If subpath has `Z` |

---

## 3. Options Schema (`RoughOptions`)

```ts
interface RoughOptions {
  roughness?: number;                  // default: 1 (0 = exact native for sketch/wobbly; wobble-free marker for marker)
  seed?: number;                       // deterministic 32-bit seed; 0 IS valid (undefined = random)
  style?: 'sketch' | 'normal' | 'marker' | 'wobbly' | RenderStyle;           // default: 'sketch'
  fillRenderStyle?: 'sketch' | 'normal' | 'marker' | 'wobbly' | RenderStyle; // default: inherits `style`

  stroke?: string | CanvasGradient | CanvasPattern; // default: '#000' ('none' disables outline)
  strokeWidth?: number;                             // default: 1
  strokeDash?: number[];
  strokeDashOffset?: number;

  fill?: string | CanvasGradient | CanvasPattern;   // default: undefined ('none' disables fill)
  fillStyle?: 'hachure' | 'solid' | 'cross-hatch' | 'zigzag' | 'serpentine' | 'dots' | 'dashed' | Filler; // default: 'hachure'
  fillWeight?: number;                              // default: strokeWidth / 2
  fillRule?: 'nonzero' | 'evenodd';                 // default: 'nonzero'
  fillDash?: number[];
  fillDashOffset?: number;

  closeShape?: boolean;        // default: false (forces seamless C1 closed ellipse in sketch style)
  preserveVertices?: boolean;  // default: false (pins shared vertices for maps/diagrams)
  simplification?: number;     // optional pixel RDP tolerance for dense SVG paths
  precision?: number;          // optional decimal digits for SVG path output

  fillOptions?: {
    angle?: number;            // degrees: 0=horizontal, 90=vertical, default -41 ('/' diagonal)
    gap?: number;              // spacing in px, default strokeWidth * 4 (fractional gaps supported)
    crossAngle?: number;       // secondary angle offset for cross-hatch, default 90
    dashLength?: number;       // dash length for 'dashed' fill
    dashGap?: number;          // gap length for 'dashed' fill
    dotRadius?: number;        // dot radius for 'dots' fill
    [key: string]: unknown;
  };

  styleOptions?: {
    strokes?: 1 | 2;           // 'sketch': 2 passes (default) or 1 single pass
    bowing?: number;           // 'sketch': bowing multiplier (default 1)
    thinning?: number;         // 'marker': pressure thinning 0..0.85 (default 0.35)
    taperStart?: number | boolean; // 'marker': start taper on open strokes (default true)
    taperEnd?: number | boolean;   // 'marker': end taper on open strokes (default true)
    wavelength?: number;       // 'wobbly': avg spatial wave px (default 32)
    [key: string]: unknown;
  };

  shadow3d?: {
    depth: number;             // extrusion length in px (>0 enables on closed shapes)
    angle?: number;            // extrusion angle in degrees (default 90 = straight down)
    fill?: Paint;              // wall fill paint (default: stroke color)
    fillStyle?: FillerName | Filler;          // default: 'hachure'
    fillRenderStyle?: RenderStyleName | RenderStyle;
    fillWeight?: number;
    fillOptions?: FillOptions;
    stroke?: Paint;            // wall outline paint (default: shape stroke)
    strokeWidth?: number;
    curvedShading?: boolean;   // default: true (foreshortened vertical hatching on curved walls)
  };
}
```

---

## 4. Data Model (`Drawable` v5) & Performance

```ts
interface Drawable {
  readonly version: 5;
  readonly shape: ShapeKind;
  readonly seed: number;
  readonly layers: readonly DrawLayer[];
  readonly options: ResolvedOptions;
}

interface DrawLayer {
  readonly role: 'shadow-fill' | 'shadow-stroke' | 'fill' | 'stroke';
  readonly mode: 'fill' | 'stroke';
  readonly ops: Uint8Array;      // OpCode: 0=MOVE(2), 1=LINE(2), 2=QUAD(4), 3=CUBIC(6), 4=CLOSE(0)
  readonly coords: Float64Array; // flat packed coordinates
  readonly style: LayerStyle;
}
```

- **Lazy `Path2D` Caching**: `RoughCanvas.draw(drawable)` replays typed arrays directly on draw #1 (zero allocation for one-shot draws) and automatically caches `Path2D` per layer on draw #2+. Call `rc.prepare(drawable)` to pre-compile eagerly before frame 1 of an animation.
- **Utilities**:
  - `getBounds(drawable, { includeShadow?, includeFill?, includeStroke?, includeStrokeWidth? }?)` — exact analytical Bezier bounding box (memoized via `WeakMap` for default options).
  - `hitTest(drawable, x, y, tolerance?)` — bounding-box reject + exact fill/stroke hit test.
  - `toSVGString(drawable, svgAttrs?)` — returns `<g>...</g>` if `svgAttrs` omitted, or `<svg xmlns="..." ...><g>...</g></svg>` when attributes (`width`, `height`, `viewBox`, `precision`) are supplied.
  - `serializeDrawable(d)` / `deserializeDrawable(json)` — JSON-safe round-trip persistence.

---

## 5. Common Recipes

### Exploded 3D Pie Chart (`marker` style + `shadow3d`)
```ts
rc.arc(260, 165, 320, 210, 0.3, 1.8, true, {
  style: 'marker',
  strokeWidth: 4,
  fill: '#dcfce7',
  fillStyle: 'solid',
  seed: 10,
  shadow3d: { depth: 26, angle: 90, curvedShading: true, fillOptions: { gap: 10 } },
});
```

### Custom Pluggable `Filler`
```ts
import { registerFiller, Filler } from 'roughjs';

const horizontalStripes: Filler = {
  name: 'stripes',
  generate(region, ctx) {
    const segs = region.scanlineSegments(ctx.fillOptions.gap * 2, 0);
    const out = [];
    for (let i = 0; i < segs.length; i += 4) {
      out.push({ kind: 'line' as const, x1: segs[i]!, y1: segs[i + 1]!, x2: segs[i + 2]!, y2: segs[i + 3]! });
    }
    return out;
  },
};
registerFiller(horizontalStripes);
rc.circle(100, 100, 120, { fill: '#2563eb', fillStyle: 'stripes' });
```

### Custom Pluggable `RenderStyle`
```ts
import { registerStyle, OpBufferBuilder, RenderStyle } from 'roughjs';

const doubleOffsetStyle: RenderStyle = {
  name: 'double-offset',
  renderOutline(shape, ctx) {
    const b = new OpBufferBuilder();
    for (const sp of shape.subpaths) b.append(sp.ops, sp.coords);
    const built = b.build();
    return [{ role: ctx.role, mode: 'stroke', ops: built.ops, coords: built.coords, style: { color: ctx.color, width: ctx.width } }];
  },
  renderFill(primitives, ctx) {
    return [];
  },
};
registerStyle(doubleOffsetStyle);
```

### Animation Without Line-Boil in `RoughContext2D`
```ts
const ctx = rough.context2d(canvas.getContext('2d')!, { style: 'sketch', seed: 42 });
function frame() {
  ctx.resetFrameSeed(); // keeps every draw call's seed stable across frames!
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#f97316';
  ctx.fillRect(40, 40, 120, 80);
  requestAnimationFrame(frame);
}
```

---

## 6. v4 → v5 Migration Quick Reference

| Removed / Changed in v4 | v5 Equivalent |
| :--- | :--- |
| `hachureAngle` | `fillOptions: { angle }` (`0°` = horizontal, `90°` = vertical, `-41°` = `/`; `migrateV4Options()` converts v4's vertical-based `hachureAngle` via `90° - h`) |
| `hachureGap` | `fillOptions: { gap }` |
| `dashOffset` / `dashGap` | `fillOptions: { dashLength, dashGap }` |
| `bowing` | `styleOptions: { bowing }` |
| `disableMultiStroke: true` | `styleOptions: { strokes: 1 }` |
| `strokeLineDash` / `strokeLineDashOffset` | `strokeDash` / `strokeDashOffset` |
| `fillLineDash` / `fillLineDashOffset` | `fillDash` / `fillDashOffset` |
| `fixedDecimalPlaceDigits` | `precision` |
| `fillStyle: 'zigzag-line'` | `fillStyle: 'zigzag'` or `'serpentine'` |
| `seed: 0` meant random | `seed: 0` is deterministic; omit `seed` (`undefined`) for random |
| `drawable.sets` (`OpSet[]`) | `drawable.layers` (`DrawLayer[]` with `Uint8Array`/`Float64Array`); use `migrateV4Drawable()` |

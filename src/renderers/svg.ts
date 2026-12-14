import { Config, Drawable, PathInfo, Point, ResolvedOptions, RoughOptions, SVGNS } from '../core/types.js';
import { RoughGenerator } from '../generator.js';
import { drawableToPaths, layerToPathData } from './path-string.js';

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export interface SVGStringAttributes {
  width?: number | string;
  height?: number | string;
  viewBox?: string;
  precision?: number;
  [attr: string]: string | number | undefined;
}

/**
 * Headless SSR/Node/Worker SVG serializer (zero DOM dependency).
 * Returns `<g>...</g>` when `svgAttrs` is omitted, or a standalone `<svg xmlns="...">...</svg>`
 * when attributes (such as `width`, `height`, or `viewBox`) are provided.
 */
export function toSVGString(drawable: Drawable, svgAttrs?: SVGStringAttributes): string {
  const precision = svgAttrs?.precision ?? drawable.options.precision;
  const paths = drawableToPaths(drawable, precision);
  const parts: string[] = [];

  for (let i = 0; i < paths.length; i++) {
    const p = paths[i]!;
    let attrs = `d="${p.d}"`;
    if (p.mode === 'fill') {
      attrs += ` fill="${escapeAttr(p.fill)}" stroke="none"`;
      if (p.fillRule === 'evenodd') {
        attrs += ' fill-rule="evenodd"';
      }
    } else {
      attrs += ` fill="none" stroke="${escapeAttr(p.stroke)}" stroke-width="${p.strokeWidth}"`;
      if (p.lineCap && p.lineCap !== 'butt') {
        attrs += ` stroke-linecap="${p.lineCap}"`;
      }
      if (p.lineJoin && p.lineJoin !== 'miter') {
        attrs += ` stroke-linejoin="${p.lineJoin}"`;
      }
      if (p.dash && p.dash.length > 0) {
        attrs += ` stroke-dasharray="${p.dash.join(' ')}"`;
      }
      if (p.dashOffset !== undefined && p.dashOffset !== 0) {
        attrs += ` stroke-dashoffset="${p.dashOffset}"`;
      }
    }
    parts.push(`<path ${attrs}/>`);
  }

  const group = `<g>${parts.join('')}</g>`;
  if (!svgAttrs) {
    return group;
  }

  const rootAttrs: string[] = [`xmlns="${SVGNS}"`];
  for (const key of Object.keys(svgAttrs)) {
    if (key === 'precision') {
      continue;
    }
    const val = svgAttrs[key];
    if (val !== undefined) {
      rootAttrs.push(`${key}="${escapeAttr(String(val))}"`);
    }
  }
  return `<svg ${rootAttrs.join(' ')}>${group}</svg>`;
}

export class RoughSVG {
  private readonly gen: RoughGenerator;
  private readonly svg: SVGSVGElement;

  constructor(svg: SVGSVGElement, config?: Config) {
    this.svg = svg;
    this.gen = new RoughGenerator(config);
  }

  get generator(): RoughGenerator {
    return this.gen;
  }

  getDefaultOptions(): ResolvedOptions {
    return this.gen.defaultOptions;
  }

  toPaths(drawable: Drawable, precision?: number): PathInfo[] {
    return drawableToPaths(drawable, precision);
  }

  layerToPathData(layer: { readonly ops: Uint8Array; readonly coords: Float64Array }, precision?: number): string {
    return layerToPathData(layer, precision);
  }

  draw(drawable: Drawable): SVGGElement {
    const doc = this.svg.ownerDocument || window.document;
    const g = doc.createElementNS(SVGNS, 'g');
    const paths = drawableToPaths(drawable, drawable.options.precision);

    for (let i = 0; i < paths.length; i++) {
      const p = paths[i]!;
      const el = doc.createElementNS(SVGNS, 'path');
      el.setAttribute('d', p.d);
      if (p.mode === 'fill') {
        el.setAttribute('fill', p.fill);
        el.setAttribute('stroke', 'none');
        if (p.fillRule === 'evenodd') {
          el.setAttribute('fill-rule', 'evenodd');
        }
      } else {
        el.setAttribute('fill', 'none');
        el.setAttribute('stroke', p.stroke);
        el.setAttribute('stroke-width', String(p.strokeWidth));
        if (p.lineCap && p.lineCap !== 'butt') {
          el.setAttribute('stroke-linecap', p.lineCap);
        }
        if (p.lineJoin && p.lineJoin !== 'miter') {
          el.setAttribute('stroke-linejoin', p.lineJoin);
        }
        if (p.dash && p.dash.length > 0) {
          el.setAttribute('stroke-dasharray', p.dash.join(' '));
        }
        if (p.dashOffset !== undefined && p.dashOffset !== 0) {
          el.setAttribute('stroke-dashoffset', String(p.dashOffset));
        }
      }
      g.appendChild(el);
    }

    return g;
  }

  line(x1: number, y1: number, x2: number, y2: number, options?: RoughOptions): SVGGElement {
    return this.draw(this.gen.line(x1, y1, x2, y2, options));
  }

  rectangle(x: number, y: number, width: number, height: number, options?: RoughOptions): SVGGElement {
    return this.draw(this.gen.rectangle(x, y, width, height, options));
  }

  roundRect(
    x: number,
    y: number,
    width: number,
    height: number,
    radii: number | readonly number[],
    options?: RoughOptions,
  ): SVGGElement {
    return this.draw(this.gen.roundRect(x, y, width, height, radii, options));
  }

  ellipse(x: number, y: number, width: number, height: number, options?: RoughOptions): SVGGElement {
    return this.draw(this.gen.ellipse(x, y, width, height, options));
  }

  circle(x: number, y: number, diameter: number, options?: RoughOptions): SVGGElement {
    return this.draw(this.gen.circle(x, y, diameter, options));
  }

  linearPath(points: readonly Point[], options?: RoughOptions): SVGGElement {
    return this.draw(this.gen.linearPath(points, options));
  }

  polygon(points: readonly Point[], options?: RoughOptions): SVGGElement {
    return this.draw(this.gen.polygon(points, options));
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
  ): SVGGElement {
    return this.draw(this.gen.arc(x, y, width, height, start, stop, closed, options));
  }

  curve(points: readonly Point[] | readonly (readonly Point[])[], options?: RoughOptions): SVGGElement {
    return this.draw(this.gen.curve(points, options));
  }

  path(d: string, options?: RoughOptions): SVGGElement {
    return this.draw(this.gen.path(d, options));
  }
}

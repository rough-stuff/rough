import {
  CanonicalShape,
  DrawLayer,
  FillPrimitive,
  RenderStyle,
  StyleRenderContext,
} from '../core/types.js';
import { OpBufferBuilder } from '../core/op-buffer.js';
import { buildExactEllipseBuffer } from '../core/canonical.js';

/**
 * Exact clean native geometry rendering style.
 * Zero PRNG calls, single pass, exact lines / 4-cubic ellipses / analytical curves.
 */
export const normalStyle: RenderStyle = {
  name: 'normal',

  renderOutline(shape: CanonicalShape, ctx: StyleRenderContext): DrawLayer[] {
    const subpaths = shape.subpaths;
    if (subpaths.length === 0) {
      return [];
    }

    let ops: Uint8Array;
    let coords: Float64Array;

    if (subpaths.length === 1) {
      ops = subpaths[0]!.ops;
      coords = subpaths[0]!.coords;
    } else {
      let totalOps = 0;
      let totalCoords = 0;
      for (let i = 0; i < subpaths.length; i++) {
        totalOps += subpaths[i]!.ops.length;
        totalCoords += subpaths[i]!.coords.length;
      }
      const b = new OpBufferBuilder(totalOps, totalCoords);
      for (let i = 0; i < subpaths.length; i++) {
        b.append(subpaths[i]!.ops, subpaths[i]!.coords);
      }
      const built = b.build();
      ops = built.ops;
      coords = built.coords;
    }

    if (ops.length === 0) {
      return [];
    }

    return [
      {
        role: ctx.role,
        mode: 'stroke',
        ops,
        coords,
        style: {
          color: ctx.color,
          width: ctx.width,
          ...(ctx.dash ? { dash: ctx.dash } : {}),
          ...(ctx.dashOffset !== undefined ? { dashOffset: ctx.dashOffset } : {}),
        },
      },
    ];
  },

  renderFill(primitives: readonly FillPrimitive[], ctx: StyleRenderContext): DrawLayer[] {
    if (primitives.length === 0) {
      return [];
    }

    const fillBuilder = new OpBufferBuilder(32, 128);
    const strokeBuilder = new OpBufferBuilder(32, 128);

    for (let i = 0; i < primitives.length; i++) {
      const p = primitives[i]!;
      switch (p.kind) {
        case 'region': {
          for (let s = 0; s < p.subpaths.length; s++) {
            const sp = p.subpaths[s]!;
            fillBuilder.append(sp.ops, sp.coords);
          }
          break;
        }
        case 'line': {
          strokeBuilder.moveTo(p.x1, p.y1).lineTo(p.x2, p.y2);
          break;
        }
        case 'polyline': {
          const pts = p.points;
          const n = pts.length >> 1;
          if (n >= 2) {
            strokeBuilder.moveTo(pts[0]!, pts[1]!);
            for (let k = 1; k < n; k++) {
              strokeBuilder.lineTo(pts[k * 2]!, pts[k * 2 + 1]!);
            }
            if (p.closed) {
              strokeBuilder.closePath();
            }
          }
          break;
        }
        case 'ellipse': {
          const ell = buildExactEllipseBuffer(p.cx, p.cy, p.rx, p.ry);
          if (p.filled) {
            fillBuilder.append(ell.ops, ell.coords);
          } else {
            strokeBuilder.append(ell.ops, ell.coords);
          }
          break;
        }
      }
    }

    const layers: DrawLayer[] = [];
    if (!fillBuilder.isEmpty) {
      const built = fillBuilder.build();
      layers.push({
        role: ctx.role,
        mode: 'fill',
        ops: built.ops,
        coords: built.coords,
        style: {
          color: ctx.color,
          fillRule: ctx.fillRule,
        },
      });
    }
    if (!strokeBuilder.isEmpty) {
      const built = strokeBuilder.build();
      layers.push({
        role: ctx.role,
        mode: 'stroke',
        ops: built.ops,
        coords: built.coords,
        style: {
          color: ctx.color,
          width: ctx.width,
          ...(ctx.dash ? { dash: ctx.dash } : {}),
          ...(ctx.dashOffset !== undefined ? { dashOffset: ctx.dashOffset } : {}),
        },
      });
    }
    return layers;
  },
};

import { Filler, FillerName, RenderStyle, RenderStyleName } from './types.js';

const styleRegistry = new Map<string, RenderStyle>();
const fillerRegistry = new Map<string, Filler>();

/** Register a built-in or custom RenderStyle plugin by name. */
export function registerStyle(style: RenderStyle): void {
  styleRegistry.set(style.name, style);
}

/** Resolve a RenderStyle by registered name or pass through an inline RenderStyle object. */
export function getStyle(style: RenderStyleName | RenderStyle): RenderStyle {
  if (typeof style !== 'string') {
    return style;
  }
  const found = styleRegistry.get(style);
  if (!found) {
    throw new Error(
      `Unknown Rough.js render style "${style}". Registered styles: [${Array.from(styleRegistry.keys()).join(', ')}]`,
    );
  }
  return found;
}

export function hasStyle(name: string): boolean {
  return styleRegistry.has(name);
}

export function listStyles(): string[] {
  return Array.from(styleRegistry.keys());
}

/** Register a built-in or custom Filler plugin by name. */
export function registerFiller(filler: Filler): void {
  fillerRegistry.set(filler.name, filler);
}

/** Resolve a Filler by registered name or pass through an inline Filler object. */
export function getFiller(filler: FillerName | Filler): Filler {
  if (typeof filler !== 'string') {
    return filler;
  }
  const found = fillerRegistry.get(filler);
  if (!found) {
    throw new Error(
      `Unknown Rough.js filler "${filler}". Registered fillers: [${Array.from(fillerRegistry.keys()).join(', ')}]`,
    );
  }
  return found;
}

export function hasFiller(name: string): boolean {
  return fillerRegistry.has(name);
}

export function listFillers(): string[] {
  return Array.from(fillerRegistry.keys());
}

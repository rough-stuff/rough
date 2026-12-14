import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface TopoJSON {
  transform: { scale: [number, number]; translate: [number, number] };
  arcs: number[][][];
  objects: {
    states: {
      geometries: Array<{
        type: 'Polygon' | 'MultiPolygon';
        id: number;
        arcs: number[][] | number[][][];
      }>;
    };
  };
}

/**
 * Zero-dependency offline decoder for visual-tests/canvas/us.json TopoJSON state geometries
 * projected cleanly into a 960x500 SVG viewport for reproducible benchmarks.
 */
export function loadUSMapSVGPaths(): string[] {
  const filePath = resolve(process.cwd(), 'visual-tests/canvas/us.json');
  const topo: TopoJSON = JSON.parse(readFileSync(filePath, 'utf8'));
  const { scale, translate } = topo.transform;

  // Decode delta-encoded TopoJSON arcs to projected 2D coords
  // Simple equirectangular crop over contiguous US (-125..-66 lon, 24..50 lat) -> 960x500
  const project = (lon: number, lat: number): [number, number] => [
    ((lon + 125) / 60) * 900 + 30,
    ((50 - lat) / 26) * 440 + 30,
  ];

  const decodedArcs: Array<[number, number][]> = topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    const pts: [number, number][] = [];
    for (let i = 0; i < arc.length; i++) {
      const p = arc[i]!;
      x += p[0]!;
      y += p[1]!;
      const lon = x * scale[0] + translate[0];
      const lat = y * scale[1] + translate[1];
      pts.push(project(lon, lat));
    }
    return pts;
  });

  const ringToPath = (ringArcs: number[]): string => {
    const parts: string[] = [];
    let started = false;
    for (let i = 0; i < ringArcs.length; i++) {
      const idx = ringArcs[i]!;
      const rev = idx < 0;
      const pts = decodedArcs[rev ? ~idx : idx]!;
      const len = pts.length;
      for (let k = 0; k < len; k++) {
        if (i > 0 && k === 0) continue; // skip shared junction vertex
        const pt = rev ? pts[len - 1 - k]! : pts[k]!;
        const x = Math.round(pt[0] * 10) / 10;
        const y = Math.round(pt[1] * 10) / 10;
        parts.push(started ? `L${x} ${y}` : `M${x} ${y}`);
        started = true;
      }
    }
    parts.push('Z');
    return parts.join('');
  };

  const paths: string[] = [];
  for (const geom of topo.objects.states.geometries) {
    // Skip Alaska/Hawaii outliers outside contiguous bounding box for clean 960x500 workload
    if (geom.id === 2 || geom.id === 15 || geom.id > 56) {
      continue;
    }
    if (geom.type === 'Polygon') {
      const rings = geom.arcs as number[][];
      paths.push(rings.map(ringToPath).join(''));
    } else if (geom.type === 'MultiPolygon') {
      const polys = geom.arcs as number[][][];
      paths.push(polys.map((rings) => rings.map(ringToPath).join('')).join(''));
    }
  }
  return paths;
}

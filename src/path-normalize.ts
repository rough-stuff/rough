export function normalizePathData(d: string): string {
  return (d || '').replace(/\n/g, ' ').replace(/(-\s)/g, '-').replace(/\s+/g, ' ');
}

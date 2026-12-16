import type { AxialCoord, HexGridType, HexLayout, HexOrientation, MapRect, Point } from './types';

const SQRT3 = Math.sqrt(3);

export const MAX_HEX_TILES = 10_000;
export const DEFAULT_HEX_TILE_SCALE = 1.07;
export const HEX_TILE_SCALE_RANGE = { min: 0.5, max: 3, step: 0.01 } as const;
export const SCALE_PRESETS = [1, 1.07, 1.95] as const;

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return DEFAULT_HEX_TILE_SCALE;
  const clamped = Math.min(HEX_TILE_SCALE_RANGE.max, Math.max(HEX_TILE_SCALE_RANGE.min, scale));
  return Math.round(clamped * 100) / 100;
}

export function isHexGridType(type: unknown): type is HexGridType {
  return type === 'hex-horizontal' || type === 'hex-vertical';
}

export function orientationForGridType(type: HexGridType): HexOrientation {
  return type === 'hex-horizontal' ? 'flat' : 'pointy';
}

export function hexLayoutFromGrid(grid: {
  type?: unknown;
  size?: unknown;
  offsetX?: unknown;
  offsetY?: unknown;
} | null | undefined): HexLayout | null {
  if (!grid || !isHexGridType(grid.type)) return null;
  if (typeof grid.size !== 'number' || !(grid.size > 0)) return null;
  return {
    orientation: orientationForGridType(grid.type),
    size: grid.size,
    originX: typeof grid.offsetX === 'number' && Number.isFinite(grid.offsetX) ? grid.offsetX : 0,
    originY: typeof grid.offsetY === 'number' && Number.isFinite(grid.offsetY) ? grid.offsetY : 0,
  };
}

export function hexCircumradius(size: number): number {
  return size / SQRT3;
}

export function hexCellExtent(layout: HexLayout): { width: number; height: number } {
  const diameter = 2 * hexCircumradius(layout.size);
  return layout.orientation === 'pointy'
    ? { width: layout.size, height: diameter }
    : { width: diameter, height: layout.size };
}

export function hexOriginCenter(layout: HexLayout): Point {
  const { width, height } = hexCellExtent(layout);
  return { x: layout.originX + width / 2, y: layout.originY + height / 2 };
}

export function axialToPixel(layout: HexLayout, hex: AxialCoord): Point {
  const radius = hexCircumradius(layout.size);
  const origin = hexOriginCenter(layout);
  if (layout.orientation === 'pointy') {
    return {
      x: origin.x + layout.size * (hex.q + hex.r / 2),
      y: origin.y + 1.5 * radius * hex.r,
    };
  }
  return {
    x: origin.x + 1.5 * radius * hex.q,
    y: origin.y + layout.size * (hex.r + hex.q / 2),
  };
}

export function pixelToAxial(layout: HexLayout, point: Point): AxialCoord {
  const radius = hexCircumradius(layout.size);
  const origin = hexOriginCenter(layout);
  const dx = point.x - origin.x;
  const dy = point.y - origin.y;

  const fq = layout.orientation === 'pointy'
    ? ((SQRT3 / 3) * dx - dy / 3) / radius
    : ((2 / 3) * dx) / radius;
  const fr = layout.orientation === 'pointy'
    ? ((2 / 3) * dy) / radius
    : (-dx / 3 + (SQRT3 / 3) * dy) / radius;
  const fs = -fq - fr;

  let q = Math.round(fq);
  let r = Math.round(fr);
  const s = Math.round(fs);
  const qDiff = Math.abs(q - fq);
  const rDiff = Math.abs(r - fr);
  const sDiff = Math.abs(s - fs);

  if (qDiff > rDiff && qDiff > sDiff) q = -r - s;
  else if (rDiff > sDiff) r = -q - s;

  return { q: q + 0, r: r + 0 };
}

export function axialKey(hex: AxialCoord): string {
  return `${hex.q},${hex.r}`;
}

const AXIAL_DIRECTIONS: readonly AxialCoord[] = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

/** The six immediate axial neighbors of `hex`. */
export function hexNeighbors(hex: AxialCoord): AxialCoord[] {
  return AXIAL_DIRECTIONS.map((d) => ({ q: hex.q + d.q, r: hex.r + d.r }));
}

/** Deterministic cloud variant index (`0..variantCount-1`) for `(q, r)`. */
export function fogVariantIndex(q: number, r: number, variantCount = 3): number {
  const hash = Math.imul(q, 73_856_093) ^ Math.imul(r, 19_349_663);
  return ((hash % variantCount) + variantCount) % variantCount;
}

export function hexVertices(layout: HexLayout, center: Point): Point[] {
  const radius = hexCircumradius(layout.size);
  const startAngle = layout.orientation === 'pointy' ? -Math.PI / 2 : 0;
  const vertices: Point[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = startAngle + (Math.PI / 3) * i;
    vertices.push({
      x: center.x + radius * Math.cos(angle),
      y: center.y + radius * Math.sin(angle),
    });
  }
  return vertices;
}

/**
 * Rendered pixel dimensions of a hex tile sprite on `layout` at `scale`,
 * preserving image aspect ratio so 2.5D bevels and tall features keep proportions.
 */
export function hexTileSpriteSize(
  layout: HexLayout,
  textureWidth: number,
  textureHeight: number,
  scale: number = DEFAULT_HEX_TILE_SCALE,
): { width: number; height: number } {
  const safeScale = clampScale(scale);
  const extent = hexCellExtent(layout);
  const w = textureWidth > 0 ? textureWidth : 1;
  const h = textureHeight > 0 ? textureHeight : 1;
  if (layout.orientation === 'flat') {
    const width = extent.width * safeScale;
    return { width, height: width * (h / w) };
  }
  const height = extent.height * safeScale;
  return { width: height * (w / h), height };
}

/** Top-to-bottom painter's z-index so lower tiles draw over upper tiles' 3D lips. */
export function hexTileZIndex(center: Point): number {
  return Math.round(center.y * 100) * 10_000 + Math.round(center.x);
}

/** Every axial hex coordinate whose center falls within `rect` (for Fill all hexes). */
export function hexesInMapRect(layout: HexLayout, rect: MapRect): AxialCoord[] {
  if (!(rect.width > 0) || !(rect.height > 0) || !(layout.size > 0)) return [];
  const corners: Point[] = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x, y: rect.y + rect.height },
    { x: rect.x + rect.width, y: rect.y + rect.height },
  ];
  const axials = corners.map((p) => pixelToAxial(layout, p));
  const minQ = Math.min(...axials.map((c) => c.q)) - 2;
  const maxQ = Math.max(...axials.map((c) => c.q)) + 2;
  const minR = Math.min(...axials.map((c) => c.r)) - 2;
  const maxR = Math.max(...axials.map((c) => c.r)) + 2;

  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const seen = new Set<string>();
  const coords: AxialCoord[] = [];
  for (let q = minQ; q <= maxQ; q++) {
    for (let r = minR; r <= maxR; r++) {
      const center = axialToPixel(layout, { q, r });
      if (center.x < rect.x || center.x > right || center.y < rect.y || center.y > bottom) continue;
      const key = axialKey({ q, r });
      if (seen.has(key)) continue;
      seen.add(key);
      coords.push({ q, r });
      if (coords.length >= MAX_HEX_TILES) return coords;
    }
  }
  return coords;
}

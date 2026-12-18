import type {
  AxialCoord,
  GridOrientation,
  GridType,
  HexGridType,
  HexLayout,
  MapRect,
  Point,
} from './types';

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

export function isGridType(type: unknown): type is GridType {
  return type === 'square' || isHexGridType(type);
}

export function isSquareOrientation(orientation: GridOrientation): orientation is 'square' {
  return orientation === 'square';
}

export function orientationForGridType(type: GridType): GridOrientation {
  if (type === 'square') return 'square';
  return type === 'hex-horizontal' ? 'flat' : 'pointy';
}

export function hexLayoutFromGrid(grid: {
  enabled?: unknown;
  type?: unknown;
  size?: unknown;
  offsetX?: unknown;
  offsetY?: unknown;
} | null | undefined): HexLayout | null {
  if (!grid || grid.enabled === false) return null;
  // Atlas VTT omits `grid.type` on default square grids (`GridOptions.type ?? 'square'`).
  const rawType = grid.type === undefined ? 'square' : grid.type;
  if (!isGridType(rawType)) return null;
  if (typeof grid.size !== 'number' || !(grid.size > 0)) return null;
  return {
    orientation: orientationForGridType(rawType),
    size: grid.size,
    originX: typeof grid.offsetX === 'number' && Number.isFinite(grid.offsetX) ? grid.offsetX : 0,
    originY: typeof grid.offsetY === 'number' && Number.isFinite(grid.offsetY) ? grid.offsetY : 0,
  };
}

export function hexCircumradius(size: number): number {
  return size / SQRT3;
}

export function hexCellExtent(layout: HexLayout): { width: number; height: number } {
  if (layout.orientation === 'square') {
    return { width: layout.size, height: layout.size };
  }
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
  const origin = hexOriginCenter(layout);
  if (layout.orientation === 'square') {
    return {
      x: origin.x + layout.size * hex.q,
      y: origin.y + layout.size * hex.r,
    };
  }
  const radius = hexCircumradius(layout.size);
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
  if (layout.orientation === 'square') {
    const q = Math.floor((point.x - layout.originX) / layout.size);
    const r = Math.floor((point.y - layout.originY) / layout.size);
    return { q: q + 0, r: r + 0 };
  }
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

/**
 * The six axial neighbor deltas in clockwise edge order:
 * - flat-top (`hex-horizontal`): 0=N, 1=NE, 2=SE, 3=S, 4=SW, 5=NW
 * - pointy-top (`hex-vertical`): 0=NW, 1=NE, 2=E, 3=SE, 4=SW, 5=W
 */
export const HEX_EDGE_DELTAS: readonly AxialCoord[] = [
  { q: 0, r: -1 },
  { q: 1, r: -1 },
  { q: 1, r: 0 },
  { q: 0, r: 1 },
  { q: -1, r: 1 },
  { q: -1, r: 0 },
];

/**
 * The four cardinal square neighbor deltas in clockwise edge order:
 * 0=N, 1=E, 2=S, 3=W
 */
export const SQUARE_EDGE_DELTAS: readonly AxialCoord[] = [
  { q: 0, r: -1 },
  { q: 1, r: 0 },
  { q: 0, r: 1 },
  { q: -1, r: 0 },
];

/** The eight surrounding square neighbor deltas (cardinal + diagonal) for fog reveal rings. */
export const SQUARE_RING_DELTAS: readonly AxialCoord[] = [
  { q: 0, r: -1 },
  { q: 1, r: -1 },
  { q: 1, r: 0 },
  { q: 1, r: 1 },
  { q: 0, r: 1 },
  { q: -1, r: 1 },
  { q: -1, r: 0 },
  { q: -1, r: -1 },
];

export function edgeCount(orientation: GridOrientation): 4 | 6 {
  return orientation === 'square' ? 4 : 6;
}

export function fullEdgeMask(orientation: GridOrientation): number {
  return orientation === 'square' ? 15 : 63;
}

export function edgeDeltas(orientation: GridOrientation): readonly AxialCoord[] {
  return orientation === 'square' ? SQUARE_EDGE_DELTAS : HEX_EDGE_DELTAS;
}

/** Immediate edge-sharing neighbors of `hex`, in clockwise edge delta order. */
export function hexNeighbors(hex: AxialCoord, orientation: GridOrientation = 'flat'): AxialCoord[] {
  return edgeDeltas(orientation).map((d) => ({ q: hex.q + d.q, r: hex.r + d.r }));
}

/** All surrounding neighbors of `coord` (6 for hex, 8 including diagonals for square). */
export function ringNeighbors(coord: AxialCoord, orientation: GridOrientation = 'flat'): AxialCoord[] {
  const deltas = orientation === 'square' ? SQUARE_RING_DELTAS : HEX_EDGE_DELTAS;
  return deltas.map((d) => ({ q: coord.q + d.q, r: coord.r + d.r }));
}

/** Edge direction index (`0..5` for hex, `0..3` for square) from `from` to immediate neighbor `to`, or `null`. */
export function edgeDirection(
  from: AxialCoord,
  to: AxialCoord,
  orientation: GridOrientation = 'flat',
): number | null {
  const dq = to.q - from.q;
  const dr = to.r - from.r;
  const deltas = edgeDeltas(orientation);
  for (let i = 0; i < deltas.length; i++) {
    const d = deltas[i]!;
    if (d.q === dq && d.r === dr) return i;
  }
  return null;
}

/** Opposite edge direction index across a shared cell boundary. */
export function oppositeDirection(dir: number, orientation: GridOrientation = 'flat'): number {
  const n = edgeCount(orientation);
  return (dir + n / 2) % n;
}

/** Angle in radians from cell center to the midpoint of edge `dir`. */
export function edgeAngle(orientation: GridOrientation, dir: number): number {
  if (orientation === 'square') {
    return -Math.PI / 2 + (Math.PI / 2) * dir;
  }
  const start = orientation === 'flat' ? -Math.PI / 2 : (-2 * Math.PI) / 3;
  return start + (Math.PI / 3) * dir;
}

/** Transforms an edge mask under a horizontal mirror (`scaleX = -1`). */
export function flipEdgeMaskX(mask: number, orientation: GridOrientation): number {
  const n = edgeCount(orientation);
  let out = 0;
  for (let d = 0; d < n; d++) {
    if ((mask & (1 << d)) === 0) continue;
    const mapped = orientation === 'square'
      ? (4 - d) % 4
      : orientation === 'flat'
        ? (6 - d) % 6
        : (7 - d) % 6;
    out |= 1 << mapped;
  }
  return out;
}

/** Transforms an edge mask under a vertical mirror (`scaleY = -1`). */
export function flipEdgeMaskY(mask: number, orientation: GridOrientation): number {
  const n = edgeCount(orientation);
  let out = 0;
  for (let d = 0; d < n; d++) {
    if ((mask & (1 << d)) === 0) continue;
    const mapped = orientation === 'square'
      ? (6 - d) % 4
      : orientation === 'flat'
        ? (9 - d) % 6
        : (10 - d) % 6;
    out |= 1 << mapped;
  }
  return out;
}

/** Rotates an edge mask clockwise by `steps` increments (`60°` for hex, `90°` for square). */
export function rotateEdgeMask(mask: number, steps: number, orientation: GridOrientation = 'flat'): number {
  const n = edgeCount(orientation);
  const full = fullEdgeMask(orientation);
  const s = ((steps % n) + n) % n;
  if (s === 0) return mask & full;
  let out = 0;
  for (let d = 0; d < n; d++) {
    if ((mask & (1 << d)) === 0) continue;
    out |= 1 << ((d + s) % n);
  }
  return out;
}

/** Grid step distance between `a` and `b` (hex steps for hex, Manhattan steps for square). */
export function hexDistance(a: AxialCoord, b: AxialCoord, orientation: GridOrientation = 'flat'): number {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  if (orientation === 'square') {
    return Math.abs(dq) + Math.abs(dr);
  }
  const ds = -dq - dr;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(ds));
}

function roundCube(fq: number, fr: number, fs: number): AxialCoord {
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

/**
 * Contiguous chain of edge-adjacent cells from `a` to `b` (inclusive), used so fast
 * pointer drags never skip intermediate cells when drawing roads or rivers.
 */
export function hexLine(a: AxialCoord, b: AxialCoord, orientation: GridOrientation = 'flat'): AxialCoord[] {
  if (orientation === 'square') {
    const dx = b.q - a.q;
    const dy = b.r - a.r;
    const nx = Math.abs(dx);
    const ny = Math.abs(dy);
    const sx = Math.sign(dx);
    const sy = Math.sign(dy);
    const out: AxialCoord[] = [{ q: a.q, r: a.r }];
    let x = a.q;
    let y = a.r;
    let ix = 0;
    let iy = 0;
    while (ix < nx || iy < ny) {
      if (iy === ny || (ix < nx && (1 + 2 * ix) * ny <= (1 + 2 * iy) * nx)) {
        x += sx;
        ix += 1;
      } else {
        y += sy;
        iy += 1;
      }
      out.push({ q: x, r: y });
    }
    return out;
  }

  const n = hexDistance(a, b);
  if (n === 0) return [{ q: a.q, r: a.r }];
  // Tiny deterministic nudge breaks ties consistently on hex-edge midpoints.
  const aq = a.q + 1e-6;
  const ar = a.r + 2e-6;
  const as = -a.q - a.r - 3e-6;
  const bq = b.q + 1e-6;
  const br = b.r + 2e-6;
  const bs = -b.q - b.r - 3e-6;
  const out: AxialCoord[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    out.push(roundCube(aq + (bq - aq) * t, ar + (br - ar) * t, as + (bs - as) * t));
  }
  return out;
}

/** Deterministic cloud variant index (`0..variantCount-1`) for `(q, r)`. */
export function fogVariantIndex(q: number, r: number, variantCount = 3): number {
  const hash = Math.imul(q, 73_856_093) ^ Math.imul(r, 19_349_663);
  return ((hash % variantCount) + variantCount) % variantCount;
}

export function hexVertices(layout: HexLayout, center: Point): Point[] {
  if (layout.orientation === 'square') {
    const half = layout.size / 2;
    return [
      { x: center.x - half, y: center.y - half },
      { x: center.x + half, y: center.y - half },
      { x: center.x + half, y: center.y + half },
      { x: center.x - half, y: center.y + half },
    ];
  }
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
 * Rendered pixel dimensions of a tile sprite on `layout` at `scale`,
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
  if (layout.orientation === 'square') {
    if (h >= w) {
      const width = extent.width * safeScale;
      return { width, height: width * (h / w) };
    }
    const height = extent.height * safeScale;
    return { width: height * (w / h), height };
  }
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

/**
 * Per-hex sublayer z-index inside the shared Y-sorted tile container:
 * `0` = terrain tile, `1` = river overlay (over terrain), `2` = road overlay (over river & terrain).
 */
export function hexLayerZIndex(center: Point, sublayer: 0 | 1 | 2): number {
  return hexTileZIndex(center) * 4 + sublayer;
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

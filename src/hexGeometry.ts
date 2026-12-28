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
/** The most cells of a map that are listed at once, so a grid of tiny cells can't freeze Obsidian. */
export const MAX_MAP_CELLS = 100_000;
export const DEFAULT_HEX_TILE_SCALE = 1.07;
export const HEX_TILE_SCALE_RANGE = { min: 0.5, max: 3, step: 0.01 } as const;
export const DEFAULT_TILE_SPAN = 1;
export const TILE_SPAN_RANGE = { min: 1, max: 12 } as const;

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return DEFAULT_HEX_TILE_SCALE;
  const clamped = Math.min(HEX_TILE_SCALE_RANGE.max, Math.max(HEX_TILE_SCALE_RANGE.min, scale));
  return Math.round(clamped * 100) / 100;
}

export function clampSpan(span: number): number {
  if (!Number.isFinite(span)) return DEFAULT_TILE_SPAN;
  return Math.min(TILE_SPAN_RANGE.max, Math.max(TILE_SPAN_RANGE.min, Math.round(span)));
}

/** Number of hex cells in a hex cluster of radius `span - 1` (`1`, `7`, `19`, ...). */
export function hexClusterCellCount(span: number): number {
  const radius = clampSpan(span) - 1;
  return 1 + 3 * radius * (radius + 1);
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

/**
 * The cells a brush passes over between two pointer positions, both included. Unlike `hexLine`,
 * a slanted stroke on a square grid steps corner to corner, so it stays one cell wide.
 */
export function strokeCells(a: AxialCoord, b: AxialCoord, orientation: GridOrientation = 'flat'): AxialCoord[] {
  if (orientation !== 'square') return hexLine(a, b, orientation);
  const steps = Math.max(Math.abs(b.q - a.q), Math.abs(b.r - a.r));
  const out: AxialCoord[] = [{ q: a.q, r: a.r }];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    out.push({ q: Math.round(a.q + (b.q - a.q) * t) + 0, r: Math.round(a.r + (b.r - a.r) * t) + 0 });
  }
  return out;
}

/** Deterministic cloud variant index (`0..variantCount-1`) for `(q, r)`. */
export function fogVariantIndex(q: number, r: number, variantCount = 3): number {
  let hash = Math.imul(q, 73_856_093) ^ Math.imul(r, 19_349_663);
  // Stir the high bits down: without it, 2 variants make a checkerboard and 4 a repeating block.
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b_3c6d);
  hash = Math.imul(hash ^ (hash >>> 12), 0x297a_2d39);
  hash ^= hash >>> 15;
  return (hash >>> 0) % Math.max(1, variantCount);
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
export function hexesInMapRect(layout: HexLayout, rect: MapRect, limit = MAX_HEX_TILES): AxialCoord[] {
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

  const coords: AxialCoord[] = [];
  for (let q = minQ; q <= maxQ; q++) {
    for (let r = minR; r <= maxR; r++) {
      if (!isCellInMapRect(layout, rect, { q, r })) continue;
      coords.push({ q, r });
      if (coords.length >= limit) return coords;
    }
  }
  return coords;
}

/** True when the middle of `cell` is on the map. */
export function isCellInMapRect(layout: HexLayout, rect: MapRect, cell: AxialCoord): boolean {
  const { x, y } = axialToPixel(layout, cell);
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

let coveringCells: { readonly key: string; readonly cells: readonly AxialCoord[] } | null = null;

/** Every cell that shows some of the map, the ones cut off by its edge included. */
export function cellsCoveringMapRect(layout: HexLayout, rect: MapRect): readonly AxialCoord[] {
  const key = JSON.stringify([
    layout.orientation, layout.size, layout.originX, layout.originY, rect.x, rect.y, rect.width, rect.height,
  ]);
  // Asked for on every change to the fog, for the same map.
  if (coveringCells?.key === key) return coveringCells.cells;
  // Just under half a cell, so cells that only touch the edge stay out.
  const { width, height } = hexCellExtent(layout);
  const [dx, dy] = [width * 0.48, height * 0.48];
  const cells = hexesInMapRect(
    layout,
    { x: rect.x - dx, y: rect.y - dy, width: rect.width + dx * 2, height: rect.height + dy * 2 },
    MAX_MAP_CELLS,
  );
  coveringCells = { key, cells };
  return cells;
}

/**
 * Every grid cell covered by a tile anchored at `anchor` with footprint `span`:
 * - Square grids: `span×span` block anchored at top-left `(q, r)`.
 * - Hex grids: hex cluster centered at `(q, r)` with hex distance `<= span - 1`.
 */
export function tileFootprintCells(
  anchor: AxialCoord,
  span: number,
  orientation: GridOrientation,
): AxialCoord[] {
  const n = clampSpan(span);
  if (n === 1) return [{ q: anchor.q, r: anchor.r }];

  const out: AxialCoord[] = [];
  if (orientation === 'square') {
    for (let dr = 0; dr < n; dr++) {
      for (let dq = 0; dq < n; dq++) {
        out.push({ q: anchor.q + dq, r: anchor.r + dr });
      }
    }
    return out;
  }

  const radius = n - 1;
  for (let dq = -radius; dq <= radius; dq++) {
    const rMin = Math.max(-radius, -dq - radius);
    const rMax = Math.min(radius, -dq + radius);
    for (let dr = rMin; dr <= rMax; dr++) {
      out.push({ q: anchor.q + dq, r: anchor.r + dr });
    }
  }
  return out;
}

/** True when `cell` falls anywhere inside `tile`'s footprint. */
export function tileCoversCell(
  tile: { readonly q: number; readonly r: number; readonly span?: number | undefined },
  cell: AxialCoord,
  orientation: GridOrientation,
): boolean {
  const n = clampSpan(tile.span ?? DEFAULT_TILE_SPAN);
  if (n === 1) return tile.q === cell.q && tile.r === cell.r;
  if (orientation === 'square') {
    return (
      cell.q >= tile.q
      && cell.q < tile.q + n
      && cell.r >= tile.r
      && cell.r < tile.r + n
    );
  }
  return hexDistance(tile, cell, orientation) <= n - 1;
}

/** True when two tile footprints share at least one grid cell. */
export function tilesOverlap(
  a: { readonly q: number; readonly r: number; readonly span?: number | undefined },
  b: { readonly q: number; readonly r: number; readonly span?: number | undefined },
  orientation: GridOrientation,
): boolean {
  const aSpan = clampSpan(a.span ?? DEFAULT_TILE_SPAN);
  const bSpan = clampSpan(b.span ?? DEFAULT_TILE_SPAN);
  if (orientation === 'square') {
    return (
      a.q < b.q + bSpan
      && b.q < a.q + aSpan
      && a.r < b.r + bSpan
      && b.r < a.r + aSpan
    );
  }
  return hexDistance(a, b, orientation) <= (aSpan - 1) + (bSpan - 1);
}

/** World-space center of a tile's footprint (exact block center for `N×N` squares, center of `(q, r)` for hexes). */
export function tileFootprintCenter(layout: HexLayout, anchor: AxialCoord, span: number): Point {
  const n = clampSpan(span);
  const base = axialToPixel(layout, anchor);
  if (layout.orientation === 'square' && n > 1) {
    const shift = ((n - 1) * layout.size) / 2;
    return { x: base.x + shift, y: base.y + shift };
  }
  return base;
}

/**
 * Rendered pixel dimensions of a tile sprite covering `span` cells at `scale`:
 * scales cleanly to `N × extent` for square grids and `(2 * (span - 1) + 1) × extent`
 * for hex clusters, then multiplies by `scale` while preserving image aspect ratio.
 */
export function tileFootprintSpriteSize(
  layout: HexLayout,
  textureWidth: number,
  textureHeight: number,
  scale: number = DEFAULT_HEX_TILE_SCALE,
  span: number = DEFAULT_TILE_SPAN,
): { width: number; height: number } {
  const n = clampSpan(span);
  const factor = layout.orientation === 'square' ? n : 2 * (n - 1) + 1;
  const base = hexTileSpriteSize(layout, textureWidth, textureHeight, scale);
  return { width: base.width * factor, height: base.height * factor };
}

/**
 * Closed outer perimeter polygon of a tile's footprint in world coordinates:
 * - Square `N×N`: 4 corners of the full `N×N` rectangle.
 * - Hex cluster of radius `R = span - 1`: ordered closed perimeter of `6 * (2R + 1)` vertices.
 */
export function tileFootprintOutline(layout: HexLayout, anchor: AxialCoord, span: number): Point[] {
  const n = clampSpan(span);
  if (layout.orientation === 'square') {
    const x0 = layout.originX + anchor.q * layout.size;
    const y0 = layout.originY + anchor.r * layout.size;
    const extent = n * layout.size;
    return [
      { x: x0, y: y0 },
      { x: x0 + extent, y: y0 },
      { x: x0 + extent, y: y0 + extent },
      { x: x0, y: y0 + extent },
    ];
  }
  if (n === 1) {
    return hexVertices(layout, axialToPixel(layout, anchor));
  }

  const cells = tileFootprintCells(anchor, n, layout.orientation);
  const cellSet = new Set(cells.map(axialKey));
  const ptKey = (p: Point): string => `${Math.round(p.x * 100)},${Math.round(p.y * 100)}`;
  const nextByStart = new Map<string, { from: Point; to: Point }>();

  for (const cell of cells) {
    const verts = hexVertices(layout, axialToPixel(layout, cell));
    for (let dir = 0; dir < HEX_EDGE_DELTAS.length; dir++) {
      const delta = HEX_EDGE_DELTAS[dir]!;
      const neighborKey = axialKey({ q: cell.q + delta.q, r: cell.r + delta.r });
      if (cellSet.has(neighborKey)) continue;
      // Clockwise vertex indices matching `hexVertices` and `HEX_EDGE_DELTAS`:
      // flat: edge `dir` spans v[(dir + 4) % 6] -> v[(dir + 5) % 6]
      // pointy: edge `dir` spans v[(dir + 5) % 6] -> v[dir]
      const startIdx = layout.orientation === 'flat' ? (dir + 4) % 6 : (dir + 5) % 6;
      const endIdx = (startIdx + 1) % 6;
      const from = verts[startIdx]!;
      const to = verts[endIdx]!;
      nextByStart.set(ptKey(from), { from, to });
    }
  }

  const first = nextByStart.values().next().value;
  if (!first) return hexVertices(layout, axialToPixel(layout, anchor));

  const polygon: Point[] = [];
  const startKey = ptKey(first.from);
  let cursor: { from: Point; to: Point } | undefined = first;
  let guard = nextByStart.size + 1;
  while (cursor && guard > 0) {
    polygon.push(cursor.from);
    const nextKey = ptKey(cursor.to);
    if (nextKey === startKey) break;
    cursor = nextByStart.get(nextKey);
    guard -= 1;
  }
  return polygon;
}

/**
 * Non-overlapping tile anchors covering `rect` at footprint `span` (for Fill all).
 * - Square grids: snapped multiples of `span` covering the map rect.
 * - Hex grids: non-overlapping hex-cluster lattice (`u = (2R+1, -R)`, `v = (R, R+1)`).
 */
export function footprintAnchorsInMapRect(
  layout: HexLayout,
  rect: MapRect,
  span: number,
): AxialCoord[] {
  const n = clampSpan(span);
  if (n === 1) return hexesInMapRect(layout, rect);
  if (!(rect.width > 0) || !(rect.height > 0) || !(layout.size > 0)) return [];

  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;

  if (layout.orientation === 'square') {
    const tl = pixelToAxial(layout, { x: rect.x, y: rect.y });
    const br = pixelToAxial(layout, { x: right - 1e-6, y: bottom - 1e-6 });
    const startQ = Math.floor(tl.q / n) * n;
    const startR = Math.floor(tl.r / n) * n;
    const out: AxialCoord[] = [];
    for (let r = startR; r <= br.r; r += n) {
      for (let q = startQ; q <= br.q; q += n) {
        const center = tileFootprintCenter(layout, { q, r }, n);
        if (center.x < rect.x || center.x > right || center.y < rect.y || center.y > bottom) continue;
        out.push({ q: q + 0, r: r + 0 });
        if (out.length >= MAX_HEX_TILES) return out;
      }
    }
    return out;
  }

  // Hex cluster lattice basis: u = (2R + 1, -R), v = (R, R + 1), det = 1 + 3R(R + 1).
  const rad = n - 1;
  const uq = 2 * rad + 1;
  const ur = -rad;
  const vq = rad;
  const vr = rad + 1;
  const det = uq * vr - ur * vq;
  const corners: Point[] = [
    { x: rect.x, y: rect.y },
    { x: right, y: rect.y },
    { x: rect.x, y: bottom },
    { x: right, y: bottom },
  ];
  const ij = corners.map((p) => {
    const c = pixelToAxial(layout, p);
    return {
      i: (c.q * vr - c.r * vq) / det,
      j: (uq * c.r - ur * c.q) / det,
    };
  });
  const minI = Math.floor(Math.min(...ij.map((p) => p.i))) - 2;
  const maxI = Math.ceil(Math.max(...ij.map((p) => p.i))) + 2;
  const minJ = Math.floor(Math.min(...ij.map((p) => p.j))) - 2;
  const maxJ = Math.ceil(Math.max(...ij.map((p) => p.j))) + 2;

  const out: AxialCoord[] = [];
  for (let i = minI; i <= maxI; i++) {
    for (let j = minJ; j <= maxJ; j++) {
      const q = i * uq + j * vq;
      const r = i * ur + j * vr;
      const center = axialToPixel(layout, { q, r });
      if (center.x < rect.x || center.x > right || center.y < rect.y || center.y > bottom) continue;
      out.push({ q: q + 0, r: r + 0 });
      if (out.length >= MAX_HEX_TILES) return out;
    }
  }
  return out;
}

/** One of a tile's four resize handles: which way it pulls, on screen axes. */
export interface ResizeCorner {
  readonly sx: -1 | 1;
  readonly sy: -1 | 1;
}

export const RESIZE_CORNERS: readonly ResizeCorner[] = [
  { sx: -1, sy: -1 },
  { sx: 1, sy: -1 },
  { sx: 1, sy: 1 },
  { sx: -1, sy: 1 },
];

/** Where a tile sits and how many cells it spans. */
export interface TilePlacement {
  readonly q: number;
  readonly r: number;
  readonly span: number;
}

/** World-space bounding box of a tile's footprint. */
export function tileFootprintBounds(layout: HexLayout, anchor: AxialCoord, span: number): MapRect {
  const outline = tileFootprintOutline(layout, anchor, span);
  const xs = outline.map((p) => p.x);
  const ys = outline.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/**
 * World-space position of a tile's resize handle: the block's corner on square
 * grids, the middle of the cluster's diagonal side on hex grids.
 */
export function resizeHandlePoint(layout: HexLayout, tile: TilePlacement, corner: ResizeCorner): Point {
  const span = clampSpan(tile.span);
  const center = tileFootprintCenter(layout, tile, span);
  if (layout.orientation === 'square') {
    const half = (span * layout.size) / 2;
    return { x: center.x + corner.sx * half, y: center.y + corner.sy * half };
  }
  const reach = layout.size * (span - 0.5);
  const angle = layout.orientation === 'flat' ? Math.PI / 6 : Math.PI / 3;
  return {
    x: center.x + corner.sx * reach * Math.cos(angle),
    y: center.y + corner.sy * reach * Math.sin(angle),
  };
}

/**
 * The footprint a tile takes when `corner` is dragged to `point`. Square tiles
 * keep the opposite corner in place; hex clusters grow around their centre.
 */
export function resizeTileToPoint(
  layout: HexLayout,
  tile: TilePlacement,
  corner: ResizeCorner,
  point: Point,
): TilePlacement {
  const from = clampSpan(tile.span);
  if (layout.orientation === 'square') {
    const fixed = resizeHandlePoint(layout, tile, {
      sx: corner.sx === 1 ? -1 : 1,
      sy: corner.sy === 1 ? -1 : 1,
    });
    const pulled = Math.max((point.x - fixed.x) * corner.sx, (point.y - fixed.y) * corner.sy);
    const span = clampSpan(pulled / layout.size);
    return {
      q: corner.sx === 1 ? tile.q : tile.q + from - span,
      r: corner.sy === 1 ? tile.r : tile.r + from - span,
      span,
    };
  }
  const center = axialToPixel(layout, tile);
  const distance = Math.hypot(point.x - center.x, point.y - center.y);
  return { q: tile.q, r: tile.r, span: clampSpan(distance / layout.size + 0.5) };
}

/** Radius of the "other side" badge, relative to the grid's cell size. */
export const TILE_BADGE_RADIUS = 0.17;

/** World-space centre of a two-sided tile's badge, inside its top-right cell. */
export function tileBadgeCenter(layout: HexLayout, anchor: AxialCoord, span: number): Point {
  const n = clampSpan(span);
  const { size } = layout;
  if (layout.orientation === 'square') {
    const cell = axialToPixel(layout, { q: anchor.q + n - 1, r: anchor.r });
    return { x: cell.x + size * 0.26, y: cell.y - size * 0.26 };
  }
  const radius = n - 1;
  if (layout.orientation === 'flat') {
    const top = axialToPixel(layout, { q: anchor.q, r: anchor.r - radius });
    return { x: top.x + size * 0.14, y: top.y - size * 0.3 };
  }
  const topRight = axialToPixel(layout, { q: anchor.q + radius, r: anchor.r - radius });
  return { x: topRight.x + size * 0.18, y: topRight.y - size * 0.24 };
}

/** A tile's size in words: `2 × 2` on squares, `7 hexes` on hexes. */
export function spanLabel(span: number, orientation: GridOrientation): string {
  const n = clampSpan(span);
  if (orientation === 'square') return `${n} × ${n}`;
  return n === 1 ? '1 hex' : `${hexClusterCellCount(n)} hexes`;
}

import {
  edgeAngle,
  edgeCount,
  flipEdgeMaskX,
  flipEdgeMaskY,
  fullEdgeMask,
  rotateEdgeMask,
} from './hexGeometry';
import type { GridOrientation, PathShapeId, PathShapeMap, SquarePathShapeId } from './types';

const SQRT3 = Math.sqrt(3);
const ALPHA_THRESHOLD = 40;
const MIN_BAND_HITS = 2;
const EDGE_REACH_RATIO = 0.82;

export interface AlphaBitmap {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8ClampedArray;
}

export interface PathCatalogEntry {
  readonly id: string;
  readonly mask: number;
}

export interface PathPieceSpec {
  readonly id: string;
  readonly flipX: boolean;
  readonly flipY: boolean;
  /** Clockwise rotation steps (`0..5` × 60° for hex, `0..3` × 90° for square), applied after flip. */
  readonly rotateSteps: number;
}

/** One visual variant for an edge mask (a single matched tile, or 2+ overlaid tiles for uncovered junctions). */
export type PathRecipe = readonly PathPieceSpec[];

export interface PathShapeDefinition {
  readonly id: PathShapeId;
  readonly label: string;
  readonly hint: string;
  /** Canonical 6-bit mask in `HEX_EDGE_DELTAS` order (for flat-top: 0=N, 1=NE, 2=SE, 3=S, 4=SW, 5=NW). */
  readonly canonicalMask: number;
}

/**
 * The 12 predefined canonical hex path shapes. Together their 60° rotations and
 * mirrors partition all 63 non-empty 6-edge combinations with zero overlap.
 */
export const PATH_SHAPES: readonly PathShapeDefinition[] = [
  { id: 'end', label: 'Dead end', hint: '1 edge (source, stub, delta, or pond)', canonicalMask: 1 }, // N
  { id: 'straight', label: 'Straight', hint: 'Opposite edges (N–S)', canonicalMask: 9 }, // N + S
  { id: 'bend-wide', label: 'Gentle bend', hint: '120° curve (N–SW)', canonicalMask: 17 }, // N + SW
  { id: 'bend-tight', label: 'Tight bend', hint: '60° curve (N–NE)', canonicalMask: 3 }, // N + NE
  { id: 'fork-branch', label: '3-way branch', hint: 'Straight + side fork (N–S–SW)', canonicalMask: 25 }, // N + S + SW
  { id: 'fork-fan', label: '3-way fan', hint: '3 adjacent edges (NW–N–NE)', canonicalMask: 35 }, // NW + N + NE
  { id: 'fork-y', label: '3-way Y-fork', hint: 'Symmetric Y (N–SE–SW)', canonicalMask: 21 }, // N + SE + SW
  { id: 'cross-x', label: '4-way cross', hint: 'Two crossings (NE–SE–SW–NW)', canonicalMask: 54 }, // NE + SE + SW + NW
  { id: 'cross-branch', label: '4-way branch', hint: 'Asymmetric 4-way (N–SE–S–SW)', canonicalMask: 29 }, // N + SE + S + SW
  { id: 'cross-fan', label: '4-way fan', hint: '4 adjacent edges (N–NE–SE–S)', canonicalMask: 15 }, // N + NE + SE + S
  { id: 'five-way', label: '5-way junction', hint: '5 edges connected', canonicalMask: 31 }, // N + NE + SE + S + SW
  { id: 'six-way', label: '6-way hub', hint: 'All 6 edges connected', canonicalMask: 63 }, // All 6
];

/**
 * The 5 predefined canonical square path shapes. Together their 90° rotations and
 * mirrors partition all 15 non-empty 4-edge combinations with zero overlap.
 */
export const SQUARE_PATH_SHAPES: readonly PathShapeDefinition[] = [
  { id: 'square-end', label: 'Dead end', hint: '1 edge (source, stub, or cap)', canonicalMask: 1 }, // N
  { id: 'square-straight', label: 'Straight', hint: 'Opposite edges (N–S)', canonicalMask: 5 }, // N + S
  { id: 'square-corner', label: 'Corner', hint: '90° turn (N–E)', canonicalMask: 3 }, // N + E
  { id: 'square-tee', label: 'T-junction', hint: '3-way junction (E–S–W)', canonicalMask: 14 }, // E + S + W
  { id: 'square-cross', label: '4-way cross', hint: 'All 4 edges connected', canonicalMask: 15 }, // N + E + S + W
];

export const ALL_PATH_SHAPES: readonly PathShapeDefinition[] = [...PATH_SHAPES, ...SQUARE_PATH_SHAPES];

const SHAPE_BY_ID = new Map<PathShapeId, PathShapeDefinition>(ALL_PATH_SHAPES.map((s) => [s.id, s]));
const SQUARE_SHAPE_IDS = new Set<string>(SQUARE_PATH_SHAPES.map((s) => s.id));

export function pathShapesForOrientation(orientation: GridOrientation): readonly PathShapeDefinition[] {
  return orientation === 'square' ? SQUARE_PATH_SHAPES : PATH_SHAPES;
}

export function isSquarePathShapeId(value: string): value is SquarePathShapeId {
  return SQUARE_SHAPE_IDS.has(value);
}

export function rotationStepsForShapeId(id: PathShapeId): 4 | 6 {
  return isSquarePathShapeId(id) ? 4 : 6;
}

export function isPathShapeId(value: string): value is PathShapeId {
  return SHAPE_BY_ID.has(value as PathShapeId);
}

export function getPathShape(id: PathShapeId): PathShapeDefinition {
  return SHAPE_BY_ID.get(id)!;
}

/** Finds which canonical shape a non-empty edge mask belongs to for `orientation`. */
export function canonicalShapeForMask(mask: number, orientation: GridOrientation): PathShapeId | null {
  const n = edgeCount(orientation);
  const full = fullEdgeMask(orientation);
  const m = mask & full;
  if (m === 0) return null;
  for (const shape of pathShapesForOrientation(orientation)) {
    for (let r = 0; r < n; r++) {
      if (rotateEdgeMask(shape.canonicalMask, r, orientation) === m) return shape.id;
      if (rotateEdgeMask(flipEdgeMaskX(shape.canonicalMask, orientation), r, orientation) === m) return shape.id;
    }
  }
  return null;
}

interface SingleCandidate {
  readonly id: string;
  readonly mask: number;
  readonly flipX: boolean;
  readonly flipY: boolean;
  readonly rotateSteps: number;
  /** Lower is preferred: -1 = user-pinned binding, 0 = exact, 1 = flipX, 2 = flipY, 3 = 180°, 4 = rot, 5 = flipX+rot. */
  readonly tier: number;
}

export interface PathPackAnalysis {
  readonly masks: Map<string, number>;
  /** Orientation the artwork itself aligns with (`flat`, `pointy`, or `square`). */
  readonly assetOrientation: GridOrientation;
  /** Furthest opaque edge reach in pixels across the folder (the pack's cell apothem). */
  readonly detectedApothem: number;
  /** Scale multiplier that maps `detectedApothem` cleanly to the grid's cell boundary. */
  readonly autoScale: number | null;
}

export function compareNatural(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function popcount6(mask: number): number {
  let m = mask & 63;
  let n = 0;
  while (m > 0) {
    n += m & 1;
    m >>= 1;
  }
  return n;
}

/**
 * Measures the furthest opaque-pixel radial distance from the bitmap center along each
 * cell edge ray (`HEX_EDGE_DELTAS` for hex, `SQUARE_EDGE_DELTAS` for square).
 */
export function measureEdgeReaches(bitmap: AlphaBitmap, orientation: GridOrientation): readonly number[] {
  const { width, height, rgba } = bitmap;
  const cx = width / 2;
  const cy = height / 2;
  const rLimit = Math.min(cx, cy);
  const band = Math.max(3, Math.floor(rLimit * 0.08));
  const n = edgeCount(orientation);
  const reaches: number[] = Array.from({ length: n }, () => 0);

  for (let d = 0; d < n; d++) {
    const ang = edgeAngle(orientation, d);
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const perpX = -sinA;
    const perpY = cosA;

    for (let r = Math.floor(rLimit) - 1; r >= 4; r--) {
      let hits = 0;
      for (let t = -band; t <= band; t++) {
        const px = Math.round(cx + cosA * r + perpX * t);
        const py = Math.round(cy + sinA * r + perpY * t);
        if (px < 0 || px >= width || py < 0 || py >= height) continue;
        const alpha = rgba[(py * width + px) * 4 + 3] ?? 0;
        if (alpha > ALPHA_THRESHOLD) {
          hits += 1;
          if (hits >= MIN_BAND_HITS) break;
        }
      }
      if (hits >= MIN_BAND_HITS) {
        reaches[d] = r;
        break;
      }
    }
  }

  return reaches;
}

function classifyForOrientation(
  items: readonly { readonly id: string; readonly bitmap: AlphaBitmap }[],
  orientation: GridOrientation,
): { masks: Map<string, number>; maxReach: number; signal: number; refSpan: number } {
  const n = edgeCount(orientation);
  const full = fullEdgeMask(orientation);
  const perItem = new Map<string, readonly number[]>();
  let maxReach = 0;
  let refSpan = 0;

  for (const item of items) {
    const reaches = measureEdgeReaches(item.bitmap, orientation);
    perItem.set(item.id, reaches);
    if (refSpan === 0) {
      refSpan = orientation === 'square'
        ? Math.min(item.bitmap.width, item.bitmap.height)
        : orientation === 'flat'
          ? item.bitmap.width
          : item.bitmap.height;
    }
    for (const r of reaches) {
      if (r > maxReach) maxReach = r;
    }
  }

  const masks = new Map<string, number>();
  if (maxReach <= 4) {
    for (const item of items) masks.set(item.id, 0);
    return { masks, maxReach: 0, signal: 0, refSpan };
  }

  const threshold = maxReach * EDGE_REACH_RATIO;
  let signal = 0;
  for (const item of items) {
    const reaches = perItem.get(item.id)!;
    let mask = 0;
    for (let d = 0; d < n; d++) {
      const r = reaches[d] ?? 0;
      if (r >= threshold) {
        mask |= 1 << d;
        signal += r;
      }
    }
    // Count only informative (non-opaque-square) masks toward orientation confidence.
    if (mask > 0 && mask < full) signal += maxReach * 0.25;
    masks.set(item.id, mask);
  }
  return { masks, maxReach, signal, refSpan };
}

/**
 * Scale-independent edge mask classifier across a folder of road or river images.
 * Auto-detects the pack's cell apothem from the furthest edge reaches across all images.
 */
export function detectPathEdgeMasks(
  items: readonly { readonly id: string; readonly bitmap: AlphaBitmap }[],
  orientation: GridOrientation,
): Map<string, number> {
  return classifyForOrientation(items, orientation).masks;
}

/**
 * Analyzes a folder of road or river overlays. For hex grids, probes both `flat` and `pointy`
 * orientations so flat-top art automatically adapts to pointy-top grids (and vice versa).
 * For square grids, measures the 4 cardinal edges directly. Computes the auto-fit scale multiplier.
 */
export function analyzePathPack(
  items: readonly { readonly id: string; readonly bitmap: AlphaBitmap }[],
  preferredOrientation: GridOrientation,
): PathPackAnalysis {
  if (items.length === 0) {
    return { masks: new Map(), assetOrientation: preferredOrientation, detectedApothem: 0, autoScale: null };
  }

  if (preferredOrientation === 'square') {
    const sq = classifyForOrientation(items, 'square');
    const autoScale = sq.maxReach > 4 && sq.refSpan > 0
      ? Math.round((sq.refSpan / (2 * sq.maxReach)) * 100) / 100
      : null;
    return {
      masks: sq.masks,
      assetOrientation: 'square',
      detectedApothem: sq.maxReach,
      autoScale,
    };
  }

  const primary = classifyForOrientation(items, preferredOrientation);
  const altOrientation: GridOrientation = preferredOrientation === 'flat' ? 'pointy' : 'flat';
  const alt = classifyForOrientation(items, altOrientation);

  // Switch orientation only when the alternate rays are clearly stronger (>12% better).
  const useAlt = alt.maxReach > 4 && alt.signal > primary.signal * 1.12;
  const chosen = useAlt ? alt : primary;
  const assetOrientation = useAlt ? altOrientation : preferredOrientation;
  const autoScale = chosen.maxReach > 4 && chosen.refSpan > 0
    ? Math.round(((SQRT3 * chosen.refSpan) / (4 * chosen.maxReach)) * 100) / 100
    : null;

  return {
    masks: chosen.masks,
    assetOrientation,
    detectedApothem: chosen.maxReach,
    autoScale,
  };
}

/**
 * Expands a user's manual per-shape binding into all dihedral (`D6` for hex, `D4` for square)
 * target masks of that shape's orbit.
 */
function expandBindingCandidates(
  shape: PathShapeDefinition,
  imagePath: string,
  baseRot: number,
  baseFlipX: boolean,
  orientation: GridOrientation,
): SingleCandidate[] {
  const n = edgeCount(orientation);
  const out: SingleCandidate[] = [];
  const seen = new Set<number>();
  const r0 = ((baseRot % n) + n) % n;

  // Prefer unflipped rotations before flipped rotations within the shape's orbit.
  for (const outerFlipX of [false, true]) {
    const oriented = outerFlipX ? flipEdgeMaskX(shape.canonicalMask, orientation) : shape.canonicalMask;
    for (let outerRot = 0; outerRot < n; outerRot++) {
      const targetMask = rotateEdgeMask(oriented, outerRot, orientation);
      if (targetMask === 0 || seen.has(targetMask)) continue;
      seen.add(targetMask);

      // Dihedral group D_n composition: (outerRot, outerFlipX) after (r0, baseFlipX).
      const combinedFlipX = outerFlipX ? !baseFlipX : baseFlipX;
      const combinedRot = outerFlipX ? (((outerRot - r0) % n) + n) % n : (outerRot + r0) % n;
      out.push({
        id: imagePath,
        mask: targetMask,
        flipX: combinedFlipX,
        flipY: false,
        rotateSteps: combinedRot,
        tier: -1,
      });
    }
  }
  return out;
}

/**
 * Builds ordered variant recipes for every non-empty edge mask (`1..63` for hex, `1..15` for square)
 * from a catalog of classified path overlays plus optional explicit per-shape user bindings.
 *
 * Priority order per mask:
 * 1. Explicit user binding (`tier -1`) linked to that canonical shape (with full D6/D4 rotation).
 * 2. Exact (`tier 0`) & horizontal-mirror (`tier 1`, preserving 2.5D shading) folder tiles.
 * 3. Vertical / 180° mirror (`tier 2/3`) folder tiles.
 * 4. Rotated (`tier 4`) & flipped+rotated (`tier 5`) folder tiles — allows minimal tile packs.
 * 5. Multi-piece overlay composition (2-piece preferred, then greedy) for uncovered junctions.
 *
 * `orientation` is the folder artwork's own orientation: a piece is mirrored in the
 * image's frame before any ±30° turn onto the grid, so folder mirrors must use it.
 * `bindingOrientation` (default `orientation`) is the grid's orientation, which
 * user bindings are aligned to.
 */
export function buildPathRecipes(
  entries: readonly PathCatalogEntry[],
  orientation: GridOrientation,
  bindings?: Readonly<PathShapeMap>,
  bindingOrientation: GridOrientation = orientation,
): Map<number, readonly PathRecipe[]> {
  const n = edgeCount(orientation);
  const full = fullEdgeMask(orientation);
  const sortedEntries = [...entries]
    .filter((e) => (e.mask & full) !== 0)
    .sort((a, b) => compareNatural(a.id, b.id));

  const pinnedByMask = new Map<number, SingleCandidate>();
  const byMask = new Map<number, SingleCandidate[]>();

  // 1. Expand explicit user bindings first (highest priority, and also usable for composites).
  if (bindings) {
    for (const shape of pathShapesForOrientation(bindingOrientation)) {
      const binding = bindings[shape.id];
      if (!binding || binding.imagePath.trim() === '') continue;
      const expanded = expandBindingCandidates(
        shape,
        binding.imagePath,
        binding.rotation ?? 0,
        binding.flipX === true,
        bindingOrientation,
      );
      for (const cand of expanded) {
        pinnedByMask.set(cand.mask, cand);
        let list = byMask.get(cand.mask);
        if (!list) {
          list = [];
          byMask.set(cand.mask, list);
        }
        list.push(cand);
      }
    }
  }

  // 2. Expand detected folder entries across full D6/D4 (exact -> flipX -> flipY -> flipXY -> rot -> flipX+rot).
  for (const entry of sortedEntries) {
    const baseMask = entry.mask & full;
    const xMask = flipEdgeMaskX(baseMask, orientation);
    const yMask = flipEdgeMaskY(baseMask, orientation);
    const xyMask = flipEdgeMaskX(yMask, orientation);

    const transforms: SingleCandidate[] = [
      { id: entry.id, mask: baseMask, flipX: false, flipY: false, rotateSteps: 0, tier: 0 },
      { id: entry.id, mask: xMask, flipX: true, flipY: false, rotateSteps: 0, tier: 1 },
      { id: entry.id, mask: yMask, flipX: false, flipY: true, rotateSteps: 0, tier: 2 },
      { id: entry.id, mask: xyMask, flipX: true, flipY: true, rotateSteps: 0, tier: 3 },
    ];
    for (let r = 1; r < n; r++) {
      transforms.push({
        id: entry.id,
        mask: rotateEdgeMask(baseMask, r, orientation),
        flipX: false,
        flipY: false,
        rotateSteps: r,
        tier: 4,
      });
    }
    for (let r = 1; r < n; r++) {
      transforms.push({
        id: entry.id,
        mask: rotateEdgeMask(xMask, r, orientation),
        flipX: true,
        flipY: false,
        rotateSteps: r,
        tier: 5,
      });
    }

    const seenForEntry = new Set<number>();
    for (const cand of transforms) {
      if (cand.mask === 0 || seenForEntry.has(cand.mask)) continue;
      seenForEntry.add(cand.mask);
      let list = byMask.get(cand.mask);
      if (!list) {
        list = [];
        byMask.set(cand.mask, list);
      }
      list.push(cand);
    }
  }

  if (byMask.size === 0) return new Map();

  // Pick one canonical best candidate per distinct mask for fast multi-piece composition.
  const bestPerMask = new Map<number, SingleCandidate>();
  for (const [mask, list] of byMask) {
    const pinned = pinnedByMask.get(mask);
    if (pinned) {
      bestPerMask.set(mask, pinned);
      continue;
    }
    const ordered = [...list].sort((a, b) => {
      const aGroup = a.tier <= 1 ? 0 : a.tier <= 3 ? 1 : 2;
      const bGroup = b.tier <= 1 ? 0 : b.tier <= 3 ? 1 : 2;
      if (aGroup !== bGroup) return aGroup - bGroup;
      const cmp = compareNatural(a.id, b.id);
      return cmp !== 0 ? cmp : a.tier - b.tier;
    });
    bestPerMask.set(mask, ordered[0]!);
  }

  const recipes = new Map<number, readonly PathRecipe[]>();

  for (let target = 1; target <= full; target++) {
    const pinned = pinnedByMask.get(target);
    if (pinned) {
      recipes.set(target, [[{
        id: pinned.id,
        flipX: pinned.flipX,
        flipY: pinned.flipY,
        rotateSteps: pinned.rotateSteps,
      }]]);
      continue;
    }

    const exact = byMask.get(target);
    if (exact && exact.length > 0) {
      const primary = exact.filter((c) => c.tier <= 1);
      const mirrored = primary.length > 0 ? primary : exact.filter((c) => c.tier <= 3);
      const pool = mirrored.length > 0 ? mirrored : exact;
      const sorted = [...pool].sort((a, b) => {
        const cmp = compareNatural(a.id, b.id);
        return cmp !== 0 ? cmp : a.tier - b.tier;
      });
      recipes.set(
        target,
        sorted.map((c) => [{ id: c.id, flipX: c.flipX, flipY: c.flipY, rotateSteps: c.rotateSteps }]),
      );
      continue;
    }

    const subsets: SingleCandidate[] = [];
    for (const [mask, cand] of bestPerMask) {
      if ((mask & ~target) === 0 && mask !== 0) subsets.push(cand);
    }

    const pairs: Array<{ score: number; recipe: PathRecipe; key: string }> = [];
    for (let i = 0; i < subsets.length; i++) {
      const a = subsets[i]!;
      for (let j = i + 1; j < subsets.length; j++) {
        const b = subsets[j]!;
        if ((a.mask | b.mask) !== target) continue;
        const aDeg = popcount6(a.mask);
        const bDeg = popcount6(b.mask);
        const stubPenalty = (aDeg < 2 ? 100 : 0) + (bDeg < 2 ? 100 : 0);
        const overlapBonus = (a.mask & b.mask) !== 0 ? 0 : 12;
        const tierScore = (t: number): number => (t < 0 ? 0 : t <= 1 ? t * 2 : t <= 3 ? 20 : 30);
        const score = stubPenalty + overlapBonus + tierScore(a.tier) + tierScore(b.tier);
        const recipe: PathRecipe = [
          { id: a.id, flipX: a.flipX, flipY: a.flipY, rotateSteps: a.rotateSteps },
          { id: b.id, flipX: b.flipX, flipY: b.flipY, rotateSteps: b.rotateSteps },
        ];
        pairs.push({ score, recipe, key: `${a.id}|${b.id}` });
      }
    }

    if (pairs.length > 0) {
      pairs.sort((x, y) => (x.score !== y.score ? x.score - y.score : compareNatural(x.key, y.key)));
      const bestScore = pairs[0]!.score;
      const picked: PathRecipe[] = [];
      const seenKeys = new Set<string>();
      for (const p of pairs) {
        if (p.score > bestScore + 15) break;
        if (seenKeys.has(p.key)) continue;
        seenKeys.add(p.key);
        picked.push(p.recipe);
        if (picked.length >= 3) break;
      }
      recipes.set(target, picked);
      continue;
    }

    let remaining = target;
    const pieces: PathPieceSpec[] = [];
    const pool = [...subsets].sort((a, b) => {
      const degDiff = popcount6(b.mask) - popcount6(a.mask);
      if (degDiff !== 0) return degDiff;
      return a.tier - b.tier;
    });
    while (remaining !== 0) {
      let best: SingleCandidate | null = null;
      let bestGain = 0;
      for (const cand of pool) {
        const gain = popcount6(cand.mask & remaining);
        if (gain > bestGain) {
          bestGain = gain;
          best = cand;
        }
      }
      if (!best) break;
      pieces.push({ id: best.id, flipX: best.flipX, flipY: best.flipY, rotateSteps: best.rotateSteps });
      remaining &= ~best.mask;
    }
    if (pieces.length > 0) {
      recipes.set(target, [pieces]);
    }
  }

  return recipes;
}

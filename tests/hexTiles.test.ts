import { describe, expect, it, vi } from 'vitest';
import {
  axialToPixel,
  edgeAngle,
  edgeDirection,
  flipEdgeMaskX,
  flipEdgeMaskY,
  fogVariantIndex,
  HEX_EDGE_DELTAS,
  hexDistance,
  hexesInMapRect,
  hexLayerZIndex,
  hexLayoutFromGrid,
  hexLine,
  hexNeighbors,
  hexTileSpriteSize,
  hexTileZIndex,
  hexVertices,
  oppositeDirection,
  pixelToAxial,
  ringNeighbors,
  rotateEdgeMask,
  SQUARE_EDGE_DELTAS,
} from '../src/hexGeometry';
import {
  analyzePathPack,
  buildPathRecipes,
  canonicalShapeForMask,
  detectPathEdgeMasks,
  PATH_SHAPES,
  SQUARE_PATH_SHAPES,
  type AlphaBitmap,
  type PathCatalogEntry,
} from '../src/pathMatcher';
import {
  DEFAULT_FOG_FOLDER,
  DEFAULT_FOG_SCALE,
  DEFAULT_RIVER_FOLDER,
  DEFAULT_ROAD_FOLDER,
  FOG_SCALE_RANGE,
  HexTileStore,
  sceneLevelKey,
} from '../src/tileStore';

describe('hexGeometry', () => {
  it('round-trips axial <-> pixel coordinates for flat-top and pointy-top grids', () => {
    for (const type of ['hex-horizontal', 'hex-vertical'] as const) {
      const layout = hexLayoutFromGrid({ type, size: 63.12, offsetX: -48.1, offsetY: -13.2 })!;
      for (const coord of [{ q: 0, r: 0 }, { q: 3, r: -2 }, { q: -4, r: 5 }]) {
        const pt = axialToPixel(layout, coord);
        expect(pixelToAxial(layout, pt)).toEqual(coord);
      }
    }
  });

  it('scales sprites to full hex extent while preserving aspect ratio', () => {
    const layout = hexLayoutFromGrid({ type: 'hex-horizontal', size: 70, offsetX: 0, offsetY: 0 })!;
    const unit = hexTileSpriteSize(layout, 224, 194, 1);
    expect(unit.width).toBeCloseTo((2 * 70) / Math.sqrt(3), 4);
    expect(unit.height / unit.width).toBeCloseTo(194 / 224, 4);

    const padded = hexTileSpriteSize(layout, 224, 194, 1.95);
    expect(padded.width).toBeCloseTo(unit.width * 1.95, 4);
  });

  it('sorts lower hexes strictly above upper hexes for 2.5D bevel interlocking', () => {
    const layout = hexLayoutFromGrid({ type: 'hex-horizontal', size: 70, offsetX: 0, offsetY: 0 })!;
    const upper = axialToPixel(layout, { q: 0, r: 0 });
    const lower = axialToPixel(layout, { q: 0, r: 1 });
    expect(hexTileZIndex(lower)).toBeGreaterThan(hexTileZIndex(upper));
  });

  it('enumerates all hexes inside a map rect without duplicates', () => {
    const layout = hexLayoutFromGrid({ type: 'hex-horizontal', size: 70, offsetX: 0, offsetY: 0 })!;
    const coords = hexesInMapRect(layout, { x: 0, y: 0, width: 250, height: 250 });
    expect(coords.length).toBeGreaterThan(6);
    const unique = new Set(coords.map((c) => `${c.q},${c.r}`));
    expect(unique.size).toBe(coords.length);
  });

  it('supports square grids: layout, pixel <-> cell round-trip, vertices, sprite sizing, and rect fill', () => {
    expect(hexLayoutFromGrid({ type: 'none', size: 70 })).toBeNull();
    expect(hexLayoutFromGrid({ type: 'square', size: 0 })).toBeNull();
    expect(hexLayoutFromGrid({ enabled: false, type: 'square', size: 70 })).toBeNull();
    // Atlas VTT omits `type` on default square grids.
    expect(hexLayoutFromGrid({ enabled: true, size: 70, offsetX: 0, offsetY: 0 })?.orientation).toBe('square');

    const layout = hexLayoutFromGrid({ type: 'square', size: 70, offsetX: -15.5, offsetY: 22.25 })!;
    expect(layout.orientation).toBe('square');

    for (const coord of [{ q: 0, r: 0 }, { q: 3, r: -2 }, { q: -4, r: 5 }, { q: -1, r: -1 }]) {
      const pt = axialToPixel(layout, coord);
      expect(pixelToAxial(layout, pt)).toEqual(coord);
    }

    // Cell (0,0) spans [originX, originX + size) x [originY, originY + size)
    expect(pixelToAxial(layout, { x: -15.5, y: 22.25 })).toEqual({ q: 0, r: 0 });
    expect(pixelToAxial(layout, { x: -15.51, y: 22.25 })).toEqual({ q: -1, r: 0 });

    const verts = hexVertices(layout, { x: 100, y: 200 });
    expect(verts).toEqual([
      { x: 65, y: 165 },
      { x: 135, y: 165 },
      { x: 135, y: 235 },
      { x: 65, y: 235 },
    ]);

    // Exact fit for square art, aspect-preserving cover for tall/wide 2.5D art
    expect(hexTileSpriteSize(layout, 256, 256, 1)).toEqual({ width: 70, height: 70 });
    const tall = hexTileSpriteSize(layout, 200, 300, 1);
    expect(tall.width).toBeCloseTo(70, 4);
    expect(tall.height).toBeCloseTo(105, 4);
    const wide = hexTileSpriteSize(layout, 300, 200, 1.5);
    expect(wide.height).toBeCloseTo(105, 4);
    expect(wide.width).toBeCloseTo(157.5, 4);

    // Exact 3x2 grid enumeration
    const aligned = hexLayoutFromGrid({ type: 'square', size: 70, offsetX: 0, offsetY: 0 })!;
    const filled = hexesInMapRect(aligned, { x: 0, y: 0, width: 210, height: 140 });
    expect(filled).toHaveLength(6);
    expect(new Set(filled.map((c) => `${c.q},${c.r}`)).size).toBe(6);
  });
});

describe('HexTileStore', () => {
  it('paints, swaps, rescales, erases, clears, and supports undo/redo', () => {
    const persist = vi.fn();
    const store = new HexTileStore(null, persist);
    const scope = sceneLevelKey('scenes/springarden.atlasmap');

    store.setTiles(scope, [
      { q: 0, r: 0, imagePath: 'tiles/blank.png', scale: 1.07 },
      { q: 1, r: 0, imagePath: 'tiles/lush.png', scale: 1.07 },
    ]);
    expect(store.getTiles(scope)).toHaveLength(2);

    // Swap existing hex in place
    store.setTiles(scope, [{ q: 0, r: 0, imagePath: 'tiles/ocean.png', scale: 1.07 }]);
    expect(store.getTiles(scope)).toHaveLength(2);
    expect(store.getTileRecord(scope)['0,0']?.imagePath).toBe('tiles/ocean.png');

    // Undo reverts swap
    expect(store.undo(scope)).toBe(true);
    expect(store.getTileRecord(scope)['0,0']?.imagePath).toBe('tiles/blank.png');

    // Redo restores swap
    expect(store.redo(scope)).toBe(true);
    expect(store.getTileRecord(scope)['0,0']?.imagePath).toBe('tiles/ocean.png');

    // Rescale all placed tiles
    store.setAllScale(scope, 1.95);
    expect(store.getTiles(scope).every((t) => t.scale === 1.95)).toBe(true);

    // Drag stroke batching records one undo step for multiple live hex writes
    const before = store.snapshot(scope);
    store.setTilesLive(scope, [{ q: 2, r: 0, imagePath: 'tiles/rocky.png', scale: 1.95 }]);
    store.setTilesLive(scope, [{ q: 3, r: 0, imagePath: 'tiles/snowy.png', scale: 1.95 }]);
    store.commitStroke(scope, before);
    expect(store.getTiles(scope)).toHaveLength(4);
    expect(store.undo(scope)).toBe(true);
    expect(store.getTiles(scope)).toHaveLength(2);

    // Scene rename migrates scope keys
    store.renameScene('scenes/springarden.atlasmap', 'scenes/shrine.atlasmap');
    expect(store.getTiles(sceneLevelKey('scenes/shrine.atlasmap'))).toHaveLength(2);
    expect(store.getTiles(scope)).toHaveLength(0);

    // Clear all
    store.clearTiles(sceneLevelKey('scenes/shrine.atlasmap'));
    expect(store.getTiles(sceneLevelKey('scenes/shrine.atlasmap'))).toHaveLength(0);
  });

  it('toggles fog of war, reveals/hides hexes and neighbor rings, and supports undo/redo', () => {
    const store = new HexTileStore(null, vi.fn());
    const scope = sceneLevelKey('scenes/hexcrawl.atlasmap');

    store.setTiles(scope, [
      { q: 0, r: 0, imagePath: 'tiles/lush.png', scale: 1.95 },
      ...hexNeighbors({ q: 0, r: 0 }).map((c) => ({ ...c, imagePath: 'tiles/lush.png', scale: 1.95 })),
    ]);

    expect(store.isFogEnabled(scope)).toBe(false);
    store.setFogEnabled(scope, true);
    expect(store.isFogEnabled(scope)).toBe(true);
    expect(store.isRevealed(scope, { q: 0, r: 0 })).toBe(false);

    // Reveal center + 6 neighbors
    store.revealHexes(scope, [{ q: 0, r: 0 }, ...hexNeighbors({ q: 0, r: 0 })]);
    expect(Object.keys(store.getRevealedSet(scope))).toHaveLength(7);

    // Re-hide one hex
    store.hideHexes(scope, [{ q: 1, r: 0 }]);
    expect(store.isRevealed(scope, { q: 1, r: 0 })).toBe(false);

    // Undo restores the revealed hex
    expect(store.undo(scope)).toBe(true);
    expect(store.isRevealed(scope, { q: 1, r: 0 })).toBe(true);

    // Hide all & reveal all
    store.hideAll(scope);
    expect(Object.keys(store.getRevealedSet(scope))).toHaveLength(0);
    store.revealAll(scope);
    expect(Object.keys(store.getRevealedSet(scope))).toHaveLength(7);

    // Deterministic cloud variant index always in 0..2
    for (let q = -5; q <= 5; q++) {
      for (let r = -5; r <= 5; r++) {
        const idx = fogVariantIndex(q, r, 3);
        expect(idx).toBeGreaterThanOrEqual(0);
        expect(idx).toBeLessThan(3);
      }
    }
  });
});

describe('fog preferences', () => {
  it('defaults the fog folder and cloud size, and keeps saved ones', () => {
    const fresh = new HexTileStore(null, vi.fn());
    expect(fresh.getPreferences().fogFolder).toBe(DEFAULT_FOG_FOLDER);
    expect(fresh.getPreferences().fogScale).toBe(DEFAULT_FOG_SCALE);

    const saved = new HexTileStore({ preferences: { fogFolder: 'Art/Fog', fogScale: 1.5 } }, vi.fn());
    expect(saved.getPreferences().fogFolder).toBe('Art/Fog');
    expect(saved.getPreferences().fogScale).toBe(1.5);
  });

  it('accepts an empty fog folder (built-in clouds) and clamps the cloud size', () => {
    const store = new HexTileStore(null, vi.fn());
    store.setPreferences({ fogFolder: '', fogScale: 99 });
    expect(store.getPreferences().fogFolder).toBe('');
    expect(store.getPreferences().fogScale).toBe(FOG_SCALE_RANGE.max);
    store.setPreferences({ fogScale: Number.NaN });
    expect(store.getPreferences().fogScale).toBe(DEFAULT_FOG_SCALE);
  });
});

function makeSyntheticEdgeBitmap(
  width: number,
  height: number,
  apothem: number,
  mask: number,
  centerBlobRadius = 0,
): AlphaBitmap {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width / 2;
  const cy = height / 2;
  const paintDot = (px: number, py: number, radius: number): void => {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx * dx + dy * dy > radius * radius) continue;
        const x = Math.round(px + dx);
        const y = Math.round(py + dy);
        if (x < 0 || x >= width || y < 0 || y >= height) continue;
        rgba[(y * width + x) * 4 + 3] = 255;
      }
    }
  };
  if (centerBlobRadius > 0) paintDot(cx, cy, centerBlobRadius);
  for (let d = 0; d < 6; d++) {
    if ((mask & (1 << d)) === 0) continue;
    const ang = edgeAngle('flat', d);
    for (let r = 0; r <= Math.max(0, apothem - 5); r += 2) {
      paintDot(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, 5);
    }
  }
  return { width, height, rgba };
}

describe('hex edge geometry & layering', () => {
  it('maps edge directions and opposite edges cleanly', () => {
    const origin = { q: 2, r: -1 };
    HEX_EDGE_DELTAS.forEach((d, dir) => {
      const neighbor = { q: origin.q + d.q, r: origin.r + d.r };
      expect(edgeDirection(origin, neighbor)).toBe(dir);
      expect(edgeDirection(neighbor, origin)).toBe(oppositeDirection(dir));
    });
    expect(edgeDirection(origin, { q: 4, r: -1 })).toBeNull();
  });

  it('mirrors edge masks accurately as involutions for flat and pointy orientations', () => {
    // Flat-top bits: 0=N, 1=NE, 2=SE, 3=S, 4=SW, 5=NW
    expect(flipEdgeMaskX(1 << 0, 'flat')).toBe(1 << 0);
    expect(flipEdgeMaskX(1 << 1, 'flat')).toBe(1 << 5);
    expect(flipEdgeMaskX(1 << 2, 'flat')).toBe(1 << 4);
    expect(flipEdgeMaskY(1 << 0, 'flat')).toBe(1 << 3);
    expect(flipEdgeMaskY(1 << 1, 'flat')).toBe(1 << 2);

    for (const orientation of ['flat', 'pointy'] as const) {
      for (let mask = 0; mask < 64; mask++) {
        expect(flipEdgeMaskX(flipEdgeMaskX(mask, orientation), orientation)).toBe(mask);
        expect(flipEdgeMaskY(flipEdgeMaskY(mask, orientation), orientation)).toBe(mask);
      }
    }
  });

  it('interpolates contiguous adjacent hex lines across fast drags', () => {
    const line = hexLine({ q: -2, r: 1 }, { q: 3, r: -2 });
    expect(line[0]).toEqual({ q: -2, r: 1 });
    expect(line[line.length - 1]).toEqual({ q: 3, r: -2 });
    expect(line).toHaveLength(hexDistance({ q: -2, r: 1 }, { q: 3, r: -2 }) + 1);
    for (let i = 0; i < line.length - 1; i++) {
      expect(edgeDirection(line[i]!, line[i + 1]!)).not.toBeNull();
    }
  });

  it('orders terrain < river < road per hex while preserving 2.5D top-to-bottom row sorting', () => {
    const layout = hexLayoutFromGrid({ type: 'hex-horizontal', size: 70, offsetX: 0, offsetY: 0 })!;
    const upper = axialToPixel(layout, { q: 0, r: 0 });
    const lower = axialToPixel(layout, { q: 0, r: 1 });
    expect(hexLayerZIndex(upper, 0)).toBeLessThan(hexLayerZIndex(upper, 1));
    expect(hexLayerZIndex(upper, 1)).toBeLessThan(hexLayerZIndex(upper, 2));
    expect(hexLayerZIndex(upper, 2)).toBeLessThan(hexLayerZIndex(lower, 0));
  });
});

describe('pathAssets edge detector & recipe solver', () => {
  it('auto-detects edge masks scale-independently across padded and unpadded bitmaps', () => {
    const N = 1;
    const NE = 2;
    const SE = 4;
    const S = 8;
    const SW = 16;
    const NW = 32;

    for (const apothem of [50, 92]) {
      const items = [
        { id: 'stub-n', bitmap: makeSyntheticEdgeBitmap(224, 194, apothem, N) },
        { id: 'lake-nw', bitmap: makeSyntheticEdgeBitmap(224, 194, apothem, NW, Math.round(apothem * 0.55)) },
        { id: 'straight-ns', bitmap: makeSyntheticEdgeBitmap(224, 194, apothem, N | S) },
        { id: 'cross-4', bitmap: makeSyntheticEdgeBitmap(224, 194, apothem, NE | SE | SW | NW) },
      ];
      const detected = detectPathEdgeMasks(items, 'flat');
      expect(detected.get('stub-n')).toBe(N);
      expect(detected.get('lake-nw')).toBe(NW);
      expect(detected.get('straight-ns')).toBe(N | S);
      expect(detected.get('cross-4')).toBe(NE | SE | SW | NW);
    }
  });

  it('covers all 63 edge masks with consistent natural variant ordering and 2-piece fallback', () => {
    const N = 1;
    const NE = 2;
    const SE = 4;
    const S = 8;
    const SW = 16;
    const NW = 32;

    // Mirrors the 44-piece flat-top pack mask distribution.
    const catalog: PathCatalogEntry[] = [
      { id: 'Path 1 N', mask: N },
      { id: 'Path 1 NE', mask: NE },
      { id: 'Path 1 S', mask: S },
      { id: 'Path 1 SE', mask: SE },
      { id: 'Path 2 N', mask: N | S },
      { id: 'Path 2 NE', mask: NE | SW },
      { id: 'Path 3 N', mask: N | S | SW },
      { id: 'Path 3 NE', mask: NE | SW | NW },
      { id: 'Path 3 SE', mask: N | SE | NW },
      { id: 'Path 4 N', mask: N | SW },
      { id: 'Path 4 NE', mask: NE | NW },
      { id: 'Path 4 S', mask: S | NW },
      { id: 'Path 4 SE', mask: SE | SW },
      { id: 'Path 5 E', mask: NE | SE },
      { id: 'Path 5 NE', mask: N | NE },
      { id: 'Path 5 SE', mask: SE | S },
      { id: 'Path 6 N', mask: N },
      { id: 'Path 6 NE', mask: NE },
      { id: 'Path 6 S', mask: S },
      { id: 'Path 6 SE', mask: SE },
      { id: 'Path 7 N', mask: N | SE | S },
      { id: 'Path 7 NW', mask: NE | SE | NW },
      { id: 'Path 7 S', mask: N | NE | S },
      { id: 'Path 7 SE', mask: N | SE | NW },
      { id: 'Path 7 SW', mask: NE | SE | SW },
      { id: 'Path 8 NW', mask: N | NW },
      { id: 'Path 8 SW', mask: S | SW },
      { id: 'Path 8 W', mask: SW | NW },
      { id: 'Path 9 N', mask: N | S },
      { id: 'Path 9 SE', mask: SE | NW },
      { id: 'Path 10 N', mask: N },
      { id: 'Path 10 NW', mask: NW },
      { id: 'Path 10 S', mask: S },
      { id: 'Path 10 SW', mask: SW },
      { id: 'Path 11 N', mask: N | NE | NW },
      { id: 'Path 11 NE', mask: N | NE | SE },
      { id: 'Path 11 S', mask: SE | S | SW },
      { id: 'Path 11 SE', mask: NE | SE | S },
      { id: 'Path 12 E', mask: NE | SE | SW | NW },
      { id: 'Path 12 N', mask: N | SE | S | NW },
      { id: 'Path 13 N', mask: N | SE | S | SW },
      { id: 'Path 13 NE', mask: NE | S | SW | NW },
      { id: 'Path 13 S', mask: N | NE | S | NW },
      { id: 'Path 13 SE', mask: N | SE | SW | NW },
    ];

    const recipes = buildPathRecipes(catalog, 'flat');
    for (let mask = 1; mask < 64; mask++) {
      const variants = recipes.get(mask);
      expect(variants && variants.length > 0, `mask ${mask} should have a recipe`).toBe(true);
    }

    // All 6 single-edge endpoints start with family 1 (stub), then 6 (delta), then 10 (lake).
    for (const bit of [N, NE, SE, S, SW, NW]) {
      const variants = recipes.get(bit)!;
      expect(variants).toHaveLength(3);
      expect(variants[0]![0]!.id).toMatch(/^Path 1 /);
      expect(variants[1]![0]!.id).toMatch(/^Path 6 /);
      expect(variants[2]![0]!.id).toMatch(/^Path 10 /);
    }

    // Symmetric Mercedes-Y (N + SE + SW) resolves as a 2-piece overlay of degree-2 bends.
    const yRecipe = recipes.get(N | SE | SW)![0]!;
    expect(yRecipe).toHaveLength(2);
    const maskById = new Map(catalog.map((c) => [c.id, c.mask]));
    const covered = yRecipe.reduce((acc, piece) => {
      let m = maskById.get(piece.id) ?? 0;
      if (piece.flipX) m = flipEdgeMaskX(m, 'flat');
      if (piece.flipY) m = flipEdgeMaskY(m, 'flat');
      expect(m & ~(N | SE | SW)).toBe(0);
      return acc | m;
    }, 0);
    expect(covered).toBe(N | SE | SW);

    // 6-way crossroads resolves as a 2-piece overlay (4-way + straight).
    const sixWay = recipes.get(63)![0]!;
    expect(sixWay).toHaveLength(2);
  });

  it('partitions all 63 masks across the 12 canonical shapes and supports 60° rotations for minimal packs', () => {
    const seenShapes = new Set<string>();
    for (let mask = 1; mask < 64; mask++) {
      const shapeId = canonicalShapeForMask(mask, 'flat');
      expect(shapeId).not.toBeNull();
      seenShapes.add(shapeId!);
      expect(rotateEdgeMask(mask, 6)).toBe(mask);
    }
    expect(seenShapes.size).toBe(PATH_SHAPES.length);

    // Minimal 4-tile pack (1 end, 1 straight, 1 gentle bend, 1 tight bend) covers all 63 masks via D6 rotation + compositing.
    const minimal: PathCatalogEntry[] = [
      { id: 'end.png', mask: 1 },
      { id: 'straight.png', mask: 9 },
      { id: 'bend-wide.png', mask: 17 },
      { id: 'bend-tight.png', mask: 3 },
    ];
    const minRecipes = buildPathRecipes(minimal, 'flat');
    for (let mask = 1; mask < 64; mask++) {
      expect(minRecipes.get(mask)?.length ?? 0, `minimal pack mask ${mask}`).toBeGreaterThan(0);
    }
    // Straight NE+SW (2 | 16 = 18) rotates straight.png by 60° (1 step).
    expect(minRecipes.get(18)![0]).toEqual([{ id: 'straight.png', flipX: false, flipY: false, rotateSteps: 1 }]);
  });

  it('honors manual per-shape bindings with D6 rotation offsets and auto-detects flat/pointy orientation & scale', () => {
    // Bindings alone (with empty folder) cover straight, bend-wide, end, and composite junctions.
    const recipes = buildPathRecipes([], 'flat', {
      end: { imagePath: 'custom/end-ne.png', rotation: 5 }, // NE rotated -60° -> N
      straight: { imagePath: 'custom/straight.png' },
      'bend-wide': { imagePath: 'custom/bend.png' },
    });
    // End at SE (bit 2): outerRot = 2, baseRot = 5 -> combinedRot = (2 + 5) % 6 = 1
    expect(recipes.get(1 << 2)![0]).toEqual([
      { id: 'custom/end-ne.png', flipX: false, flipY: false, rotateSteps: 1 },
    ]);
    // 6-way crossroads auto-composites from the bound straights
    expect(recipes.get(63)?.length ?? 0).toBeGreaterThan(0);

    // Flat-top synthetic pack probed under a pointy-top grid auto-detects flat artwork & autoScale.
    const flatItems = [
      { id: 'a', bitmap: makeSyntheticEdgeBitmap(224, 194, 50, 1 | 8) },
      { id: 'b', bitmap: makeSyntheticEdgeBitmap(224, 194, 50, 2 | 16) },
      { id: 'c', bitmap: makeSyntheticEdgeBitmap(224, 194, 50, 4 | 32) },
    ];
    const analysis = analyzePathPack(flatItems, 'pointy');
    expect(analysis.assetOrientation).toBe('flat');
    expect(analysis.autoScale).not.toBeNull();
    expect(analysis.autoScale!).toBeGreaterThan(1.85);
    expect(analysis.autoScale!).toBeLessThan(2.05);
  });

  it('mirrors folder art in its own orientation when it differs from the grid', () => {
    // compositePathRecipe flips a piece in the image's frame, then rotates it (plus ±30°,
    // which keeps edge indices). So a piece lands on the grid at this mask:
    const drawnMask = (mask: number, flipX: boolean, flipY: boolean, steps: number, art: 'flat' | 'pointy'): number => {
      let m = mask;
      if (flipX) m = flipEdgeMaskX(m, art);
      if (flipY) m = flipEdgeMaskY(m, art);
      return rotateEdgeMask(m, steps);
    };
    const pairs = [
      ['flat', 'pointy'],
      ['pointy', 'flat'],
    ] as const;
    for (const [art, grid] of pairs) {
      const entries: PathCatalogEntry[] = [
        { id: 'end-ne', mask: 2 },
        { id: 'bend', mask: 2 | 4 },
        { id: 'branch', mask: 1 | 2 | 16 },
      ];
      const masksById = new Map(entries.map((e) => [e.id, e.mask]));
      const recipes = buildPathRecipes(entries, art, undefined, grid);
      for (let target = 1; target < 64; target++) {
        for (const recipe of recipes.get(target) ?? []) {
          let union = 0;
          for (const p of recipe) union |= drawnMask(masksById.get(p.id)!, p.flipX, p.flipY, p.rotateSteps, art);
          expect(union, `${art} art on ${grid} grid, mask ${target}`).toBe(target);
        }
      }
    }
  });
});

function makeSyntheticSquareEdgeBitmap(
  width: number,
  height: number,
  apothem: number,
  mask: number,
): AlphaBitmap {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width / 2;
  const cy = height / 2;
  const paintDot = (px: number, py: number, radius: number): void => {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx * dx + dy * dy > radius * radius) continue;
        const x = Math.round(px + dx);
        const y = Math.round(py + dy);
        if (x < 0 || x >= width || y < 0 || y >= height) continue;
        rgba[(y * width + x) * 4 + 3] = 255;
      }
    }
  };
  for (let d = 0; d < 4; d++) {
    if ((mask & (1 << d)) === 0) continue;
    const ang = edgeAngle('square', d);
    for (let r = 0; r <= Math.max(0, apothem - 5); r += 2) {
      paintDot(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, 5);
    }
  }
  return { width, height, rgba };
}

describe('square edge geometry, D4 path matching, and store operations', () => {
  it('maps 4-way edges, 8-way fog rings, D4 mask transforms, and 4-connected lines', () => {
    const origin = { q: 1, r: -2 };
    SQUARE_EDGE_DELTAS.forEach((d, dir) => {
      const neighbor = { q: origin.q + d.q, r: origin.r + d.r };
      expect(edgeDirection(origin, neighbor, 'square')).toBe(dir);
      expect(edgeDirection(neighbor, origin, 'square')).toBe(oppositeDirection(dir, 'square'));
    });
    expect(edgeDirection(origin, { q: 2, r: -1 }, 'square')).toBeNull();
    expect(hexNeighbors(origin, 'square')).toHaveLength(4);
    expect(ringNeighbors(origin, 'square')).toHaveLength(8);
    expect(ringNeighbors(origin, 'flat')).toHaveLength(6);

    // Square bits: 0=N, 1=E, 2=S, 3=W
    expect(flipEdgeMaskX(1 << 0, 'square')).toBe(1 << 0);
    expect(flipEdgeMaskX(1 << 1, 'square')).toBe(1 << 3);
    expect(flipEdgeMaskY(1 << 0, 'square')).toBe(1 << 2);
    expect(flipEdgeMaskY(1 << 1, 'square')).toBe(1 << 1);
    for (let mask = 0; mask < 16; mask++) {
      expect(flipEdgeMaskX(flipEdgeMaskX(mask, 'square'), 'square')).toBe(mask);
      expect(flipEdgeMaskY(flipEdgeMaskY(mask, 'square'), 'square')).toBe(mask);
      expect(rotateEdgeMask(mask, 4, 'square')).toBe(mask);
    }

    // 4-connected Manhattan line across diagonal & fast drags
    const line = hexLine({ q: -1, r: 2 }, { q: 3, r: -1 }, 'square');
    expect(line[0]).toEqual({ q: -1, r: 2 });
    expect(line[line.length - 1]).toEqual({ q: 3, r: -1 });
    expect(line).toHaveLength(hexDistance({ q: -1, r: 2 }, { q: 3, r: -1 }, 'square') + 1);
    for (let i = 0; i < line.length - 1; i++) {
      expect(edgeDirection(line[i]!, line[i + 1]!, 'square')).not.toBeNull();
    }
  });

  it('partitions all 15 square edge masks, auto-detects square packs, and solves all D4 junctions', () => {
    const N = 1;
    const E = 2;
    const S = 4;
    const W = 8;

    const seenShapes = new Set<string>();
    for (let mask = 1; mask < 16; mask++) {
      const shapeId = canonicalShapeForMask(mask, 'square');
      expect(shapeId).not.toBeNull();
      seenShapes.add(shapeId!);
    }
    expect(seenShapes.size).toBe(SQUARE_PATH_SHAPES.length);

    // Scale-independent edge detection and autoScale for unpadded & 2x padded square art
    const unpadded = [
      { id: 'end-n', bitmap: makeSyntheticSquareEdgeBitmap(200, 200, 99, N) },
      { id: 'straight-ns', bitmap: makeSyntheticSquareEdgeBitmap(200, 200, 99, N | S) },
      { id: 'corner-ne', bitmap: makeSyntheticSquareEdgeBitmap(200, 200, 99, N | E) },
      { id: 'cross', bitmap: makeSyntheticSquareEdgeBitmap(200, 200, 99, N | E | S | W) },
    ];
    const analysisUnpadded = analyzePathPack(unpadded, 'square');
    expect(analysisUnpadded.assetOrientation).toBe('square');
    expect(analysisUnpadded.masks.get('end-n')).toBe(N);
    expect(analysisUnpadded.masks.get('straight-ns')).toBe(N | S);
    expect(analysisUnpadded.masks.get('corner-ne')).toBe(N | E);
    expect(analysisUnpadded.masks.get('cross')).toBe(N | E | S | W);
    expect(analysisUnpadded.autoScale).toBeGreaterThanOrEqual(1);
    expect(analysisUnpadded.autoScale).toBeLessThanOrEqual(1.05);

    const padded = [
      { id: 'straight-ns', bitmap: makeSyntheticSquareEdgeBitmap(200, 200, 50, N | S) },
      { id: 'corner-ne', bitmap: makeSyntheticSquareEdgeBitmap(200, 200, 50, N | E) },
    ];
    const analysisPadded = analyzePathPack(padded, 'square');
    expect(analysisPadded.autoScale).toBeGreaterThan(1.9);
    expect(analysisPadded.autoScale).toBeLessThan(2.1);

    // Minimal 3-tile pack covers all 15 masks with exact D4 transforms
    const minimal: PathCatalogEntry[] = [
      { id: 'end.png', mask: N },
      { id: 'straight.png', mask: N | S },
      { id: 'corner.png', mask: N | E },
    ];
    const maskById = new Map(minimal.map((c) => [c.id, c.mask]));
    const recipes = buildPathRecipes(minimal, 'square');
    for (let target = 1; target < 16; target++) {
      const variants = recipes.get(target);
      expect(variants && variants.length > 0, `square mask ${target}`).toBe(true);
      for (const recipe of variants!) {
        let union = 0;
        for (const p of recipe) {
          let m = maskById.get(p.id)!;
          if (p.flipX) m = flipEdgeMaskX(m, 'square');
          if (p.flipY) m = flipEdgeMaskY(m, 'square');
          m = rotateEdgeMask(m, p.rotateSteps, 'square');
          union |= m;
        }
        expect(union, `square recipe for mask ${target}`).toBe(target);
      }
    }

    // Manual square bindings rotate mod 4 and composite 4-way cross
    const boundRecipes = buildPathRecipes([], 'square', {
      'square-end': { imagePath: 'sq/end-e.png', rotation: 3 }, // E rotated 270° -> N
      'square-straight': { imagePath: 'sq/straight.png' },
    });
    // End at S (bit 2): outerRot = 2, baseRot = 3 -> (2 + 3) % 4 = 1
    expect(boundRecipes.get(S)![0]).toEqual([
      { id: 'sq/end-e.png', flipX: false, flipY: false, rotateSteps: 1 },
    ]);
    expect(boundRecipes.get(N | E | S | W)?.length ?? 0).toBeGreaterThan(0);
  });

  it('connects, erases, and isolates square path bindings from hex bindings in HexTileStore', () => {
    const store = new HexTileStore(null, vi.fn());
    const scope = sceneLevelKey('scenes/dungeon.atlasmap');

    // Draw N -> S road across (0,-1) -> (0,0) -> (0,1) and E -> W across (-1,0) -> (0,0) -> (1,0)
    store.connectPathEdge(scope, 'road', { q: 0, r: -1 }, { q: 0, r: 0 }, 'square');
    store.connectPathEdge(scope, 'road', { q: 0, r: 0 }, { q: 0, r: 1 }, 'square');
    store.connectPathEdge(scope, 'road', { q: -1, r: 0 }, { q: 0, r: 0 }, 'square');
    store.connectPathEdge(scope, 'road', { q: 0, r: 0 }, { q: 1, r: 0 }, 'square');

    expect(store.getPathRecord(scope, 'road')['0,-1']?.mask).toBe(1 << 2); // S
    expect(store.getPathRecord(scope, 'road')['0,1']?.mask).toBe(1 << 0); // N
    expect(store.getPathRecord(scope, 'road')['-1,0']?.mask).toBe(1 << 1); // E
    expect(store.getPathRecord(scope, 'road')['1,0']?.mask).toBe(1 << 3); // W
    expect(store.getPathRecord(scope, 'road')['0,0']?.mask).toBe(15); // N+E+S+W

    // Diagonal cell (1,-1) should not be affected when erasing (0,0) on a square grid
    store.connectPathEdge(scope, 'road', { q: 1, r: -1 }, { q: 2, r: -1 }, 'square');
    store.removePaths(scope, 'road', [{ q: 0, r: 0 }], 'square');
    expect(store.getPathRecord(scope, 'road')['0,0']).toBeUndefined();
    expect(store.getPathRecord(scope, 'road')['0,-1']).toBeUndefined();
    expect(store.getPathRecord(scope, 'road')['1,0']).toBeUndefined();
    expect(store.getPathRecord(scope, 'road')['1,-1']?.mask).toBe(1 << 1); // untouched

    // Hex and square shape bindings coexist and reset independently
    store.setPathBinding('road', 'straight', { imagePath: 'hex/road.png', rotation: 7 });
    store.setPathBinding('road', 'square-straight', { imagePath: 'sq/road.png', rotation: 5 });
    expect(store.getPathMappings('road').straight?.rotation).toBe(1);
    expect(store.getPathMappings('road')['square-straight']?.rotation).toBe(1);

    store.clearPathMappings('road', 'square');
    expect(store.getPathMappings('road')['square-straight']).toBeUndefined();
    expect(store.getPathMappings('road').straight?.imagePath).toBe('hex/road.png');
  });
});

describe('HexTileStore road & river layers', () => {
  it('draws independent crossing roads & rivers, cycles variants, cleans neighbor edges, and supports undo/redo', () => {
    const store = new HexTileStore(null, vi.fn());
    const scope = sceneLevelKey('scenes/world.atlasmap');

    // Place terrain underneath
    store.setTiles(scope, [
      { q: 0, r: 0, imagePath: 'tiles/lush.png', scale: 1.95 },
      { q: 0, r: 1, imagePath: 'tiles/forest.png', scale: 1.95 },
    ]);

    // Draw a river N -> S across (0,-1) -> (0,0) -> (0,1) in one drag stroke
    const beforeRiver = store.snapshot(scope);
    store.connectPathEdgeLive(scope, 'river', { q: 0, r: -1 }, { q: 0, r: 0 });
    store.connectPathEdgeLive(scope, 'river', { q: 0, r: 0 }, { q: 0, r: 1 });
    store.commitStroke(scope, beforeRiver);

    expect(store.getPathRecord(scope, 'river')['0,-1']?.mask).toBe(1 << 3); // S
    expect(store.getPathRecord(scope, 'river')['0,0']?.mask).toBe((1 << 0) | (1 << 3)); // N + S
    expect(store.getPathRecord(scope, 'river')['0,1']?.mask).toBe(1 << 0); // N

    // Draw a road crossing the river at (0,0): (-1,0) -> (0,0) -> (1,0)
    const beforeRoad = store.snapshot(scope);
    store.connectPathEdgeLive(scope, 'road', { q: -1, r: 0 }, { q: 0, r: 0 });
    store.connectPathEdgeLive(scope, 'road', { q: 0, r: 0 }, { q: 1, r: 0 });
    store.commitStroke(scope, beforeRoad);

    expect(store.getPathRecord(scope, 'road')['0,0']?.mask).toBe((1 << 5) | (1 << 2)); // NW + SE
    // River and terrain on (0,0) remain untouched
    expect(store.getPathRecord(scope, 'river')['0,0']?.mask).toBe((1 << 0) | (1 << 3));
    expect(store.getTileRecord(scope)['0,0']?.imagePath).toBe('tiles/lush.png');

    // Cycle endpoint variant (0 -> 1 -> 2 -> 0) and undo
    expect(store.cyclePathVariant(scope, 'river', { q: 0, r: 1 }, 3)).toBe(true);
    expect(store.getPathRecord(scope, 'river')['0,1']?.variant).toBe(1);
    expect(store.undo(scope)).toBe(true);
    expect(store.getPathRecord(scope, 'river')['0,1']?.variant).toBe(0);

    // Layer-specific erase removes road on (0,0) and drops 1-edge neighbors (-1,0) and (1,0)
    store.removePaths(scope, 'road', [{ q: 0, r: 0 }]);
    expect(store.getPaths(scope, 'road')).toHaveLength(0);
    // River and terrain still intact
    expect(store.getPaths(scope, 'river')).toHaveLength(3);
    expect(store.getTileRecord(scope)['0,0']?.imagePath).toBe('tiles/lush.png');

    // Undo restores the road
    expect(store.undo(scope)).toBe(true);
    expect(store.getPaths(scope, 'road')).toHaveLength(3);

    // Main Eraser removes terrain + road + river on (0,0) and cleans neighbor edges
    store.removeTiles(scope, [{ q: 0, r: 0 }]);
    expect(store.getTileRecord(scope)['0,0']).toBeUndefined();
    expect(store.getPaths(scope, 'road')).toHaveLength(0);
    expect(store.getPaths(scope, 'river')).toHaveLength(0);

    // Undo restores everything in one step
    expect(store.undo(scope)).toBe(true);
    expect(store.getTileRecord(scope)['0,0']?.imagePath).toBe('tiles/lush.png');
    expect(store.getPaths(scope, 'road')).toHaveLength(3);
    expect(store.getPaths(scope, 'river')).toHaveLength(3);

    // Scene rename migrates roads and rivers along with tiles
    store.renameScene('scenes/world.atlasmap', 'scenes/overworld.atlasmap');
    const renamed = sceneLevelKey('scenes/overworld.atlasmap');
    expect(store.getPaths(renamed, 'road')).toHaveLength(3);
    expect(store.getPaths(renamed, 'river')).toHaveLength(3);
    expect(store.getPaths(scope, 'road')).toHaveLength(0);

    // Clear roads leaves rivers and tiles intact
    store.clearPaths(renamed, 'road');
    expect(store.getPaths(renamed, 'road')).toHaveLength(0);
    expect(store.getPaths(renamed, 'river')).toHaveLength(3);
    expect(store.getTiles(renamed)).toHaveLength(2);

    // Clear all tiles also clears remaining rivers
    store.clearTiles(renamed);
    expect(store.getTiles(renamed)).toHaveLength(0);
    expect(store.getPaths(renamed, 'river')).toHaveLength(0);
  });

  it('defaults road/river folders, migrates legacy persisted data, and sanitizes invalid cells', () => {
    const fresh = new HexTileStore(null, vi.fn());
    expect(fresh.getPreferences().roadFolder).toBe(DEFAULT_ROAD_FOLDER);
    expect(fresh.getPreferences().riverFolder).toBe(DEFAULT_RIVER_FOLDER);

    const legacy = new HexTileStore(
      {
        version: 1,
        scenes: { 'a.atlasmap': { '0,0': { id: '0,0', q: 0, r: 0, imagePath: 'tiles/a.png', scale: 1.95 } } },
        roads: {
          'a.atlasmap': {
            '0,0': { q: 0, r: 0, mask: 9, variant: 2 },
            '1,0': { q: 1, r: 0, mask: 0, variant: 0 }, // invalid 0 mask dropped
          },
        },
        preferences: { roadFolder: '', riverFolder: 'Art/Rivers' },
      },
      vi.fn(),
    );
    expect(legacy.getPreferences().roadFolder).toBe('');
    expect(legacy.getPreferences().riverFolder).toBe('Art/Rivers');
    expect(legacy.getPaths('a.atlasmap', 'road')).toHaveLength(1);
    expect(legacy.getPathRecord('a.atlasmap', 'road')['0,0']).toEqual({ q: 0, r: 0, mask: 9, variant: 2 });

    // Predefined shape bindings & scale modes persist and sanitize cleanly
    fresh.setPathBinding('road', 'straight', { imagePath: 'custom/road-straight.png', rotation: 7, flipX: true });
    expect(fresh.getPathMappings('road').straight).toEqual({
      imagePath: 'custom/road-straight.png',
      rotation: 1,
      flipX: true,
    });
    fresh.setPathScaleMode('road', 'auto');
    expect(fresh.getPathScaleMode('road')).toBe('auto');
    fresh.setPathScaleMode('river', 1.45);
    expect(fresh.getPathScaleMode('river')).toBe(1.45);
    fresh.clearPathMappings('road');
    expect(Object.keys(fresh.getPathMappings('road'))).toHaveLength(0);
  });
});

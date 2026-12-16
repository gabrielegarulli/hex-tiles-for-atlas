import { describe, expect, it, vi } from 'vitest';
import {
  axialToPixel,
  fogVariantIndex,
  hexesInMapRect,
  hexLayoutFromGrid,
  hexNeighbors,
  hexTileSpriteSize,
  hexTileZIndex,
  pixelToAxial,
} from '../src/hexGeometry';
import { DEFAULT_FOG_FOLDER, DEFAULT_FOG_SCALE, FOG_SCALE_RANGE, HexTileStore, sceneLevelKey } from '../src/tileStore';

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

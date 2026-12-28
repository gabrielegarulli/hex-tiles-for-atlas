import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cellsCoveringMapRect,
  fogVariantIndex,
  hexesInMapRect,
  MAX_HEX_TILES,
  MAX_MAP_CELLS,
  strokeCells,
} from '../src/hexGeometry';
import { RenameTracker } from '../src/renameTracker';
import { HexTileStore, sceneLevelKey } from '../src/tileStore';
import type { HexLayout, HexTileInput } from '../src/types';

const A = 'maps/a.atlasmap';
const B = 'maps/b.atlasmap';
const tile = (q: number, r: number, imagePath = 'tiles/a.png'): HexTileInput => ({ q, r, imagePath, scale: 1 });
const open = (saved: unknown = null) => new HexTileStore(saved, vi.fn());

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('a scene that is given levels', () => {
  it('keeps its tiles, roads, fog and undo on the first one', () => {
    const store = open();
    store.setTiles(A, [tile(0, 0)], 'square');
    store.connectPathEdge(A, 'road', { q: 0, r: 0 }, { q: 1, r: 0 }, 'square');
    store.setFogEnabled(A, true);
    expect(store.adoptFirstLevel(A, 'ground')).toBe(true);

    const ground = sceneLevelKey(A, 'ground');
    expect(store.getTiles(ground)).toHaveLength(1);
    expect(store.getPaths(ground, 'road')).toHaveLength(2);
    expect(store.isFogEnabled(ground)).toBe(true);
    expect(store.getTiles(A)).toHaveLength(0);
    for (let i = 0; i < 3; i++) store.undo(ground);
    expect(store.getTiles(ground)).toHaveLength(0);
  });

  it('never replaces what is already on that level', () => {
    const store = open();
    const ground = sceneLevelKey(A, 'ground');
    store.setTiles(A, [tile(0, 0)], 'square');
    store.setTiles(ground, [tile(5, 5)], 'square');
    expect(store.adoptFirstLevel(A, 'ground')).toBe(false);
    expect(store.getTiles(ground).map((t) => t.id)).toEqual(['5,5']);
  });
});

describe('renaming a scene', () => {
  it('replaces what a deleted scene of that name left behind', () => {
    for (const order of [[A, B], [B, A]]) {
      const store = open();
      for (const path of order) store.setTiles(path, [tile(0, 0, path === A ? 'tiles/mine.png' : 'tiles/stale.png')], 'square');
      store.setTiles(sceneLevelKey(B, 'cellar'), [tile(1, 1)], 'square');
      store.renameScene(A, B);
      expect(store.getTiles(B)[0]?.imagePath).toBe('tiles/mine.png');
      expect(store.getTiles(sceneLevelKey(B, 'cellar'))).toHaveLength(0);
    }
  });

  it('keeps its undo steps', () => {
    const store = open();
    store.setTiles(A, [tile(0, 0)], 'square');
    store.renameScene(A, B);
    expect(store.canUndo(B)).toBe(true);
    store.undo(B);
    expect(store.getTiles(B)).toHaveLength(0);
  });

  it('follows the folder it is in', () => {
    const store = open();
    store.setTiles(sceneLevelKey(A, 'ground'), [tile(0, 0)], 'square');
    store.setTiles('mapsheets/a.atlasmap', [tile(0, 0)], 'square');
    store.renameSceneFolder('maps', 'world/maps');
    expect(store.getTiles(sceneLevelKey('world/maps/a.atlasmap', 'ground'))).toHaveLength(1);
    expect(store.getTiles('mapsheets/a.atlasmap')).toHaveLength(1);
  });
});

describe('renaming images', () => {
  it('follows them in tiles, backs, undo steps, shape links and folders', () => {
    const store = open({ preferences: { folder: 'tiles', fogFolder: 'tiles/fog', roadFolder: 'roads' } });
    store.setTiles(A, [{ ...tile(0, 0), backImagePath: 'tiles/back.png' }], 'square');
    store.clearTiles(A);
    store.setPathBinding('road', 'square-end', { imagePath: 'tiles/road.png', rotation: 1 });

    const renames = new RenameTracker();
    renames.add('tiles/a.png', 'art/a.png', false);
    renames.add('tiles', 'art', true);
    store.renameAssets((p) => renames.imagePath(p), (p) => renames.folderPath(p));
    store.undo(A);
    expect(store.getTiles(A)[0]).toMatchObject({ imagePath: 'art/a.png', backImagePath: 'art/back.png' });
    expect(store.getPathMappings('road')['square-end']).toEqual({ imagePath: 'art/road.png', rotation: 1 });
    expect(store.getPreferences()).toMatchObject({ folder: 'art', fogFolder: 'art/fog', roadFolder: 'roads' });
  });

  it('follows two renames in a row, and leaves other paths alone', () => {
    const renames = new RenameTracker();
    renames.add('a.png', 'b.png', false);
    renames.add('b.png', 'c.png', false);
    expect(renames.imagePath('a.png')).toBe('c.png');
    expect(renames.imagePath('ab.png')).toBe('ab.png');
    renames.add('tiles', 'art', true);
    expect(renames.folderPath('tilesets/x')).toBe('tilesets/x');
  });
});

describe('data synced from elsewhere', () => {
  const elsewhere = (path: string) => ({
    version: 1,
    scenes: { [path]: { '9,9': { id: '9,9', q: 9, r: 9, imagePath: 'tiles/z.png', scale: 1 } } },
  });

  it('replaces scenes with nothing unsaved, and drops their undo steps', () => {
    const store = open();
    store.setTiles(A, [tile(0, 0)], 'square');
    store.flushSave();
    const seen = vi.fn();
    store.subscribe(seen);
    store.replaceData(elsewhere(A));
    expect(store.getTiles(A).map((t) => t.id)).toEqual(['9,9']);
    expect(store.canUndo(A)).toBe(false);
    expect(seen).toHaveBeenCalled();
  });

  it('keeps what was changed here and not saved yet, and saves both', async () => {
    const persist = vi.fn(() => Promise.resolve());
    const store = new HexTileStore(null, persist);
    store.setTiles(B, [tile(1, 1)], 'square');
    store.replaceData(elsewhere(A));
    expect(store.getTiles(A)).toHaveLength(1);
    expect(store.getTiles(B)).toHaveLength(1);
    expect(store.canUndo(B)).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('ignores a file that is gone', () => {
    const store = open();
    store.setTiles(A, [tile(0, 0)], 'square');
    expect(store.replaceData(null)).toBe(false);
    expect(store.getTiles(A)).toHaveLength(1);
  });
});

describe('snapshots', () => {
  it('stay as they were while a stroke goes on', () => {
    const store = open();
    store.setTiles(A, [tile(0, 0), { ...tile(4, 4), span: 2 }], 'square');
    store.setFogEnabled(A, true);
    const before = store.snapshot(A);
    const copy = structuredClone(before);
    store.setTilesLive(A, [tile(1, 0), tile(5, 5)], 'square');
    store.revealHexesLive(A, [{ q: 0, r: 0 }]);
    store.removeTilesLive(A, [{ q: 0, r: 0 }], 'square');
    expect(before).toEqual(copy);
    store.commitStroke(A, before);
    store.undo(A);
    expect(store.snapshot(A)).toEqual(copy);
    // The cells of the big tile are found again after the undo.
    expect(store.findTileAtCell(A, { q: 5, r: 5 }, 'square')?.id).toBe('4,4');
  });
});

describe('filling', () => {
  const layout: HexLayout = { orientation: 'square', size: 10, originX: 0, originY: 0 };

  it('looks past the covered cells for empty ones on a big map', () => {
    const store = open();
    const cells = hexesInMapRect(layout, { x: 1, y: 1, width: 1498, height: 998 }, MAX_MAP_CELLS);
    expect(cells.length).toBeGreaterThan(MAX_HEX_TILES);
    // Big tiles over the first cells of the list, which used to be all that was looked at.
    const big: HexTileInput[] = [];
    for (let q = 0; q < 100; q += 10) for (let r = 0; r < 100; r += 10) big.push({ ...tile(q, r), span: 10 });
    store.setTiles(A, big, 'square');
    const added = store.fillEmptyCells(A, cells, { imagePath: 'tiles/b.png', scale: 1 }, 'square');
    expect(added).toBeGreaterThan(4_000);
    expect(store.isCellCovered(A, '149,99', 'square')).toBe(true);
  });

  it('stops at the most tiles a scene can hold', () => {
    const store = open();
    const added = store.fillGap(A, { q: 0, r: 0 }, () => true, { imagePath: 'tiles/b.png', scale: 1 }, 'square');
    expect(added).toBe(MAX_HEX_TILES);
  });

  it('keeps the size, back and side of the tiles it changes', () => {
    const store = open();
    store.setTiles(A, [
      { ...tile(0, 0), span: 2, faceDown: true, backImagePath: 'tiles/back.png' },
      tile(2, 1),
      tile(4, 1),
    ], 'square');
    expect(store.replacePatch(A, { q: 1, r: 1 }, 'tiles/b.png', 'square')).toBe(2);
    expect(store.getTileRecord(A)['0,0']).toMatchObject({
      imagePath: 'tiles/b.png', span: 2, faceDown: true, backImagePath: 'tiles/back.png',
    });
    expect(store.getTileRecord(A)['4,1']?.imagePath).toBe('tiles/a.png');
    store.undo(A);
    expect(store.getTileRecord(A)['2,1']?.imagePath).toBe('tiles/a.png');
    expect(store.replacePatch(A, { q: 0, r: 0 }, 'tiles/a.png', 'square')).toBe(0);
  });
});

describe('fog', () => {
  it('covers bare ground on a scene fogged from now on, and leaves older ones as they were', () => {
    const store = open({ fog: { [B]: { enabled: true, revealed: { '0,0': true } } } });
    expect(store.isBareGroundFogged(B)).toBe(false);
    store.setFogEnabled(A, true);
    expect(store.isBareGroundFogged(A)).toBe(true);
    store.setBareGroundFogged(A, false);
    expect(store.isBareGroundFogged(A)).toBe(false);
    store.undo(A);
    expect(store.isBareGroundFogged(A)).toBe(true);
  });

  it('covers cells cut off by the edge of the map, but not ones that only touch it', () => {
    const layout: HexLayout = { orientation: 'square', size: 100, originX: 0, originY: 0 };
    expect(cellsCoveringMapRect(layout, { x: 0, y: 0, width: 300, height: 200 })).toHaveLength(6);
    // A map 3.3 cells wide: the fourth column shows a strip of it.
    expect(cellsCoveringMapRect(layout, { x: 0, y: 0, width: 330, height: 200 })).toHaveLength(8);
  });

  it('mixes its clouds with no pattern, whatever their number', () => {
    for (const count of [2, 4]) {
      const counts = new Array<number>(count).fill(0);
      let sameAsNext = 0;
      for (let q = 0; q < 60; q++) {
        for (let r = 0; r < 60; r++) {
          const variant = fogVariantIndex(q, r, count);
          counts[variant]! += 1;
          if (variant === fogVariantIndex(q + 1, r, count)) sameAsNext += 1;
        }
      }
      // By chance, a cloud is like the next one in 1 case out of `count`. A checkerboard has none.
      expect(sameAsNext / 3600).toBeGreaterThan(0.75 / count);
      expect(sameAsNext / 3600).toBeLessThan(1.25 / count);
      for (const n of counts) expect(n / 3600).toBeGreaterThan(0.8 / count);
    }
  });
});

describe('strokeCells', () => {
  it('includes both ends, and a single cell once', () => {
    expect(strokeCells({ q: 2, r: 2 }, { q: 2, r: 2 }, 'square')).toEqual([{ q: 2, r: 2 }]);
    expect(strokeCells({ q: 0, r: 0 }, { q: -2, r: -4 }, 'square')).toHaveLength(5);
  });
});

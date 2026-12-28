import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AtlasStoreSnapshot, AtlasViewHandle } from '../src/atlasBridge';
import { axialToPixel } from '../src/hexGeometry';
import { HexTileController, type ControllerStateSource, type TileSelection } from '../src/hexTileController';
import type { HexTileLayer } from '../src/hexTileLayer';
import { HexTileStore, sceneLevelKey } from '../src/tileStore';
import type { AxialCoord, GridOrientation, HexLayout, HexTileMode, MapRect, ToolPreferences } from '../src/types';

const MAP = 'maps/world.atlasmap';
const SCOPE = sceneLevelKey(MAP, null);
const GRASS = 'tiles/grass.png';
const SAND = 'tiles/sand.png';

interface Press {
  readonly button?: number;
  readonly altKey?: boolean;
}

/** A map view with no Atlas VTT and no browser: world and client pixels are the same. */
function openMap(options: { mode: HexTileMode; orientation?: GridOrientation; rect?: MapRect | null }) {
  const orientation = options.orientation ?? 'square';
  const layout: HexLayout = { orientation, size: 100, originX: 0, originY: 0 };
  const rect = options.rect === undefined ? { x: 0, y: 0, width: 1000, height: 1000 } : options.rect;
  const win = new EventTarget();
  const canvas = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  });
  const snapshot: AtlasStoreSnapshot = {
    mapPath: MAP,
    viewedLevel: null,
    firstLevel: null,
    activeTool: null,
    isGMView: true,
    isPlayerView: false,
    isMapLoading: false,
    layout,
  };
  const handle = {
    win,
    canvas,
    viewport: { toWorld: (x: number, y: number) => ({ x, y }), plugins: { pause: vi.fn(), resume: vi.fn() } },
    readState: () => snapshot,
    getMapRect: () => rect,
  } as unknown as AtlasViewHandle;

  const store = new HexTileStore(null, vi.fn());
  const prefs: ToolPreferences = { mode: options.mode, folder: 'tiles', imagePath: GRASS, scale: 1, span: 1 };
  const notes: string[] = [];
  const state: ControllerStateSource = {
    isActive: () => true,
    getPrefs: () => prefs,
    closePopover: vi.fn(),
    setCursor: vi.fn(),
    setBrushSpan: vi.fn(),
    showNote: (note) => notes.push(note),
  };
  const selection: TileSelection = {
    getSelected: () => null,
    select: vi.fn(),
    hitHandle: () => null,
    setDragging: vi.fn(),
  };
  const layer = { setHover: vi.fn(), badgeAt: () => null, getPathVariantCount: () => 1 } as unknown as HexTileLayer;
  const controller = new HexTileController(handle, store, layer, state, selection);

  /** Sends one event to the window, as if it came from the canvas. Returns it. */
  const send = (type: string, cell: AxialCoord, press: Press = {}): Event => {
    const { x, y } = axialToPixel(layout, cell);
    const event = new Event(type, { cancelable: true });
    Object.defineProperties(event, {
      target: { value: canvas },
      clientX: { value: x },
      clientY: { value: y },
      button: { value: press.button ?? 0 },
      altKey: { value: press.altKey ?? false },
    });
    win.dispatchEvent(event);
    return event;
  };
  const drag = (cells: readonly AxialCoord[], press: Press = {}): void => {
    send('pointerdown', cells[0]!, press);
    for (const cell of cells.slice(1)) send('pointermove', cell, press);
    send('pointerup', cells[cells.length - 1]!, press);
  };
  const put = (cells: readonly AxialCoord[], imagePath = GRASS): void => {
    store.setTiles(SCOPE, cells.map((cell) => ({ ...cell, imagePath, scale: 1 })), orientation);
  };
  const keys = (): string[] => store.getTiles(SCOPE).map((tile) => tile.id).sort();
  return { store, prefs, notes, controller, win, send, drag, put, keys };
}

const at = (q: number, r: number): AxialCoord => ({ q, r });
const rightClick: Press = { button: 2 };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('a fast drag', () => {
  it('paints every cell between two pointer positions, as one undo step', () => {
    const map = openMap({ mode: 'paint' });
    map.drag([at(0, 0), at(4, 0)]);
    expect(map.keys()).toEqual(['0,0', '1,0', '2,0', '3,0', '4,0']);
    map.store.undo(SCOPE);
    expect(map.keys()).toEqual([]);
  });

  it('leaves no gap on a hex grid', () => {
    const map = openMap({ mode: 'paint', orientation: 'flat' });
    map.drag([at(0, 0), at(3, 2)]);
    expect(map.keys()).toHaveLength(6);
  });

  it('stays one cell wide when it slants across squares', () => {
    const map = openMap({ mode: 'paint' });
    map.drag([at(0, 0), at(3, 3)]);
    expect(map.keys()).toEqual(['0,0', '1,1', '2,2', '3,3']);
  });

  it('erases, reveals and covers every cell it passes', () => {
    const row = [0, 1, 2, 3, 4].map((q) => at(q, 0));
    const erase = openMap({ mode: 'erase' });
    erase.put(row);
    erase.drag([at(0, 0), at(4, 0)]);
    expect(erase.keys()).toEqual([]);

    const fog = openMap({ mode: 'reveal' });
    fog.put(row);
    fog.store.setFogEnabled(SCOPE, true);
    fog.drag([at(0, 0), at(4, 0)]);
    expect(Object.keys(fog.store.getRevealedSet(SCOPE))).toHaveLength(5);
    fog.drag([at(0, 0), at(4, 0)], { altKey: true });
    expect(fog.store.getRevealedSet(SCOPE)).toEqual({});
  });
});

describe('a right-click', () => {
  it('with Select leaves the tile and the click alone', () => {
    const map = openMap({ mode: 'select' });
    map.put([at(1, 1)]);
    map.store.connectPathEdge(SCOPE, 'road', at(1, 1), at(2, 1), 'square');
    map.drag([at(1, 1)], rightClick);
    expect(map.keys()).toEqual(['1,1']);
    expect(map.store.getPaths(SCOPE, 'road')).toHaveLength(2);
    expect(map.send('contextmenu', at(1, 1), rightClick).defaultPrevented).toBe(false);
  });

  it('with Paint erases, and keeps the menu closed', () => {
    const map = openMap({ mode: 'paint' });
    map.put([at(1, 1)]);
    map.drag([at(1, 1)], rightClick);
    expect(map.keys()).toEqual([]);
    expect(map.send('contextmenu', at(1, 1), rightClick).defaultPrevented).toBe(true);
  });
});

describe('painting over a tile', () => {
  it('keeps its back and side when the image is the same', () => {
    const map = openMap({ mode: 'paint' });
    map.store.setTiles(SCOPE, [
      { q: 0, r: 0, imagePath: GRASS, scale: 1, faceDown: true, backImagePath: 'tiles/back.png' },
    ], 'square');
    map.drag([at(0, 0)]);
    expect(map.store.getTiles(SCOPE)[0]).toMatchObject({ faceDown: true, backImagePath: 'tiles/back.png' });
    map.prefs.imagePath = SAND;
    map.drag([at(0, 0)]);
    expect(map.store.getTiles(SCOPE)[0]).not.toHaveProperty('faceDown');
  });
});

describe('the Fill tool', () => {
  it('changes the patch that was clicked, and no other tile with that image', () => {
    const map = openMap({ mode: 'fill' });
    map.put([at(0, 0), at(1, 0), at(1, 1), at(5, 5)]);
    map.prefs.imagePath = SAND;
    map.drag([at(0, 0)]);
    const now = Object.fromEntries(map.store.getTiles(SCOPE).map((tile) => [tile.id, tile.imagePath]));
    expect(now).toEqual({ '0,0': SAND, '1,0': SAND, '1,1': SAND, '5,5': GRASS });
    expect(map.notes).toEqual(['Changed 3 tiles. Undo puts them back.']);
  });

  it('fills a gap up to the tiles around it and the edge of the map', () => {
    const map = openMap({ mode: 'fill', rect: { x: 0, y: 0, width: 300, height: 300 } });
    // A wall down the middle column of a 3 by 3 map.
    map.put([at(1, 0), at(1, 1), at(1, 2)], SAND);
    map.drag([at(0, 1)]);
    expect(map.keys()).toEqual(['0,0', '0,1', '0,2', '1,0', '1,1', '1,2']);
  });

  it('says why it cannot fill a gap on a scene with no map image', () => {
    const map = openMap({ mode: 'fill', rect: null });
    map.drag([at(0, 0)]);
    expect(map.keys()).toEqual([]);
    expect(map.notes[0]).toContain('no map image');
  });
});

describe('fog over bare ground', () => {
  it('uncovers the ground under a big tile along with it', () => {
    const map = openMap({ mode: 'reveal' });
    map.store.setTiles(SCOPE, [{ q: 0, r: 0, imagePath: GRASS, span: 2 }], 'square');
    map.store.setFogEnabled(SCOPE, true);
    map.drag([at(1, 1)]);
    expect(Object.keys(map.store.getRevealedSet(SCOPE)).sort()).toEqual(['0,0', '0,1', '1,0', '1,1']);
  });
});

describe('a view in its own window', () => {
  it('listens there, and stops when it is closed', () => {
    const map = openMap({ mode: 'paint' });
    map.controller.destroy();
    map.drag([at(0, 0)]);
    expect(map.keys()).toEqual([]);
  });
});

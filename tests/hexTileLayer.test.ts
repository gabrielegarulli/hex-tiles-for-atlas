import { TFile, type App, type WorkspaceLeaf } from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { discoverAtlasViews } from '../src/atlasBridge';
import { HexTileLayer } from '../src/hexTileLayer';
import { HexTileStore, sceneLevelKey } from '../src/tileStore';

const MAP = 'maps/world.atlasmap';
const GRASS = 'tiles/grass.png';

// Stand-ins for PIXI: enough for the plugin to find its classes, and to look at what it drew.
class Texture {
  width = 100;
  height = 100;
  constructor(readonly source: unknown = null) {}
  static from(source: unknown): Texture {
    return new Texture(source);
  }
  destroy(): void {}
}
class Container {
  children: Container[] = [];
  parent: Container | null = null;
  label: string;
  zIndex = 0;
  visible = true;
  alpha = 1;
  width = 0;
  height = 0;
  at = { x: 0, y: 0 };
  position = { set: (x: number, y: number): void => { this.at = { x, y }; } };
  constructor(options: { label?: string } = {}) {
    this.label = options.label ?? '';
  }
  addChild(child: Container): Container {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: Container): Container {
    this.children = this.children.filter((c) => c !== child);
    return child;
  }
  sortChildren(): void {}
  destroy(): void {}
}
class Sprite extends Container {
  anchor = { set: (): void => {} };
  constructor(public texture: Texture) {
    super();
  }
}
class Viewport extends Container {}

/** A canvas that takes any drawing. */
function fakeCanvas(): unknown {
  const ctx: unknown = new Proxy({}, {
    get: (_, key) => (key === 'createRadialGradient' ? () => ({ addColorStop: () => {} }) : () => undefined),
    set: () => true,
  });
  return { tagName: 'CANVAS', width: 0, height: 0, getContext: () => ctx };
}

beforeEach(() => {
  vi.stubGlobal('createEl', fakeCanvas);
  vi.stubGlobal('createImageBitmap', () => Promise.resolve({ width: 100, height: 100, close: () => {} }));
});

async function openMap(options: { player?: boolean; images?: readonly string[]; levels?: readonly string[] } = {}) {
  const images = new Set(options.images ?? [GRASS]);
  const file = (path: string): TFile => Object.assign(new TFile(), { path });
  const readBinary = vi.fn(() => Promise.resolve(new ArrayBuffer(1)));
  const viewport = new Viewport();
  viewport.addChild(new Sprite(new Texture()));

  let state: Record<string, unknown> = {
    mapPath: MAP,
    grid: { type: 'square', size: 100, offsetX: 0, offsetY: 0 },
    isGMView: !options.player,
    isPlayerView: options.player === true,
    levels: options.levels?.map((id) => ({ id })),
  };
  const listeners = new Set<() => void>();
  const leaf = {
    view: {
      atlasStore: {
        getState: () => state,
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      containerEl: { tagName: 'DIV', ownerDocument: { defaultView: globalThis } },
      getRenderer: () => ({
        getViewportInstance: () => viewport,
        getAppInstance: () => ({ canvas: fakeCanvas() }),
        getMapRect: () => ({ x: 0, y: 0, width: 300, height: 200 }),
      }),
    },
  } as unknown as WorkspaceLeaf;
  const app = {
    workspace: { getLeavesOfType: () => [leaf] },
    vault: {
      getFiles: () => [...images].map(file),
      getAbstractFileByPath: (path: string) => (images.has(path) ? file(path) : null),
      readBinary,
    },
  } as unknown as App;

  const handle = discoverAtlasViews(app).handles[0]!;
  const store = new HexTileStore(null, vi.fn());
  const layer = new HexTileLayer(app, handle, store);
  const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 5); });
  const drawnIn = (label: string): Sprite[] =>
    (viewport.children.find((c) => c.label === label)?.children ?? []) as Sprite[];
  const change = (next: Record<string, unknown>): void => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };
  return {
    app, handle, store, layer, images, readBinary, settle, change,
    tiles: () => drawnIn('atlas-hex-tiles-layer'),
    fog: () => drawnIn('atlas-hex-fog-layer'),
  };
}

describe('roads over a face-down tile', () => {
  it('are hidden from the players and not from the GM', async () => {
    for (const player of [true, false]) {
      const map = await openMap({ player });
      map.store.setTiles(MAP, [{ q: 0, r: 0, imagePath: GRASS, faceDown: true }, { q: 1, r: 0, imagePath: GRASS }], 'square');
      await map.settle();
      const before = map.tiles().length;
      map.store.connectPathEdge(MAP, 'road', { q: 0, r: 0 }, { q: 1, r: 0 }, 'square');
      expect(map.tiles().length - before).toBe(player ? 1 : 2);
    }
  });
});

describe('fog', () => {
  it('covers the whole map at once, bare ground included', async () => {
    const map = await openMap({ player: true });
    map.store.setTiles(MAP, [{ q: 0, r: 0, imagePath: GRASS }], 'square');
    map.store.setFogEnabled(MAP, true);
    // Before anything is decoded: 3 by 2 cells.
    expect(map.fog()).toHaveLength(6);
    map.store.revealHexes(MAP, [{ q: 2, r: 1 }]);
    expect(map.fog()).toHaveLength(5);
    map.store.setBareGroundFogged(MAP, false);
    expect(map.fog()).toHaveLength(1);
    await map.settle();
    expect(map.fog()).toHaveLength(1);
  });

  it('covers a road that runs off the map', async () => {
    const map = await openMap({ player: true });
    map.store.setFogEnabled(MAP, true);
    map.store.connectPathEdge(MAP, 'road', { q: 8, r: 8 }, { q: 9, r: 8 }, 'square');
    expect(map.fog()).toHaveLength(8);
  });
});

describe('a missing image', () => {
  it('has a stand-in, is looked for once, and comes back with its file', async () => {
    const map = await openMap({ images: [] });
    map.store.setTiles(MAP, [{ q: 0, r: 0, imagePath: GRASS }], 'square');
    await map.settle();
    expect(map.tiles()).toHaveLength(1);
    const standIn = map.tiles()[0]!.texture;

    map.images.add(GRASS);
    map.store.setAllScale(MAP, 2);
    await map.settle();
    expect(map.readBinary).not.toHaveBeenCalled();
    map.layer.reloadTileAssets(GRASS);
    await map.settle();
    expect(map.readBinary).toHaveBeenCalledTimes(1);
    expect(map.tiles()[0]!.texture).not.toBe(standIn);
  });
});

describe('levels', () => {
  it('are looked up as Atlas VTT does', async () => {
    const map = await openMap({ levels: ['ground', 'cellar'] });
    const viewed = (): string | null => map.handle.readState().viewedLevel;
    expect(viewed()).toBe('ground');
    map.change({ viewedLevel: 'cellar' });
    expect(viewed()).toBe('cellar');
    map.change({ levels: [{ id: 'ground' }] });
    expect(viewed()).toBe('ground');
    map.change({ levels: undefined, viewedLevel: null });
    expect(viewed()).toBeNull();
  });

  it('each show their own tiles', async () => {
    const map = await openMap({ levels: ['ground', 'cellar'] });
    map.store.setTiles(sceneLevelKey(MAP, 'cellar'), [{ q: 0, r: 0, imagePath: GRASS }], 'square');
    await map.settle();
    expect(map.tiles()).toHaveLength(0);
    map.change({ viewedLevel: 'cellar' });
    await map.settle();
    expect(map.tiles()).toHaveLength(1);
  });
});

describe('a change in Atlas VTT', () => {
  it('that has nothing to do with the map draws nothing again', async () => {
    const map = await openMap();
    map.store.setTiles(MAP, [{ q: 0, r: 0, imagePath: GRASS }], 'square');
    await map.settle();
    const sync = vi.spyOn(map.layer, 'sync');
    map.change({ activeTool: 'ruler' });
    expect(sync).not.toHaveBeenCalled();
    map.change({ isGMView: false });
    expect(sync).toHaveBeenCalled();
  });

  it('is not stopped by a mistake in a listener', async () => {
    const map = await openMap();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    map.handle.subscribe(() => { throw new Error('boom'); });
    expect(() => map.change({ activeTool: 'ruler' })).not.toThrow();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

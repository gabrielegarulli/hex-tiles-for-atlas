import { TFile, type App, type WorkspaceLeaf } from 'obsidian';
import { hexLayoutFromGrid } from './hexGeometry';
import type { HexLayout, MapRect, Point } from './types';

export const ATLAS_VIEW_TYPE = 'atlas-vtt';

/** Minimal PIXI v8 object shapes borrowed from Atlas VTT's live viewport runtime. */
export interface PixiDisplayObject {
  label?: string;
  zIndex: number;
  visible: boolean;
  alpha?: number;
  sortableChildren?: boolean;
  eventMode?: string;
  interactiveChildren?: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  position: { set(x: number, y: number): void };
  anchor?: { set(x: number, y?: number): void };
  texture?: PixiTexture;
  children?: PixiDisplayObject[];
  parent?: PixiContainer | null;
  addChild(child: PixiDisplayObject): PixiDisplayObject;
  removeChild(child: PixiDisplayObject): PixiDisplayObject;
  sortChildren?(): void;
  destroy(options?: boolean | Record<string, unknown>): void;
}

export interface PixiContainer extends PixiDisplayObject {
  sortableChildren: boolean;
  children: PixiDisplayObject[];
}

export interface PixiTexture {
  width: number;
  height: number;
  destroy(destroySource?: boolean): void;
}

export interface PixiSprite extends PixiDisplayObject {
  anchor: { set(x: number, y?: number): void };
  texture: PixiTexture;
}

export interface PixiViewport extends PixiContainer {
  toWorld(x: number, y: number): Point;
  plugins?: {
    pause(name: string): void;
    resume(name: string): void;
  };
}

export interface PixiKit {
  readonly Container: new (options?: Record<string, unknown>) => PixiContainer;
  readonly Sprite: new (texture: PixiTexture) => PixiSprite;
  textureFromCanvas(canvas: HTMLCanvasElement): PixiTexture;
}

export interface AtlasStoreSnapshot {
  readonly mapPath: string | null;
  readonly viewedLevel: string | null;
  readonly activeTool: string | null;
  readonly isGMView: boolean;
  readonly isPlayerView: boolean;
  readonly isMapLoading: boolean;
  readonly layout: HexLayout | null;
}

export interface AtlasViewHandle {
  readonly leaf: WorkspaceLeaf;
  readonly containerEl: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly viewport: PixiViewport;
  readonly subscribe: (listener: () => void) => () => void;
  readonly readState: () => AtlasStoreSnapshot;
  readonly getMapRect: () => MapRect | null;
}

type UnknownRecord = Record<string, unknown>;

function callMethod(target: unknown, name: string): unknown {
  if (!target || typeof target !== 'object') return undefined;
  const fn = (target as UnknownRecord)[name];
  return typeof fn === 'function' ? fn.call(target) : undefined;
}

function readSnapshot(raw: unknown): AtlasStoreSnapshot {
  const s = (raw && typeof raw === 'object' ? raw : {}) as UnknownRecord;
  const levels = Array.isArray(s.levels) ? s.levels : null;
  const rawViewed = typeof s.viewedLevel === 'string' && s.viewedLevel !== '' ? s.viewedLevel : null;
  const firstLevel = levels && levels.length > 0 && levels[0] && typeof levels[0] === 'object'
    ? ((levels[0] as UnknownRecord).id as string | undefined) ?? null
    : null;
  const viewedLevel = levels && levels.length > 1 ? (rawViewed ?? firstLevel) : null;

  return {
    mapPath: typeof s.mapPath === 'string' && s.mapPath !== '' ? s.mapPath : null,
    viewedLevel,
    activeTool: typeof s.activeTool === 'string' ? s.activeTool : null,
    isGMView: s.isGMView !== false,
    isPlayerView: s.isPlayerView === true,
    isMapLoading: s.isMapLoading === true,
    layout: hexLayoutFromGrid(s.grid as UnknownRecord | null | undefined),
  };
}

/** Finds all currently mounted Atlas VTT map views with a live Pixi viewport and store. */
export function discoverAtlasViews(app: App): AtlasViewHandle[] {
  const handles: AtlasViewHandle[] = [];
  for (const leaf of app.workspace.getLeavesOfType(ATLAS_VIEW_TYPE)) {
    const view = leaf.view as unknown as UnknownRecord;
    const store = view?.atlasStore as
      | { getState?: () => unknown; subscribe?: (fn: () => void) => () => void }
      | undefined;
    if (!store?.getState || !store?.subscribe) continue;

    const rendererService = callMethod(view._serviceManager, 'getRendererService');
    const renderer = callMethod(view, 'getRenderer') ?? callMethod(rendererService, 'getRenderer');
    const viewport = (callMethod(renderer, 'getViewportInstance') ?? callMethod(rendererService, 'getViewport')) as
      | PixiViewport
      | undefined;
    const pixiApp = callMethod(renderer, 'getAppInstance') as UnknownRecord | undefined;
    const canvas = pixiApp?.canvas;
    const containerEl = view.containerEl;

    if (!viewport || !(canvas instanceof HTMLCanvasElement) || !(containerEl instanceof HTMLElement)) continue;

    handles.push({
      leaf,
      containerEl,
      canvas,
      viewport,
      subscribe: (listener) => store.subscribe!(() => listener()),
      readState: () => readSnapshot(store.getState!()),
      getMapRect: () => {
        const rect = callMethod(renderer, 'getMapRect') as UnknownRecord | null | undefined;
        if (!rect || typeof rect.width !== 'number' || typeof rect.height !== 'number') return null;
        return {
          x: typeof rect.x === 'number' ? rect.x : 0,
          y: typeof rect.y === 'number' ? rect.y : 0,
          width: rect.width,
          height: rect.height,
        };
      },
    });
  }
  return handles;
}

/** How the map is panned and zoomed: canvas pixels = world × `scale` + (`x`, `y`). */
export interface MapView {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

/** Reads the map's current pan and zoom, or `null` while the viewport can't tell. */
export function readMapView(viewport: PixiViewport): MapView | null {
  try {
    const origin = viewport.toWorld(0, 0);
    const far = viewport.toWorld(1000, 0);
    const scale = 1000 / (far.x - origin.x);
    if (!Number.isFinite(scale) || scale <= 0) return null;
    return { x: -origin.x * scale, y: -origin.y * scale, scale };
  } catch {
    return null;
  }
}

const pixiKitCache = new WeakMap<PixiViewport, PixiKit>();

/**
 * Extracts Atlas VTT's own PIXI v8 Container, Sprite, and Texture.from constructors from
 * the live viewport so we never mix two separate PIXI instances.
 */
export function extractPixiKit(viewport: PixiViewport): PixiKit | null {
  const cached = pixiKitCache.get(viewport);
  if (cached) return cached;

  try {
    const viewportProto: unknown = Object.getPrototypeOf(viewport);
    const containerProto = viewportProto ? (Object.getPrototypeOf(viewportProto) as { constructor?: unknown } | null) : null;
    const containerCtor = containerProto?.constructor as PixiKit['Container'] | undefined;
    let spriteCtor: PixiKit['Sprite'] | null = null;
    let textureFrom: ((source: HTMLCanvasElement) => PixiTexture) | null = null;

    const visit = (node: unknown, depth: number): void => {
      if (spriteCtor || !node || typeof node !== 'object') return;
      const obj = node as UnknownRecord;
      const tex = obj.texture as UnknownRecord | undefined;
      const texCtor = tex?.constructor as unknown as ({ from?: (src: HTMLCanvasElement) => PixiTexture } | undefined);
      if (
        obj.anchor
        && tex
        && typeof texCtor?.from === 'function'
        && !('tilePosition' in obj)
        && !('textures' in obj)
        && !('text' in obj)
      ) {
        const fromFn = texCtor.from.bind(texCtor);
        spriteCtor = obj.constructor as PixiKit['Sprite'];
        textureFrom = (canvas) => fromFn(canvas);
        return;
      }
      if (depth > 0 && Array.isArray(obj.children)) {
        for (const child of obj.children) visit(child, depth - 1);
      }
    };

    visit(viewport, 7);
    if (!containerCtor || !spriteCtor || !textureFrom) return null;

    const kit: PixiKit = {
      Container: containerCtor,
      Sprite: spriteCtor,
      textureFromCanvas: textureFrom,
    };
    pixiKitCache.set(viewport, kit);
    return kit;
  } catch {
    return null;
  }
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  avif: 'image/avif',
};

/**
 * Decodes a vault image file into an offscreen HTMLCanvasElement via `vault.readBinary`.
 * Avoids `app://` fetches so textures work offline on every Obsidian installer version.
 */
export async function decodeVaultImageToCanvas(app: App, imagePath: string, maxSide = 1024): Promise<HTMLCanvasElement | null> {
  const file = app.vault.getAbstractFileByPath(imagePath);
  if (!(file instanceof TFile)) return null;
  const buffer = await app.vault.readBinary(file);
  const mime = MIME_BY_EXT[file.extension.toLowerCase()] ?? 'image/png';
  const blob = new Blob([buffer], { type: mime });
  const bitmap = await createImageBitmap(blob);
  try {
    const longest = Math.max(bitmap.width, bitmap.height, 1);
    const ratio = longest > maxSide ? maxSide / longest : 1;
    const width = Math.max(1, Math.round(bitmap.width * ratio));
    const height = Math.max(1, Math.round(bitmap.height * ratio));
    const canvas = createEl('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);
    return canvas;
  } finally {
    bitmap.close();
  }
}

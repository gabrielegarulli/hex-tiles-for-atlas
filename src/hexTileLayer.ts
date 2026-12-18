import type { App } from 'obsidian';
import {
  decodeVaultImageToCanvas,
  extractPixiKit,
  type AtlasViewHandle,
  type PixiContainer,
  type PixiKit,
  type PixiSprite,
  type PixiTexture,
} from './atlasBridge';
import { BUILT_IN_FOG_VARIANTS, drawBuiltInFog, listFogImages } from './fogAssets';
import {
  axialKey,
  axialToPixel,
  fogVariantIndex,
  fullEdgeMask,
  hexCellExtent,
  hexLayerZIndex,
  hexTileSpriteSize,
  hexTileZIndex,
  hexVertices,
} from './hexGeometry';
import {
  analyzePathPack,
  buildPathRecipes,
  canvasToAlphaBitmap,
  compositePathRecipe,
  drawBuiltInPath,
  listPathImages,
  pathShapesForOrientation,
  resolvePathFolder,
  type PathRecipe,
} from './pathAssets';
import {
  DEFAULT_RIVER_FOLDER,
  DEFAULT_ROAD_FOLDER,
  sceneLevelKey,
  type HexTileStore,
} from './tileStore';
import type { AxialCoord, GridOrientation, HexLayout, HexPathCell, HexTile, PathKind, PathShapeId } from './types';

/** Sits above mapImage (-2) and liquids (-1), below drawings (-0.5), grid, tokens, lighting & fog. */
const HEX_TILES_Z_INDEX = -0.6;
/** Cloud fog of war: above hex tiles, grid, tokens & weather (85), below lighting (90) & Atlas fog (1000). */
const HEX_FOG_Z_INDEX = 86;
/** Hover outline for the brush: above lighting (90), below selection/fog. */
const HEX_TILE_PREVIEW_Z_INDEX = 92.5;

export type HoverKind = 'paint' | 'road' | 'river' | 'erase' | 'reveal' | 'hide';

export interface PathShapeAutoSummary {
  /** First piece's vault image path for this shape's canonical mask (if matched by folder images). */
  readonly imagePath: string | null;
  /** True when the canonical mask is fulfilled by a 2+ piece composite rather than one tile. */
  readonly composite: boolean;
  /** Number of variants available for this canonical mask. */
  readonly variantCount: number;
}

export interface PathBankSummary {
  readonly ready: boolean;
  readonly usingBuiltIn: boolean;
  readonly coveredMasks: number;
  readonly autoScale: number | null;
  readonly assetOrientation: GridOrientation | null;
  readonly byShape: Partial<Record<PathShapeId, PathShapeAutoSummary>>;
}

interface PathRenderBank {
  source: string | null;
  loadingSource: string | null;
  orientation: GridOrientation | null;
  assetOrientation: GridOrientation | null;
  autoScale: number | null;
  usingBuiltIn: boolean;
  canvases: Map<string, HTMLCanvasElement>;
  recipes: Map<number, readonly PathRecipe[]>;
  /** Masks explicitly covered by user-pinned bindings (no ±30° folder orientation shift applied). */
  pinnedMasks: Set<number>;
  textures: Map<string, PixiTexture>;
  sprites: Map<string, { sprite: PixiSprite; texKey: string }>;
}

function createPathBank(): PathRenderBank {
  return {
    source: null,
    loadingSource: null,
    orientation: null,
    assetOrientation: null,
    autoScale: null,
    usingBuiltIn: true,
    canvases: new Map(),
    recipes: new Map(),
    pinnedMasks: new Set(),
    textures: new Map(),
    sprites: new Map(),
  };
}

/**
 * Renders persisted hex terrain tiles and optional hex-crawl cloud Fog of War onto an
 * Atlas VTT viewport with automatic top-to-bottom Y-sorting.
 */
export class HexTileLayer {
  private kit: PixiKit | null = null;
  private container: PixiContainer | null = null;
  private fogContainer: PixiContainer | null = null;
  private previewSprite: PixiSprite | null = null;
  private previewKey: string | null = null;
  private readonly sprites = new Map<string, { sprite: PixiSprite; imagePath: string }>();
  private readonly fogSprites = new Map<string, { sprite: PixiSprite; variant: number }>();
  private readonly pathBanks: Record<PathKind, PathRenderBank> = {
    river: createPathBank(),
    road: createPathBank(),
  };
  private readonly textures = new Map<string, PixiTexture>();
  private readonly loading = new Set<string>();
  /** One texture per fog variant; empty until `fogSource`'s images are decoded. */
  private fogTextures: PixiTexture[] = [];
  /** The fog folder and image paths `fogTextures` were made from. */
  private fogSource: string | null = null;
  private fogLoadingSource: string | null = null;
  private hovered: { hex: AxialCoord; kind: HoverKind } | null = null;
  private destroyed = false;
  private readonly bankListeners = new Set<() => void>();
  private readonly unsubs: Array<() => void> = [];

  constructor(
    private readonly app: App,
    private readonly handle: AtlasViewHandle,
    private readonly store: HexTileStore,
  ) {
    this.unsubs.push(
      handle.subscribe(() => {
        this.sync();
        this.syncHover();
      }),
      store.subscribe(() => this.sync()),
    );
    this.sync();
  }

  setHover(hex: AxialCoord | null, kind: HoverKind = 'paint'): void {
    if (
      hex?.q === this.hovered?.hex.q
      && hex?.r === this.hovered?.hex.r
      && (hex === null || kind === this.hovered?.kind)
    ) {
      return;
    }
    this.hovered = hex ? { hex, kind } : null;
    this.syncHover();
  }

  private ensureContainers(): PixiKit | null {
    if (this.destroyed) return null;
    if (!this.kit) {
      this.kit = extractPixiKit(this.handle.viewport);
    }
    if (!this.kit) return null;

    let added = false;
    if (!this.container) {
      const c = new this.kit.Container({
        label: 'atlas-hex-tiles-layer',
        zIndex: HEX_TILES_Z_INDEX,
        sortableChildren: true,
        eventMode: 'none',
        interactiveChildren: false,
      });
      c.zIndex = HEX_TILES_Z_INDEX;
      c.sortableChildren = true;
      c.eventMode = 'none';
      c.interactiveChildren = false;
      this.handle.viewport.addChild(c);
      this.container = c;
      added = true;
    }

    if (!this.fogContainer) {
      const f = new this.kit.Container({
        label: 'atlas-hex-fog-layer',
        zIndex: HEX_FOG_Z_INDEX,
        sortableChildren: true,
        eventMode: 'none',
        interactiveChildren: false,
      });
      f.zIndex = HEX_FOG_Z_INDEX;
      f.sortableChildren = true;
      f.eventMode = 'none';
      f.interactiveChildren = false;
      this.handle.viewport.addChild(f);
      this.fogContainer = f;
      added = true;
    }

    if (added) this.handle.viewport.sortChildren?.();
    return this.kit;
  }

  sync(): void {
    if (this.destroyed) return;
    const snap = this.handle.readState();
    if (!snap.mapPath || !snap.layout || snap.isMapLoading) {
      this.clearSprites();
      this.clearPathSprites('river');
      this.clearPathSprites('road');
      this.clearFogSprites();
      return;
    }

    const kit = this.ensureContainers();
    if (!kit || !this.container || !this.fogContainer) return;

    const scopeKey = sceneLevelKey(snap.mapPath, snap.viewedLevel);
    const tileRecord = this.store.getTileRecord(scopeKey);
    const tiles = Object.values(tileRecord);
    const wanted = new Set<string>();

    for (const tile of tiles) {
      wanted.add(tile.id);
      this.syncTile(tile, snap.layout, kit);
    }

    for (const [id, entry] of this.sprites) {
      if (wanted.has(id)) continue;
      this.container.removeChild(entry.sprite);
      entry.sprite.destroy();
      this.sprites.delete(id);
    }

    // Rivers sit over terrain (sublayer 1); roads sit over rivers (sublayer 2).
    this.syncPaths('river', scopeKey, tileRecord, snap.layout, kit);
    this.syncPaths('road', scopeKey, tileRecord, snap.layout, kit);

    this.container.sortChildren?.();

    this.syncFog(scopeKey, tiles, snap.layout, kit, snap.isGMView && !snap.isPlayerView);
  }

  private syncFog(
    scopeKey: string,
    tiles: readonly HexTile[],
    layout: HexLayout,
    kit: PixiKit,
    isGM: boolean,
  ): void {
    if (!this.fogContainer) return;
    if (!this.store.isFogEnabled(scopeKey)) {
      this.clearFogSprites();
      return;
    }

    const gmTranslucent = this.store.getPreferences().gmFogTranslucent === true;
    this.fogContainer.alpha = isGM && gmTranslucent ? 0.5 : 1;

    const fogFolder = this.store.getPreferences().fogFolder;
    const fogPaths = listFogImages(this.app, fogFolder);
    const source = `${fogFolder}\n${fogPaths.join('\n')}`;
    if (source !== this.fogSource || this.fogTextures.length === 0) {
      this.ensureFogTextures(kit, source, fogPaths);
      if (this.fogTextures.length === 0) return;
    }
    const fogScale = this.store.getPreferences().fogScale;

    const revealed = this.store.getRevealedSet(scopeKey);
    const wanted = new Set<string>();

    for (const tile of tiles) {
      const key = axialKey({ q: tile.q, r: tile.r });
      if (revealed[key]) continue;
      wanted.add(key);

      const variant = fogVariantIndex(tile.q, tile.r, this.fogTextures.length);
      const texture = this.fogTextures[variant] ?? this.fogTextures[0]!;
      let entry = this.fogSprites.get(key);
      if (!entry) {
        const sprite = new kit.Sprite(texture);
        sprite.anchor.set(0.5, 0.5);
        entry = { sprite, variant };
        this.fogSprites.set(key, entry);
        this.fogContainer.addChild(sprite);
      } else if (entry.variant !== variant) {
        entry.sprite.texture = texture;
        entry.variant = variant;
      }

      const center = axialToPixel(layout, { q: tile.q, r: tile.r });
      const dims = hexTileSpriteSize(layout, texture.width, texture.height, fogScale);
      entry.sprite.position.set(center.x, center.y);
      entry.sprite.width = dims.width;
      entry.sprite.height = dims.height;
      entry.sprite.zIndex = hexTileZIndex(center);
    }

    for (const [key, entry] of this.fogSprites) {
      if (wanted.has(key)) continue;
      this.fogContainer.removeChild(entry.sprite);
      entry.sprite.destroy();
      this.fogSprites.delete(key);
    }
    this.fogContainer.sortChildren?.();
  }

  /** Forgets the fog textures, so the next sync decodes the fog folder again. */
  reloadFog(): void {
    this.fogSource = null;
    this.sync();
  }

  /** Forgets cached road or river textures, so the next sync reclassifies the folder. */
  reloadPaths(kind: PathKind): void {
    this.pathBanks[kind].source = null;
    this.sync();
  }

  /** Subscribes to road/river asset-bank classification updates (for live toolbar previews). */
  onPathBankUpdate(listener: () => void): () => void {
    this.bankListeners.add(listener);
    return () => this.bankListeners.delete(listener);
  }

  private notifyBankListeners(): void {
    for (const listener of this.bankListeners) listener();
  }

  /** Preloads the road or river folder & bound assets ahead of the first drag stroke. */
  preloadPaths(kind: PathKind): void {
    if (this.destroyed) return;
    const snap = this.handle.readState();
    const orientation: GridOrientation = snap.layout?.orientation ?? 'flat';
    const resolved = this.resolvePathBankSource(kind, orientation);
    const bank = this.pathBanks[kind];
    if (bank.source !== resolved.source) {
      this.ensurePathBank(kind, orientation, resolved.source, resolved.folderPaths, resolved.boundPaths);
    }
  }

  /** Number of visual variants available for `(kind, mask)` in the currently loaded asset bank. */
  getPathVariantCount(kind: PathKind, mask: number): number {
    const bank = this.pathBanks[kind];
    if (bank.usingBuiltIn) return 1;
    const full = fullEdgeMask(bank.orientation ?? 'flat');
    return Math.max(1, bank.recipes.get(mask & full)?.length ?? 1);
  }

  /** Snapshot of the currently classified folder & auto-matched shapes for the toolbar UI. */
  getPathBankSummary(kind: PathKind): PathBankSummary {
    const bank = this.pathBanks[kind];
    const orientation = this.handle.readState().layout?.orientation ?? bank.orientation ?? 'flat';
    if (bank.orientation !== null && bank.orientation !== orientation) {
      return {
        ready: false,
        usingBuiltIn: true,
        coveredMasks: 0,
        autoScale: null,
        assetOrientation: null,
        byShape: {},
      };
    }
    const byShape: Partial<Record<PathShapeId, PathShapeAutoSummary>> = {};
    for (const shape of pathShapesForOrientation(orientation)) {
      const variants = bank.recipes.get(shape.canonicalMask);
      if (!variants || variants.length === 0) {
        byShape[shape.id] = { imagePath: null, composite: false, variantCount: 0 };
      } else {
        const first = variants[0]!;
        byShape[shape.id] = {
          imagePath: first[0]?.id ?? null,
          composite: first.length > 1,
          variantCount: variants.length,
        };
      }
    }
    return {
      ready: bank.source !== null && bank.loadingSource === null,
      usingBuiltIn: bank.usingBuiltIn,
      coveredMasks: bank.recipes.size,
      autoScale: bank.autoScale,
      assetOrientation: bank.assetOrientation,
      byShape,
    };
  }

  private resolvePathBankSource(
    kind: PathKind,
    orientation: GridOrientation,
  ): { folder: string; folderPaths: string[]; boundPaths: string[]; source: string } {
    const prefs = this.store.getPreferences();
    const configured = kind === 'road' ? prefs.roadFolder : prefs.riverFolder;
    const defaultFolder = kind === 'road' ? DEFAULT_ROAD_FOLDER : DEFAULT_RIVER_FOLDER;
    const folder = resolvePathFolder(this.app, configured, defaultFolder, prefs.folder, kind);
    const folderPaths = listPathImages(this.app, folder);
    const mappings = this.store.getPathMappings(kind);
    const relevantIds = new Set<string>(pathShapesForOrientation(orientation).map((s) => s.id));
    const relevantEntries = Object.entries(mappings).filter(([shapeId]) => relevantIds.has(shapeId));
    const boundEntries = relevantEntries
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([shapeId, b]) => `${shapeId}=${b?.imagePath ?? ''}:${b?.rotation ?? 0}:${b?.flipX === true ? 1 : 0}`);
    const boundPaths = Array.from(
      new Set(
        relevantEntries
          .map(([, b]) => b?.imagePath ?? '')
          .filter((p) => p.trim() !== ''),
      ),
    );
    const source = `${orientation}\n${folder}\n${folderPaths.join('\n')}\n--bindings--\n${boundEntries.join('\n')}`;
    return { folder, folderPaths, boundPaths, source };
  }

  private syncPaths(
    kind: PathKind,
    scopeKey: string,
    tileRecord: Readonly<Record<string, HexTile>>,
    layout: HexLayout,
    kit: PixiKit,
  ): void {
    if (!this.container) return;
    const cells = this.store.getPaths(scopeKey, kind);
    if (cells.length === 0) {
      this.clearPathSprites(kind);
      return;
    }

    const bank = this.pathBanks[kind];
    const resolved = this.resolvePathBankSource(kind, layout.orientation);
    if (bank.source !== resolved.source) {
      this.ensurePathBank(kind, layout.orientation, resolved.source, resolved.folderPaths, resolved.boundPaths);
      if (bank.source === null) return;
      if (bank.orientation !== layout.orientation) {
        // The grid changed type (hex <-> square) and the new bank is still loading: the
        // old sprites sit on the previous grid's cell positions, so take them down now.
        this.clearPathSprites(kind);
        return;
      }
    }

    const sublayer: 1 | 2 = kind === 'river' ? 1 : 2;
    const fallbackScale = this.store.getPreferences().scale;
    const scaleMode = this.store.getPathScaleMode(kind);
    const wanted = new Set<string>();

    for (const cell of cells) {
      const key = axialKey(cell);
      const texInfo = this.getOrBuildPathTexture(kind, bank, cell, layout.orientation, kit);
      if (!texInfo) continue;

      wanted.add(key);
      let entry = bank.sprites.get(key);
      if (!entry) {
        const sprite = new kit.Sprite(texInfo.texture);
        sprite.anchor.set(0.5, 0.5);
        entry = { sprite, texKey: texInfo.texKey };
        bank.sprites.set(key, entry);
        this.container.addChild(sprite);
      } else if (entry.texKey !== texInfo.texKey) {
        entry.sprite.texture = texInfo.texture;
        entry.texKey = texInfo.texKey;
      }

      const center = axialToPixel(layout, cell);
      let renderScale: number;
      if (texInfo.isBuiltIn) {
        renderScale = 1;
      } else if (typeof scaleMode === 'number') {
        renderScale = scaleMode;
      } else if (scaleMode === 'auto' && bank.autoScale !== null) {
        renderScale = bank.autoScale;
      } else {
        renderScale = tileRecord[key]?.scale ?? fallbackScale;
      }
      const dims = hexTileSpriteSize(layout, texInfo.texture.width, texInfo.texture.height, renderScale);
      entry.sprite.position.set(center.x, center.y);
      entry.sprite.width = dims.width;
      entry.sprite.height = dims.height;
      entry.sprite.zIndex = hexLayerZIndex(center, sublayer);
    }

    for (const [key, entry] of bank.sprites) {
      if (wanted.has(key)) continue;
      this.container.removeChild(entry.sprite);
      entry.sprite.destroy();
      bank.sprites.delete(key);
    }
  }

  private ensurePathBank(
    kind: PathKind,
    orientation: GridOrientation,
    source: string,
    folderPaths: readonly string[],
    boundPaths: readonly string[],
  ): void {
    const bank = this.pathBanks[kind];
    if (bank.loadingSource === source) return;

    const allPaths = Array.from(new Set([...folderPaths, ...boundPaths]));
    const folderSet = new Set(folderPaths);

    // Fast path: neither folder images nor manual bindings exist -> use built-in drawn paths synchronously.
    if (allPaths.length === 0) {
      this.resetPathBankTextures(kind);
      bank.canvases.clear();
      bank.recipes.clear();
      bank.pinnedMasks.clear();
      bank.usingBuiltIn = true;
      bank.orientation = orientation;
      bank.assetOrientation = orientation;
      bank.autoScale = null;
      bank.source = source;
      return;
    }

    bank.loadingSource = source;
    void Promise.all(
      allPaths.map((path) =>
        decodeVaultImageToCanvas(this.app, path)
          .then((canvas) => (canvas ? { path, canvas } : null))
          .catch(() => null),
      ),
    )
      .then((decoded) => {
        if (this.destroyed || bank.loadingSource !== source) return;
        // Done loading before the sync and listeners below run, so the toolbar sees `ready`.
        bank.loadingSource = null;
        const valid = decoded.filter(
          (item): item is { path: string; canvas: HTMLCanvasElement } => item !== null,
        );

        this.resetPathBankTextures(kind);
        bank.canvases.clear();
        bank.recipes.clear();
        bank.pinnedMasks.clear();
        bank.orientation = orientation;
        bank.assetOrientation = orientation;
        bank.autoScale = null;

        if (valid.length === 0) {
          bank.usingBuiltIn = true;
          bank.source = source;
          this.sync();
          this.notifyBankListeners();
          return;
        }

        const folderBitmaps: Array<{ id: string; bitmap: NonNullable<ReturnType<typeof canvasToAlphaBitmap>> }> = [];
        for (const item of valid) {
          bank.canvases.set(item.path, item.canvas);
          if (folderSet.has(item.path)) {
            const bitmap = canvasToAlphaBitmap(item.canvas);
            if (bitmap) folderBitmaps.push({ id: item.path, bitmap });
          }
        }

        const analysis = analyzePathPack(folderBitmaps, orientation);
        bank.assetOrientation = analysis.assetOrientation;
        bank.autoScale = analysis.autoScale;

        const entries = Array.from(analysis.masks.entries())
          .filter(([, mask]) => mask > 0)
          .map(([id, mask]) => ({ id, mask }));

        const mappings = this.store.getPathMappings(kind);
        const validMappings: typeof mappings = {};
        for (const shape of pathShapesForOrientation(orientation)) {
          const b = mappings[shape.id];
          if (b && bank.canvases.has(b.imagePath)) {
            (validMappings as Record<string, typeof b>)[shape.id] = b;
          }
        }

        // Track which masks come directly from user-pinned bindings (aligned to grid orientation already).
        const pinnedRecipes = buildPathRecipes([], orientation, validMappings);
        for (const [mask, list] of pinnedRecipes) {
          if (list[0]?.length === 1) bank.pinnedMasks.add(mask);
        }

        // Folder pieces are mirrored in the artwork's own frame, then turned onto the grid.
        const recipes = buildPathRecipes(entries, analysis.assetOrientation, validMappings, orientation);
        if (recipes.size === 0) {
          bank.usingBuiltIn = true;
        } else {
          bank.usingBuiltIn = false;
          for (const [mask, list] of recipes) bank.recipes.set(mask, list);
        }

        bank.source = source;
        this.sync();
        this.notifyBankListeners();
      })
      .catch((err: unknown) => {
        console.warn(`[hex-tiles-for-atlas] Failed to load ${kind} images:`, err);
      })
      .finally(() => {
        if (bank.loadingSource === source) bank.loadingSource = null;
      });
  }

  private getOrBuildPathTexture(
    kind: PathKind,
    bank: PathRenderBank,
    cell: HexPathCell,
    orientation: GridOrientation,
    kit: PixiKit,
  ): { texture: PixiTexture; texKey: string; isBuiltIn: boolean } | null {
    const mask = cell.mask & fullEdgeMask(orientation);
    if (mask === 0) return null;

    if (bank.usingBuiltIn) {
      const texKey = `builtin:${orientation}:${mask}`;
      let texture = bank.textures.get(texKey);
      if (!texture) {
        const canvas = drawBuiltInPath(kind, mask, orientation);
        if (!canvas) return null;
        texture = kit.textureFromCanvas(canvas);
        bank.textures.set(texKey, texture);
      }
      return { texture, texKey, isBuiltIn: true };
    }

    const variants = bank.recipes.get(mask);
    if (!variants || variants.length === 0) {
      const texKey = `builtin:${orientation}:${mask}`;
      let texture = bank.textures.get(texKey);
      if (!texture) {
        const canvas = drawBuiltInPath(kind, mask, orientation);
        if (!canvas) return null;
        texture = kit.textureFromCanvas(canvas);
        bank.textures.set(texKey, texture);
      }
      return { texture, texKey, isBuiltIn: true };
    }

    const variantIdx = ((cell.variant % variants.length) + variants.length) % variants.length;
    const needsShift = orientation !== 'square'
      && !bank.pinnedMasks.has(mask)
      && bank.assetOrientation !== null
      && bank.assetOrientation !== 'square'
      && bank.assetOrientation !== orientation;
    const extraAngleRad = needsShift
      ? (bank.assetOrientation === 'flat' ? -Math.PI / 6 : Math.PI / 6)
      : 0;
    const texKey = `${orientation}:${mask}:${variantIdx}:${needsShift ? 's' : 'n'}`;
    let texture = bank.textures.get(texKey);
    if (!texture) {
      const canvas = compositePathRecipe(variants[variantIdx]!, bank.canvases, extraAngleRad, orientation);
      if (!canvas) return null;
      texture = kit.textureFromCanvas(canvas);
      bank.textures.set(texKey, texture);
    }
    return { texture, texKey, isBuiltIn: false };
  }

  /**
   * Decodes the fog folder's images into textures, one variant each, or draws
   * the built-in clouds when the folder has none (or none decode).
   */
  private ensureFogTextures(kit: PixiKit, source: string, paths: readonly string[]): void {
    if (this.fogLoadingSource === source) return;
    this.fogLoadingSource = source;
    void Promise.all(paths.map((path) => decodeVaultImageToCanvas(this.app, path).catch(() => null)))
      .then((decoded) => {
        if (this.destroyed || this.fogLoadingSource !== source) return;
        let canvases = decoded.filter((c): c is HTMLCanvasElement => c !== null);
        if (canvases.length === 0) {
          canvases = Array.from({ length: BUILT_IN_FOG_VARIANTS }, (_, i) => drawBuiltInFog(i))
            .filter((c): c is HTMLCanvasElement => c !== null);
        }
        const old = this.fogTextures;
        this.clearFogSprites();
        for (const tex of old) tex.destroy(true);
        this.fogTextures = canvases.map((c) => kit.textureFromCanvas(c));
        this.fogSource = source;
        this.sync();
      })
      .catch((err: unknown) => {
        console.warn('[hex-tiles-for-atlas] Failed to load fog images:', err);
      })
      .finally(() => {
        if (this.fogLoadingSource === source) this.fogLoadingSource = null;
      });
  }

  private syncTile(tile: HexTile, layout: HexLayout, kit: PixiKit): void {
    const texture = this.textures.get(tile.imagePath);
    if (!texture) {
      this.ensureTexture(tile.imagePath, kit);
      return;
    }

    let entry = this.sprites.get(tile.id);
    if (!entry) {
      const sprite = new kit.Sprite(texture);
      sprite.anchor.set(0.5, 0.5);
      entry = { sprite, imagePath: tile.imagePath };
      this.sprites.set(tile.id, entry);
      this.container!.addChild(sprite);
    } else if (entry.imagePath !== tile.imagePath) {
      entry.sprite.texture = texture;
      entry.imagePath = tile.imagePath;
    }

    const center = axialToPixel(layout, { q: tile.q, r: tile.r });
    const dims = hexTileSpriteSize(layout, texture.width, texture.height, tile.scale);
    entry.sprite.position.set(center.x, center.y);
    entry.sprite.width = dims.width;
    entry.sprite.height = dims.height;
    entry.sprite.zIndex = hexLayerZIndex(center, 0);
  }

  private ensureTexture(imagePath: string, kit: PixiKit): void {
    if (this.loading.has(imagePath) || this.textures.has(imagePath)) return;
    this.loading.add(imagePath);
    void decodeVaultImageToCanvas(this.app, imagePath)
      .then((canvas) => {
        if (this.destroyed || !canvas) return;
        const texture = kit.textureFromCanvas(canvas);
        this.textures.set(imagePath, texture);
        this.sync();
      })
      .catch((err: unknown) => {
        console.warn(`[atlas-hex-tiles] Failed to decode ${imagePath}:`, err);
      })
      .finally(() => {
        this.loading.delete(imagePath);
      });
  }

  private syncHover(): void {
    const snap = this.handle.readState();
    if (!this.hovered || !snap.layout || snap.isPlayerView || !snap.isGMView) {
      if (this.previewSprite) this.previewSprite.visible = false;
      return;
    }

    const kit = this.ensureContainers();
    if (!kit) return;

    const layout = snap.layout;
    const kind = this.hovered.kind;
    const key = `${layout.orientation}:${Math.round(layout.size * 10)}:${kind}`;

    if (!this.previewSprite || this.previewKey !== key) {
      const tex = this.buildHoverTexture(kit, layout, kind);
      if (!tex) return;
      if (this.previewSprite) {
        const oldTex = this.previewSprite.texture;
        this.previewSprite.texture = tex;
        oldTex.destroy(true);
      } else {
        const sp = new kit.Sprite(tex);
        sp.anchor.set(0.5, 0.5);
        sp.zIndex = HEX_TILE_PREVIEW_Z_INDEX;
        sp.eventMode = 'none';
        this.handle.viewport.addChild(sp);
        this.handle.viewport.sortChildren?.();
        this.previewSprite = sp;
      }
      this.previewKey = key;
    }

    const center = axialToPixel(layout, this.hovered.hex);
    const extent = hexCellExtent(layout);
    this.previewSprite.position.set(center.x, center.y);
    this.previewSprite.width = extent.width;
    this.previewSprite.height = extent.height;
    this.previewSprite.visible = true;
  }

  private buildHoverTexture(kit: PixiKit, layout: HexLayout, kind: HoverKind): PixiTexture | null {
    const extent = hexCellExtent(layout);
    const res = 2;
    const w = Math.max(16, Math.ceil(extent.width * res));
    const h = Math.max(16, Math.ceil(extent.height * res));
    const canvas = createEl('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const strokeW = Math.max(2, layout.size * 0.045) * res;
    const localLayout: HexLayout = { orientation: layout.orientation, size: layout.size * res, originX: 0, originY: 0 };
    const cx = w / 2;
    const cy = h / 2;
    const inset = 1 - strokeW / (layout.size * res);
    const verts = hexVertices(localLayout, { x: cx, y: cy });

    ctx.beginPath();
    verts.forEach((v, idx) => {
      const px = cx + (v.x - cx) * inset;
      const py = cy + (v.y - cy) * inset;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();

    const accent = getComputedStyle(activeDocument.body).getPropertyValue('--interactive-accent').trim() || '#7c3aed';
    const colors: Record<HoverKind, { stroke: string; fill: string }> = {
      paint: { stroke: accent, fill: 'rgba(124, 58, 237, 0.18)' },
      road: { stroke: '#d97706', fill: 'rgba(217, 119, 6, 0.22)' },
      river: { stroke: '#0ea5e9', fill: 'rgba(14, 165, 233, 0.22)' },
      erase: { stroke: '#ef4444', fill: 'rgba(239, 68, 68, 0.24)' },
      reveal: { stroke: '#22c55e', fill: 'rgba(34, 197, 94, 0.22)' },
      hide: { stroke: '#f59e0b', fill: 'rgba(245, 158, 11, 0.24)' },
    };
    ctx.fillStyle = colors[kind].fill;
    ctx.fill();
    ctx.lineWidth = strokeW;
    ctx.strokeStyle = colors[kind].stroke;
    ctx.stroke();

    return kit.textureFromCanvas(canvas);
  }

  private clearSprites(): void {
    if (!this.container) return;
    for (const entry of this.sprites.values()) {
      this.container.removeChild(entry.sprite);
      entry.sprite.destroy();
    }
    this.sprites.clear();
  }

  private clearPathSprites(kind: PathKind): void {
    const bank = this.pathBanks[kind];
    if (!this.container) return;
    for (const entry of bank.sprites.values()) {
      this.container.removeChild(entry.sprite);
      entry.sprite.destroy();
    }
    bank.sprites.clear();
  }

  private resetPathBankTextures(kind: PathKind): void {
    this.clearPathSprites(kind);
    const bank = this.pathBanks[kind];
    for (const tex of bank.textures.values()) tex.destroy(true);
    bank.textures.clear();
  }

  private clearFogSprites(): void {
    if (!this.fogContainer) return;
    for (const entry of this.fogSprites.values()) {
      this.fogContainer.removeChild(entry.sprite);
      entry.sprite.destroy();
    }
    this.fogSprites.clear();
  }

  destroy(): void {
    this.destroyed = true;
    for (const unsub of this.unsubs) unsub();
    this.unsubs.length = 0;
    this.bankListeners.clear();
    this.clearSprites();
    this.resetPathBankTextures('river');
    this.resetPathBankTextures('road');
    this.pathBanks.river.canvases.clear();
    this.pathBanks.river.recipes.clear();
    this.pathBanks.road.canvases.clear();
    this.pathBanks.road.recipes.clear();
    this.clearFogSprites();

    if (this.previewSprite) {
      const tex = this.previewSprite.texture;
      this.previewSprite.parent?.removeChild(this.previewSprite);
      this.previewSprite.destroy();
      tex.destroy(true);
      this.previewSprite = null;
    }

    if (this.container) {
      this.container.parent?.removeChild(this.container);
      this.container.destroy({ children: true });
      this.container = null;
    }

    if (this.fogContainer) {
      this.fogContainer.parent?.removeChild(this.fogContainer);
      this.fogContainer.destroy({ children: true });
      this.fogContainer = null;
    }

    for (const tex of this.textures.values()) tex.destroy(true);
    this.textures.clear();
    for (const tex of this.fogTextures) tex.destroy(true);
    this.fogTextures = [];
    this.fogSource = null;
    this.loading.clear();
  }
}

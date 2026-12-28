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
  cellsCoveringMapRect,
  clampSpan,
  DEFAULT_TILE_SPAN,
  fogVariantIndex,
  fullEdgeMask,
  hexLayerZIndex,
  hexTileSpriteSize,
  hexTileZIndex,
  TILE_BADGE_RADIUS,
  tileBadgeCenter,
  tileFootprintCenter,
  tileFootprintOutline,
  tileFootprintSpriteSize,
} from './hexGeometry';
import {
  buildPathLookup,
  drawBuiltInCardBack,
  drawEmptyTileBack,
  drawMissingTile,
  drawTileBadge,
  isSharedTileBack,
  listVaultImagePaths,
  resolveTileBackPath,
} from './tileBackAssets';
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
import type {
  AxialCoord,
  GridOrientation,
  HexLayout,
  HexPathCell,
  HexTile,
  PathKind,
  PathShapeId,
  Point,
} from './types';

/**
 * Sits above mapImage (-2) and liquids (-1), below drawings (-0.5), grid, tokens, lighting & fog.
 * Face-down card backs also render here (rather than on the above-token fog layer) so party
 * tokens and map pins stay visible while moving across unexplored world-map cards.
 */
const HEX_TILES_Z_INDEX = -0.6;
/** Cloud fog of war: above hex tiles, grid, tokens & weather (85), below lighting (90) & Atlas fog (1000). */
const HEX_FOG_Z_INDEX = 86;
/** Hover outline for the brush: above lighting (90), below selection/fog. */
const HEX_TILE_PREVIEW_Z_INDEX = 92.5;
/** Badges showing a two-sided tile's other side: over the map, under the brush outline. */
const TILE_BADGE_Z_INDEX = 92.4;
/** Duration of the horizontal card-flip animation (`scale.x`: 1 -> 0 -> 1). */
const FLIP_ANIMATION_MS = 200;
/** Opacity of the card-back overlay over front art when GM peek is enabled. */
const GM_PEEK_BACK_ALPHA = 0.65;

export type HoverKind = 'paint' | 'fill' | 'road' | 'river' | 'erase' | 'reveal' | 'hide' | 'select';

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

interface TileSpriteEntry {
  readonly sprite: PixiSprite;
  /** Translucent back overlay rendered above the front sprite when GM peek is active. */
  peekSprite: PixiSprite | null;
  frontImagePath: string;
  backImagePath: string | null;
  lastFaceDown: boolean;
  frontDims: { width: number; height: number };
  backDims: { width: number; height: number };
  center: Point;
  zIndex: number;
}

interface FlipAnimation {
  readonly tileId: string;
  readonly startTime: number;
  readonly durationMs: number;
  readonly fromFaceDown: boolean;
  readonly toFaceDown: boolean;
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
  private previewDims: { width: number; height: number } = { width: 0, height: 0 };
  private readonly sprites = new Map<string, TileSpriteEntry>();
  private readonly activeFlips = new Map<string, FlipAnimation>();
  private flipRafId: number | null = null;
  private readonly fogSprites = new Map<string, { sprite: PixiSprite; variant: number }>();
  private readonly pathBanks: Record<PathKind, PathRenderBank> = {
    river: createPathBank(),
    road: createPathBank(),
  };
  private readonly textures = new Map<string, PixiTexture>();
  private readonly builtInCardBackTextures = new Map<GridOrientation, PixiTexture>();
  private readonly emptyBackTextures = new Map<GridOrientation, PixiTexture>();
  private readonly missingTextures = new Map<GridOrientation, PixiTexture>();
  /** Images that aren't in the vault or can't be read. Not tried again until they change. */
  private readonly missing = new Set<string>();
  /** What the map was last drawn from, to skip Atlas VTT changes that don't concern it. */
  private drawnFrom: string | null = null;
  private badgeContainer: PixiContainer | null = null;
  private badgesVisible = false;
  /** Badge pictures by image path, drawn when the image itself is decoded. */
  private readonly badgeCanvases = new Map<string, HTMLCanvasElement>();
  private readonly badgeTextures = new Map<string, PixiTexture>();
  private readonly badges = new Map<string, { sprite: PixiSprite; imagePath: string; tile: HexTile; center: Point }>();
  private readonly loading = new Set<string>();
  private vaultPathLookup: Map<string, string> | null = null;
  /** One texture per fog variant; empty until `fogSource`'s images are decoded. */
  private fogTextures: PixiTexture[] = [];
  /** The fog folder and image paths `fogTextures` were made from. */
  private fogSource: string | null = null;
  private fogLoadingSource: string | null = null;
  private hovered: { hex: AxialCoord; kind: HoverKind; span: number } | null = null;
  private destroyed = false;
  private readonly bankListeners = new Set<() => void>();
  private readonly unsubs: Array<() => void> = [];

  constructor(
    private readonly app: App,
    private readonly handle: AtlasViewHandle,
    private readonly store: HexTileStore,
  ) {
    this.sync();
    this.unsubs.push(
      handle.subscribe(() => {
        this.syncIfChanged();
        this.syncHover();
      }),
      store.subscribe(() => this.syncIfChanged()),
    );
  }

  /** False when a map is on screen, but no way to draw on it was found in this version of Atlas VTT. */
  canDraw(): boolean {
    const { mapPath, layout, isMapLoading } = this.handle.readState();
    return !mapPath || !layout || isMapLoading || this.kit !== null || this.handle.getMapRect() === null;
  }

  /** Draws the map again if the scene, the view of it or the preferences are not what is drawn. */
  syncIfChanged(): void {
    if (this.drawnFrom === null || this.drawnFrom !== this.drawingKey()) this.sync();
  }

  private drawingKey(): string {
    const snap = this.handle.readState();
    const scopeKey = snap.mapPath ? sceneLevelKey(snap.mapPath, snap.viewedLevel) : '';
    return JSON.stringify([
      scopeKey, this.store.getRevision(scopeKey), snap.layout, snap.isMapLoading, snap.isGMView, snap.isPlayerView,
      this.handle.getMapRect(), this.badgesVisible,
    ]);
  }

  setHover(hex: AxialCoord | null, kind: HoverKind = 'paint', span: number = DEFAULT_TILE_SPAN): void {
    const safeSpan = clampSpan(span);
    if (
      hex?.q === this.hovered?.hex.q
      && hex?.r === this.hovered?.hex.r
      && (hex === null || (kind === this.hovered?.kind && safeSpan === this.hovered?.span))
    ) {
      return;
    }
    this.hovered = hex ? { hex, kind, span: safeSpan } : null;
    this.syncHover();
  }

  /** Shows or hides the badges on two-sided tiles. They belong to the open toolbar, not the map. */
  setBadgesVisible(visible: boolean): void {
    if (this.badgesVisible === visible) return;
    this.badgesVisible = visible;
    this.sync();
  }

  /** The tile whose badge is under a world-space point. */
  badgeAt(point: Point): HexTile | null {
    const layout = this.handle.readState().layout;
    if (!layout) return null;
    const reach = layout.size * TILE_BADGE_RADIUS;
    for (const { tile, center } of this.badges.values()) {
      if (Math.hypot(point.x - center.x, point.y - center.y) <= reach) return tile;
    }
    return null;
  }

  /** The image on a tile's back: its own, or one matched by name. `null` when it has none. */
  getTileBackPath(tile: HexTile): string | null {
    return resolveTileBackPath(tile.imagePath, this.getVaultPathLookup(), tile.backImagePath);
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
    this.drawnFrom = null;
    const snap = this.handle.readState();
    if (!snap.mapPath || !snap.layout || snap.isMapLoading) {
      this.clearSprites();
      this.clearPathSprites('river');
      this.clearPathSprites('road');
      this.clearFogSprites();
      this.clearBadges();
      return;
    }

    const kit = this.ensureContainers();
    if (!kit || !this.container || !this.fogContainer) return;

    const scopeKey = sceneLevelKey(snap.mapPath, snap.viewedLevel);
    const tileRecord = this.store.getTileRecord(scopeKey);
    const tiles = Object.values(tileRecord);
    const isGM = snap.isGMView && !snap.isPlayerView;
    const gmPeek = isGM && this.store.getPreferences().gmFlipPeek !== false;
    const pathLookup = this.getVaultPathLookup();
    const wanted = new Set<string>();

    for (const tile of tiles) {
      wanted.add(tile.id);
      this.syncTile(tile, snap.layout, kit, isGM, gmPeek, pathLookup);
    }

    for (const [id, entry] of this.sprites) {
      if (wanted.has(id)) continue;
      this.activeFlips.delete(id);
      this.container.removeChild(entry.sprite);
      entry.sprite.destroy();
      if (entry.peekSprite) {
        this.container.removeChild(entry.peekSprite);
        entry.peekSprite.destroy();
      }
      this.sprites.delete(id);
    }

    // Rivers sit over terrain (sublayer 1); roads sit over rivers (sublayer 2).
    this.syncPaths('river', scopeKey, snap.layout, kit, isGM);
    this.syncPaths('road', scopeKey, snap.layout, kit, isGM);

    this.container.sortChildren?.();

    this.syncFog(scopeKey, tiles, snap.layout, kit, isGM);
    this.syncBadges(scopeKey, tiles, snap.layout, kit, isGM);
    this.drawnFrom = this.drawingKey();
  }

  private syncBadges(
    scopeKey: string,
    tiles: readonly HexTile[],
    layout: HexLayout,
    kit: PixiKit,
    isGM: boolean,
  ): void {
    if (!this.badgesVisible || !isGM) {
      this.clearBadges();
      return;
    }
    if (!this.badgeContainer) {
      const c = new kit.Container({ label: 'atlas-hex-tile-badges', zIndex: TILE_BADGE_Z_INDEX });
      c.zIndex = TILE_BADGE_Z_INDEX;
      c.eventMode = 'none';
      c.interactiveChildren = false;
      this.handle.viewport.addChild(c);
      this.handle.viewport.sortChildren?.();
      this.badgeContainer = c;
    }

    const fogOn = this.store.isFogEnabled(scopeKey);
    const revealed = this.store.getRevealedSet(scopeKey);
    const diameter = layout.size * TILE_BADGE_RADIUS * 2;
    const wanted = new Set<string>();
    for (const tile of tiles) {
      if (fogOn && !revealed[tile.id]) continue;
      const back = this.getTileBackPath(tile);
      // A shared default back would put the same badge on every tile of the map.
      if (!back || (!tile.backImagePath && isSharedTileBack(back))) continue;
      const imagePath = tile.faceDown === true ? tile.imagePath : back;
      const texture = this.getBadgeTexture(imagePath, kit);
      if (!texture) continue;

      wanted.add(tile.id);
      const center = tileBadgeCenter(layout, tile, tile.span ?? DEFAULT_TILE_SPAN);
      const existing = this.badges.get(tile.id);
      let sprite: PixiSprite;
      if (existing) {
        sprite = existing.sprite;
        if (sprite.texture !== texture) sprite.texture = texture;
      } else {
        sprite = new kit.Sprite(texture);
        sprite.anchor.set(0.5, 0.5);
        this.badgeContainer.addChild(sprite);
      }
      this.badges.set(tile.id, { sprite, imagePath, tile, center });
      sprite.position.set(center.x, center.y);
      sprite.width = diameter;
      sprite.height = diameter;
    }

    for (const id of Array.from(this.badges.keys())) {
      if (!wanted.has(id)) this.removeBadge(id);
    }
  }

  private getBadgeTexture(imagePath: string, kit: PixiKit): PixiTexture | null {
    const cached = this.badgeTextures.get(imagePath);
    if (cached) return cached;
    const canvas = this.badgeCanvases.get(imagePath);
    if (!canvas) {
      this.ensureTexture(imagePath, kit);
      return null;
    }
    const texture = kit.textureFromCanvas(canvas);
    this.badgeTextures.set(imagePath, texture);
    return texture;
  }

  private removeBadge(id: string): void {
    const badge = this.badges.get(id);
    if (!badge) return;
    this.badgeContainer?.removeChild(badge.sprite);
    badge.sprite.destroy();
    this.badges.delete(id);
  }

  private clearBadges(): void {
    for (const id of Array.from(this.badges.keys())) this.removeBadge(id);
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

    for (const patch of [...tiles, ...this.bareCells(scopeKey, layout)]) {
      const key = axialKey(patch);
      if (revealed[key] || wanted.has(key)) continue;
      wanted.add(key);

      const variant = fogVariantIndex(patch.q, patch.r, this.fogTextures.length);
      const texture = this.fogTextures[variant] ?? this.fogTextures[0]!;
      let entry = this.fogSprites.get(key);
      if (!entry) {
        const sprite = new kit.Sprite(texture);
        sprite.anchor.set(0.5, 0.5);
        entry = { sprite, variant };
        this.fogSprites.set(key, entry);
        this.fogContainer.addChild(sprite);
      } else if (entry.variant !== variant || entry.sprite.texture !== texture) {
        entry.sprite.texture = texture;
        entry.variant = variant;
      }

      const span = clampSpan(patch.span ?? DEFAULT_TILE_SPAN);
      const center = tileFootprintCenter(layout, { q: patch.q, r: patch.r }, span);
      const dims = tileFootprintSpriteSize(layout, texture.width, texture.height, fogScale, span);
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

  /** The cells with no tile that the fog covers too: all of the map, and any road or river off it. */
  private bareCells(scopeKey: string, layout: HexLayout): Array<AxialCoord & { readonly span?: number }> {
    if (!this.store.isBareGroundFogged(scopeKey)) return [];
    const rect = this.handle.getMapRect();
    return [
      ...(rect ? cellsCoveringMapRect(layout, rect) : []),
      ...this.store.getPaths(scopeKey, 'road').map(({ q, r }) => ({ q, r })),
      ...this.store.getPaths(scopeKey, 'river').map(({ q, r }) => ({ q, r })),
    ].filter((cell) => !this.store.isCellCovered(scopeKey, axialKey(cell), layout.orientation));
  }

  /** Forgets the fog textures, so the next sync decodes the fog folder again. */
  reloadFog(): void {
    this.fogSource = null;
    this.sync();
  }

  /** Invalidates cached vault image lookup & modified tile/back textures, then re-syncs. */
  reloadTileAssets(changedPath?: string, oldPath?: string): void {
    this.vaultPathLookup = null;
    const stalePaths = [changedPath, oldPath].filter((p): p is string => Boolean(p));
    let clearedSprite = false;
    for (const p of stalePaths) {
      this.missing.delete(p);
      if (!this.textures.has(p)) continue;
      for (const [id, entry] of this.sprites) {
        if (entry.frontImagePath === p || entry.backImagePath === p) {
          this.activeFlips.delete(id);
          this.container?.removeChild(entry.sprite);
          entry.sprite.destroy();
          if (entry.peekSprite) {
            this.container?.removeChild(entry.peekSprite);
            entry.peekSprite.destroy();
          }
          this.sprites.delete(id);
          clearedSprite = true;
        }
      }
      for (const [id, badge] of Array.from(this.badges.entries())) {
        if (badge.imagePath === p) this.removeBadge(id);
      }
      this.badgeTextures.get(p)?.destroy(true);
      this.badgeTextures.delete(p);
      this.badgeCanvases.delete(p);
      const tex = this.textures.get(p);
      this.textures.delete(p);
      tex?.destroy(true);
    }
    if (clearedSprite || stalePaths.length > 0) {
      this.sync();
    }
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
    layout: HexLayout,
    kit: PixiKit,
    isGM: boolean,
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
      const coveringTile = this.store.findTileAtCell(scopeKey, cell, layout.orientation);
      // A road over a face-down tile would tell the players what is on its other side.
      if (!isGM && coveringTile?.faceDown === true) continue;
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
        renderScale = coveringTile?.scale ?? fallbackScale;
      }
      const dims = hexTileSpriteSize(layout, texInfo.texture.width, texInfo.texture.height, renderScale);
      let z = hexLayerZIndex(center, sublayer);
      if (coveringTile && (coveringTile.span ?? DEFAULT_TILE_SPAN) > 1) {
        const tileCenter = tileFootprintCenter(layout, coveringTile, coveringTile.span ?? DEFAULT_TILE_SPAN);
        z = Math.max(z, hexLayerZIndex(tileCenter, sublayer));
      }
      entry.sprite.position.set(center.x, center.y);
      entry.sprite.width = dims.width;
      entry.sprite.height = dims.height;
      entry.sprite.zIndex = z;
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
    // The built-in clouds cover the map until the images are read, so nothing shows in between.
    if (this.fogTextures.length === 0) this.fogTextures = this.drawBuiltInFogTextures(kit);
    this.fogLoadingSource = source;
    void Promise.all(paths.map((path) => decodeVaultImageToCanvas(this.app, path).catch(() => null)))
      .then((decoded) => {
        if (this.destroyed || this.fogLoadingSource !== source) return;
        const canvases = decoded.filter((c): c is HTMLCanvasElement => c !== null);
        this.replaceFogTextures(canvases.length > 0
          ? canvases.map((c) => kit.textureFromCanvas(c))
          : this.drawBuiltInFogTextures(kit));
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

  private drawBuiltInFogTextures(kit: PixiKit): PixiTexture[] {
    return Array.from({ length: BUILT_IN_FOG_VARIANTS }, (_, i) => drawBuiltInFog(i))
      .filter((c): c is HTMLCanvasElement => c !== null)
      .map((c) => kit.textureFromCanvas(c));
  }

  private replaceFogTextures(next: PixiTexture[]): void {
    const old = this.fogTextures;
    this.clearFogSprites();
    this.fogTextures = next;
    for (const tex of old) tex.destroy(true);
  }

  private getVaultPathLookup(): Map<string, string> {
    if (!this.vaultPathLookup) {
      this.vaultPathLookup = buildPathLookup(listVaultImagePaths(this.app));
    }
    return this.vaultPathLookup;
  }

  private getBuiltInCardBackTexture(orientation: GridOrientation, kit: PixiKit): PixiTexture | null {
    const cached = this.builtInCardBackTextures.get(orientation);
    if (cached) return cached;
    const canvas = drawBuiltInCardBack(orientation);
    if (!canvas) return null;
    const tex = kit.textureFromCanvas(canvas);
    this.builtInCardBackTextures.set(orientation, tex);
    return tex;
  }

  /** The GM's stand-in for a missing back image, so an unfinished tile is easy to spot. */
  private getEmptyBackTexture(orientation: GridOrientation, kit: PixiKit): PixiTexture | null {
    const cached = this.emptyBackTextures.get(orientation);
    if (cached) return cached;
    const canvas = drawEmptyTileBack(orientation);
    if (!canvas) return null;
    const tex = kit.textureFromCanvas(canvas);
    this.emptyBackTextures.set(orientation, tex);
    return tex;
  }

  /** The image's texture, a stand-in when there is no such image, or `null` while it is being read. */
  private getTileTexture(imagePath: string, orientation: GridOrientation, kit: PixiKit): PixiTexture | null {
    const texture = this.textures.get(imagePath);
    if (texture) return texture;
    if (!this.missing.has(imagePath)) {
      this.ensureTexture(imagePath, kit);
      return null;
    }
    const cached = this.missingTextures.get(orientation);
    if (cached) return cached;
    const canvas = drawMissingTile(orientation);
    if (!canvas) return null;
    const standIn = kit.textureFromCanvas(canvas);
    this.missingTextures.set(orientation, standIn);
    return standIn;
  }

  private resolveBackTexture(
    backPath: string | null,
    orientation: GridOrientation,
    kit: PixiKit,
    isGM: boolean,
  ): PixiTexture | null {
    if (backPath) {
      const cached = this.textures.get(backPath);
      if (cached) return cached;
      this.ensureTexture(backPath, kit);
    } else if (isGM) {
      return this.getEmptyBackTexture(orientation, kit);
    }
    return this.getBuiltInCardBackTexture(orientation, kit);
  }

  private syncTile(
    tile: HexTile,
    layout: HexLayout,
    kit: PixiKit,
    isGM: boolean,
    gmPeek: boolean,
    pathLookup: ReadonlyMap<string, string>,
  ): void {
    const frontTexture = this.getTileTexture(tile.imagePath, layout.orientation, kit);
    if (!frontTexture) return;

    const span = clampSpan(tile.span ?? DEFAULT_TILE_SPAN);
    const wantFaceDown = tile.faceDown === true;
    const backPath = resolveTileBackPath(tile.imagePath, pathLookup, tile.backImagePath);
    const backTexture = (wantFaceDown || this.activeFlips.has(tile.id))
      ? this.resolveBackTexture(backPath, layout.orientation, kit, isGM)
      : (backPath ? (this.textures.get(backPath) ?? null) : null);

    const center = tileFootprintCenter(layout, { q: tile.q, r: tile.r }, span);
    const frontDims = tileFootprintSpriteSize(layout, frontTexture.width, frontTexture.height, tile.scale, span);
    const backDims = backTexture
      ? tileFootprintSpriteSize(layout, backTexture.width, backTexture.height, tile.scale, span)
      : frontDims;
    const zIndex = hexLayerZIndex(center, 0);

    // A tile with no back yet keeps its plain blank look: no front showing through.
    const peek = gmPeek && backPath !== null;

    let entry = this.sprites.get(tile.id);
    if (!entry) {
      const sprite = new kit.Sprite(frontTexture);
      sprite.anchor.set(0.5, 0.5);
      entry = {
        sprite,
        peekSprite: null,
        frontImagePath: tile.imagePath,
        backImagePath: backPath,
        lastFaceDown: wantFaceDown,
        frontDims,
        backDims,
        center,
        zIndex,
      };
      this.sprites.set(tile.id, entry);
      this.container!.addChild(sprite);
    } else {
      // Another tile moved onto this cell: show it as it is, with no turning-over animation.
      if (entry.frontImagePath !== tile.imagePath) entry.lastFaceDown = wantFaceDown;
      entry.frontImagePath = tile.imagePath;
      entry.backImagePath = backPath;
      entry.frontDims = frontDims;
      entry.backDims = backDims;
      entry.center = center;
      entry.zIndex = zIndex;

      if (entry.lastFaceDown !== wantFaceDown) {
        const fromFaceDown = entry.lastFaceDown;
        entry.lastFaceDown = wantFaceDown;
        this.activeFlips.set(tile.id, {
          tileId: tile.id,
          startTime: performance.now(),
          durationMs: FLIP_ANIMATION_MS,
          fromFaceDown,
          toFaceDown: wantFaceDown,
        });
        this.scheduleFlipFrame();
      }
    }

    const anim = this.activeFlips.get(tile.id);
    if (anim) {
      const t = Math.min(1, Math.max(0, (performance.now() - anim.startTime) / anim.durationMs));
      const displayFaceDown = t < 0.5 ? anim.fromFaceDown : anim.toFaceDown;
      const scaleXFactor = Math.max(0.001, Math.abs(Math.cos(t * Math.PI)));
      this.applyTileVisualState(entry, frontTexture, backTexture, displayFaceDown, peek, scaleXFactor, kit);
    } else {
      this.applyTileVisualState(entry, frontTexture, backTexture, wantFaceDown, peek, 1, kit);
    }
  }

  private applyTileVisualState(
    entry: TileSpriteEntry,
    frontTexture: PixiTexture,
    backTexture: PixiTexture | null,
    displayFaceDown: boolean,
    gmPeek: boolean,
    scaleXFactor: number,
    kit: PixiKit,
  ): void {
    const showOpaqueBack = displayFaceDown && !gmPeek;
    const mainTexture = showOpaqueBack ? (backTexture ?? frontTexture) : frontTexture;
    const mainDims = showOpaqueBack && backTexture ? entry.backDims : entry.frontDims;

    if (entry.sprite.texture !== mainTexture) {
      entry.sprite.texture = mainTexture;
    }
    entry.sprite.position.set(entry.center.x, entry.center.y);
    entry.sprite.width = mainDims.width * scaleXFactor;
    entry.sprite.height = mainDims.height;
    entry.sprite.alpha = 1;
    entry.sprite.zIndex = entry.zIndex;

    if (displayFaceDown && gmPeek && this.container) {
      const overlayTex = backTexture ?? frontTexture;
      const overlayDims = backTexture ? entry.backDims : entry.frontDims;
      if (!entry.peekSprite) {
        const peek = new kit.Sprite(overlayTex);
        peek.anchor.set(0.5, 0.5);
        entry.peekSprite = peek;
        this.container.addChild(peek);
      } else if (entry.peekSprite.texture !== overlayTex) {
        entry.peekSprite.texture = overlayTex;
      }
      entry.peekSprite.visible = true;
      entry.peekSprite.position.set(entry.center.x, entry.center.y);
      entry.peekSprite.width = overlayDims.width * scaleXFactor;
      entry.peekSprite.height = overlayDims.height;
      entry.peekSprite.alpha = GM_PEEK_BACK_ALPHA;
      entry.peekSprite.zIndex = entry.zIndex + 0.5;
    } else if (entry.peekSprite) {
      entry.peekSprite.visible = false;
    }
  }

  private scheduleFlipFrame(): void {
    if (this.flipRafId !== null || this.destroyed) return;
    this.flipRafId = this.handle.win.requestAnimationFrame((now) => {
      this.flipRafId = null;
      this.stepFlipAnimations(now);
    });
  }

  private stepFlipAnimations(now: number): void {
    if (this.destroyed || this.activeFlips.size === 0) return;
    const snap = this.handle.readState();
    const kit = this.kit;
    if (!snap.layout || !kit || !this.container) {
      this.activeFlips.clear();
      return;
    }
    const isGM = snap.isGMView && !snap.isPlayerView;
    const gmPeek = isGM && this.store.getPreferences().gmFlipPeek !== false;
    let zDirty = false;

    for (const [id, anim] of Array.from(this.activeFlips.entries())) {
      const entry = this.sprites.get(id);
      if (!entry) {
        this.activeFlips.delete(id);
        continue;
      }
      const frontTex = this.getTileTexture(entry.frontImagePath, snap.layout.orientation, kit);
      if (!frontTex) {
        this.activeFlips.delete(id);
        continue;
      }
      const backTex = this.resolveBackTexture(entry.backImagePath, snap.layout.orientation, kit, isGM);
      const t = Math.min(1, Math.max(0, (now - anim.startTime) / anim.durationMs));
      const finished = t >= 1;
      const displayFaceDown = t < 0.5 ? anim.fromFaceDown : anim.toFaceDown;
      const scaleXFactor = finished ? 1 : Math.max(0.001, Math.abs(Math.cos(t * Math.PI)));
      const hadPeek = entry.peekSprite !== null;
      const peek = gmPeek && entry.backImagePath !== null;
      this.applyTileVisualState(entry, frontTex, backTex, displayFaceDown, peek, scaleXFactor, kit);
      if (!hadPeek && entry.peekSprite !== null) zDirty = true;
      if (finished) this.activeFlips.delete(id);
    }

    if (zDirty) this.container.sortChildren?.();
    if (this.activeFlips.size > 0) {
      this.scheduleFlipFrame();
    }
  }

  private cancelFlipAnimations(): void {
    if (this.flipRafId !== null) {
      this.handle.win.cancelAnimationFrame(this.flipRafId);
      this.flipRafId = null;
    }
    this.activeFlips.clear();
  }

  private ensureTexture(imagePath: string, kit: PixiKit): void {
    if (this.loading.has(imagePath) || this.textures.has(imagePath) || this.missing.has(imagePath)) return;
    this.loading.add(imagePath);
    void decodeVaultImageToCanvas(this.app, imagePath)
      .then((canvas) => {
        if (this.destroyed) return;
        if (!canvas) {
          this.missing.add(imagePath);
          this.sync();
          return;
        }
        const badge = drawTileBadge(canvas);
        if (badge) this.badgeCanvases.set(imagePath, badge);
        const texture = kit.textureFromCanvas(canvas);
        this.textures.set(imagePath, texture);
        this.sync();
      })
      .catch((err: unknown) => {
        console.warn(`[hex-tiles-for-atlas] Failed to decode ${imagePath}:`, err);
        if (this.destroyed || this.textures.has(imagePath)) return;
        this.missing.add(imagePath);
        this.sync();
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
    const span = this.hovered.span;
    const key = `${layout.orientation}:${Math.round(layout.size * 10)}:${kind}:${span}`;

    if (!this.previewSprite || this.previewKey !== key) {
      const built = this.buildHoverTexture(kit, layout, kind, span);
      if (!built) return;
      if (this.previewSprite) {
        const oldTex = this.previewSprite.texture;
        this.previewSprite.texture = built.texture;
        oldTex.destroy(true);
      } else {
        const sp = new kit.Sprite(built.texture);
        sp.anchor.set(0.5, 0.5);
        sp.zIndex = HEX_TILE_PREVIEW_Z_INDEX;
        sp.eventMode = 'none';
        this.handle.viewport.addChild(sp);
        this.handle.viewport.sortChildren?.();
        this.previewSprite = sp;
      }
      this.previewDims = { width: built.worldWidth, height: built.worldHeight };
      this.previewKey = key;
    }

    const center = tileFootprintCenter(layout, this.hovered.hex, span);
    this.previewSprite.position.set(center.x, center.y);
    this.previewSprite.width = this.previewDims.width;
    this.previewSprite.height = this.previewDims.height;
    this.previewSprite.visible = true;
  }

  private buildHoverTexture(
    kit: PixiKit,
    layout: HexLayout,
    kind: HoverKind,
    span: number,
  ): { texture: PixiTexture; worldWidth: number; worldHeight: number } | null {
    const anchor: AxialCoord = { q: 0, r: 0 };
    const center = tileFootprintCenter(layout, anchor, span);
    const verts = tileFootprintOutline(layout, anchor, span);
    if (verts.length === 0) return null;

    let maxDx = 0;
    let maxDy = 0;
    for (const v of verts) {
      maxDx = Math.max(maxDx, Math.abs(v.x - center.x));
      maxDy = Math.max(maxDy, Math.abs(v.y - center.y));
    }
    const strokeWorld = Math.max(2, layout.size * 0.045);
    const padWorld = strokeWorld;
    const worldWidth = Math.max(1, (maxDx + padWorld) * 2);
    const worldHeight = Math.max(1, (maxDy + padWorld) * 2);
    const res = Math.min(2, 1024 / Math.max(worldWidth, worldHeight));
    const w = Math.max(16, Math.ceil(worldWidth * res));
    const h = Math.max(16, Math.ceil(worldHeight * res));
    const canvas = createEl('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const cx = w / 2;
    const cy = h / 2;
    const strokePx = strokeWorld * res;

    ctx.beginPath();
    verts.forEach((v, idx) => {
      const px = cx + (v.x - center.x) * res;
      const py = cy + (v.y - center.y) * res;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();

    const accent = getComputedStyle(this.handle.containerEl.ownerDocument.body).getPropertyValue('--interactive-accent').trim() || '#7c3aed';
    const colors: Record<HoverKind, { stroke: string; fill: string }> = {
      paint: { stroke: accent, fill: 'rgba(124, 58, 237, 0.18)' },
      fill: { stroke: accent, fill: 'rgba(124, 58, 237, 0.18)' },
      road: { stroke: '#d97706', fill: 'rgba(217, 119, 6, 0.22)' },
      river: { stroke: '#0ea5e9', fill: 'rgba(14, 165, 233, 0.22)' },
      erase: { stroke: '#ef4444', fill: 'rgba(239, 68, 68, 0.24)' },
      reveal: { stroke: '#22c55e', fill: 'rgba(34, 197, 94, 0.22)' },
      hide: { stroke: '#f59e0b', fill: 'rgba(245, 158, 11, 0.24)' },
      select: { stroke: '#ffffff', fill: 'rgba(255, 255, 255, 0.08)' },
    };
    ctx.fillStyle = colors[kind].fill;
    ctx.fill();
    ctx.lineWidth = strokePx;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = colors[kind].stroke;
    ctx.stroke();

    return { texture: kit.textureFromCanvas(canvas), worldWidth, worldHeight };
  }

  private clearSprites(): void {
    this.cancelFlipAnimations();
    if (!this.container) return;
    for (const entry of this.sprites.values()) {
      this.container.removeChild(entry.sprite);
      entry.sprite.destroy();
      if (entry.peekSprite) {
        this.container.removeChild(entry.peekSprite);
        entry.peekSprite.destroy();
      }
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
    this.clearBadges();
    if (this.badgeContainer) {
      this.badgeContainer.parent?.removeChild(this.badgeContainer);
      this.badgeContainer.destroy({ children: true });
      this.badgeContainer = null;
    }
    for (const tex of this.badgeTextures.values()) tex.destroy(true);
    this.badgeTextures.clear();
    this.badgeCanvases.clear();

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
    for (const tex of this.builtInCardBackTextures.values()) tex.destroy(true);
    this.builtInCardBackTextures.clear();
    for (const tex of this.emptyBackTextures.values()) tex.destroy(true);
    this.emptyBackTextures.clear();
    for (const tex of this.missingTextures.values()) tex.destroy(true);
    this.missingTextures.clear();
    this.vaultPathLookup = null;
    for (const tex of this.fogTextures) tex.destroy(true);
    this.fogTextures = [];
    this.fogSource = null;
    this.loading.clear();
  }
}

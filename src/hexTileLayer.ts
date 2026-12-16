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
  hexCellExtent,
  hexTileSpriteSize,
  hexTileZIndex,
  hexVertices,
} from './hexGeometry';
import { sceneLevelKey, type HexTileStore } from './tileStore';
import type { AxialCoord, HexLayout, HexTile } from './types';

/** Sits above mapImage (-2) and liquids (-1), below drawings (-0.5), grid, tokens, lighting & fog. */
const HEX_TILES_Z_INDEX = -0.6;
/** Cloud fog of war: above hex tiles, grid, tokens & weather (85), below lighting (90) & Atlas fog (1000). */
const HEX_FOG_Z_INDEX = 86;
/** Hover outline for the brush: above lighting (90), below selection/fog. */
const HEX_TILE_PREVIEW_Z_INDEX = 92.5;

export type HoverKind = 'paint' | 'erase' | 'reveal' | 'hide';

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
  private readonly textures = new Map<string, PixiTexture>();
  private readonly loading = new Set<string>();
  /** One texture per fog variant; empty until `fogSource`'s images are decoded. */
  private fogTextures: PixiTexture[] = [];
  /** The fog folder and image paths `fogTextures` were made from. */
  private fogSource: string | null = null;
  private fogLoadingSource: string | null = null;
  private hovered: { hex: AxialCoord; kind: HoverKind } | null = null;
  private destroyed = false;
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
      this.clearFogSprites();
      return;
    }

    const kit = this.ensureContainers();
    if (!kit || !this.container || !this.fogContainer) return;

    const scopeKey = sceneLevelKey(snap.mapPath, snap.viewedLevel);
    const tiles = this.store.getTiles(scopeKey);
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
          canvases = Array.from({ length: BUILT_IN_FOG_VARIANTS }, (_, i) => drawBuiltInFog(activeDocument, i))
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
    entry.sprite.zIndex = hexTileZIndex(center);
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
    const canvas = document.createElement('canvas');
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

    const accent = getComputedStyle(document.body).getPropertyValue('--interactive-accent').trim() || '#7c3aed';
    const colors: Record<HoverKind, { stroke: string; fill: string }> = {
      paint: { stroke: accent, fill: 'rgba(124, 58, 237, 0.18)' },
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
    this.clearSprites();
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

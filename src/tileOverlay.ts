import { setIcon, TFile, type App } from 'obsidian';
import { readMapView, type AtlasViewHandle } from './atlasBridge';
import {
  axialKey,
  HEX_TILE_SCALE_RANGE,
  RESIZE_CORNERS,
  resizeHandlePoint,
  spanLabel,
  tileFootprintBounds,
  tileFootprintOutline,
  type ResizeCorner,
} from './hexGeometry';
import type { TileSelection } from './hexTileController';
import type { HexTileLayer } from './hexTileLayer';
import {
  collectVaultFolders,
  createEmptyThumb,
  createThumb,
  folderOf,
  imageName,
  renderImagePicker,
} from './imagePicker';
import { keepFocus } from './keepFocus';
import { placePanel, type ScreenRect } from './panelPlacement';
import { isTileBackFolderPath } from './tileBackAssets';
import { sceneLevelKey, type HexTileStore, type ScopeSnapshot } from './tileStore';
import type { AxialCoord, HexTile, Point, ToolPreferences } from './types';

type TileSide = 'front' | 'back';

/** How close to a handle a press counts, in pixels: less on small cells, which must stay clickable. */
const HANDLE_REACH = { min: 8, max: 16, perCell: 0.3 } as const;

/** What the overlay needs from the toolbar. */
export interface OverlayToolbar {
  isActive(): boolean;
  getPrefs(): Readonly<ToolPreferences>;
  /** The parts of the toolbar on screen now, in client pixels, for the panel to stay clear of. */
  getScreenRects(): readonly DOMRect[];
  onStateChange(listener: () => void): () => void;
  setTileSelected(selected: boolean): void;
  /** Art size for tiles painted from now on. */
  setArtScale(scale: number): void;
}

/**
 * The selected tile's own controls, drawn over the map: its outline, corner handles and size,
 * and the panel beside it with its two sides, art size, fog and erase.
 */
export class TileOverlay implements TileSelection {
  private readonly host: HTMLElement;
  private readonly marksEl: HTMLDivElement;
  private readonly outlines: SVGPolygonElement[] = [];
  private readonly handleEls: HTMLDivElement[] = [];
  private readonly sizeEl: HTMLDivElement;
  private readonly panelRoot: HTMLDivElement;
  private readonly panelEl: HTMLDivElement;
  private readonly unsubs: Array<() => void> = [];

  private selected: { readonly scopeKey: string; readonly key: string } | null = null;
  private dragging: 'move' | 'resize' | null = null;
  private picker: TileSide | null = null;
  private pickerFolder: string | null = null;
  private pickerQuery = '';
  private scaleOpen = false;
  /** The scene as it was before the art size slider was touched. */
  private scaleBase: ScopeSnapshot | null = null;
  private scaleInput: HTMLInputElement | null = null;
  private scaleText: HTMLElement | null = null;

  private lastMode: ToolPreferences['mode'];
  private panelContent = '';
  private lastPlacement = '';
  private frame: number | null = null;

  constructor(
    private readonly app: App,
    private readonly handle: AtlasViewHandle,
    private readonly store: HexTileStore,
    private readonly layer: HexTileLayer,
    private readonly toolbar: OverlayToolbar,
  ) {
    this.host = handle.containerEl.querySelector<HTMLElement>('.view-content') ?? handle.containerEl;
    this.lastMode = toolbar.getPrefs().mode;

    this.marksEl = this.host.createDiv({ cls: 'aht-marks', attr: { 'aria-hidden': 'true' } });
    const svg = this.marksEl.createSvg('svg', { cls: 'aht-marks-svg' });
    for (const cls of ['aht-outline-halo', 'aht-outline']) {
      this.outlines.push(svg.createSvg('polygon', { cls }));
    }
    for (let i = 0; i < RESIZE_CORNERS.length; i++) {
      this.handleEls.push(this.marksEl.createDiv({ cls: 'aht-handle' }));
    }
    this.sizeEl = this.marksEl.createDiv({ cls: 'aht-size' });

    this.panelRoot = this.host.createDiv({ cls: 'aht-root aht-overlay' });
    this.panelEl = this.panelRoot.createDiv({
      cls: 'aht-popover aht-tile-panel',
      attr: { role: 'group', 'aria-label': 'Selected tile' },
    });

    this.unsubs.push(
      store.subscribe(() => this.refresh()),
      handle.subscribe(() => this.refresh()),
      toolbar.onStateChange(() => this.handleToolbarChange()),
    );
    this.handleToolbarChange();
  }

  // ---- TileSelection

  getSelected(): HexTile | null {
    const { selected } = this;
    if (!selected || selected.scopeKey !== this.currentScopeKey()) return null;
    return this.store.getTileRecord(selected.scopeKey)[selected.key] ?? null;
  }

  select(anchor: AxialCoord | null): void {
    const scopeKey = this.currentScopeKey();
    const next = anchor && scopeKey ? { scopeKey, key: axialKey(anchor) } : null;
    const same = next?.key === this.selected?.key && next?.scopeKey === this.selected?.scopeKey;
    this.selected = next;
    if (!same && !this.dragging) this.closeSections();
    this.refresh();
  }

  hitHandle(clientX: number, clientY: number): ResizeCorner | null {
    const tile = this.visibleTile();
    const { layout } = this.handle.readState();
    const view = readMapView(this.handle.viewport);
    if (!tile || !layout || !view) return null;
    const canvas = this.handle.canvas.getBoundingClientRect();
    const reach = Math.min(
      HANDLE_REACH.max,
      Math.max(HANDLE_REACH.min, layout.size * view.scale * HANDLE_REACH.perCell),
    );
    let best: ResizeCorner | null = null;
    let bestDistance = reach;
    for (const corner of RESIZE_CORNERS) {
      const p = resizeHandlePoint(layout, { q: tile.q, r: tile.r, span: tile.span ?? 1 }, corner);
      const distance = Math.hypot(
        clientX - canvas.left - (p.x * view.scale + view.x),
        clientY - canvas.top - (p.y * view.scale + view.y),
      );
      if (distance <= bestDistance) {
        best = corner;
        bestDistance = distance;
      }
    }
    return best;
  }

  setDragging(kind: 'move' | 'resize' | null): void {
    if (this.dragging === kind) return;
    this.dragging = kind;
    this.refresh();
  }

  /** Escape: closes an open part of the panel, else lets go of the tile. False with nothing to do. */
  handleEscape(): boolean {
    if (this.picker || this.scaleOpen) {
      this.closeSections();
      this.refresh();
      return true;
    }
    if (!this.getSelected()) return false;
    this.select(null);
    return true;
  }

  // ---- Drawing

  private currentScopeKey(): string | null {
    const snap = this.handle.readState();
    return snap.mapPath ? sceneLevelKey(snap.mapPath, snap.viewedLevel) : null;
  }

  private closeSections(): void {
    this.picker = null;
    this.pickerFolder = null;
    this.pickerQuery = '';
    this.scaleOpen = false;
  }

  private handleToolbarChange(): void {
    const { mode } = this.toolbar.getPrefs();
    const active = this.toolbar.isActive();
    this.layer.setBadgesVisible(active);
    if (!active || (mode !== this.lastMode && mode !== 'select')) {
      this.selected = null;
      this.closeSections();
    }
    this.lastMode = mode;
    this.refresh();
  }

  private visibleTile(): HexTile | null {
    return this.toolbar.isActive() ? this.getSelected() : null;
  }

  refresh(): void {
    const tile = this.visibleTile();
    // The tile was erased, undone, or is on another map: let go of it.
    if (!tile && this.selected && !this.dragging) {
      this.selected = null;
      this.closeSections();
    }
    const panelShown = tile !== null && !this.dragging && this.toolbar.getPrefs().mode === 'select';
    this.marksEl.toggleClass('is-visible', tile !== null);
    this.marksEl.toggleClass('is-moving', this.dragging === 'move');
    this.panelEl.toggleClass('is-open', panelShown);
    this.toolbar.setTileSelected(tile !== null && this.toolbar.getPrefs().mode === 'select');

    if (tile && panelShown) this.renderPanel(tile);
    this.lastPlacement = '';
    if (tile) {
      this.place();
      this.follow();
    }
  }

  /** Keeps the overlay on its tile while the map pans and zooms. */
  private follow(): void {
    if (this.frame !== null) return;
    const tick = (): void => {
      this.frame = null;
      if (!this.visibleTile()) return;
      this.place();
      this.frame = this.handle.win.requestAnimationFrame(tick);
    };
    this.frame = this.handle.win.requestAnimationFrame(tick);
  }

  private place(): void {
    const tile = this.visibleTile();
    const { layout } = this.handle.readState();
    const view = readMapView(this.handle.viewport);
    if (!tile || !layout || !view) return;

    const host = this.host.getBoundingClientRect();
    const canvas = this.handle.canvas.getBoundingClientRect();
    const avoid: ScreenRect[] = this.toolbar.getScreenRects().map((rect) => ({
      left: rect.left - host.left,
      top: rect.top - host.top,
      width: rect.width,
      height: rect.height,
    }));
    const panel = { width: this.panelEl.offsetWidth, height: this.panelEl.offsetHeight };
    const offsetX = canvas.left - host.left + view.x;
    const offsetY = canvas.top - host.top + view.y;
    const placement = JSON.stringify([offsetX, offsetY, view.scale, host.width, host.height, avoid, panel]);
    if (placement === this.lastPlacement) return;
    this.lastPlacement = placement;

    const toScreen = (p: Point): Point => ({ x: p.x * view.scale + offsetX, y: p.y * view.scale + offsetY });
    const span = tile.span ?? 1;
    const points = tileFootprintOutline(layout, tile, span)
      .map(toScreen)
      .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(' ');
    for (const outline of this.outlines) outline.setAttribute('points', points);
    RESIZE_CORNERS.forEach((corner, i) => {
      const p = toScreen(resizeHandlePoint(layout, { q: tile.q, r: tile.r, span }, corner));
      this.handleEls[i]!.setCssProps({ '--aht-x': `${p.x}px`, '--aht-y': `${p.y}px` });
    });

    const bounds = tileFootprintBounds(layout, tile, span);
    const corner = toScreen(bounds);
    const box: ScreenRect = {
      left: corner.x,
      top: corner.y,
      width: bounds.width * view.scale,
      height: bounds.height * view.scale,
    };
    this.sizeEl.textContent = spanLabel(span, layout.orientation);
    this.sizeEl.setCssProps({ '--aht-x': `${box.left + box.width / 2}px`, '--aht-y': `${box.top - 20}px` });

    const onScreen = box.left < host.width
      && box.top < host.height
      && box.left + box.width > 0
      && box.top + box.height > 0;
    this.panelEl.toggleClass('is-offscreen', !onScreen);
    const spot = placePanel(box, panel, host, avoid);
    this.panelEl.setCssProps({ '--aht-x': `${Math.round(spot.left)}px`, '--aht-y': `${Math.round(spot.top)}px` });
  }

  // ---- Panel

  private isFogged(scopeKey: string, tile: HexTile): boolean {
    return this.store.isFogEnabled(scopeKey) && !this.store.getRevealedSet(scopeKey)[tile.id];
  }

  private urlFor(path: string): string | null {
    const file = this.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? this.app.vault.getResourcePath(file) : null;
  }

  private renderPanel(tile: HexTile): void {
    const scopeKey = this.currentScopeKey();
    if (!scopeKey) return;
    if (this.scaleInput && !this.scaleBase) this.scaleInput.value = String(tile.scale);
    this.scaleText?.setText(`${tile.scale.toFixed(2)}×`);

    const backPath = this.layer.getTileBackPath(tile);
    const fogged = this.isFogged(scopeKey, tile);
    const others = this.store.getTiles(scopeKey).filter((other) =>
      other.id !== tile.id
      && other.imagePath === tile.imagePath
      && (other.backImagePath ?? '') !== (tile.backImagePath ?? '')).length;
    // Rebuilding would drop the slider being dragged and the search being typed.
    const content = JSON.stringify([
      scopeKey, tile.id, tile.imagePath, tile.backImagePath, backPath, tile.faceDown === true,
      fogged, others, this.picker, this.pickerFolder, this.scaleOpen,
    ]);
    if (content === this.panelContent && this.panelEl.childElementCount > 0) return;
    this.panelContent = content;

    keepFocus(this.panelEl, () => this.fillPanel(scopeKey, tile, backPath, fogged, others));
  }

  private fillPanel(scopeKey: string, tile: HexTile, backPath: string | null, fogged: boolean, others: number): void {
    const scrollTop = this.panelEl.querySelector('.aht-grid')?.scrollTop ?? 0;
    this.scaleInput = null;
    this.scaleText = null;
    this.panelEl.replaceChildren();

    const row = this.panelEl.createDiv({ cls: 'aht-tile-row' });
    const faceDown = tile.faceDown === true;
    this.addSide(row, 'front', this.urlFor(tile.imagePath), faceDown ? 'Change…' : 'Showing');
    const turn = this.addButton(row, 'turn', 'repeat', 'Turn over', 'aht-turn-btn');
    turn.addEventListener('click', () => this.turnOver());
    const backUrl = backPath ? this.urlFor(backPath) : null;
    this.addSide(row, 'back', backUrl, faceDown ? 'Showing' : backUrl ? 'Change…' : 'Add image');
    row.createDiv({ cls: 'aht-tile-divider' });

    const actions = row.createDiv({ cls: 'aht-tile-actions' });
    const size = this.addButton(actions, 'size', 'maximize-2', 'Art size', 'aht-row-btn');
    size.toggleClass('is-open', this.scaleOpen);
    size.setAttribute('aria-expanded', String(this.scaleOpen));
    size.addEventListener('click', () => {
      this.scaleOpen = !this.scaleOpen;
      this.picker = null;
      this.refresh();
    });
    const fog = this.addButton(actions, 'fog', 'cloud', 'Fog', 'aht-row-btn');
    fog.toggleClass('is-fogged', fogged);
    fog.setAttribute('aria-pressed', String(fogged));
    fog.setAttribute('aria-label', 'Fog on this tile');
    fog.addEventListener('click', () => this.store.toggleTileFog(scopeKey, tile));
    const erase = this.addButton(actions, 'erase', 'trash-2', 'Erase', 'aht-row-btn');
    erase.addClass('is-danger');
    erase.addEventListener('click', () => {
      const { layout } = this.handle.readState();
      if (layout) this.store.removeTiles(scopeKey, [tile], layout.orientation);
    });

    if (this.scaleOpen) this.addScale(scopeKey, tile);
    if (this.picker) this.addPicker(scopeKey, tile, this.picker, others);

    const grid = this.panelEl.querySelector('.aht-grid');
    if (grid) grid.scrollTop = scrollTop;
  }

  private addButton(parent: HTMLElement, id: string, icon: string, text: string, cls: string): HTMLButtonElement {
    const btn = parent.createEl('button', { cls, attr: { type: 'button', 'data-aht': id } });
    setIcon(btn, icon);
    btn.createSpan({ text });
    return btn;
  }

  private addSide(parent: HTMLElement, side: TileSide, url: string | null, note: string): void {
    const btn = parent.createEl('button', {
      cls: `aht-side-btn${this.picker === side ? ' is-open' : ''}`,
      attr: {
        type: 'button',
        'data-aht': side,
        'aria-label': `Change the ${side} image`,
        'aria-expanded': String(this.picker === side),
      },
    });
    btn.appendChild(url ? createThumb(url) : createEmptyThumb());
    btn.createSpan({ cls: 'aht-side-name', text: side === 'front' ? 'Front' : 'Back' });
    btn.createSpan({ cls: 'aht-side-note', text: note });
    btn.addEventListener('click', () => {
      const next = this.picker === side ? null : side;
      this.closeSections();
      this.picker = next;
      this.refresh();
    });
  }

  private turnOver(): void {
    const tile = this.getSelected();
    const scopeKey = this.currentScopeKey();
    const { layout } = this.handle.readState();
    if (tile && scopeKey && layout) this.store.flipTiles(scopeKey, [tile], layout.orientation);
  }

  private addScale(scopeKey: string, tile: HexTile): void {
    const row = this.panelEl.createEl('label', { cls: 'aht-scale-row' });
    row.createSpan({ text: 'Art size' });
    const input = row.createEl('input', {
      attr: {
        type: 'range',
        'data-aht': 'scale',
        min: String(HEX_TILE_SCALE_RANGE.min),
        max: String(HEX_TILE_SCALE_RANGE.max),
        step: String(HEX_TILE_SCALE_RANGE.step),
      },
    });
    input.value = String(tile.scale);
    this.scaleInput = input;
    this.scaleText = row.createSpan({ cls: 'aht-scale-value', text: `${tile.scale.toFixed(2)}×` });
    input.addEventListener('input', () => {
      this.scaleBase ??= this.store.snapshot(scopeKey);
      this.store.updateTileLive(scopeKey, tile, { scale: Number(input.value) });
    });
    // The whole drag is one undo step.
    input.addEventListener('change', () => {
      const base = this.scaleBase;
      this.scaleBase = null;
      if (base) this.store.commitStroke(scopeKey, base);
    });

    const all = this.panelEl.createEl('button', {
      cls: 'aht-preset-btn',
      text: 'Use this size on every tile, and new ones',
      attr: { type: 'button', 'data-aht': 'scale-all' },
    });
    all.addEventListener('click', () => {
      const scale = this.getSelected()?.scale;
      if (scale === undefined) return;
      this.store.setAllScale(scopeKey, scale);
      this.toolbar.setArtScale(scale);
    });
  }

  private addPicker(scopeKey: string, tile: HexTile, side: TileSide, others: number): void {
    const section = this.panelEl.createDiv({ cls: 'aht-tile-picker' });
    section.createDiv({
      cls: 'aht-picker-title',
      text: side === 'front' ? 'What is on the front of this tile?' : 'What is on the back of this tile?',
    });
    const isBack = side === 'back';
    const images = collectVaultFolders(this.app, !isBack);
    const chosen = isBack ? (tile.backImagePath ?? null) : tile.imagePath;
    const folder = this.pickerFolder ?? this.defaultFolder(images.folders, tile, chosen, isBack);

    // With no back of its own, a tile uses the one its file name points to, if there is one.
    const { backImagePath: _own, ...withoutBack } = tile;
    void _own;
    const matched = isBack ? this.layer.getTileBackPath(withoutBack) : null;
    renderImagePicker(section, {
      images,
      folder,
      query: this.pickerQuery,
      selectedPath: chosen,
      ...(isBack
        ? {
            leading: {
              name: matched ? 'Automatic' : 'None',
              url: matched ? this.urlFor(matched) : null,
              selected: chosen === null,
              onPick: () => this.store.updateTile(scopeKey, tile, { backImagePath: null }),
            },
          }
        : {}),
      onFolder: (next) => {
        this.pickerFolder = next;
        this.refresh();
      },
      onQuery: (query) => {
        this.pickerQuery = query;
      },
      onPick: (image) =>
        this.store.updateTile(scopeKey, tile, isBack ? { backImagePath: image.path } : { imagePath: image.path }),
    });

    if (isBack && others > 0) {
      const same = section.createEl('button', {
        cls: 'aht-preset-btn',
        text: `Use this back on the other ${others === 1 ? '' : `${others} `}${imageName(tile.imagePath)} ${others === 1 ? 'tile' : 'tiles'}`,
        attr: { type: 'button', 'data-aht': 'same-back' },
      });
      same.addEventListener('click', () => {
        this.store.setAllBackImage(scopeKey, tile.backImagePath ?? null, tile.imagePath);
      });
    }
  }

  private defaultFolder(
    folders: readonly string[],
    tile: HexTile,
    chosen: string | null,
    isBack: boolean,
  ): string {
    const front = folderOf(tile.imagePath);
    const wanted = [
      ...(chosen ? [folderOf(chosen)] : []),
      ...(isBack ? [front ? `${front}/backs` : 'backs'] : []),
    ];
    return wanted.find((folder) => folders.includes(folder))
      ?? (isBack ? folders.find(isTileBackFolderPath) : undefined)
      ?? (folders.includes(front) ? front : folders[0] ?? '');
  }

  destroy(): void {
    if (this.frame !== null) this.handle.win.cancelAnimationFrame(this.frame);
    this.frame = null;
    for (const unsub of this.unsubs) unsub();
    this.unsubs.length = 0;
    this.marksEl.remove();
    this.panelRoot.remove();
  }
}

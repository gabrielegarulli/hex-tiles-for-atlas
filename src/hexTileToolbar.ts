import { setIcon, type App } from 'obsidian';
import type { AtlasViewHandle } from './atlasBridge';
import {
  axialKey,
  cellsCoveringMapRect,
  clampSpan,
  DEFAULT_TILE_SPAN,
  hexesInMapRect,
  MAX_HEX_TILES,
  MAX_MAP_CELLS,
  spanLabel,
} from './hexGeometry';
import type { ControllerStateSource } from './hexTileController';
import type { PathBankSummary } from './hexTileLayer';
import { collectVaultFolders, imageName, renderImagePicker, type VaultImages } from './imagePicker';
import { keepFocus } from './keepFocus';
import { renderPathMappingPanel } from './pathMappingPanel';
import type { OverlayToolbar } from './tileOverlay';
import { sceneLevelKey, type HexTileStore } from './tileStore';
import type { AxialCoord, HexTileMode, PathKind, ToolbarPosition, ToolPreferences } from './types';

const EDGE_MARGIN = 12;
const DRAG_THRESHOLD_PX = 4;
/** How long a message such as "Map cleared" stays above the bar. */
const NOTE_MS = 6000;

export interface PathLayerBridge {
  readonly preloadPaths: (kind: PathKind) => void;
  readonly getPathBankSummary: (kind: PathKind) => PathBankSummary;
  readonly onPathBankUpdate: (listener: () => void) => () => void;
}

/** Popovers opened from the "Whole map" button. They close on the next click elsewhere. */
type MenuKind = 'menu' | 'paths' | null;
/** What sits above the bar: a menu, or the options of the tool in use. */
type PopoverKind = MenuKind | 'palette' | 'fog';

interface ToolButton {
  readonly mode: HexTileMode;
  readonly icon: string;
  readonly label: string;
  readonly text?: string;
  readonly hint: string;
}

const TOOLS: readonly ToolButton[] = [
  { mode: 'select', icon: 'mouse-pointer-2', label: 'Select', text: 'Select', hint: 'Move, resize, turn over or change a tile' },
  { mode: 'paint', icon: 'paintbrush', label: 'Paint', text: 'Paint', hint: 'Click or drag · Alt / right-click erases' },
  { mode: 'fill', icon: 'paint-bucket', label: 'Fill', hint: 'Swaps a patch of like tiles, or fills a gap · Alt / right-click erases' },
  { mode: 'road', icon: 'route', label: 'Draw roads', hint: 'Click a road to change its style · Alt / right-click erases' },
  { mode: 'river', icon: 'waves', label: 'Draw rivers', hint: 'Click a river to change its style · Alt / right-click erases' },
  { mode: 'erase', icon: 'eraser', label: 'Erase', hint: 'Removes tiles, roads and rivers' },
  { mode: 'reveal', icon: 'cloud', label: 'Fog of war', hint: 'Cover the map and reveal it tile by tile' },
];

/**
 * Always-open, draggable Atlas-styled Hex Tiles toolbar: the tools, undo and redo, and the
 * actions on the whole map. What belongs to one tile is in `TileOverlay`.
 */
export class HexTileToolbar implements ControllerStateSource, OverlayToolbar {
  private readonly host: HTMLElement;
  private readonly root: HTMLDivElement;
  private readonly barEl: HTMLDivElement;
  private readonly stackEl: HTMLDivElement;
  private readonly popoverEl: HTMLDivElement;
  private readonly hintEl: HTMLDivElement;
  private readonly tooltipEl: HTMLDivElement;
  private readonly resizeObserver: ResizeObserver;
  private active = false;
  private openMenu: MenuKind = null;
  /** What the palette shows now, so it isn't rebuilt (and scrolled back up) on every stroke. */
  private paletteContent = '';
  private pathPopoverTab: PathKind = 'road';
  private searchQuery = '';
  private images: VaultImages = { folders: [], byFolder: new Map() };
  private prefs: ToolPreferences;
  private position: ToolbarPosition | null;
  private lastAtlasTool: string | null;
  private tileSelected = false;
  private note = '';
  private noteTimer: number | null = null;
  private readonly stateListeners = new Set<() => void>();
  private readonly unsubs: Array<() => void> = [];
  /** The bar's buttons, made once: replacing them on every change would drop the keyboard focus. */
  private readonly toolButtons = new Map<HexTileMode, HTMLButtonElement>();
  private readonly fogDot: HTMLElement;
  private readonly undoButton: HTMLButtonElement;
  private readonly redoButton: HTMLButtonElement;
  private readonly moreButton: HTMLButtonElement;

  private dragState: {
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
    moved: boolean;
  } | null = null;

  private readonly onDocPointerDown = (e: PointerEvent): void => {
    if (!e.composedPath().includes(this.root)) this.closePopover();
  };

  private readonly onWinPointerMove = (e: PointerEvent): void => this.handleDragMove(e);
  private readonly onWinPointerUp = (): void => this.handleDragEnd();

  constructor(
    private readonly app: App,
    private readonly handle: AtlasViewHandle,
    private readonly store: HexTileStore,
    private readonly onActiveChanged: (active: boolean) => void,
    private readonly pathBridge?: PathLayerBridge,
  ) {
    const saved = store.getPreferences();
    this.prefs = {
      mode: 'select',
      folder: saved.folder,
      imagePath: null,
      scale: saved.scale,
      span: DEFAULT_TILE_SPAN,
    };
    this.position = saved.position ? { ...saved.position } : null;
    this.lastAtlasTool = handle.readState().activeTool;

    this.host = handle.containerEl.querySelector<HTMLElement>('.view-content') ?? handle.containerEl;
    this.root = this.host.createDiv({ cls: 'aht-root' });
    this.stackEl = this.root.createDiv({ cls: 'aht-stack' });
    this.popoverEl = this.stackEl.createDiv({ cls: 'aht-popover' });
    this.hintEl = this.stackEl.createDiv({ cls: 'aht-hint', attr: { 'aria-live': 'polite' } });
    this.tooltipEl = this.root.createDiv({ cls: 'aht-tooltip', attr: { role: 'tooltip' } });
    this.barEl = this.root.createDiv({ cls: 'aht-bar', attr: { role: 'toolbar', 'aria-label': 'Hex Tiles' } });

    this.fogDot = createSpan({ cls: 'aht-fog-dot', attr: { 'aria-hidden': 'true' } });
    this.addGrip();
    for (const tool of TOOLS) this.toolButtons.set(tool.mode, this.addToolButton(tool));
    this.barEl.createDiv({ cls: 'aht-bar-divider' });
    this.undoButton = this.addBarButton('undo-2', 'Undo', () => 'Undo last tile, path, or fog change', () => {
      const scopeKey = this.currentScopeKey();
      if (scopeKey) this.store.undo(scopeKey);
    });
    this.redoButton = this.addBarButton('redo-2', 'Redo', () => 'Redo last tile, path, or fog change', () => {
      const scopeKey = this.currentScopeKey();
      if (scopeKey) this.store.redo(scopeKey);
    });
    this.moreButton = this.addBarButton('more-horizontal', 'Whole map', () => 'Fill, turn over, clear and more', () => {
      this.hideTooltip();
      this.setNote('');
      this.openMenu = this.openMenu ? null : 'menu';
      this.refresh();
    });
    this.moreButton.addClass('aht-choice');

    this.resizeObserver = new ResizeObserver(() => {
      this.syncMetricsFromAtlas();
      this.applyPosition();
    });
    this.resizeObserver.observe(this.host);
    this.resizeObserver.observe(this.barEl);

    this.root.ownerDocument.addEventListener('pointerdown', this.onDocPointerDown);
    this.handle.win.addEventListener('pointermove', this.onWinPointerMove);
    this.handle.win.addEventListener('pointerup', this.onWinPointerUp);
    this.handle.win.addEventListener('pointercancel', this.onWinPointerUp);
    this.unsubs.push(
      handle.subscribe(() => {
        const nextTool = handle.readState().activeTool;
        if (nextTool !== this.lastAtlasTool) {
          this.lastAtlasTool = nextTool;
          if (this.active) this.setActive(false);
        }
        this.syncMetricsFromAtlas();
        this.refresh();
      }),
      store.subscribe(() => this.refresh()),
    );
    if (pathBridge) {
      this.unsubs.push(
        pathBridge.onPathBankUpdate(() => {
          if (this.openMenu === 'paths') this.renderPopover();
        }),
      );
    }

    this.refresh();
    window.requestAnimationFrame(() => {
      this.syncMetricsFromAtlas();
      this.applyPosition();
    });
  }

  isActive(): boolean {
    return this.active;
  }

  hasOpenPopover(): boolean {
    return this.openMenu !== null;
  }

  /** Closes the "Whole map" menu. A tool's own options stay as long as the tool is in use. */
  closePopover(): void {
    this.setNote('');
    if (!this.openMenu) return;
    this.openMenu = null;
    this.refresh();
  }

  getPrefs(): Readonly<ToolPreferences> {
    return this.prefs;
  }

  setActive(next: boolean): void {
    if (this.active === next) return;
    this.active = next;
    this.openMenu = null;
    this.handle.canvas.style.cursor = next ? this.modeCursor() : '';
    this.onActiveChanged(next);
    this.notifyState();
    this.refresh();
  }

  setCursor(cursor: string): void {
    if (this.active) this.handle.canvas.style.cursor = cursor;
  }

  setBrushSpan(span: number): void {
    this.prefs.span = clampSpan(span);
    this.renderHint();
  }

  /** Keeps the chosen folder and tile when they are renamed in the vault. */
  followRenames(renameImage: (path: string) => string, renameFolder: (path: string) => string): void {
    this.prefs.folder = renameFolder(this.prefs.folder);
    if (this.prefs.imagePath) this.prefs.imagePath = renameImage(this.prefs.imagePath);
  }

  showNote(note: string): void {
    this.setNote(note);
  }

  setArtScale(scale: number): void {
    this.store.setPreferences({ scale });
  }

  setTileSelected(selected: boolean): void {
    if (this.tileSelected === selected) return;
    this.tileSelected = selected;
    this.renderHint();
  }

  onStateChange(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  getScreenRects(): readonly DOMRect[] {
    return [this.barEl, this.popoverEl, this.hintEl]
      .map((el) => el.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && rect.height > 0);
  }

  private notifyState(): void {
    for (const listener of this.stateListeners) listener();
  }

  private modeCursor(): string {
    return this.prefs.mode === 'select' ? 'default' : 'crosshair';
  }

  private showTooltip(target: HTMLElement, label: string, hint = ''): void {
    if (this.dragState || this.openMenu) return;
    // The line above the bar already explains the tool in use.
    if (target.getAttribute('aria-pressed') === 'true') return;
    this.tooltipEl.replaceChildren();
    const titleEl = createSpan();
    titleEl.className = 'aht-tooltip__label';
    titleEl.textContent = label;
    this.tooltipEl.appendChild(titleEl);
    if (hint) {
      const hintEl = createSpan();
      hintEl.className = 'aht-tooltip__hint';
      hintEl.textContent = hint;
      this.tooltipEl.appendChild(hintEl);
    }

    const rootRect = this.root.getBoundingClientRect();
    const btnRect = target.getBoundingClientRect();
    const hostRect = this.host.getBoundingClientRect();
    const openBelow = (rootRect.top - hostRect.top) < 80;
    this.tooltipEl.classList.toggle('is-below', openBelow);
    this.tooltipEl.style.left = `${btnRect.left - rootRect.left + btnRect.width / 2}px`;
    this.tooltipEl.classList.add('is-visible');
  }

  private hideTooltip(): void {
    this.tooltipEl.classList.remove('is-visible');
  }

  private attachTooltip(el: HTMLElement, label: string, hint: () => string): void {
    el.addEventListener('pointerenter', () => this.showTooltip(el, label, hint()));
    el.addEventListener('pointerleave', () => this.hideTooltip());
    el.addEventListener('pointerdown', () => this.hideTooltip());
    el.addEventListener('focus', () => this.showTooltip(el, label, hint()));
    el.addEventListener('blur', () => this.hideTooltip());
  }

  private beginDrag(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    this.hideTooltip();
    const hostRect = this.host.getBoundingClientRect();
    const rootRect = this.root.getBoundingClientRect();
    this.dragState = {
      startX: e.clientX,
      startY: e.clientY,
      originLeft: rootRect.left - hostRect.left,
      originTop: rootRect.top - hostRect.top,
      moved: false,
    };
    this.root.classList.add('is-dragging');
  }

  private handleDragMove(e: PointerEvent): void {
    const drag = this.dragState;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
    }
    e.preventDefault();
    this.position = this.clampPosition(drag.originLeft + dx, drag.originTop + dy);
    this.applyPosition();
  }

  private handleDragEnd(): void {
    const drag = this.dragState;
    if (!drag) return;
    this.dragState = null;
    this.root.classList.remove('is-dragging');
    if (drag.moved && this.position) {
      this.store.setPreferences({ position: this.position });
      this.positionPopover();
    }
  }

  private clampPosition(x: number, y: number): ToolbarPosition {
    const hostW = this.host.clientWidth || 800;
    const hostH = this.host.clientHeight || 600;
    const barW = this.barEl.offsetWidth || 400;
    const barH = this.barEl.offsetHeight || 50;
    const maxX = Math.max(EDGE_MARGIN, hostW - barW - EDGE_MARGIN);
    const maxY = Math.max(EDGE_MARGIN, hostH - barH - EDGE_MARGIN);
    return {
      x: Math.round(Math.min(maxX, Math.max(EDGE_MARGIN, x))),
      y: Math.round(Math.min(maxY, Math.max(EDGE_MARGIN, y))),
    };
  }

  private applyPosition(): void {
    if (this.position) {
      const clamped = this.clampPosition(this.position.x, this.position.y);
      this.root.toggleClass('is-placed', true);
      this.root.setCssProps({ '--aht-x': `${clamped.x}px`, '--aht-y': `${clamped.y}px` });
    } else {
      this.root.toggleClass('is-placed', false);
    }
    this.positionPopover();
  }

  private positionPopover(): void {
    const hostRect = this.host.getBoundingClientRect();
    const barRect = this.barEl.getBoundingClientRect();
    const spaceAbove = barRect.top - hostRect.top;
    const spaceBelow = hostRect.bottom - barRect.bottom;
    this.root.toggleClass('is-popover-below', spaceAbove < 340 && spaceBelow > spaceAbove);
  }

  /** Reads the list of tile images, and keeps a folder and tile chosen that exist. */
  private syncImages(): void {
    this.images = collectVaultFolders(this.app, true);
    const { folders, byFolder } = this.images;
    if (!byFolder.has(this.prefs.folder) && folders.length > 0) {
      const isSquare = this.handle.readState().layout?.orientation === 'square';
      this.prefs.folder = (isSquare
        ? folders.find((f) => /square/i.test(f))
        : folders.find((f) => /hex/i.test(f)))
        ?? folders.find((f) => /tile/i.test(f))
        ?? folders[0]!;
    }
    const list = byFolder.get(this.prefs.folder) ?? [];
    if (!this.prefs.imagePath || !list.some((t) => t.path === this.prefs.imagePath)) {
      this.prefs.imagePath = list[0]?.path ?? null;
    }
  }

  private currentScopeKey(): string | null {
    const snap = this.handle.readState();
    return snap.mapPath ? sceneLevelKey(snap.mapPath, snap.viewedLevel) : null;
  }

  private syncMetricsFromAtlas(): void {
    const atlasBar =
      this.handle.containerEl.querySelector<HTMLElement>('.atlas-main-toolbar')
      ?? this.handle.containerEl.querySelector<HTMLElement>('.atlas-undo-redo-controls');
    if (!atlasBar) return;

    const barHeight = atlasBar.offsetHeight;
    const barStyle = getComputedStyle(atlasBar);
    if (barHeight > 30) {
      this.root.style.setProperty('--aht-bar-height', `${barHeight}px`);
    }
    this.root.style.setProperty('--aht-bar-padding', barStyle.padding);
    this.root.style.setProperty('--aht-bar-gap', barStyle.gap || '4px');
    this.root.style.setProperty('--aht-bar-radius', barStyle.borderRadius);
    this.root.style.setProperty('--aht-bar-border', barStyle.border);
    this.root.style.setProperty('--aht-bar-bg', barStyle.backgroundColor);
    if (barStyle.boxShadow && barStyle.boxShadow !== 'none') {
      this.root.style.setProperty('--aht-bar-shadow', barStyle.boxShadow);
    }

    const atlasBtn = atlasBar.querySelector<HTMLElement>('button.btn--icon, button.btn--toolbar');
    if (atlasBtn) {
      const btnSize = atlasBtn.offsetHeight;
      const btnStyle = getComputedStyle(atlasBtn);
      if (btnSize > 20) {
        this.root.style.setProperty('--aht-btn-size', `${btnSize}px`);
      }
      this.root.style.setProperty('--aht-btn-radius', btnStyle.borderRadius);
      const svg = atlasBtn.querySelector('svg');
      if (svg) {
        const svgStyle = getComputedStyle(svg);
        const svgW = Number.parseFloat(svgStyle.width);
        if (Number.isFinite(svgW) && svgW > 8) {
          this.root.style.setProperty('--aht-icon-size', `${svgW}px`);
        }
      }
    }

    const inactiveBtn = atlasBar.querySelector<HTMLElement>('button.btn--toolbar:not(.is-active):not(:disabled)');
    if (inactiveBtn) {
      this.root.style.setProperty('--aht-icon-color', getComputedStyle(inactiveBtn).color);
    }

    const activeBtn = atlasBar.querySelector<HTMLElement>('button.btn.is-active');
    if (activeBtn) {
      const activeStyle = getComputedStyle(activeBtn);
      this.root.style.setProperty('--aht-accent-bg', activeStyle.backgroundColor);
      this.root.style.setProperty('--aht-accent-fg', activeStyle.color);
    }
  }

  refresh(): void {
    const snap = this.handle.readState();
    const savedPrefs = this.store.getPreferences();
    this.prefs.scale = savedPrefs.scale;
    if (savedPrefs.position === null) {
      this.position = null;
    } else if (savedPrefs.position && !this.dragState) {
      this.position = { ...savedPrefs.position };
    }

    const barVisible = savedPrefs.barVisible !== false;
    const visible = barVisible && !snap.isPlayerView && snap.isGMView && !snap.isMapLoading;
    this.root.toggleClass('is-hidden', !visible);
    if (!visible) {
      this.openMenu = null;
      this.hideTooltip();
      if (this.active) this.setActive(false);
      return;
    }

    if (this.active && !snap.layout) {
      this.setActive(false);
      return;
    }

    this.syncImages();
    this.updateBar();
    if (this.openMenu === 'paths') this.pathBridge?.preloadPaths(this.pathPopoverTab);
    if (!this.isTypingInPopover()) this.renderPopover();
    this.renderHint();
    this.applyPosition();
  }

  private isTypingInPopover(): boolean {
    const activeEl = this.root.ownerDocument.activeElement;
    // By tag name: `instanceof HTMLInputElement` fails for an input in a popout
    // window, and Obsidian's cross-window `instanceOf` is deprecated.
    const inputType = activeEl?.tagName === 'INPUT' ? (activeEl.getAttribute('type') ?? 'text') : null;
    return (inputType === 'number' || inputType === 'text') && this.popoverEl.contains(activeEl);
  }

  private pickTool(mode: HexTileMode): void {
    this.hideTooltip();
    this.setNote('');
    this.openMenu = null;
    if (this.active && this.prefs.mode === mode) {
      this.setActive(false);
      return;
    }
    this.prefs.mode = mode;
    if (mode === 'road' || mode === 'river') {
      this.pathPopoverTab = mode;
      this.pathBridge?.preloadPaths(mode);
    }
    if (!this.active) {
      this.setActive(true);
      return;
    }
    this.setCursor(this.modeCursor());
    this.notifyState();
    this.refresh();
  }

  private addGrip(): void {
    const grip = this.barEl.createEl('button', {
      cls: 'aht-grip',
      attr: { type: 'button', 'aria-label': 'Move toolbar' },
    });
    setIcon(grip, 'grip-vertical');
    this.attachTooltip(grip, 'Move toolbar', () => 'Drag anywhere on the map');
    grip.addEventListener('pointerdown', (e) => this.beginDrag(e));
  }

  private addToolButton(tool: ToolButton): HTMLButtonElement {
    const btn = this.addBarButton(
      tool.icon,
      tool.label,
      () => (this.handle.readState().layout ? tool.hint : 'Needs a square or hex grid'),
      () => this.pickTool(tool.mode),
    );
    if (tool.text) {
      btn.addClass('aht-text-btn');
      btn.createSpan({ text: tool.text });
    }
    return btn;
  }

  private updateBar(): void {
    const hasGrid = this.handle.readState().layout !== null;
    const scopeKey = this.currentScopeKey();
    for (const [mode, btn] of this.toolButtons) {
      const on = this.active && this.prefs.mode === mode;
      btn.disabled = !hasGrid;
      btn.toggleClass('is-active', on);
      btn.setAttribute('aria-pressed', String(on));
      if (mode === 'reveal') {
        const fogOn = scopeKey !== null && this.store.isFogEnabled(scopeKey);
        btn.toggleClass('aht-fog-btn', fogOn);
        btn.toggleClass('is-fog-on', fogOn);
        if (fogOn && !on) btn.appendChild(this.fogDot);
        else this.fogDot.remove();
      }
    }
    this.undoButton.disabled = !scopeKey || !this.store.canUndo(scopeKey);
    this.redoButton.disabled = !scopeKey || !this.store.canRedo(scopeKey);
    this.moreButton.toggleClass('is-active', this.openMenu !== null);
    this.moreButton.setAttribute('aria-expanded', String(this.openMenu !== null));
  }

  private currentPopover(): PopoverKind {
    if (this.openMenu) return this.openMenu;
    if (!this.active) return null;
    if (this.prefs.mode === 'paint' || this.prefs.mode === 'fill') return 'palette';
    return this.prefs.mode === 'reveal' ? 'fog' : null;
  }

  private renderPopover(): void {
    const kind = this.currentPopover();
    this.popoverEl.toggleClass('is-open', kind !== null);
    this.popoverEl.toggleClass('is-menu', kind === 'menu');
    if (kind === 'palette') {
      const { folder, imagePath } = this.prefs;
      const paths = (this.images.byFolder.get(folder) ?? []).map((image) => image.path);
      const content = JSON.stringify([folder, imagePath, this.images.folders, paths]);
      if (content === this.paletteContent) return;
      const scrollTop = this.popoverEl.querySelector('.aht-grid')?.scrollTop ?? 0;
      keepFocus(this.popoverEl, () => {
        this.popoverEl.replaceChildren();
        this.renderPalette();
      });
      const grid = this.popoverEl.querySelector('.aht-grid');
      if (grid && this.paletteContent.startsWith(JSON.stringify([folder]).slice(0, -1))) grid.scrollTop = scrollTop;
      this.paletteContent = content;
      return;
    }
    this.paletteContent = '';
    keepFocus(this.popoverEl, () => {
      this.popoverEl.replaceChildren();
      if (kind === 'menu') this.renderMenu();
      else if (kind === 'paths') this.renderPathPopover(this.pathPopoverTab);
      else if (kind === 'fog') this.renderFogPopover();
    });
  }

  private renderHint(): void {
    const text = this.note || (this.active && !(this.prefs.mode === 'select' && this.tileSelected) ? this.modeHint() : '');
    if (this.hintEl.textContent !== text) this.hintEl.textContent = text;
    this.hintEl.toggleClass('is-visible', text !== '');
  }

  private modeHint(): string {
    const scopeKey = this.currentScopeKey();
    const { mode, imagePath, span } = this.prefs;
    switch (mode) {
      case 'select':
        return 'Click a tile to change it.';
      case 'paint': {
        if (!imagePath) return 'Put tile images in your vault to start painting.';
        const orientation = this.handle.readState().layout?.orientation ?? 'flat';
        const size = span > 1 ? ` at ${spanLabel(span, orientation)}` : '';
        return `Painting ${imageName(imagePath)}${size}. Click once, then pull a corner to make it bigger.`;
      }
      case 'fill':
        return imagePath
          ? `Click a tile to change it and the matching tiles touching it to ${imageName(imagePath)}, or a gap to fill it.`
          : 'Put tile images in your vault to start filling.';
      case 'road':
        return 'Drag from tile to tile to draw a road.';
      case 'river':
        return 'Drag from tile to tile to draw a river.';
      case 'erase':
        return 'Drag over tiles to erase them.';
      case 'reveal':
        return scopeKey && this.store.isFogEnabled(scopeKey)
          ? 'Drag over tiles to reveal them. Alt covers them again.'
          : 'Turn the fog on to start revealing tiles.';
    }
  }

  /** Says what just happened, above the bar, until the next action. */
  private setNote(note: string): void {
    if (this.noteTimer !== null) window.clearTimeout(this.noteTimer);
    this.noteTimer = note ? window.setTimeout(() => this.setNote(''), NOTE_MS) : null;
    if (this.note === note) return;
    this.note = note;
    this.renderHint();
  }

  private renderPathPopover(kind: PathKind): void {
    const { folders, byFolder } = collectVaultFolders(this.app);
    const snap = this.handle.readState();
    const summary: PathBankSummary = this.pathBridge?.getPathBankSummary(kind) ?? {
      ready: true,
      usingBuiltIn: true,
      coveredMasks: 0,
      autoScale: null,
      assetOrientation: null,
      byShape: {},
    };
    renderPathMappingPanel(this.popoverEl, {
      app: this.app,
      store: this.store,
      kind,
      // The saved folder, as the map and the settings tab use: this.prefs may hold a stand-in for it.
      tileFolder: this.store.getPreferences().folder,
      orientation: snap.layout?.orientation ?? 'flat',
      scopeKey: this.currentScopeKey(),
      folders,
      byFolder,
      summary,
      onSwitchTab: (next) => {
        this.pathPopoverTab = next;
        this.pathBridge?.preloadPaths(next);
        this.refresh();
      },
      onPreload: (k) => this.pathBridge?.preloadPaths(k),
      onRefresh: () => this.refresh(),
    });
  }

  private renderPalette(): void {
    renderImagePicker(this.popoverEl, {
      images: this.images,
      folder: this.prefs.folder,
      query: this.searchQuery,
      selectedPath: this.prefs.imagePath,
      onFolder: (folder) => {
        this.prefs.folder = folder;
        this.prefs.imagePath = null;
        this.prefs.span = DEFAULT_TILE_SPAN;
        this.store.setPreferences({ folder });
      },
      onQuery: (query) => {
        this.searchQuery = query;
      },
      onPick: (image) => {
        this.prefs.imagePath = image.path;
        this.prefs.span = DEFAULT_TILE_SPAN;
        this.refresh();
      },
    });
  }

  private renderMenu(): void {
    const scopeKey = this.currentScopeKey();
    const { layout } = this.handle.readState();
    const tiles = scopeKey ? this.store.getTiles(scopeKey) : [];
    const faceDown = tiles.filter((t) => t.faceDown === true).length;
    const paths = scopeKey
      ? this.store.getPaths(scopeKey, 'road').length + this.store.getPaths(scopeKey, 'river').length
      : 0;
    const { imagePath } = this.prefs;

    this.popoverEl.createDiv({ cls: 'aht-label', text: 'Whole map' });
    const add = (text: string, enabled: boolean, run: () => string): HTMLButtonElement => {
      const btn = this.popoverEl.createEl('button', { cls: 'aht-row-btn', text, attr: { type: 'button' } });
      btn.disabled = !enabled;
      btn.addEventListener('click', () => {
        this.openMenu = null;
        const note = run();
        this.refresh();
        this.setNote(note);
      });
      return btn;
    };

    add(
      `Fill empty cells with ${imagePath ? imageName(imagePath) : 'a tile'}`,
      Boolean(layout && scopeKey && imagePath),
      () => this.fillMap(),
    );
    add('Turn every tile face down', faceDown < tiles.length, () => {
      if (scopeKey) this.store.flipAllTiles(scopeKey, true);
      return 'Every tile is face down.';
    });
    add('Turn every tile face up', faceDown > 0, () => {
      if (scopeKey) this.store.flipAllTiles(scopeKey, false);
      return 'Every tile is face up.';
    });
    this.popoverEl.appendChild(this.makeToggleRow(
      'See fronts through backs',
      'Only you see them, in the GM view',
      this.store.getPreferences().gmFlipPeek !== false,
      (next) => this.store.setPreferences({ gmFlipPeek: next }),
    ));
    const images = this.popoverEl.createEl('button', {
      cls: 'aht-row-btn',
      text: 'Road and river images…',
      attr: { type: 'button' },
    });
    images.addEventListener('click', () => {
      this.openMenu = 'paths';
      this.refresh();
    });
    add('Hide this toolbar', true, () => {
      this.store.setPreferences({ barVisible: false });
      return '';
    });
    add('Clear tiles, roads and rivers', tiles.length + paths > 0, () => {
      if (scopeKey) this.store.clearTiles(scopeKey);
      return 'Map cleared. Undo puts it back.';
    }).addClass('is-danger');
  }

  private renderFogPopover(): void {
    const scopeKey = this.currentScopeKey();
    if (!scopeKey) return;
    const isSquare = this.handle.readState().layout?.orientation === 'square';
    const tiles = this.store.getTiles(scopeKey);
    const revealed = this.store.getRevealedSet(scopeKey);
    const fogOn = this.store.isFogEnabled(scopeKey);
    const savedPrefs = this.store.getPreferences();
    const bareGround = this.store.isBareGroundFogged(scopeKey);
    const ground = bareGround ? this.groundCells(scopeKey) : [];
    const anyHidden = tiles.some((t) => !revealed[t.id]) || ground.some((cell) => !revealed[axialKey(cell)]);

    const row = this.popoverEl.createDiv({ cls: 'aht-fog-actions' });
    const power = row.createEl('button', {
      cls: 'aht-preset-btn',
      text: fogOn ? 'Fog is on' : 'Fog is off',
      attr: { type: 'button', role: 'switch', 'aria-checked': String(fogOn) },
    });
    power.toggleClass('is-on', fogOn);
    power.addEventListener('click', () => this.store.setFogEnabled(scopeKey, !fogOn));
    const reveal = row.createEl('button', { cls: 'aht-preset-btn', text: 'Reveal all', attr: { type: 'button' } });
    reveal.disabled = !fogOn || !anyHidden;
    reveal.addEventListener('click', () => this.store.revealAll(scopeKey, ground));
    const hide = row.createEl('button', { cls: 'aht-preset-btn', text: 'Hide all', attr: { type: 'button' } });
    hide.disabled = !fogOn || Object.keys(revealed).length === 0;
    hide.addEventListener('click', () => this.store.hideAll(scopeKey));

    this.popoverEl.append(
      this.makeToggleRow(
        'Cover ground with no tile',
        'Fog the whole map, not just your tiles',
        bareGround,
        (next) => this.store.setBareGroundFogged(scopeKey, next),
        !fogOn,
      ),
      this.makeToggleRow(
        'See through in GM view',
        'Show clouds at 50% opacity for you',
        savedPrefs.gmFogTranslucent === true,
        (next) => this.store.setPreferences({ gmFogTranslucent: next }),
        !fogOn,
      ),
      this.makeToggleRow(
        'Reveal adjacent ring',
        isSquare ? 'Clicking a square also reveals its 8 neighbors' : 'Clicking a hex also reveals its 6 neighbors',
        savedPrefs.revealRing === true,
        (next) => this.store.setPreferences({ revealRing: next }),
        !fogOn,
      ),
    );
  }

  private makeToggleRow(
    title: string,
    hint: string,
    checked: boolean,
    onChange: (next: boolean) => void,
    disabled = false,
  ): HTMLButtonElement {
    const row = createEl('button');
    row.type = 'button';
    row.role = 'switch';
    row.className = `aht-toggle-row${disabled ? ' is-disabled' : ''}`;
    row.setAttribute('aria-checked', String(checked));
    row.setAttribute('data-aht', title);
    row.disabled = disabled;

    const text = createSpan();
    text.className = 'aht-toggle-text';
    const main = createSpan();
    main.className = 'aht-toggle-title';
    main.textContent = title;
    const sub = createSpan();
    sub.className = 'aht-toggle-hint';
    sub.textContent = hint;
    text.append(main, sub);

    const pill = createSpan();
    pill.className = `aht-switch${checked ? ' is-on' : ''}`;
    pill.setAttribute('aria-hidden', 'true');

    row.append(text, pill);
    row.addEventListener('click', () => {
      if (!disabled) onChange(!checked);
    });
    return row;
  }

  /** The cells of the map that no tile covers. */
  private groundCells(scopeKey: string): readonly AxialCoord[] {
    const { layout } = this.handle.readState();
    const rect = this.handle.getMapRect();
    if (!layout) return [];
    const { store } = this;
    return [
      ...(rect ? cellsCoveringMapRect(layout, rect) : []),
      ...store.getPaths(scopeKey, 'road'),
      ...store.getPaths(scopeKey, 'river'),
    ].filter((cell) => !store.isCellCovered(scopeKey, axialKey(cell), layout.orientation));
  }

  /** Puts the chosen tile on every cell that has none. Returns what to say about it. */
  private fillMap(): string {
    const { layout } = this.handle.readState();
    const rect = this.handle.getMapRect();
    const scopeKey = this.currentScopeKey();
    const { imagePath, scale } = this.prefs;
    if (!scopeKey || !layout || !imagePath) return '';
    if (!rect) return 'This scene has no map image, so there is no edge to fill up to.';
    const empty = hexesInMapRect(layout, rect, MAX_MAP_CELLS)
      .filter((cell) => !this.store.isCellCovered(scopeKey, axialKey(cell), layout.orientation));
    if (empty.length === 0) return 'Every cell already has a tile.';
    const added = this.store.fillEmptyCells(scopeKey, empty, { imagePath, scale }, layout.orientation);
    if (added === empty.length) return 'Map filled. Undo puts it back.';
    const limit = `A scene can hold ${MAX_HEX_TILES.toLocaleString()} tiles`;
    return added === 0
      ? `${limit}, and this one is full.`
      : `${limit}: ${added.toLocaleString()} placed, ${(empty.length - added).toLocaleString()} cells still empty.`;
  }

  private addBarButton(icon: string, label: string, hint: () => string, onClick: () => void): HTMLButtonElement {
    const btn = this.barEl.createEl('button', { cls: 'aht-btn', attr: { type: 'button', 'aria-label': label } });
    setIcon(btn, icon);
    this.attachTooltip(btn, label, hint);
    btn.addEventListener('click', onClick);
    return btn;
  }

  destroy(): void {
    this.setActive(false);
    this.setNote('');
    this.resizeObserver.disconnect();
    this.root.ownerDocument.removeEventListener('pointerdown', this.onDocPointerDown);
    this.handle.win.removeEventListener('pointermove', this.onWinPointerMove);
    this.handle.win.removeEventListener('pointerup', this.onWinPointerUp);
    this.handle.win.removeEventListener('pointercancel', this.onWinPointerUp);
    for (const unsub of this.unsubs) unsub();
    this.unsubs.length = 0;
    this.stateListeners.clear();
    this.root.remove();
  }
}

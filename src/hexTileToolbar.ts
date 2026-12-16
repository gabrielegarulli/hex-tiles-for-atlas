import { setIcon, TFile, type App } from 'obsidian';
import type { AtlasViewHandle } from './atlasBridge';
import { clampScale, HEX_TILE_SCALE_RANGE, hexesInMapRect, SCALE_PRESETS } from './hexGeometry';
import { sceneLevelKey, type HexTileStore } from './tileStore';
import type { ToolbarPosition, ToolPreferences } from './types';

const IMAGE_FILE_RE = /\.(png|webp|jpe?g|avif)$/i;
const EDGE_MARGIN = 12;
const DRAG_THRESHOLD_PX = 4;

interface VaultImageEntry {
  readonly path: string;
  readonly name: string;
  readonly url: string;
}

function collectVaultFolders(app: App): { folders: string[]; byFolder: Map<string, VaultImageEntry[]> } {
  const byFolder = new Map<string, VaultImageEntry[]>();
  for (const file of app.vault.getFiles()) {
    if (!(file instanceof TFile) || !IMAGE_FILE_RE.test(file.path)) continue;
    const folder = file.parent?.path ?? '';
    let list = byFolder.get(folder);
    if (!list) {
      list = [];
      byFolder.set(folder, list);
    }
    list.push({ path: file.path, name: file.basename, url: app.vault.getResourcePath(file) });
  }
  for (const list of byFolder.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  const folders = Array.from(byFolder.keys()).sort((a, b) => a.localeCompare(b));
  return { folders, byFolder };
}

type PopoverKind = 'palette' | 'scale' | 'fog' | 'confirm-fill' | 'confirm-clear' | null;

/**
 * Always-open, draggable Atlas-styled Hex Tiles toolbar with custom hover tooltips & popovers.
 */
export class HexTileToolbar {
  private readonly host: HTMLElement;
  private readonly root: HTMLDivElement;
  private readonly barEl: HTMLDivElement;
  private readonly popoverEl: HTMLDivElement;
  private readonly tooltipEl: HTMLDivElement;
  private readonly resizeObserver: ResizeObserver;
  private active = false;
  private openPopover: PopoverKind = null;
  private searchQuery = '';
  private prefs: ToolPreferences;
  private position: ToolbarPosition | null;
  private lastAtlasTool: string | null;
  private readonly unsubs: Array<() => void> = [];

  private dragState: {
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
    moved: boolean;
  } | null = null;

  private readonly onDocPointerDown = (e: PointerEvent): void => {
    if (!this.openPopover) return;
    if (e.target instanceof Node && this.root.contains(e.target)) return;
    this.openPopover = null;
    this.renderPopover();
    this.renderBar(this.handle.readState().layout !== null);
  };

  private readonly onWinPointerMove = (e: PointerEvent): void => this.handleDragMove(e);
  private readonly onWinPointerUp = (): void => this.handleDragEnd();

  constructor(
    private readonly app: App,
    private readonly handle: AtlasViewHandle,
    private readonly store: HexTileStore,
    private readonly onActiveChanged: (active: boolean) => void,
  ) {
    const saved = store.getPreferences();
    this.prefs = { mode: 'paint', folder: saved.folder, imagePath: null, scale: saved.scale };
    this.position = saved.position ? { ...saved.position } : null;
    this.lastAtlasTool = handle.readState().activeTool;

    this.root = document.createElement('div');
    this.root.className = 'aht-root';

    this.popoverEl = document.createElement('div');
    this.popoverEl.className = 'aht-popover';
    this.root.appendChild(this.popoverEl);

    this.tooltipEl = document.createElement('div');
    this.tooltipEl.className = 'aht-tooltip';
    this.tooltipEl.setAttribute('role', 'tooltip');
    this.root.appendChild(this.tooltipEl);

    this.barEl = document.createElement('div');
    this.barEl.className = 'aht-bar';
    this.root.appendChild(this.barEl);

    this.host = handle.containerEl.querySelector<HTMLElement>('.view-content') ?? handle.containerEl;
    this.host.appendChild(this.root);

    this.resizeObserver = new ResizeObserver(() => {
      this.syncMetricsFromAtlas();
      this.applyPosition();
    });
    this.resizeObserver.observe(this.host);
    this.resizeObserver.observe(this.barEl);

    document.addEventListener('pointerdown', this.onDocPointerDown);
    window.addEventListener('pointermove', this.onWinPointerMove);
    window.addEventListener('pointerup', this.onWinPointerUp);
    window.addEventListener('pointercancel', this.onWinPointerUp);
    this.unsubs.push(
      handle.subscribe(() => {
        const nextTool = handle.readState().activeTool;
        if (nextTool !== this.lastAtlasTool) {
          this.lastAtlasTool = nextTool;
          if (this.active) this.setActive(false);
        }
        this.refresh();
      }),
      store.subscribe(() => this.refresh()),
    );

    this.ensureDefaultSelection();
    this.refresh();
    requestAnimationFrame(() => {
      this.syncMetricsFromAtlas();
      this.applyPosition();
    });
  }

  isActive(): boolean {
    return this.active;
  }

  hasOpenPopover(): boolean {
    return this.openPopover !== null;
  }

  closePopover(): void {
    if (!this.openPopover) return;
    this.openPopover = null;
    this.renderPopover();
    this.renderBar(this.handle.readState().layout !== null);
  }

  getPrefs(): Readonly<ToolPreferences> {
    return this.prefs;
  }

  setActive(next: boolean): void {
    if (this.active === next) return;
    this.active = next;
    this.handle.canvas.style.cursor = next ? 'crosshair' : '';
    this.onActiveChanged(next);
    this.refresh();
  }

  private showTooltip(target: HTMLElement, label: string, hint?: string): void {
    if (this.dragState || this.openPopover) return;
    this.tooltipEl.replaceChildren();
    const titleEl = document.createElement('span');
    titleEl.className = 'aht-tooltip__label';
    titleEl.textContent = label;
    this.tooltipEl.appendChild(titleEl);
    if (hint) {
      const hintEl = document.createElement('span');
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

  private attachTooltip(el: HTMLElement, label: string, hint?: string): void {
    el.addEventListener('pointerenter', () => this.showTooltip(el, label, hint));
    el.addEventListener('pointerleave', () => this.hideTooltip());
    el.addEventListener('pointerdown', () => this.hideTooltip());
    el.addEventListener('focus', () => this.showTooltip(el, label, hint));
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
    if (!this.openPopover) return;
    const hostRect = this.host.getBoundingClientRect();
    const barRect = this.barEl.getBoundingClientRect();
    const spaceAbove = barRect.top - hostRect.top;
    this.root.classList.toggle('is-popover-below', spaceAbove < 320);
  }

  private ensureDefaultSelection(): void {
    const { folders, byFolder } = collectVaultFolders(this.app);
    if (!byFolder.has(this.prefs.folder) && folders.length > 0) {
      this.prefs.folder = folders.find((f) => /hex/i.test(f)) ?? folders[0]!;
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

  private refresh(): void {
    const snap = this.handle.readState();
    const savedPrefs = this.store.getPreferences();
    if (savedPrefs.position === null) {
      this.position = null;
    } else if (savedPrefs.position && !this.dragState) {
      this.position = { ...savedPrefs.position };
    }

    const barVisible = savedPrefs.barVisible !== false;
    const visible = barVisible && !snap.isPlayerView && snap.isGMView && !snap.isMapLoading;
    this.root.style.display = visible ? '' : 'none';
    if (!visible) {
      this.openPopover = null;
      this.hideTooltip();
      if (this.active) this.setActive(false);
      return;
    }

    const scopeKey = this.currentScopeKey();
    if (this.active && this.prefs.mode === 'reveal' && (!scopeKey || !this.store.isFogEnabled(scopeKey))) {
      this.prefs.mode = 'paint';
      this.setActive(false);
      return;
    }

    this.ensureDefaultSelection();
    this.syncMetricsFromAtlas();
    this.renderBar(snap.layout !== null);
    const activeEl = document.activeElement;
    const typingInPopover = activeEl instanceof HTMLInputElement
      && (activeEl.type === 'number' || activeEl.type === 'search' || activeEl.type === 'text')
      && this.popoverEl.contains(activeEl);
    if (!typingInPopover) this.renderPopover();
    this.applyPosition();
  }

  private toggleMode(mode: ToolPreferences['mode']): void {
    const same = this.active && this.prefs.mode === mode;
    if (same) {
      this.setActive(false);
      return;
    }
    this.prefs.mode = mode;
    if (this.active) this.refresh();
    else this.setActive(true);
  }

  private renderBar(hasHexGrid: boolean): void {
    const scopeKey = this.currentScopeKey();
    const tiles = scopeKey ? this.store.getTiles(scopeKey) : [];
    const fogOn = scopeKey ? this.store.isFogEnabled(scopeKey) : false;
    const revealing = this.active && this.prefs.mode === 'reveal';
    const { byFolder } = collectVaultFolders(this.app);
    const selectedEntry = (byFolder.get(this.prefs.folder) ?? []).find((t) => t.path === this.prefs.imagePath) ?? null;

    this.barEl.replaceChildren();

    // Drag grip handle
    const grip = document.createElement('button');
    grip.type = 'button';
    grip.className = 'aht-grip';
    grip.setAttribute('aria-label', 'Move toolbar');
    setIcon(grip, 'grip-vertical');
    this.attachTooltip(grip, 'Move toolbar', 'Drag anywhere on the map');
    grip.addEventListener('pointerdown', (e) => this.beginDrag(e));
    this.barEl.appendChild(grip);

    // Paint / Erase / Fog & Reveal (single unified Cloud button in the 3rd slot)
    const paintBtn = this.makeIconBtn(
      'paintbrush',
      'Paint hex tiles',
      hasHexGrid ? 'Click or drag · Alt / right-click erases' : 'Switch to a hex grid to paint',
      this.active && this.prefs.mode === 'paint',
      !hasHexGrid,
      () => this.toggleMode('paint'),
    );
    const eraseBtn = this.makeIconBtn(
      'eraser',
      'Erase hex tiles',
      hasHexGrid ? 'Click or drag to remove tiles' : 'Switch to a hex grid to erase',
      this.active && this.prefs.mode === 'erase',
      !hasHexGrid,
      () => this.toggleMode('erase'),
    );

    const fogBtn = document.createElement('button');
    fogBtn.type = 'button';
    fogBtn.className = `aht-btn aht-fog-btn${revealing ? ' is-active' : (this.openPopover === 'fog' ? ' aht-choice is-active' : '')}${fogOn ? ' is-fog-on' : ''}`;
    fogBtn.setAttribute('aria-label', 'Fog of War & Reveal');
    fogBtn.disabled = !hasHexGrid;
    setIcon(fogBtn, fogOn ? 'cloud' : 'cloud-off');
    if (fogOn && !revealing) {
      const dot = document.createElement('span');
      dot.className = 'aht-fog-dot';
      dot.setAttribute('aria-hidden', 'true');
      fogBtn.appendChild(dot);
    }
    this.attachTooltip(
      fogBtn,
      'Fog of War & Reveal',
      revealing ? 'Revealing hexes · click for fog options' : (fogOn ? 'Fog ON · click to reveal or configure' : 'Fog OFF · click to turn on'),
    );
    fogBtn.addEventListener('click', () => {
      this.hideTooltip();
      this.openPopover = this.openPopover === 'fog' ? null : 'fog';
      this.renderPopover();
      this.renderBar(hasHexGrid);
      this.positionPopover();
    });

    this.barEl.append(paintBtn, eraseBtn, fogBtn, this.makeGroupBreak());

    // Tile Palette trigger
    const paletteBtn = document.createElement('button');
    paletteBtn.type = 'button';
    paletteBtn.className = `aht-btn aht-choice aht-swatch-btn${this.openPopover === 'palette' ? ' is-active' : ''}`;
    paletteBtn.setAttribute('aria-label', selectedEntry ? `Tile palette: ${selectedEntry.name}` : 'Tile palette');
    if (selectedEntry) {
      const img = document.createElement('img');
      img.src = selectedEntry.url;
      img.alt = '';
      paletteBtn.appendChild(img);
    } else {
      setIcon(paletteBtn, 'hexagon');
    }
    this.attachTooltip(paletteBtn, 'Tile palette', selectedEntry ? selectedEntry.name : 'Choose a tile image');
    paletteBtn.addEventListener('click', () => {
      this.hideTooltip();
      this.openPopover = this.openPopover === 'palette' ? null : 'palette';
      this.renderPopover();
      this.renderBar(hasHexGrid);
      this.positionPopover();
    });

    // Scale trigger
    const scaleBtn = document.createElement('button');
    scaleBtn.type = 'button';
    scaleBtn.className = `aht-btn aht-choice aht-scale-btn${this.openPopover === 'scale' ? ' is-active' : ''}`;
    scaleBtn.setAttribute('aria-label', `Tile scale: ${this.prefs.scale.toFixed(2)}x`);
    scaleBtn.textContent = `${this.prefs.scale.toFixed(2)}×`;
    this.attachTooltip(scaleBtn, 'Tile scale', 'Adjust tile size or apply to all');
    scaleBtn.addEventListener('click', () => {
      this.hideTooltip();
      this.openPopover = this.openPopover === 'scale' ? null : 'scale';
      this.renderPopover();
      this.renderBar(hasHexGrid);
      this.positionPopover();
    });

    this.barEl.append(paletteBtn, scaleBtn, this.makeGroupBreak());

    // Fill map / Clear all (open Yes/No confirmation popover before applying)
    const fillBtn = this.makeIconBtn(
      'paint-bucket',
      'Fill all hexes',
      hasHexGrid ? 'Cover the whole map with the selected tile' : 'Needs a hex grid',
      false,
      !hasHexGrid || !this.prefs.imagePath,
      () => {
        this.hideTooltip();
        this.openPopover = this.openPopover === 'confirm-fill' ? null : 'confirm-fill';
        this.renderPopover();
        this.renderBar(hasHexGrid);
        this.positionPopover();
      },
      this.openPopover === 'confirm-fill',
    );
    const clearBtn = this.makeIconBtn(
      'trash-2',
      'Clear all tiles',
      tiles.length > 0 ? `Remove all ${tiles.length} hex tiles` : 'No tiles placed',
      false,
      tiles.length === 0,
      () => {
        this.hideTooltip();
        this.openPopover = this.openPopover === 'confirm-clear' ? null : 'confirm-clear';
        this.renderPopover();
        this.renderBar(hasHexGrid);
        this.positionPopover();
      },
      this.openPopover === 'confirm-clear',
    );
    this.barEl.append(fillBtn, clearBtn, this.makeGroupBreak());

    // Undo / Redo
    const undoBtn = this.makeIconBtn(
      'undo-2',
      'Undo',
      'Undo last tile or fog change',
      false,
      !scopeKey || !this.store.canUndo(scopeKey),
      () => { if (scopeKey) this.store.undo(scopeKey); },
    );
    const redoBtn = this.makeIconBtn(
      'redo-2',
      'Redo',
      'Redo last tile or fog change',
      false,
      !scopeKey || !this.store.canRedo(scopeKey),
      () => { if (scopeKey) this.store.redo(scopeKey); },
    );
    const closeBtn = this.makeIconBtn(
      'x',
      'Hide Hex Tiles bar',
      'Show again via Hexagon ribbon icon or Command Palette',
      false,
      false,
      () => {
        this.hideTooltip();
        this.store.setPreferences({ barVisible: false });
      },
    );
    this.barEl.append(undoBtn, redoBtn, this.makeGroupBreak(), closeBtn);
  }

  private renderPopover(): void {
    this.popoverEl.replaceChildren();
    if (!this.openPopover) {
      this.popoverEl.toggleClass('is-open', false);
      return;
    }
    this.hideTooltip();
    this.popoverEl.toggleClass('is-open', true);
    if (this.openPopover === 'palette') this.renderPalettePopover();
    else if (this.openPopover === 'scale') this.renderScalePopover();
    else if (this.openPopover === 'fog') this.renderFogPopover();
    else if (this.openPopover === 'confirm-fill') this.renderConfirmFillPopover();
    else this.renderConfirmClearPopover();
    this.positionPopover();
  }

  private renderPalettePopover(): void {
    const { folders, byFolder } = collectVaultFolders(this.app);

    const folderLabel = document.createElement('label');
    folderLabel.className = 'aht-field';
    const labelText = document.createElement('span');
    labelText.className = 'aht-label';
    labelText.textContent = 'Tile folder';
    const select = document.createElement('select');
    select.className = 'aht-select';
    for (const dir of folders) {
      const opt = document.createElement('option');
      opt.value = dir;
      opt.textContent = dir || '/';
      if (dir === this.prefs.folder) opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => {
      this.prefs.folder = select.value;
      const list = byFolder.get(this.prefs.folder) ?? [];
      this.prefs.imagePath = list[0]?.path ?? null;
      this.store.setPreferences({ folder: this.prefs.folder });
      this.refresh();
    });
    folderLabel.append(labelText, select);

    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'aht-search';
    search.placeholder = 'Filter tiles…';
    search.value = this.searchQuery;

    const grid = document.createElement('div');
    grid.className = 'aht-grid';

    const renderTiles = (): void => {
      grid.replaceChildren();
      const q = this.searchQuery.trim().toLowerCase();
      const list = (byFolder.get(this.prefs.folder) ?? []).filter((t) => !q || t.name.toLowerCase().includes(q));
      if (list.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'aht-empty';
        empty.textContent = 'No PNG or WebP images found in this folder.';
        grid.appendChild(empty);
        return;
      }
      for (const tile of list) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `aht-swatch${tile.path === this.prefs.imagePath ? ' is-selected' : ''}`;
        btn.setAttribute('aria-label', tile.name);
        const img = document.createElement('img');
        img.src = tile.url;
        img.alt = tile.name;
        img.loading = 'lazy';
        const caption = document.createElement('span');
        caption.className = 'aht-swatch-name';
        caption.textContent = tile.name;
        btn.append(img, caption);
        btn.addEventListener('click', () => {
          this.prefs.imagePath = tile.path;
          this.prefs.mode = 'paint';
          this.openPopover = null;
          if (!this.active) this.setActive(true);
          else this.refresh();
        });
        grid.appendChild(btn);
      }
    };

    search.addEventListener('input', () => {
      this.searchQuery = search.value;
      renderTiles();
    });

    renderTiles();
    this.popoverEl.replaceChildren(folderLabel, search, grid);
  }

  private renderScalePopover(): void {
    const scopeKey = this.currentScopeKey();
    const hasTiles = scopeKey ? this.store.getTiles(scopeKey).length > 0 : false;

    const wrap = document.createElement('div');
    wrap.className = 'aht-scale-panel';

    const label = document.createElement('span');
    label.className = 'aht-label';
    label.textContent = 'Tile scale';

    const row = document.createElement('div');
    row.className = 'aht-scale-row';

    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'aht-step-btn';
    minusBtn.setAttribute('aria-label', 'Decrease scale by 0.01');
    setIcon(minusBtn, 'minus');

    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'aht-scale-input';
    input.setAttribute('aria-label', 'Tile scale');
    input.min = String(HEX_TILE_SCALE_RANGE.min);
    input.max = String(HEX_TILE_SCALE_RANGE.max);
    input.step = String(HEX_TILE_SCALE_RANGE.step);
    input.value = this.prefs.scale.toFixed(2);

    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'aht-step-btn';
    plusBtn.setAttribute('aria-label', 'Increase scale by 0.01');
    setIcon(plusBtn, 'plus');

    const updateScale = (next: number, syncInput: boolean): void => {
      this.prefs.scale = clampScale(next);
      this.store.setPreferences({ scale: this.prefs.scale });
      if (syncInput) input.value = this.prefs.scale.toFixed(2);
      this.renderBar(this.handle.readState().layout !== null);
    };

    minusBtn.addEventListener('click', () => updateScale(this.prefs.scale - HEX_TILE_SCALE_RANGE.step, true));
    plusBtn.addEventListener('click', () => updateScale(this.prefs.scale + HEX_TILE_SCALE_RANGE.step, true));
    input.addEventListener('input', () => {
      const parsed = Number.parseFloat(input.value);
      if (Number.isFinite(parsed) && parsed >= HEX_TILE_SCALE_RANGE.min && parsed <= HEX_TILE_SCALE_RANGE.max) {
        updateScale(parsed, false);
      }
    });
    input.addEventListener('blur', () => { input.value = this.prefs.scale.toFixed(2); });

    row.append(minusBtn, input, plusBtn);

    const presets = document.createElement('div');
    presets.className = 'aht-presets';
    for (const preset of SCALE_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `aht-preset-btn${Math.abs(this.prefs.scale - preset) < 0.005 ? ' is-selected' : ''}`;
      btn.textContent = `${preset.toFixed(2)}×`;
      btn.addEventListener('click', () => {
        updateScale(preset, true);
      });
      presets.appendChild(btn);
    }

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'aht-apply-btn';
    applyBtn.textContent = 'Apply scale to all placed tiles';
    applyBtn.disabled = !hasTiles;
    applyBtn.addEventListener('click', () => {
      if (scopeKey) this.store.setAllScale(scopeKey, this.prefs.scale);
      this.openPopover = null;
      this.renderPopover();
      this.renderBar(this.handle.readState().layout !== null);
    });

    wrap.append(label, row, presets, applyBtn);
    this.popoverEl.replaceChildren(wrap);
  }

  private renderFogPopover(): void {
    const scopeKey = this.currentScopeKey();
    const tiles = scopeKey ? this.store.getTiles(scopeKey) : [];
    const fogOn = scopeKey ? this.store.isFogEnabled(scopeKey) : false;
    const revealing = this.active && this.prefs.mode === 'reveal';
    const revealedCount = scopeKey ? Object.keys(this.store.getRevealedSet(scopeKey)).length : 0;
    const savedPrefs = this.store.getPreferences();

    const wrap = document.createElement('div');
    wrap.className = 'aht-fog-panel';

    const fogRow = this.makeToggleRow(
      'Hex Fog of War',
      fogOn ? `${revealedCount} / ${tiles.length} discovered` : 'Cover undiscovered hexes with clouds',
      fogOn,
      (next) => {
        if (!scopeKey) return;
        this.store.setFogEnabled(scopeKey, next);
      },
    );

    const translucentRow = this.makeToggleRow(
      'See through in GM view',
      'Show clouds at 50% opacity for you',
      savedPrefs.gmFogTranslucent === true,
      (next) => this.store.setPreferences({ gmFogTranslucent: next }),
      !fogOn,
    );

    const ringRow = this.makeToggleRow(
      'Reveal adjacent ring',
      'Clicking a hex also reveals its 6 neighbors',
      savedPrefs.revealRing === true,
      (next) => this.store.setPreferences({ revealRing: next }),
      !fogOn,
    );

    const actions = document.createElement('div');
    actions.className = 'aht-fog-actions';

    const hideAllBtn = document.createElement('button');
    hideAllBtn.type = 'button';
    hideAllBtn.className = 'aht-preset-btn';
    hideAllBtn.textContent = 'Hide all hexes';
    hideAllBtn.disabled = !fogOn || revealedCount === 0;
    hideAllBtn.addEventListener('click', () => {
      if (scopeKey) this.store.hideAll(scopeKey);
    });

    const revealAllBtn = document.createElement('button');
    revealAllBtn.type = 'button';
    revealAllBtn.className = 'aht-preset-btn';
    revealAllBtn.textContent = 'Reveal all hexes';
    revealAllBtn.disabled = !fogOn || tiles.length === 0 || revealedCount >= tiles.length;
    revealAllBtn.addEventListener('click', () => {
      if (scopeKey) this.store.revealAll(scopeKey);
    });

    actions.append(hideAllBtn, revealAllBtn);

    const revealToolBtn = document.createElement('button');
    revealToolBtn.type = 'button';
    revealToolBtn.className = 'aht-apply-btn';
    revealToolBtn.textContent = revealing ? 'Stop revealing hexes' : 'Reveal hexes (click / drag · Alt re-hides)';
    revealToolBtn.disabled = !fogOn;
    revealToolBtn.addEventListener('click', () => {
      this.openPopover = null;
      if (revealing) {
        this.setActive(false);
      } else {
        this.prefs.mode = 'reveal';
        if (!this.active) this.setActive(true);
        else this.refresh();
      }
    });

    wrap.append(fogRow, translucentRow, ringRow, actions, revealToolBtn);
    this.popoverEl.replaceChildren(wrap);
  }

  private renderConfirmFillPopover(): void {
    const snap = this.handle.readState();
    const rect = this.handle.getMapRect();
    const hexCount = snap.layout && rect ? hexesInMapRect(snap.layout, rect).length : 0;
    const tileName = this.prefs.imagePath?.split('/').pop()?.replace(/\.[^.]+$/, '') ?? 'the selected tile';

    this.renderConfirmPopover(
      'Fill all hexes?',
      hexCount > 0
        ? `This will fill ${hexCount} hexes on this map with "${tileName}", replacing any tiles already placed.`
        : `This will fill every hex on this map with "${tileName}", replacing any tiles already placed.`,
      'Yes, fill all',
      false,
      () => {
        this.fillMap();
        this.openPopover = null;
        this.refresh();
      },
    );
  }

  private renderConfirmClearPopover(): void {
    const scopeKey = this.currentScopeKey();
    const count = scopeKey ? this.store.getTiles(scopeKey).length : 0;

    this.renderConfirmPopover(
      'Clear all tiles?',
      `This will remove all ${count} hex tile${count === 1 ? '' : 's'} placed on this level.`,
      'Yes, clear all',
      true,
      () => {
        if (scopeKey) this.store.clearTiles(scopeKey);
        this.openPopover = null;
        this.refresh();
      },
    );
  }

  private renderConfirmPopover(
    title: string,
    description: string,
    yesLabel: string,
    destructive: boolean,
    onConfirm: () => void,
  ): void {
    const wrap = document.createElement('div');
    wrap.className = 'aht-confirm-panel';

    const heading = document.createElement('div');
    heading.className = 'aht-confirm-title';
    heading.textContent = title;

    const body = document.createElement('div');
    body.className = 'aht-confirm-body';
    body.textContent = description;

    const actions = document.createElement('div');
    actions.className = 'aht-confirm-actions';

    const noBtn = document.createElement('button');
    noBtn.type = 'button';
    noBtn.className = 'aht-preset-btn';
    noBtn.textContent = 'No';
    noBtn.addEventListener('click', () => this.closePopover());

    const yesBtn = document.createElement('button');
    yesBtn.type = 'button';
    yesBtn.className = destructive ? 'aht-danger-btn' : 'aht-apply-btn';
    yesBtn.textContent = yesLabel;
    yesBtn.addEventListener('click', onConfirm);

    actions.append(noBtn, yesBtn);
    wrap.append(heading, body, actions);
    this.popoverEl.replaceChildren(wrap);
  }

  private makeToggleRow(
    title: string,
    hint: string,
    checked: boolean,
    onChange: (next: boolean) => void,
    disabled = false,
  ): HTMLButtonElement {
    const row = document.createElement('button');
    row.type = 'button';
    row.role = 'switch';
    row.className = `aht-toggle-row${disabled ? ' is-disabled' : ''}`;
    row.setAttribute('aria-checked', String(checked));
    row.disabled = disabled;

    const text = document.createElement('span');
    text.className = 'aht-toggle-text';
    const main = document.createElement('span');
    main.className = 'aht-toggle-title';
    main.textContent = title;
    const sub = document.createElement('span');
    sub.className = 'aht-toggle-hint';
    sub.textContent = hint;
    text.append(main, sub);

    const pill = document.createElement('span');
    pill.className = `aht-switch${checked ? ' is-on' : ''}`;
    pill.setAttribute('aria-hidden', 'true');

    row.append(text, pill);
    row.addEventListener('click', () => {
      if (!disabled) onChange(!checked);
    });
    return row;
  }

  private fillMap(): void {
    const snap = this.handle.readState();
    const rect = this.handle.getMapRect();
    if (!snap.mapPath || !snap.layout || !rect || !this.prefs.imagePath) return;
    const scopeKey = sceneLevelKey(snap.mapPath, snap.viewedLevel);
    const coords = hexesInMapRect(snap.layout, rect);
    const imagePath = this.prefs.imagePath;
    const scale = this.prefs.scale;
    this.store.setTiles(scopeKey, coords.map(({ q, r }) => ({ q, r, imagePath, scale })));
  }

  private makeIconBtn(
    icon: string,
    label: string,
    hint: string,
    active: boolean,
    disabled: boolean,
    onClick: () => void,
    choiceActive = false,
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `aht-btn${active ? ' is-active' : (choiceActive ? ' aht-choice is-active' : '')}`;
    btn.setAttribute('aria-label', label);
    btn.disabled = disabled;
    setIcon(btn, icon);
    this.attachTooltip(btn, label, hint);
    btn.addEventListener('click', onClick);
    return btn;
  }

  private makeGroupBreak(): HTMLSpanElement {
    const spacer = document.createElement('span');
    spacer.className = 'aht-group-break';
    spacer.setAttribute('aria-hidden', 'true');
    return spacer;
  }

  destroy(): void {
    this.setActive(false);
    this.resizeObserver.disconnect();
    document.removeEventListener('pointerdown', this.onDocPointerDown);
    window.removeEventListener('pointermove', this.onWinPointerMove);
    window.removeEventListener('pointerup', this.onWinPointerUp);
    window.removeEventListener('pointercancel', this.onWinPointerUp);
    for (const unsub of this.unsubs) unsub();
    this.unsubs.length = 0;
    this.root.remove();
  }
}

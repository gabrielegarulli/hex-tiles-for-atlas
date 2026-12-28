import type { AtlasViewHandle } from './atlasBridge';
import {
  axialKey,
  clampSpan,
  hexLine,
  hexNeighbors,
  isCellInMapRect,
  MAX_HEX_TILES,
  pixelToAxial,
  resizeTileToPoint,
  ringNeighbors,
  strokeCells,
  tileFootprintCells,
  tilesOverlap,
  type ResizeCorner,
  type TilePlacement,
} from './hexGeometry';
import type { HexTileLayer, HoverKind } from './hexTileLayer';
import { sceneLevelKey, type HexTileStore, type ScopeSnapshot } from './tileStore';
import type { AxialCoord, GridOrientation, HexLayout, HexTile, PathKind, ToolPreferences } from './types';

export interface ControllerStateSource {
  isActive(): boolean;
  getPrefs(): Readonly<ToolPreferences>;
  closePopover(): void;
  setCursor(cursor: string): void;
  /** Newly painted tiles take this size from now on. */
  setBrushSpan(span: number): void;
  /** Says something above the bar until the next action. */
  showNote(note: string): void;
}

/** The selected tile: its handles, and the panel beside it. */
export interface TileSelection {
  getSelected(): HexTile | null;
  select(anchor: AxialCoord | null): void;
  /** The resize handle under a pointer position in client pixels, if any. */
  hitHandle(clientX: number, clientY: number): ResizeCorner | null;
  setDragging(kind: 'move' | 'resize' | null): void;
}

/** A tile being moved or resized. `base` is the scene as it was before the drag. */
interface TileDrag {
  readonly scopeKey: string;
  readonly base: ScopeSnapshot;
  readonly tile: HexTile;
  readonly orientation: GridOrientation;
  /** The handle being pulled, or `null` when the whole tile is moving. */
  readonly corner: ResizeCorner | null;
  readonly pressed: AxialCoord;
  placement: TilePlacement;
}

function resizeCursor(corner: ResizeCorner): string {
  return corner.sx === corner.sy ? 'nwse-resize' : 'nesw-resize';
}

type DragOperation =
  | 'paint'
  | 'fill'
  | 'road'
  | 'river'
  | 'erase'
  | 'erase-road'
  | 'erase-river'
  | 'reveal'
  | 'hide';

function hoverForOperation(op: DragOperation): HoverKind {
  if (op === 'erase-road' || op === 'erase-river') return 'erase';
  return op;
}

/**
 * Window-level capture pointer controller for selecting, moving, resizing, painting, filling,
 * drawing roads/rivers, erasing, revealing, and hiding hex tiles.
 * Listening on the window in capture phase intercepts left-click drags before PIXI's EventSystem
 * on `canvas`, preventing Atlas's marquee selection box while keeping right-drag panning and
 * wheel zooming intact.
 */
export class HexTileController {
  private dragging = false;
  private dragOp: DragOperation = 'paint';
  private dragOrientation: GridOrientation = 'flat';
  private dragScopeKey: string | null = null;
  private dragBefore: ScopeSnapshot | null = null;
  private dragStartHex: AxialCoord | null = null;
  /** The cell the pointer was last on: a fast drag skips cells, which are filled in from here. */
  private lastHex: AxialCoord | null = null;
  private pathMoved = false;
  private tileDrag: TileDrag | null = null;
  private readonly dragPlacedFootprints: Array<{ q: number; r: number; span: number }> = [];
  private readonly visited = new Set<string>();
  private rightDownPos: { x: number; y: number } | null = null;
  private suppressNextContextMenu = false;

  /** The view's own window: in a popout, the main window never hears of the pointer. */
  private readonly win: Window;

  private readonly onPointerDown = (e: PointerEvent): void => this.handlePointerDown(e);
  private readonly onMouseDown = (e: MouseEvent): void => this.handleMouseDown(e);
  private readonly onPointerMove = (e: PointerEvent): void => this.handlePointerMove(e);
  private readonly onPointerUp = (e: PointerEvent): void => this.handlePointerUp(e);
  private readonly onPointerLeave = (): void => {
    if (!this.dragging && !this.tileDrag) this.layer.setHover(null);
  };
  private readonly onContextMenu = (e: MouseEvent): void => {
    if (!this.suppressNextContextMenu) return;
    this.suppressNextContextMenu = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  constructor(
    private readonly handle: AtlasViewHandle,
    private readonly store: HexTileStore,
    private readonly layer: HexTileLayer,
    private readonly state: ControllerStateSource,
    private readonly selection: TileSelection,
  ) {
    this.win = handle.win;
    this.win.addEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.win.addEventListener('mousedown', this.onMouseDown, { capture: true });
    this.win.addEventListener('pointermove', this.onPointerMove, { capture: true });
    this.win.addEventListener('pointerup', this.onPointerUp, { capture: true });
    this.win.addEventListener('pointercancel', this.onPointerUp, { capture: true });
    this.win.addEventListener('contextmenu', this.onContextMenu, { capture: true });
    handle.canvas.addEventListener('pointerleave', this.onPointerLeave);
  }

  private worldPoint(e: PointerEvent): { x: number; y: number } {
    const rect = this.handle.canvas.getBoundingClientRect();
    return this.handle.viewport.toWorld(e.clientX - rect.left, e.clientY - rect.top);
  }

  private resolveOperation(altKey: boolean): DragOperation {
    const mode = this.state.getPrefs().mode;
    if (mode === 'reveal') return altKey ? 'hide' : 'reveal';
    if (mode === 'road') return altKey ? 'erase-road' : 'road';
    if (mode === 'river') return altKey ? 'erase-river' : 'river';
    if (mode === 'erase' || altKey) return 'erase';
    if (mode === 'fill') return 'fill';
    return 'paint';
  }

  private resolveHoverTarget(
    scopeKey: string,
    rawHex: AxialCoord,
    op: DragOperation,
    orientation: GridOrientation,
  ): { anchor: AxialCoord; span: number } {
    if (op === 'paint') {
      return { anchor: rawHex, span: clampSpan(this.state.getPrefs().span) };
    }
    if (op === 'fill' || op === 'erase' || op === 'reveal' || op === 'hide') {
      const hit = this.store.findTileAtCell(scopeKey, rawHex, orientation);
      if (hit && (hit.span ?? 1) > 1) {
        return { anchor: { q: hit.q, r: hit.r }, span: hit.span ?? 1 };
      }
    }
    return { anchor: rawHex, span: 1 };
  }

  private canActOnCanvas(): boolean {
    if (!this.state.isActive()) return false;
    const snap = this.handle.readState();
    return Boolean(snap.mapPath && snap.layout && !snap.isPlayerView && snap.isGMView);
  }

  private handleMouseDown(e: MouseEvent): void {
    if (e.target !== this.handle.canvas || e.button !== 0 || !this.canActOnCanvas()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  private handlePointerDown(e: PointerEvent): void {
    if (e.target !== this.handle.canvas || !this.state.isActive()) return;
    const snap = this.handle.readState();
    if (!snap.mapPath || !snap.layout || snap.isPlayerView || !snap.isGMView) return;

    // A right-click without a drag erases, or covers with fog: see `actOnRightClick`.
    // Right-drag still pans Atlas normally.
    if (e.button === 2) {
      this.rightDownPos = { x: e.clientX, y: e.clientY };
      return;
    }

    if (e.button !== 0) return;

    const prefs = this.state.getPrefs();
    const scopeKey = sceneLevelKey(snap.mapPath, snap.viewedLevel);
    if (prefs.mode === 'select' || prefs.mode === 'paint') {
      const corner = this.selection.hitHandle(e.clientX, e.clientY);
      const selected = corner ? this.selection.getSelected() : null;
      if (corner && selected) {
        this.takePress(e);
        this.beginTileDrag(scopeKey, selected, snap.layout, pixelToAxial(snap.layout, this.worldPoint(e)), corner);
        return;
      }
    }
    if (prefs.mode === 'select') {
      this.takePress(e);
      this.pressSelect(scopeKey, snap.layout, this.worldPoint(e));
      return;
    }

    const op = this.resolveOperation(e.altKey);
    if ((op === 'paint' || op === 'fill') && !prefs.imagePath) return;
    if ((op === 'reveal' || op === 'hide') && !this.store.isFogEnabled(scopeKey)) return;

    this.takePress(e);
    this.selection.select(null);
    if (op === 'fill') {
      this.fillFrom(scopeKey, snap.layout, pixelToAxial(snap.layout, this.worldPoint(e)));
      return;
    }

    this.dragging = true;
    this.dragOp = op;
    this.dragOrientation = snap.layout.orientation;
    this.dragScopeKey = scopeKey;
    this.dragBefore = this.store.snapshot(scopeKey);
    this.dragPlacedFootprints.length = 0;
    this.visited.clear();
    this.handle.viewport.plugins?.pause('drag');

    const hex = pixelToAxial(snap.layout, this.worldPoint(e));
    this.pathMoved = false;
    this.lastHex = hex;
    if (op === 'road' || op === 'river') {
      this.dragStartHex = hex;
    } else {
      this.dragStartHex = null;
      this.applyCells([hex]);
    }
    const hover = this.resolveHoverTarget(scopeKey, hex, op, snap.layout.orientation);
    this.layer.setHover(hover.anchor, hoverForOperation(op), hover.span);
  }

  /** Keeps a press for this plugin, so Atlas VTT doesn't act on it too. */
  private takePress(e: PointerEvent): void {
    e.preventDefault();
    e.stopImmediatePropagation();
    this.state.closePopover();
  }

  /** A press with the Select tool: turns a badge over, or picks up the tile under the pointer. */
  private pressSelect(scopeKey: string, layout: HexLayout, point: { x: number; y: number }): void {
    const badge = this.layer.badgeAt(point);
    if (badge) {
      this.store.flipTiles(scopeKey, [badge], layout.orientation);
      return;
    }
    const cell = pixelToAxial(layout, point);
    const hit = this.store.findTileAtCell(scopeKey, cell, layout.orientation);
    this.selection.select(hit);
    if (hit) this.beginTileDrag(scopeKey, hit, layout, cell, null);
  }

  private beginTileDrag(
    scopeKey: string,
    tile: HexTile,
    layout: HexLayout,
    pressed: AxialCoord,
    corner: ResizeCorner | null,
  ): void {
    this.tileDrag = {
      scopeKey,
      base: this.store.snapshot(scopeKey),
      tile,
      orientation: layout.orientation,
      corner,
      pressed,
      placement: { q: tile.q, r: tile.r, span: tile.span ?? 1 },
    };
    this.layer.setHover(null);
    if (corner) this.selection.setDragging('resize');
    this.handle.viewport.plugins?.pause('drag');
  }

  private moveTileDrag(drag: TileDrag, layout: HexLayout, point: { x: number; y: number }): void {
    if (layout.orientation !== drag.orientation) return;
    const { tile } = drag;
    const start: TilePlacement = { q: tile.q, r: tile.r, span: tile.span ?? 1 };
    let next: TilePlacement;
    if (drag.corner) {
      next = resizeTileToPoint(layout, start, drag.corner, point);
    } else {
      const cell = pixelToAxial(layout, point);
      next = {
        q: tile.q + cell.q - drag.pressed.q,
        r: tile.r + cell.r - drag.pressed.r,
        span: start.span,
      };
    }
    const now = drag.placement;
    if (next.q === now.q && next.r === now.r && next.span === now.span) return;
    drag.placement = next;
    this.selection.setDragging(drag.corner ? 'resize' : 'move');
    this.state.setCursor(drag.corner ? resizeCursor(drag.corner) : 'grabbing');
    if (this.store.transformTileLive(drag.scopeKey, drag.base, tile, next, drag.orientation)) {
      this.selection.select(next);
    }
  }

  private finishTileDrag(): void {
    const drag = this.tileDrag;
    if (!drag) return;
    this.tileDrag = null;
    this.handle.viewport.plugins?.resume('drag');
    this.store.commitStroke(drag.scopeKey, drag.base);
    this.selection.setDragging(null);
    if (!drag.corner) this.state.setCursor('grab');
    if (drag.corner && this.state.getPrefs().mode === 'paint') {
      this.state.setBrushSpan(drag.placement.span);
    }
  }

  /** Pointer feedback while nothing is being dragged. True when it has been dealt with here. */
  private hoverSelection(
    e: PointerEvent,
    mode: ToolPreferences['mode'],
    scopeKey: string,
    layout: HexLayout,
  ): boolean {
    if (mode === 'select' || mode === 'paint') {
      const corner = this.selection.hitHandle(e.clientX, e.clientY);
      if (corner) {
        this.layer.setHover(null);
        this.state.setCursor(resizeCursor(corner));
        return true;
      }
    }
    if (mode !== 'select') {
      this.state.setCursor('crosshair');
      return false;
    }
    const point = this.worldPoint(e);
    if (this.layer.badgeAt(point)) {
      this.layer.setHover(null);
      this.state.setCursor('pointer');
      return true;
    }
    const hit = this.store.findTileAtCell(scopeKey, pixelToAxial(layout, point), layout.orientation);
    this.state.setCursor(hit ? 'grab' : 'default');
    if (hit && hit.id !== this.selection.getSelected()?.id) this.layer.setHover(hit, 'select', hit.span ?? 1);
    else this.layer.setHover(null);
    return true;
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.dragging && !this.tileDrag && e.target !== this.handle.canvas) return;
    if (!this.state.isActive()) {
      this.layer.setHover(null);
      return;
    }
    const snap = this.handle.readState();
    if (!snap.mapPath || !snap.layout || snap.isPlayerView || !snap.isGMView) {
      this.layer.setHover(null);
      return;
    }

    if (this.tileDrag) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.moveTileDrag(this.tileDrag, snap.layout, this.worldPoint(e));
      return;
    }

    const scopeKey = sceneLevelKey(snap.mapPath, snap.viewedLevel);
    if (!this.dragging && this.hoverSelection(e, this.state.getPrefs().mode, scopeKey, snap.layout)) return;

    const op = this.dragging ? this.dragOp : this.resolveOperation(e.altKey);
    const hex = pixelToAxial(snap.layout, this.worldPoint(e));
    const hover = this.resolveHoverTarget(scopeKey, hex, op, snap.layout.orientation);
    this.layer.setHover(hover.anchor, hoverForOperation(op), hover.span);

    if (this.dragging) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (this.dragOp === 'road' || this.dragOp === 'river') {
        this.extendPathTo(this.dragOp, hex);
      } else {
        this.applyCells(this.lastHex ? strokeCells(this.lastHex, hex, this.dragOrientation) : [hex]);
        this.lastHex = hex;
      }
    }
  }

  /** The Fill tool: swaps the patch of like tiles under the pointer, or fills the gap there. */
  private fillFrom(scopeKey: string, layout: HexLayout, cell: AxialCoord): void {
    const { imagePath, scale } = this.state.getPrefs();
    if (!imagePath) return;
    const tile = this.store.findTileAtCell(scopeKey, cell, layout.orientation);
    if (tile) {
      const swapped = this.store.replacePatch(scopeKey, cell, imagePath, layout.orientation);
      this.state.showNote(swapped > 0
        ? `Changed ${swapped} ${swapped === 1 ? 'tile' : 'tiles'}. Undo puts ${swapped === 1 ? 'it' : 'them'} back.`
        : 'These tiles already have that image.');
      return;
    }
    const rect = this.handle.getMapRect();
    if (!rect) {
      this.state.showNote('This scene has no map image, so there is no edge to fill up to.');
      return;
    }
    if (!isCellInMapRect(layout, rect, cell)) {
      this.state.showNote('That cell is off the map.');
      return;
    }
    const added = this.store.fillGap(
      scopeKey,
      cell,
      (c) => isCellInMapRect(layout, rect, c),
      { imagePath, scale },
      layout.orientation,
    );
    const full = this.store.getTiles(scopeKey).length >= MAX_HEX_TILES;
    this.state.showNote(full
      ? `Placed ${added} ${added === 1 ? 'tile' : 'tiles'}. A scene can hold ${MAX_HEX_TILES.toLocaleString()}.`
      : `Filled ${added} ${added === 1 ? 'cell' : 'cells'}. Undo empties ${added === 1 ? 'it' : 'them'} again.`);
  }

  /** What a right-click does with the tool in use. False leaves the click to Atlas VTT's own menu. */
  private actOnRightClick(scopeKey: string, orientation: GridOrientation, hex: AxialCoord): boolean {
    const { mode } = this.state.getPrefs();
    switch (mode) {
      case 'select':
        return false;
      case 'reveal':
        if (!this.store.isFogEnabled(scopeKey)) return false;
        this.store.hideHexes(scopeKey, this.fogCells(scopeKey, hex, orientation));
        return true;
      case 'road':
      case 'river':
        this.store.removePaths(scopeKey, mode, [hex], orientation);
        return true;
      default:
        this.store.removeTiles(scopeKey, [hex], orientation);
        return true;
    }
  }

  private handlePointerUp(e: PointerEvent): void {
    if (this.rightDownPos && e.button === 2) {
      const dist = Math.hypot(e.clientX - this.rightDownPos.x, e.clientY - this.rightDownPos.y);
      this.rightDownPos = null;
      if (dist <= 5 && e.target === this.handle.canvas && this.state.isActive()) {
        const snap = this.handle.readState();
        if (snap.mapPath && snap.layout && !snap.isPlayerView && snap.isGMView) {
          const scopeKey = sceneLevelKey(snap.mapPath, snap.viewedLevel);
          const hex = pixelToAxial(snap.layout, this.worldPoint(e));
          if (this.actOnRightClick(scopeKey, snap.layout.orientation, hex)) {
            this.suppressNextContextMenu = true;
            window.setTimeout(() => { this.suppressNextContextMenu = false; }, 100);
          }
        }
      }
    }

    if (this.tileDrag) {
      e.stopImmediatePropagation();
      this.finishTileDrag();
      return;
    }
    if (!this.dragging) return;
    e.stopImmediatePropagation();
    this.finishDrag();
  }

  private extendPathTo(kind: PathKind, hex: AxialCoord): void {
    if (!this.dragScopeKey || !this.lastHex) return;
    if (hex.q === this.lastHex.q && hex.r === this.lastHex.r) return;
    const steps = hexLine(this.lastHex, hex, this.dragOrientation);
    for (let i = 0; i < steps.length - 1; i++) {
      this.store.connectPathEdgeLive(this.dragScopeKey, kind, steps[i]!, steps[i + 1]!, this.dragOrientation);
    }
    this.lastHex = hex;
    this.pathMoved = true;
  }

  private handlePathClick(scopeKey: string, kind: PathKind, hex: AxialCoord, orientation: GridOrientation): void {
    const record = this.store.getPathRecord(scopeKey, kind);
    const existing = record[axialKey(hex)];
    if (existing) {
      const variantCount = this.layer.getPathVariantCount(kind, existing.mask);
      this.store.cyclePathVariant(scopeKey, kind, hex, variantCount);
      return;
    }

    // Clicking an empty cell adjacent to exactly one existing road/river cell extends it by one step.
    const adjacent = hexNeighbors(hex, orientation).filter((n) => axialKey(n) in record);
    if (adjacent.length === 1) {
      this.store.connectPathEdge(scopeKey, kind, adjacent[0]!, hex, orientation);
    }
  }

  /** Applies the brush to the cells of a stroke it hasn't been on yet, in one go. */
  private applyCells(cells: readonly AxialCoord[]): void {
    const scopeKey = this.dragScopeKey;
    if (!scopeKey) return;
    const orientation = this.dragOrientation;
    const fresh = cells.filter((cell) => !this.visited.has(axialKey(cell)));
    if (fresh.length === 0) return;

    if (this.dragOp === 'paint') {
      this.paintCells(scopeKey, fresh, orientation);
      return;
    }
    for (const cell of fresh) this.visited.add(axialKey(cell));
    switch (this.dragOp) {
      case 'erase':
        this.store.removeTilesLive(scopeKey, fresh, orientation);
        break;
      case 'erase-road':
        this.store.removePathsLive(scopeKey, 'road', fresh, orientation);
        break;
      case 'erase-river':
        this.store.removePathsLive(scopeKey, 'river', fresh, orientation);
        break;
      case 'reveal':
        this.store.revealHexesLive(scopeKey, this.cellsToReveal(scopeKey, fresh, orientation));
        break;
      case 'hide':
        this.store.hideHexesLive(scopeKey, fresh.flatMap((cell) => this.fogCells(scopeKey, cell, orientation)));
        break;
    }
  }

  private paintCells(scopeKey: string, cells: readonly AxialCoord[], orientation: GridOrientation): void {
    const { imagePath, scale, span: brush } = this.state.getPrefs();
    if (!imagePath) return;
    const span = clampSpan(brush);
    const placed: AxialCoord[] = [];
    for (const { q, r } of cells) {
      if (span > 1 && this.dragPlacedFootprints.some((other) => tilesOverlap(other, { q, r, span }, orientation))) {
        continue;
      }
      this.visited.add(axialKey({ q, r }));
      this.dragPlacedFootprints.push({ q, r, span });
      placed.push({ q, r });
    }
    if (placed.length === 0) return;
    this.store.setTilesLive(scopeKey, placed.map(({ q, r }) => ({ q, r, imagePath, scale, span })), orientation);
  }

  /** The cells whose fog goes with `cell`. A tile's fog is on its anchor, and on the ground under it. */
  private fogCells(scopeKey: string, cell: AxialCoord, orientation: GridOrientation): AxialCoord[] {
    const tile = this.store.findTileAtCell(scopeKey, cell, orientation);
    if (!tile) return [cell];
    const anchor = { q: tile.q, r: tile.r };
    return this.store.isBareGroundFogged(scopeKey)
      ? [anchor, ...tileFootprintCells(tile, tile.span ?? 1, orientation)]
      : [anchor];
  }

  private cellsToReveal(scopeKey: string, cells: readonly AxialCoord[], orientation: GridOrientation): AxialCoord[] {
    const ring = this.store.getPreferences().revealRing === true;
    const found = new Map<string, AxialCoord>();
    for (const cell of cells) {
      const reached = [cell];
      if (ring) {
        const tile = this.store.findTileAtCell(scopeKey, cell, orientation);
        const covered = tile ? tileFootprintCells(tile, tile.span ?? 1, orientation) : [cell];
        reached.push(...covered.flatMap((c) => ringNeighbors(c, orientation)));
      }
      for (const near of reached) {
        for (const target of this.fogCells(scopeKey, near, orientation)) found.set(axialKey(target), target);
      }
    }
    return [...found.values()];
  }

  private finishDrag(): void {
    const op = this.dragOp;
    const orientation = this.dragOrientation;
    const scopeKey = this.dragScopeKey;
    const before = this.dragBefore;
    const startHex = this.dragStartHex;
    const moved = this.pathMoved;
    const onlyPlaced = this.dragPlacedFootprints.length === 1 ? this.dragPlacedFootprints[0]! : null;
    this.dragging = false;
    this.dragScopeKey = null;
    this.dragBefore = null;
    this.dragStartHex = null;
    this.lastHex = null;
    this.pathMoved = false;
    this.dragPlacedFootprints.length = 0;
    this.visited.clear();
    this.handle.viewport.plugins?.resume('drag');
    if (scopeKey && (op === 'road' || op === 'river') && !moved && startHex) {
      this.handlePathClick(scopeKey, op, startHex, orientation);
      return;
    }
    if (scopeKey && before) {
      this.store.commitStroke(scopeKey, before);
      // One tile painted: give it its handles straight away.
      if (op === 'paint' && onlyPlaced) this.selection.select(onlyPlaced);
    }
  }

  destroy(): void {
    if (this.dragging) this.finishDrag();
    this.finishTileDrag();
    this.layer.setHover(null);
    this.win.removeEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.win.removeEventListener('mousedown', this.onMouseDown, { capture: true });
    this.win.removeEventListener('pointermove', this.onPointerMove, { capture: true });
    this.win.removeEventListener('pointerup', this.onPointerUp, { capture: true });
    this.win.removeEventListener('pointercancel', this.onPointerUp, { capture: true });
    this.win.removeEventListener('contextmenu', this.onContextMenu, { capture: true });
    this.handle.canvas.removeEventListener('pointerleave', this.onPointerLeave);
  }
}

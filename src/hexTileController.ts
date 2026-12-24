import type { AtlasViewHandle } from './atlasBridge';
import {
  axialKey,
  clampSpan,
  hexLine,
  hexNeighbors,
  pixelToAxial,
  resizeTileToPoint,
  ringNeighbors,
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
 * Window-level capture pointer controller for selecting, moving, resizing, painting,
 * drawing roads/rivers, erasing, revealing, and hiding hex tiles.
 * Listening on `window` in capture phase intercepts left-click drags before PIXI's EventSystem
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
  private lastPathHex: AxialCoord | null = null;
  private pathMoved = false;
  private tileDrag: TileDrag | null = null;
  private readonly dragPlacedFootprints: Array<{ q: number; r: number; span: number }> = [];
  private readonly visited = new Set<string>();
  private rightDownPos: { x: number; y: number } | null = null;
  private suppressNextContextMenu = false;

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
    window.addEventListener('pointerdown', this.onPointerDown, { capture: true });
    window.addEventListener('mousedown', this.onMouseDown, { capture: true });
    window.addEventListener('pointermove', this.onPointerMove, { capture: true });
    window.addEventListener('pointerup', this.onPointerUp, { capture: true });
    window.addEventListener('pointercancel', this.onPointerUp, { capture: true });
    window.addEventListener('contextmenu', this.onContextMenu, { capture: true });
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
    if (op === 'erase' || op === 'reveal' || op === 'hide') {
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

    // Stationary right-click erases (only the active road/river layer in path mode, or re-hides in reveal mode);
    // right-drag still pans Atlas normally.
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
    if (op === 'paint' && !prefs.imagePath) return;
    if ((op === 'reveal' || op === 'hide') && !this.store.isFogEnabled(scopeKey)) return;

    this.takePress(e);
    this.selection.select(null);

    this.dragging = true;
    this.dragOp = op;
    this.dragOrientation = snap.layout.orientation;
    this.dragScopeKey = scopeKey;
    this.dragBefore = this.store.snapshot(scopeKey);
    this.dragPlacedFootprints.length = 0;
    this.visited.clear();
    this.handle.viewport.plugins?.pause('drag');

    const hex = pixelToAxial(snap.layout, this.worldPoint(e));
    if (op === 'road' || op === 'river') {
      this.dragStartHex = hex;
      this.lastPathHex = hex;
      this.pathMoved = false;
    } else {
      this.dragStartHex = null;
      this.lastPathHex = null;
      this.pathMoved = false;
      this.applyHex(hex);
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
        this.applyHex(hex);
      }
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
          const mode = this.state.getPrefs().mode;
          if (mode === 'reveal') {
            if (this.store.isFogEnabled(scopeKey)) {
              const hit = this.store.findTileAtCell(scopeKey, hex, snap.layout.orientation);
              this.store.hideHexes(scopeKey, [hit ? { q: hit.q, r: hit.r } : hex]);
            }
          } else if (mode === 'road' || mode === 'river') {
            this.store.removePaths(scopeKey, mode, [hex], snap.layout.orientation);
          } else {
            this.store.removeTiles(scopeKey, [hex], snap.layout.orientation);
          }
          this.suppressNextContextMenu = true;
          window.setTimeout(() => { this.suppressNextContextMenu = false; }, 100);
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
    if (!this.dragScopeKey || !this.lastPathHex) return;
    if (hex.q === this.lastPathHex.q && hex.r === this.lastPathHex.r) return;
    const steps = hexLine(this.lastPathHex, hex, this.dragOrientation);
    for (let i = 0; i < steps.length - 1; i++) {
      this.store.connectPathEdgeLive(this.dragScopeKey, kind, steps[i]!, steps[i + 1]!, this.dragOrientation);
    }
    this.lastPathHex = hex;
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

  private applyHex(hex: AxialCoord): void {
    if (!this.dragScopeKey) return;

    if (this.dragOp === 'paint') {
      const prefs = this.state.getPrefs();
      if (!prefs.imagePath) return;
      const span = clampSpan(prefs.span);
      const key = axialKey(hex);
      if (this.visited.has(key)) return;
      if (
        span > 1
        && this.dragPlacedFootprints.some((placed) =>
          tilesOverlap(placed, { q: hex.q, r: hex.r, span }, this.dragOrientation))
      ) {
        return;
      }
      this.visited.add(key);
      this.dragPlacedFootprints.push({ q: hex.q, r: hex.r, span });
      this.store.setTilesLive(
        this.dragScopeKey,
        [{ q: hex.q, r: hex.r, imagePath: prefs.imagePath, scale: prefs.scale, span }],
        this.dragOrientation,
      );
      return;
    }

    const key = axialKey(hex);
    if (this.visited.has(key)) return;
    this.visited.add(key);

    if (this.dragOp === 'erase') {
      this.store.removeTilesLive(this.dragScopeKey, [hex], this.dragOrientation);
      return;
    }
    if (this.dragOp === 'erase-road') {
      this.store.removePathsLive(this.dragScopeKey, 'road', [hex], this.dragOrientation);
      return;
    }
    if (this.dragOp === 'erase-river') {
      this.store.removePathsLive(this.dragScopeKey, 'river', [hex], this.dragOrientation);
      return;
    }
    if (this.dragOp === 'reveal') {
      const hit = this.store.findTileAtCell(this.dragScopeKey, hex, this.dragOrientation);
      const primary = hit ? { q: hit.q, r: hit.r } : hex;
      if (!this.store.getPreferences().revealRing) {
        this.store.revealHexesLive(this.dragScopeKey, [primary]);
        return;
      }
      const seen = new Set<string>([axialKey(primary)]);
      const targets: AxialCoord[] = [primary];
      const baseCells = hit && (hit.span ?? 1) > 1
        ? tileFootprintCells(hit, hit.span ?? 1, this.dragOrientation)
        : [hex];
      for (const cell of baseCells) {
        for (const neighbor of ringNeighbors(cell, this.dragOrientation)) {
          const neighborTile = this.store.findTileAtCell(this.dragScopeKey, neighbor, this.dragOrientation);
          const resolved = neighborTile ? { q: neighborTile.q, r: neighborTile.r } : neighbor;
          const rk = axialKey(resolved);
          if (seen.has(rk)) continue;
          seen.add(rk);
          targets.push(resolved);
        }
      }
      this.store.revealHexesLive(this.dragScopeKey, targets);
      return;
    }
    if (this.dragOp === 'hide') {
      const hit = this.store.findTileAtCell(this.dragScopeKey, hex, this.dragOrientation);
      this.store.hideHexesLive(this.dragScopeKey, [hit ? { q: hit.q, r: hit.r } : hex]);
    }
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
    this.lastPathHex = null;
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
    window.removeEventListener('pointerdown', this.onPointerDown, { capture: true });
    window.removeEventListener('mousedown', this.onMouseDown, { capture: true });
    window.removeEventListener('pointermove', this.onPointerMove, { capture: true });
    window.removeEventListener('pointerup', this.onPointerUp, { capture: true });
    window.removeEventListener('pointercancel', this.onPointerUp, { capture: true });
    window.removeEventListener('contextmenu', this.onContextMenu, { capture: true });
    this.handle.canvas.removeEventListener('pointerleave', this.onPointerLeave);
  }
}

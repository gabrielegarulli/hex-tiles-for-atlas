import type { AtlasViewHandle } from './atlasBridge';
import { axialKey, hexNeighbors, pixelToAxial } from './hexGeometry';
import type { HexTileLayer, HoverKind } from './hexTileLayer';
import { sceneLevelKey, type HexTileStore, type ScopeSnapshot } from './tileStore';
import type { AxialCoord, ToolPreferences } from './types';

export interface ControllerStateSource {
  isActive(): boolean;
  getPrefs(): Readonly<ToolPreferences>;
}

/**
 * Window-level capture pointer controller for painting, erasing, revealing, and hiding hex tiles.
 * Listening on `window` in capture phase intercepts left-click drags before PIXI's EventSystem
 * on `canvas`, preventing Atlas's marquee selection box while keeping right-drag panning and
 * wheel zooming intact.
 */
export class HexTileController {
  private dragging = false;
  private dragAction: HoverKind = 'paint';
  private dragScopeKey: string | null = null;
  private dragBefore: ScopeSnapshot | null = null;
  private readonly visited = new Set<string>();
  private rightDownPos: { x: number; y: number } | null = null;
  private suppressNextContextMenu = false;

  private readonly onPointerDown = (e: PointerEvent): void => this.handlePointerDown(e);
  private readonly onMouseDown = (e: MouseEvent): void => this.handleMouseDown(e);
  private readonly onPointerMove = (e: PointerEvent): void => this.handlePointerMove(e);
  private readonly onPointerUp = (e: PointerEvent): void => this.handlePointerUp(e);
  private readonly onPointerLeave = (): void => {
    if (!this.dragging) this.layer.setHover(null);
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

  private resolveAction(altKey: boolean): HoverKind {
    const mode = this.state.getPrefs().mode;
    if (mode === 'reveal') return altKey ? 'hide' : 'reveal';
    if (mode === 'erase' || altKey) return 'erase';
    return 'paint';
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

    // Stationary right-click erases (or re-hides in reveal mode); right-drag still pans Atlas normally.
    if (e.button === 2) {
      this.rightDownPos = { x: e.clientX, y: e.clientY };
      return;
    }

    if (e.button !== 0) return;

    const action = this.resolveAction(e.altKey);
    const prefs = this.state.getPrefs();
    const scopeKey = sceneLevelKey(snap.mapPath, snap.viewedLevel);
    if (action === 'paint' && !prefs.imagePath) return;
    if ((action === 'reveal' || action === 'hide') && !this.store.isFogEnabled(scopeKey)) return;

    e.preventDefault();
    e.stopImmediatePropagation();

    this.dragging = true;
    this.dragAction = action;
    this.dragScopeKey = scopeKey;
    this.dragBefore = this.store.snapshot(scopeKey);
    this.visited.clear();
    this.handle.viewport.plugins?.pause('drag');

    const hex = pixelToAxial(snap.layout, this.worldPoint(e));
    this.applyHex(hex);
    this.layer.setHover(hex, action);
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.dragging && e.target !== this.handle.canvas) return;
    if (!this.state.isActive()) {
      this.layer.setHover(null);
      return;
    }
    const snap = this.handle.readState();
    if (!snap.mapPath || !snap.layout || snap.isPlayerView || !snap.isGMView) {
      this.layer.setHover(null);
      return;
    }

    const action = this.dragging ? this.dragAction : this.resolveAction(e.altKey);
    const hex = pixelToAxial(snap.layout, this.worldPoint(e));
    this.layer.setHover(hex, action);

    if (this.dragging) {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.applyHex(hex);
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
          if (this.state.getPrefs().mode === 'reveal') {
            if (this.store.isFogEnabled(scopeKey)) this.store.hideHexes(scopeKey, [hex]);
          } else {
            this.store.removeTiles(scopeKey, [hex]);
          }
          this.suppressNextContextMenu = true;
          window.setTimeout(() => { this.suppressNextContextMenu = false; }, 100);
        }
      }
    }

    if (!this.dragging) return;
    e.stopImmediatePropagation();
    this.finishDrag();
  }

  private applyHex(hex: AxialCoord): void {
    if (!this.dragScopeKey) return;
    const key = axialKey(hex);
    if (this.visited.has(key)) return;
    this.visited.add(key);

    if (this.dragAction === 'erase') {
      this.store.removeTilesLive(this.dragScopeKey, [hex]);
      return;
    }
    if (this.dragAction === 'reveal') {
      const targets = this.store.getPreferences().revealRing ? [hex, ...hexNeighbors(hex)] : [hex];
      this.store.revealHexesLive(this.dragScopeKey, targets);
      return;
    }
    if (this.dragAction === 'hide') {
      this.store.hideHexesLive(this.dragScopeKey, [hex]);
      return;
    }
    const prefs = this.state.getPrefs();
    if (!prefs.imagePath) return;
    this.store.setTilesLive(this.dragScopeKey, [{ q: hex.q, r: hex.r, imagePath: prefs.imagePath, scale: prefs.scale }]);
  }

  private finishDrag(): void {
    const scopeKey = this.dragScopeKey;
    const before = this.dragBefore;
    this.dragging = false;
    this.dragScopeKey = null;
    this.dragBefore = null;
    this.visited.clear();
    this.handle.viewport.plugins?.resume('drag');
    if (scopeKey && before) {
      this.store.commitStroke(scopeKey, before);
    }
  }

  destroy(): void {
    if (this.dragging) this.finishDrag();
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

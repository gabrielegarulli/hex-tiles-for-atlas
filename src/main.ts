import { Notice, Plugin, TFile, View, type TAbstractFile, type WorkspaceLeaf } from 'obsidian';
import changelog from '../CHANGELOG.md';
import { ATLAS_VIEW_TYPE, discoverAtlasViews, type AtlasViewHandle } from './atlasBridge';
import { joinUpdateHub } from './atlasHub';
import { HexTileController } from './hexTileController';
import { HexTileLayer } from './hexTileLayer';
import { HexTileToolbar } from './hexTileToolbar';
import { forgetVaultImages } from './imagePicker';
import { resolvePathFolder } from './pathAssets';
import { HexTilesSettingTab } from './settingsTab';
import { RenameTracker } from './renameTracker';
import { TILE_IMAGE_RE } from './tileBackAssets';
import { TileOverlay } from './tileOverlay';
import { DEFAULT_RIVER_FOLDER, DEFAULT_ROAD_FOLDER, HexTileStore, sceneLevelKey } from './tileStore';
import type { PathKind } from './types';

/** How long an open map may stay out of reach before the plugin says so. */
const ATTACH_PATIENCE_MS = 15_000;
/** Renaming a folder reports each file in it: they are followed together after this long. */
const RENAME_DELAY_MS = 50;

interface MountedView {
  readonly handle: AtlasViewHandle;
  readonly layer: HexTileLayer;
  readonly toolbar: HexTileToolbar;
  readonly overlay: TileOverlay;
  readonly controller: HexTileController;
  readonly stopFollowingLevels: () => void;
}

export default class AtlasHexTilesPlugin extends Plugin {
  private store!: HexTileStore;
  private readonly mounted = new Map<WorkspaceLeaf, MountedView>();
  private scanTimer: number | null = null;
  private readonly renames = new RenameTracker();
  private renameTimer: number | null = null;
  private readonly watchedWindows = new WeakSet<Window>();
  /** Viewports that mounting failed on: trying again every scan would fail the same way. */
  private readonly brokenViewports = new WeakSet<object>();
  /** Open maps the plugin can't reach, and since when. */
  private readonly outOfReach = new Map<WorkspaceLeaf, number>();
  private saidOutOfReach = false;

  async onload(): Promise<void> {
    const saved: unknown = await this.loadData();
    this.store = new HexTileStore(saved, (data) => this.saveData(data));

    this.addSettingTab(new HexTilesSettingTab(this.app, this, this.store));

    this.addRibbonIcon('hexagon', 'Toggle Hex Tiles bar', () => this.toggleBarVisibility());

    this.addCommand({
      id: 'toggle-hex-tiles',
      name: 'Toggle Hex Tiles bar',
      callback: () => this.toggleBarVisibility(),
    });

    this.addCommand({
      id: 'reset-hex-tiles-position',
      name: 'Reset Hex Tiles toolbar position',
      callback: () => {
        this.store.setPreferences({ position: null, barVisible: true });
        this.syncViews();
      },
    });

    this.registerEvent(this.app.workspace.on('layout-change', () => this.syncViews()));
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.syncViews()));
    this.registerEvent(this.app.vault.on('create', (file) => this.followFile(file.path)));
    this.registerEvent(this.app.vault.on('modify', (file) => this.followFile(file.path)));
    this.registerEvent(this.app.vault.on('delete', (file) => this.followFile(file.path)));
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => this.followRename(file, oldPath)));

    this.watchKeys(window);
    this.registerEvent(this.app.workspace.on('window-open', (_, win) => this.watchKeys(win)));

    // Poll briefly so maps whose Pixi viewport finishes initializing asynchronously still attach.
    this.scanTimer = window.setInterval(() => this.syncViews(), 1200);
    this.app.workspace.onLayoutReady(() => this.syncViews());

    joinUpdateHub(this, changelog);
  }

  /** `data.json` was changed by something else, such as a sync service. */
  async onExternalSettingsChange(): Promise<void> {
    const saved: unknown = await this.loadData();
    this.store.replaceData(saved);
    this.syncViews();
  }

  onunload(): void {
    this.applyRenames();
    if (this.scanTimer !== null) {
      window.clearInterval(this.scanTimer);
      this.scanTimer = null;
    }
    for (const leaf of Array.from(this.mounted.keys())) {
      this.unmountLeaf(leaf);
    }
    this.store?.flushSave();
  }

  /** An image added, changed, removed or renamed: read again what shows it. */
  private followFile(path: string, oldPath?: string): void {
    const isImage = TILE_IMAGE_RE.test(path) || (oldPath !== undefined && TILE_IMAGE_RE.test(oldPath));
    if (isImage) forgetVaultImages();

    const prefs = this.store.getPreferences();
    const inFolder = (folder: string, p: string | undefined): boolean => {
      const trimmed = folder.trim();
      return Boolean(trimmed) && p !== undefined && p.startsWith(`${trimmed}/`);
    };

    if (inFolder(prefs.fogFolder, path) || inFolder(prefs.fogFolder, oldPath)) {
      for (const view of this.mounted.values()) view.layer.reloadFog();
    }

    const checkPathKind = (kind: PathKind, configured: string, defaultFolder: string): void => {
      const effective = resolvePathFolder(this.app, configured, defaultFolder, prefs.folder, kind);
      const boundPaths = Object.values(this.store.getPathMappings(kind)).map((b) => b?.imagePath ?? '');
      const touchesBound = boundPaths.includes(path) || (oldPath !== undefined && boundPaths.includes(oldPath));
      if (
        touchesBound
        || inFolder(configured, path)
        || inFolder(configured, oldPath)
        || inFolder(effective, path)
        || inFolder(effective, oldPath)
      ) {
        for (const view of this.mounted.values()) view.layer.reloadPaths(kind);
      }
    };

    checkPathKind('road', prefs.roadFolder, DEFAULT_ROAD_FOLDER);
    checkPathKind('river', prefs.riverFolder, DEFAULT_RIVER_FOLDER);

    if (isImage) {
      for (const view of this.mounted.values()) {
        view.layer.reloadTileAssets(path, oldPath);
        view.toolbar.refresh();
        view.overlay.refresh();
      }
    }
  }

  private followRename(file: TAbstractFile, oldPath: string): void {
    const isFile = file instanceof TFile;
    // Scenes at once: Atlas VTT is already showing the map under its new name.
    if (!isFile) this.store.renameSceneFolder(oldPath, file.path);
    else if (file.path.endsWith('.atlasmap')) this.store.renameScene(oldPath, file.path);

    if (isFile && !TILE_IMAGE_RE.test(oldPath)) return;
    this.renames.add(oldPath, file.path, !isFile);
    if (this.renameTimer !== null) window.clearTimeout(this.renameTimer);
    this.renameTimer = window.setTimeout(() => this.applyRenames(), RENAME_DELAY_MS);
  }

  private applyRenames(): void {
    if (this.renameTimer !== null) window.clearTimeout(this.renameTimer);
    this.renameTimer = null;
    if (this.renames.isEmpty()) return;
    const { renames } = this;
    const image = (path: string): string => renames.imagePath(path);
    const folder = (path: string): string => renames.folderPath(path);
    forgetVaultImages();
    for (const { toolbar } of this.mounted.values()) toolbar.followRenames(image, folder);
    this.store.renameAssets(image, folder);
    if (renames.hasFolders()) {
      for (const { layer } of this.mounted.values()) {
        layer.reloadTileAssets();
        layer.reloadPaths('river');
        layer.reloadPaths('road');
        layer.reloadFog();
      }
    }
    for (const [oldPath, path] of renames.takeFiles()) this.followFile(path, oldPath);
  }

  private syncViews(): void {
    const { handles, unreachable } = discoverAtlasViews(this.app);
    const live = new Set<WorkspaceLeaf>();

    for (const handle of handles) {
      live.add(handle.leaf);
      const existing = this.mounted.get(handle.leaf);
      // Re-mount if Atlas recreated the Pixi viewport or canvas for this leaf, or it moved to another window.
      if (
        existing
        && (existing.handle.viewport !== handle.viewport
          || existing.handle.canvas !== handle.canvas
          || existing.handle.win !== handle.win)
      ) {
        this.unmountLeaf(handle.leaf);
      }
      if (!this.mounted.has(handle.leaf)) {
        this.mountHandle(handle);
      }
      const entry = this.mounted.get(handle.leaf);
      if (!entry) {
        unreachable.push(handle.leaf);
        continue;
      }
      try {
        this.adoptLevels(entry.handle);
        entry.layer.syncIfChanged();
      } catch (err) {
        console.error('[hex-tiles-for-atlas] Could not draw on an Atlas VTT map:', err);
      }
      if (!entry.layer.canDraw()) unreachable.push(handle.leaf);
    }

    for (const leaf of Array.from(this.mounted.keys())) {
      if (!live.has(leaf)) this.unmountLeaf(leaf);
    }
    this.reportOutOfReach(unreachable);
  }

  /** Says once that a map stays out of reach, most likely as Atlas VTT changed in an update. */
  private reportOutOfReach(found: readonly WorkspaceLeaf[]): void {
    // Atlas VTT may put off setting up a map in a tab that isn't on screen.
    const leaves = found.filter((leaf) => leaf.view.containerEl.isShown());
    for (const leaf of Array.from(this.outOfReach.keys())) {
      if (!leaves.includes(leaf)) this.outOfReach.delete(leaf);
    }
    const now = Date.now();
    for (const leaf of leaves) {
      const since = this.outOfReach.get(leaf) ?? now;
      this.outOfReach.set(leaf, since);
      if (this.saidOutOfReach || now - since < ATTACH_PATIENCE_MS) continue;
      this.saidOutOfReach = true;
      console.warn('[hex-tiles-for-atlas] An open Atlas VTT map could not be reached.');
      new Notice('Hex Tiles can\'t draw on this map. Atlas VTT may have changed in an update: check for a newer version of Hex Tiles.', 12_000);
    }
  }

  /** A scene that was just given levels: its tiles belong to the first one. */
  private adoptLevels(handle: AtlasViewHandle): void {
    const { mapPath, firstLevel, isMapLoading } = handle.readState();
    if (mapPath && firstLevel && !isMapLoading) this.store.adoptFirstLevel(mapPath, firstLevel);
  }

  private mountHandle(handle: AtlasViewHandle): void {
    if (this.brokenViewports.has(handle.viewport)) return;
    this.watchKeys(handle.win);
    // Whatever was set up is taken down again if a later part fails.
    const undo: Array<() => void> = [];
    try {
      // First, so that the parts below find the tiles under the level they are on.
      this.adoptLevels(handle);
      const stopFollowingLevels = handle.subscribe(() => this.adoptLevels(handle));
      undo.push(stopFollowingLevels);
      const layer = new HexTileLayer(this.app, handle, this.store);
      undo.push(() => layer.destroy());
      const toolbar = new HexTileToolbar(
        this.app,
        handle,
        this.store,
        (active) => {
          if (!active) layer.setHover(null);
        },
        {
          preloadPaths: (kind) => layer.preloadPaths(kind),
          getPathBankSummary: (kind) => layer.getPathBankSummary(kind),
          onPathBankUpdate: (listener) => layer.onPathBankUpdate(listener),
        },
      );
      undo.push(() => toolbar.destroy());
      const overlay = new TileOverlay(this.app, handle, this.store, layer, toolbar);
      undo.push(() => overlay.destroy());
      const controller = new HexTileController(handle, this.store, layer, toolbar, overlay);
      this.mounted.set(handle.leaf, { handle, layer, toolbar, overlay, controller, stopFollowingLevels });
    } catch (err) {
      console.error('[hex-tiles-for-atlas] Could not attach to an Atlas VTT map:', err);
      this.brokenViewports.add(handle.viewport);
      for (const step of undo.reverse()) {
        try {
          step();
        } catch {
          // The part that failed may not come apart cleanly either.
        }
      }
    }
  }

  private unmountLeaf(leaf: WorkspaceLeaf): void {
    const entry = this.mounted.get(leaf);
    if (!entry) return;
    entry.stopFollowingLevels();
    entry.controller.destroy();
    entry.overlay.destroy();
    entry.toolbar.destroy();
    entry.layer.destroy();
    this.mounted.delete(leaf);
  }

  /** The map in use in `win`. */
  private activeMounted(win: Window): MountedView | null {
    const leaf = win === window
      ? this.app.workspace.getMostRecentLeaf()
      : this.app.workspace.getActiveViewOfType(View)?.leaf;
    const entry = leaf ? this.mounted.get(leaf) : undefined;
    return entry?.handle.win === win ? entry : null;
  }

  private toggleBarVisibility(): void {
    const currentlyVisible = this.store.getPreferences().barVisible !== false;
    this.store.setPreferences({ barVisible: !currentlyVisible });
    this.syncViews();
  }

  /** Listens for keys in a window. Popouts have their own events, which the main window never hears of. */
  private watchKeys(win: Window): void {
    if (this.watchedWindows.has(win)) return;
    this.watchedWindows.add(win);
    this.registerDomEvent(win, 'keydown', (e) => this.handleKeydown(e, win));
    // Ahead of Atlas VTT's own undo, which would take back a change of its own for the same key press.
    this.registerDomEvent(win, 'keydown', (e) => this.handleUndoKey(e, win), { capture: true });
  }

  /** Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl/Cmd+Y while the toolbar is in use. */
  private handleUndoKey(e: KeyboardEvent, win: Window): void {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || isTyping(e)) return;
    const key = e.key.toLowerCase();
    if (key !== 'z' && !(key === 'y' && !e.shiftKey)) return;
    const entry = this.activeMounted(win);
    if (!entry?.toolbar.isActive()) return;
    // Focus in a dialog or another pane: the key is meant for that.
    const target = e.composedPath()[0] as Partial<Node> | undefined;
    const inView = e.composedPath().includes(entry.handle.containerEl);
    if (!inView && target?.nodeName !== 'BODY') return;

    const snap = entry.handle.readState();
    if (!snap.mapPath) return;
    const scopeKey = sceneLevelKey(snap.mapPath, snap.viewedLevel);
    const isRedo = key === 'y' || e.shiftKey;
    if (!(isRedo ? this.store.redo(scopeKey) : this.store.undo(scopeKey))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  private handleKeydown(e: KeyboardEvent, win: Window): void {
    if (isTyping(e)) return;
    const entry = this.activeMounted(win);
    if (!entry) return;

    if (e.key === 'Escape') {
      if (entry.toolbar.hasOpenPopover()) {
        entry.toolbar.closePopover();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (entry.overlay.handleEscape()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (entry.toolbar.isActive()) {
        entry.toolbar.setActive(false);
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }

    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'x') {
      if (this.store.getPreferences().barVisible === false) return;
      entry.toolbar.setActive(!entry.toolbar.isActive());
      e.preventDefault();
      e.stopPropagation();
    }
  }
}

/** True for a key pressed in a text box or list, of any window. */
function isTyping(e: KeyboardEvent): boolean {
  const target = e.composedPath()[0] as Partial<HTMLElement> | undefined;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '') || target?.isContentEditable === true;
}

import { Plugin, TFile, type WorkspaceLeaf } from 'obsidian';
import { ATLAS_VIEW_TYPE, discoverAtlasViews, type AtlasViewHandle } from './atlasBridge';
import { HexTileController } from './hexTileController';
import { HexTileLayer } from './hexTileLayer';
import { HexTileToolbar } from './hexTileToolbar';
import { resolvePathFolder } from './pathAssets';
import { HexTilesSettingTab } from './settingsTab';
import { TILE_IMAGE_RE } from './tileBackAssets';
import { TileOverlay } from './tileOverlay';
import { DEFAULT_RIVER_FOLDER, DEFAULT_ROAD_FOLDER, HexTileStore, sceneLevelKey } from './tileStore';
import type { PathKind } from './types';

interface MountedView {
  readonly handle: AtlasViewHandle;
  readonly layer: HexTileLayer;
  readonly toolbar: HexTileToolbar;
  readonly overlay: TileOverlay;
  readonly controller: HexTileController;
}

export default class AtlasHexTilesPlugin extends Plugin {
  private store!: HexTileStore;
  private readonly mounted = new Map<WorkspaceLeaf, MountedView>();
  private scanTimer: number | null = null;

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
    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        if (file instanceof TFile && file.path.endsWith('.atlasmap')) {
          this.store.renameScene(oldPath, file.path);
        }
      }),
    );

    // A fog, road, or river image added, changed, removed or renamed in its folder: reload that layer.
    const onAssetFileChange = (path: string, oldPath?: string): void => {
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

      if (TILE_IMAGE_RE.test(path) || (oldPath !== undefined && TILE_IMAGE_RE.test(oldPath))) {
        for (const view of this.mounted.values()) {
          view.layer.reloadTileAssets(path, oldPath);
          view.overlay.refresh();
        }
      }
    };
    this.registerEvent(this.app.vault.on('create', (file) => onAssetFileChange(file.path)));
    this.registerEvent(this.app.vault.on('modify', (file) => onAssetFileChange(file.path)));
    this.registerEvent(this.app.vault.on('delete', (file) => onAssetFileChange(file.path)));
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => onAssetFileChange(file.path, oldPath)));

    this.registerDomEvent(window, 'keydown', (e) => this.handleKeydown(e));

    // Poll briefly so maps whose Pixi viewport finishes initializing asynchronously still attach.
    this.scanTimer = window.setInterval(() => this.syncViews(), 1200);
    this.app.workspace.onLayoutReady(() => this.syncViews());
  }

  onunload(): void {
    if (this.scanTimer !== null) {
      window.clearInterval(this.scanTimer);
      this.scanTimer = null;
    }
    for (const leaf of Array.from(this.mounted.keys())) {
      this.unmountLeaf(leaf);
    }
    this.store?.flushSave();
  }

  private syncViews(): void {
    const handles = discoverAtlasViews(this.app);
    const live = new Set<WorkspaceLeaf>();

    for (const handle of handles) {
      live.add(handle.leaf);
      const existing = this.mounted.get(handle.leaf);
      // Re-mount if Atlas recreated the Pixi viewport or canvas for this leaf.
      if (existing && (existing.handle.viewport !== handle.viewport || existing.handle.canvas !== handle.canvas)) {
        this.unmountLeaf(handle.leaf);
      }
      if (!this.mounted.has(handle.leaf)) {
        this.mountHandle(handle);
      }
    }

    for (const leaf of Array.from(this.mounted.keys())) {
      if (!live.has(leaf)) this.unmountLeaf(leaf);
    }
  }

  private mountHandle(handle: AtlasViewHandle): void {
    const layer = new HexTileLayer(this.app, handle, this.store);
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
    const overlay = new TileOverlay(this.app, handle, this.store, layer, toolbar);
    const controller = new HexTileController(handle, this.store, layer, toolbar, overlay);
    this.mounted.set(handle.leaf, { handle, layer, toolbar, overlay, controller });
  }

  private unmountLeaf(leaf: WorkspaceLeaf): void {
    const entry = this.mounted.get(leaf);
    if (!entry) return;
    entry.controller.destroy();
    entry.overlay.destroy();
    entry.toolbar.destroy();
    entry.layer.destroy();
    this.mounted.delete(leaf);
  }

  private activeMounted(): MountedView | null {
    const leaf = this.app.workspace.getMostRecentLeaf();
    if (!leaf || leaf.view.getViewType() !== ATLAS_VIEW_TYPE) return null;
    return this.mounted.get(leaf) ?? null;
  }

  private toggleBarVisibility(): void {
    const currentlyVisible = this.store.getPreferences().barVisible !== false;
    this.store.setPreferences({ barVisible: !currentlyVisible });
    this.syncViews();
  }

  private handleKeydown(e: KeyboardEvent): void {
    const target = e.target;
    if (
      target instanceof HTMLInputElement
      || target instanceof HTMLTextAreaElement
      || target instanceof HTMLSelectElement
      || (target instanceof HTMLElement && target.isContentEditable)
    ) {
      return;
    }

    const entry = this.activeMounted();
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
      return;
    }

    if (entry.toolbar.isActive() && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      const snap = entry.handle.readState();
      if (!snap.mapPath) return;
      const scopeKey = sceneLevelKey(snap.mapPath, snap.viewedLevel);
      const handled = e.shiftKey ? this.store.redo(scopeKey) : this.store.undo(scopeKey);
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
  }
}

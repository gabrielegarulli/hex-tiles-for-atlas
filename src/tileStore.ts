import { axialKey, clampScale, DEFAULT_HEX_TILE_SCALE, MAX_HEX_TILES } from './hexGeometry';
import type {
  AxialCoord,
  HexTile,
  HexTileInput,
  PluginPersistedData,
  SceneFogState,
  ScenesTileRecord,
  ToolbarPosition,
} from './types';

export const DEFAULT_TILE_FOLDER = 'atlas-vtt/assets/hex-tiles';
export const DEFAULT_FOG_FOLDER = 'atlas-vtt/assets/hex-fog';
/** Large enough that neighbouring clouds blanket the hexes between them. */
export const DEFAULT_FOG_SCALE = 2.15;
export const FOG_SCALE_RANGE = { min: 0.5, max: 4 } as const;

export function clampFogScale(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_FOG_SCALE;
  return Math.min(FOG_SCALE_RANGE.max, Math.max(FOG_SCALE_RANGE.min, Math.round(value * 100) / 100));
}
const MAX_HISTORY = 50;

export function sceneLevelKey(mapPath: string, levelId?: string | null): string {
  return levelId ? `${mapPath}::${levelId}` : mapPath;
}

export interface ScopeSnapshot {
  readonly tiles: Record<string, HexTile>;
  readonly fog: SceneFogState | null;
}

interface HistoryEntry {
  readonly scopeKey: string;
  readonly before: ScopeSnapshot;
  readonly after: ScopeSnapshot;
}

function cloneTiles(rec: Readonly<Record<string, HexTile>>): Record<string, HexTile> {
  const out: Record<string, HexTile> = {};
  for (const [k, v] of Object.entries(rec)) out[k] = { ...v };
  return out;
}

function cloneFog(fog: SceneFogState | null | undefined): SceneFogState | null {
  if (!fog) return null;
  return { enabled: fog.enabled, revealed: { ...fog.revealed } };
}

function snapshotsEqual(a: ScopeSnapshot, b: ScopeSnapshot): boolean {
  const aTileKeys = Object.keys(a.tiles);
  const bTileKeys = Object.keys(b.tiles);
  if (aTileKeys.length !== bTileKeys.length) return false;
  for (const k of aTileKeys) {
    const at = a.tiles[k];
    const bt = b.tiles[k];
    if (!at || !bt || at.imagePath !== bt.imagePath || at.scale !== bt.scale) return false;
  }

  const af = a.fog;
  const bf = b.fog;
  if ((af?.enabled ?? false) !== (bf?.enabled ?? false)) return false;
  const aRev = Object.keys(af?.revealed ?? {});
  const bRev = Object.keys(bf?.revealed ?? {});
  if (aRev.length !== bRev.length) return false;
  for (const k of aRev) {
    if (!bf?.revealed[k]) return false;
  }
  return true;
}

function sanitizePersisted(raw: unknown): PluginPersistedData {
  const base: PluginPersistedData = {
    version: 1,
    scenes: {},
    fog: {},
    preferences: {
      folder: DEFAULT_TILE_FOLDER,
      scale: DEFAULT_HEX_TILE_SCALE,
      fogFolder: DEFAULT_FOG_FOLDER,
      fogScale: DEFAULT_FOG_SCALE,
      barVisible: true,
      gmFogTranslucent: false,
      revealRing: false,
    },
  };
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;

  if (obj.preferences && typeof obj.preferences === 'object') {
    const prefs = obj.preferences as Record<string, unknown>;
    if (typeof prefs.folder === 'string') base.preferences.folder = prefs.folder;
    if (typeof prefs.scale === 'number') base.preferences.scale = clampScale(prefs.scale);
    if (typeof prefs.fogFolder === 'string') base.preferences.fogFolder = prefs.fogFolder;
    if (typeof prefs.fogScale === 'number') base.preferences.fogScale = clampFogScale(prefs.fogScale);
    if (typeof prefs.barVisible === 'boolean') base.preferences.barVisible = prefs.barVisible;
    if (typeof prefs.gmFogTranslucent === 'boolean') base.preferences.gmFogTranslucent = prefs.gmFogTranslucent;
    if (typeof prefs.revealRing === 'boolean') base.preferences.revealRing = prefs.revealRing;
    if (prefs.position && typeof prefs.position === 'object') {
      const pos = prefs.position as Record<string, unknown>;
      if (typeof pos.x === 'number' && Number.isFinite(pos.x) && typeof pos.y === 'number' && Number.isFinite(pos.y)) {
        base.preferences.position = { x: Math.round(pos.x), y: Math.round(pos.y) };
      }
    }
  }

  if (obj.scenes && typeof obj.scenes === 'object') {
    for (const [scopeKey, rawTiles] of Object.entries(obj.scenes as Record<string, unknown>)) {
      if (!rawTiles || typeof rawTiles !== 'object') continue;
      const clean: Record<string, HexTile> = {};
      for (const entry of Object.values(rawTiles as Record<string, unknown>)) {
        if (!entry || typeof entry !== 'object') continue;
        const t = entry as Record<string, unknown>;
        if (typeof t.q !== 'number' || !Number.isInteger(t.q)) continue;
        if (typeof t.r !== 'number' || !Number.isInteger(t.r)) continue;
        if (typeof t.imagePath !== 'string' || t.imagePath.trim() === '') continue;
        const key = axialKey({ q: t.q, r: t.r });
        clean[key] = {
          id: key,
          q: t.q,
          r: t.r,
          imagePath: t.imagePath,
          scale: typeof t.scale === 'number' ? clampScale(t.scale) : DEFAULT_HEX_TILE_SCALE,
        };
      }
      if (Object.keys(clean).length > 0) base.scenes[scopeKey] = clean;
    }
  }

  if (obj.fog && typeof obj.fog === 'object') {
    for (const [scopeKey, rawFog] of Object.entries(obj.fog as Record<string, unknown>)) {
      if (!rawFog || typeof rawFog !== 'object') continue;
      const f = rawFog as Record<string, unknown>;
      const enabled = f.enabled === true;
      const revealed: Record<string, true> = {};
      if (f.revealed && typeof f.revealed === 'object') {
        for (const [k, v] of Object.entries(f.revealed as Record<string, unknown>)) {
          if (v === true && /^-?\d+,-?\d+$/.test(k)) revealed[k] = true;
        }
      }
      if (enabled || Object.keys(revealed).length > 0) {
        base.fog[scopeKey] = { enabled, revealed };
      }
    }
  }

  return base;
}

/**
 * Manages hex tiles & hex fog of war across scenes & levels with unified undo/redo and persistence.
 */
export class HexTileStore {
  private data: PluginPersistedData;
  private readonly past: HistoryEntry[] = [];
  private readonly future: HistoryEntry[] = [];
  private readonly listeners = new Set<() => void>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    initialData: unknown,
    private readonly persist: (data: PluginPersistedData) => Promise<void> | void,
  ) {
    this.data = sanitizePersisted(initialData);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getPreferences(): Readonly<{
    folder: string;
    scale: number;
    fogFolder: string;
    fogScale: number;
    position?: ToolbarPosition | null | undefined;
    barVisible?: boolean | undefined;
    gmFogTranslucent?: boolean | undefined;
    revealRing?: boolean | undefined;
  }> {
    return this.data.preferences;
  }

  setPreferences(changes: Partial<{
    folder: string;
    scale: number;
    fogFolder: string;
    fogScale: number;
    position: ToolbarPosition | null;
    barVisible: boolean;
    gmFogTranslucent: boolean;
    revealRing: boolean;
  }>): void {
    if (changes.folder !== undefined) this.data.preferences.folder = changes.folder;
    if (changes.scale !== undefined) this.data.preferences.scale = clampScale(changes.scale);
    if (changes.fogFolder !== undefined) this.data.preferences.fogFolder = changes.fogFolder;
    if (changes.fogScale !== undefined) this.data.preferences.fogScale = clampFogScale(changes.fogScale);
    if (changes.position !== undefined) this.data.preferences.position = changes.position;
    if (changes.barVisible !== undefined) this.data.preferences.barVisible = changes.barVisible;
    if (changes.gmFogTranslucent !== undefined) this.data.preferences.gmFogTranslucent = changes.gmFogTranslucent;
    if (changes.revealRing !== undefined) this.data.preferences.revealRing = changes.revealRing;
    this.notifyAndSave();
  }

  getTiles(scopeKey: string): readonly HexTile[] {
    const rec = this.data.scenes[scopeKey];
    return rec ? Object.values(rec) : [];
  }

  getTileRecord(scopeKey: string): Readonly<Record<string, HexTile>> {
    return this.data.scenes[scopeKey] ?? {};
  }

  isFogEnabled(scopeKey: string): boolean {
    return this.data.fog[scopeKey]?.enabled === true;
  }

  isRevealed(scopeKey: string, coord: AxialCoord): boolean {
    return this.data.fog[scopeKey]?.revealed[axialKey(coord)] === true;
  }

  getRevealedSet(scopeKey: string): Readonly<Record<string, true>> {
    return this.data.fog[scopeKey]?.revealed ?? {};
  }

  setFogEnabled(scopeKey: string, enabled: boolean): void {
    const before = this.snapshot(scopeKey);
    const current = this.data.fog[scopeKey];
    if ((current?.enabled ?? false) === enabled) return;
    const nextFog: SceneFogState = { enabled, revealed: { ...(current?.revealed ?? {}) } };
    this.commit(scopeKey, before, { tiles: before.tiles, fog: nextFog });
  }

  revealHexesLive(scopeKey: string, coords: readonly AxialCoord[]): boolean {
    if (coords.length === 0) return false;
    const fog = this.ensureFogRecord(scopeKey);
    let changed = false;
    for (const c of coords) {
      const k = axialKey(c);
      if (!fog.revealed[k]) {
        fog.revealed[k] = true;
        changed = true;
      }
    }
    if (!changed) return false;
    for (const listener of this.listeners) listener();
    return true;
  }

  hideHexesLive(scopeKey: string, coords: readonly AxialCoord[]): boolean {
    if (coords.length === 0) return false;
    const fog = this.data.fog[scopeKey];
    if (!fog) return false;
    let changed = false;
    for (const c of coords) {
      const k = axialKey(c);
      if (fog.revealed[k]) {
        delete fog.revealed[k];
        changed = true;
      }
    }
    if (!changed) return false;
    for (const listener of this.listeners) listener();
    return true;
  }

  revealHexes(scopeKey: string, coords: readonly AxialCoord[]): void {
    const before = this.snapshot(scopeKey);
    if (!this.revealHexesLive(scopeKey, coords)) return;
    this.commit(scopeKey, before, this.snapshot(scopeKey));
  }

  hideHexes(scopeKey: string, coords: readonly AxialCoord[]): void {
    const before = this.snapshot(scopeKey);
    if (!this.hideHexesLive(scopeKey, coords)) return;
    this.commit(scopeKey, before, this.snapshot(scopeKey));
  }

  revealAll(scopeKey: string): void {
    const tiles = this.getTiles(scopeKey);
    if (tiles.length === 0) return;
    this.revealHexes(scopeKey, tiles.map((t) => ({ q: t.q, r: t.r })));
  }

  hideAll(scopeKey: string): void {
    const before = this.snapshot(scopeKey);
    const current = this.data.fog[scopeKey];
    if (!current || Object.keys(current.revealed).length === 0) return;
    this.commit(scopeKey, before, { tiles: before.tiles, fog: { enabled: current.enabled, revealed: {} } });
  }

  canUndo(scopeKey: string): boolean {
    return this.past.some((e) => e.scopeKey === scopeKey);
  }

  canRedo(scopeKey: string): boolean {
    return this.future.some((e) => e.scopeKey === scopeKey);
  }

  /** Applies tile changes immediately without recording an undo step yet (used mid-drag). */
  setTilesLive(scopeKey: string, entries: readonly HexTileInput[]): boolean {
    if (entries.length === 0) return false;
    const next = cloneTiles(this.data.scenes[scopeKey] ?? {});
    let count = Object.keys(next).length;
    let changed = false;
    for (const entry of entries) {
      const key = axialKey(entry);
      const scale = clampScale(entry.scale ?? this.data.preferences.scale);
      const prev = next[key];
      if (prev && prev.imagePath === entry.imagePath && prev.scale === scale) continue;
      if (!prev && count >= MAX_HEX_TILES) continue;
      if (!prev) count += 1;
      next[key] = { id: key, q: entry.q, r: entry.r, imagePath: entry.imagePath, scale };
      changed = true;
    }
    if (!changed) return false;
    this.applyTiles(scopeKey, next);
    for (const listener of this.listeners) listener();
    return true;
  }

  /** Removes tiles immediately without recording an undo step yet (used mid-drag). */
  removeTilesLive(scopeKey: string, coords: readonly AxialCoord[]): boolean {
    if (coords.length === 0) return false;
    const next = cloneTiles(this.data.scenes[scopeKey] ?? {});
    let changed = false;
    for (const coord of coords) {
      const key = axialKey(coord);
      if (key in next) {
        delete next[key];
        changed = true;
      }
    }
    if (!changed) return false;
    this.applyTiles(scopeKey, next);
    for (const listener of this.listeners) listener();
    return true;
  }

  /** Records a completed drag stroke (paint, erase, reveal, or hide) as one undo step. */
  commitStroke(scopeKey: string, beforeSnapshot: ScopeSnapshot): void {
    const after = this.snapshot(scopeKey);
    if (snapshotsEqual(beforeSnapshot, after)) return;
    this.commit(scopeKey, beforeSnapshot, after);
  }

  /** Snapshot of the current scope's tiles & fog (for `commitStroke`). */
  snapshot(scopeKey: string): ScopeSnapshot {
    return {
      tiles: cloneTiles(this.data.scenes[scopeKey] ?? {}),
      fog: cloneFog(this.data.fog[scopeKey]),
    };
  }

  setTiles(scopeKey: string, entries: readonly HexTileInput[]): void {
    const before = this.snapshot(scopeKey);
    if (!this.setTilesLive(scopeKey, entries)) return;
    this.commit(scopeKey, before, this.snapshot(scopeKey));
  }

  removeTiles(scopeKey: string, coords: readonly AxialCoord[]): void {
    const before = this.snapshot(scopeKey);
    if (!this.removeTilesLive(scopeKey, coords)) return;
    this.commit(scopeKey, before, this.snapshot(scopeKey));
  }

  clearTiles(scopeKey: string): void {
    const before = this.snapshot(scopeKey);
    if (Object.keys(before.tiles).length === 0) return;
    this.commit(scopeKey, before, { tiles: {}, fog: before.fog });
  }

  setAllScale(scopeKey: string, scale: number): void {
    const clamped = clampScale(scale);
    const before = this.snapshot(scopeKey);
    const keys = Object.keys(before.tiles);
    if (keys.length === 0) return;
    const nextTiles = cloneTiles(before.tiles);
    let changed = false;
    for (const key of keys) {
      const tile = nextTiles[key]!;
      if (tile.scale !== clamped) {
        nextTiles[key] = { ...tile, scale: clamped };
        changed = true;
      }
    }
    if (!changed) return;
    this.commit(scopeKey, before, { tiles: nextTiles, fog: before.fog });
  }

  /** Renames persisted scene scope keys when an `.atlasmap` file is renamed in the vault. */
  renameScene(oldPath: string, newPath: string): void {
    let changed = false;
    const remap = <T>(record: Record<string, T>): Record<string, T> => {
      const out: Record<string, T> = {};
      for (const [key, val] of Object.entries(record)) {
        if (key === oldPath) {
          out[newPath] = val;
          changed = true;
        } else if (key.startsWith(`${oldPath}::`)) {
          out[`${newPath}${key.slice(oldPath.length)}`] = val;
          changed = true;
        } else {
          out[key] = val;
        }
      }
      return out;
    };
    const nextScenes: ScenesTileRecord = remap(this.data.scenes);
    const nextFog = remap(this.data.fog);
    if (!changed) return;
    this.data.scenes = nextScenes;
    this.data.fog = nextFog;
    this.notifyAndSave();
  }

  undo(scopeKey: string): boolean {
    for (let i = this.past.length - 1; i >= 0; i--) {
      if (this.past[i]!.scopeKey !== scopeKey) continue;
      const [entry] = this.past.splice(i, 1);
      if (!entry) return false;
      this.applySnapshot(scopeKey, entry.before);
      this.future.push(entry);
      this.notifyAndSave();
      return true;
    }
    return false;
  }

  redo(scopeKey: string): boolean {
    for (let i = this.future.length - 1; i >= 0; i--) {
      if (this.future[i]!.scopeKey !== scopeKey) continue;
      const [entry] = this.future.splice(i, 1);
      if (!entry) return false;
      this.applySnapshot(scopeKey, entry.after);
      this.past.push(entry);
      this.notifyAndSave();
      return true;
    }
    return false;
  }

  flushSave(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    void this.persist(this.data);
  }

  private ensureFogRecord(scopeKey: string): SceneFogState {
    let fog = this.data.fog[scopeKey];
    if (!fog) {
      fog = { enabled: false, revealed: {} };
      this.data.fog[scopeKey] = fog;
    }
    return fog;
  }

  private commit(scopeKey: string, before: ScopeSnapshot, after: ScopeSnapshot): void {
    this.applySnapshot(scopeKey, after);
    this.past.push({ scopeKey, before, after });
    if (this.past.length > MAX_HISTORY) this.past.shift();
    for (let i = this.future.length - 1; i >= 0; i--) {
      if (this.future[i]!.scopeKey === scopeKey) this.future.splice(i, 1);
    }
    this.notifyAndSave();
  }

  private applySnapshot(scopeKey: string, snap: ScopeSnapshot): void {
    this.applyTiles(scopeKey, snap.tiles);
    if (!snap.fog || (!snap.fog.enabled && Object.keys(snap.fog.revealed).length === 0)) {
      delete this.data.fog[scopeKey];
    } else {
      this.data.fog[scopeKey] = cloneFog(snap.fog)!;
    }
  }

  private applyTiles(scopeKey: string, next: Record<string, HexTile>): void {
    if (Object.keys(next).length === 0) {
      delete this.data.scenes[scopeKey];
    } else {
      this.data.scenes[scopeKey] = cloneTiles(next);
    }
  }

  private notifyAndSave(): void {
    for (const listener of this.listeners) listener();
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.persist(this.data);
    }, 250);
  }
}

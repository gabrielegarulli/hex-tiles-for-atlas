import {
  axialKey,
  clampScale,
  clampSpan,
  DEFAULT_HEX_TILE_SCALE,
  DEFAULT_TILE_SPAN,
  edgeDeltas,
  edgeDirection,
  MAX_HEX_TILES,
  oppositeDirection,
  tileCoversCell,
  tileFootprintCells,
  tilesOverlap,
} from './hexGeometry';
import { isPathShapeId, pathShapesForOrientation, rotationStepsForShapeId } from './pathMatcher';
import type {
  AxialCoord,
  GridOrientation,
  HexPathCell,
  HexTile,
  HexTileInput,
  PathAssetBinding,
  PathKind,
  PathScaleMode,
  PathShapeId,
  PathShapeMap,
  PluginPersistedData,
  SceneFogState,
  ScenesPathRecord,
  ScenesTileRecord,
  ToolbarPosition,
} from './types';

export const DEFAULT_TILE_FOLDER = 'atlas-vtt/assets/hex-tiles';
export const DEFAULT_FOG_FOLDER = 'atlas-vtt/assets/hex-fog';
export const DEFAULT_ROAD_FOLDER = 'atlas-vtt/assets/hex-tiles/roads';
export const DEFAULT_RIVER_FOLDER = 'atlas-vtt/assets/hex-tiles/rivers';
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
  readonly roads: Record<string, HexPathCell>;
  readonly rivers: Record<string, HexPathCell>;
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

function clonePaths(rec: Readonly<Record<string, HexPathCell>>): Record<string, HexPathCell> {
  const out: Record<string, HexPathCell> = {};
  for (const [k, v] of Object.entries(rec)) out[k] = { ...v };
  return out;
}

function cloneFog(fog: SceneFogState | null | undefined): SceneFogState | null {
  if (!fog) return null;
  return { enabled: fog.enabled, revealed: { ...fog.revealed } };
}

function pathsEqual(
  a: Readonly<Record<string, HexPathCell>>,
  b: Readonly<Record<string, HexPathCell>>,
): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    const ac = a[k];
    const bc = b[k];
    if (!ac || !bc || ac.mask !== bc.mask || ac.variant !== bc.variant) return false;
  }
  return true;
}

function snapshotsEqual(a: ScopeSnapshot, b: ScopeSnapshot): boolean {
  const aTileKeys = Object.keys(a.tiles);
  const bTileKeys = Object.keys(b.tiles);
  if (aTileKeys.length !== bTileKeys.length) return false;
  for (const k of aTileKeys) {
    const at = a.tiles[k];
    const bt = b.tiles[k];
    if (
      !at
      || !bt
      || at.imagePath !== bt.imagePath
      || at.scale !== bt.scale
      || (at.span ?? DEFAULT_TILE_SPAN) !== (bt.span ?? DEFAULT_TILE_SPAN)
      || (at.faceDown === true) !== (bt.faceDown === true)
      || (at.backImagePath ?? '') !== (bt.backImagePath ?? '')
    ) {
      return false;
    }
  }

  if (!pathsEqual(a.roads, b.roads)) return false;
  if (!pathsEqual(a.rivers, b.rivers)) return false;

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

function sanitizePathScopes(raw: unknown): ScenesPathRecord {
  const out: ScenesPathRecord = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [scopeKey, rawCells] of Object.entries(raw as Record<string, unknown>)) {
    if (!rawCells || typeof rawCells !== 'object') continue;
    const clean: Record<string, HexPathCell> = {};
    for (const entry of Object.values(rawCells as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue;
      const c = entry as Record<string, unknown>;
      if (typeof c.q !== 'number' || !Number.isInteger(c.q)) continue;
      if (typeof c.r !== 'number' || !Number.isInteger(c.r)) continue;
      if (typeof c.mask !== 'number' || !Number.isInteger(c.mask)) continue;
      const mask = c.mask & 63;
      if (mask === 0) continue;
      const variant = typeof c.variant === 'number' && Number.isInteger(c.variant) && c.variant >= 0 ? c.variant : 0;
      const key = axialKey({ q: c.q, r: c.r });
      clean[key] = { q: c.q, r: c.r, mask, variant };
    }
    if (Object.keys(clean).length > 0) out[scopeKey] = clean;
  }
  return out;
}

function sanitizePathMappings(raw: unknown): PathShapeMap {
  const out: PathShapeMap = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!isPathShapeId(key) || !val || typeof val !== 'object') continue;
    const entry = val as Record<string, unknown>;
    if (typeof entry.imagePath !== 'string' || entry.imagePath.trim() === '') continue;
    const steps = rotationStepsForShapeId(key);
    const rawRot = typeof entry.rotation === 'number' && Number.isInteger(entry.rotation)
      ? ((entry.rotation % steps) + steps) % steps
      : 0;
    const binding: PathAssetBinding = {
      imagePath: entry.imagePath,
      ...(rawRot > 0 ? { rotation: rawRot } : {}),
      ...(entry.flipX === true ? { flipX: true } : {}),
    };
    out[key] = binding;
  }
  return out;
}

function sanitizePathScaleMode(raw: unknown): PathScaleMode {
  if (raw === 'match-tile' || raw === 'auto') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return clampScale(raw);
  return 'match-tile';
}

function sanitizePersisted(raw: unknown): PluginPersistedData {
  const base: PluginPersistedData = {
    version: 1,
    scenes: {},
    roads: {},
    rivers: {},
    fog: {},
    preferences: {
      folder: DEFAULT_TILE_FOLDER,
      scale: DEFAULT_HEX_TILE_SCALE,
      fogFolder: DEFAULT_FOG_FOLDER,
      fogScale: DEFAULT_FOG_SCALE,
      roadFolder: DEFAULT_ROAD_FOLDER,
      riverFolder: DEFAULT_RIVER_FOLDER,
      roadMappings: {},
      riverMappings: {},
      roadScaleMode: 'match-tile',
      riverScaleMode: 'match-tile',
      barVisible: true,
      gmFogTranslucent: false,
      revealRing: false,
      gmFlipPeek: true,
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
    if (typeof prefs.roadFolder === 'string') base.preferences.roadFolder = prefs.roadFolder;
    if (typeof prefs.riverFolder === 'string') base.preferences.riverFolder = prefs.riverFolder;
    base.preferences.roadMappings = sanitizePathMappings(prefs.roadMappings);
    base.preferences.riverMappings = sanitizePathMappings(prefs.riverMappings);
    base.preferences.roadScaleMode = sanitizePathScaleMode(prefs.roadScaleMode);
    base.preferences.riverScaleMode = sanitizePathScaleMode(prefs.riverScaleMode);
    if (typeof prefs.barVisible === 'boolean') base.preferences.barVisible = prefs.barVisible;
    if (typeof prefs.gmFogTranslucent === 'boolean') base.preferences.gmFogTranslucent = prefs.gmFogTranslucent;
    if (typeof prefs.revealRing === 'boolean') base.preferences.revealRing = prefs.revealRing;
    if (typeof prefs.gmFlipPeek === 'boolean') base.preferences.gmFlipPeek = prefs.gmFlipPeek;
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
        const span = typeof t.span === 'number' ? clampSpan(t.span) : DEFAULT_TILE_SPAN;
        const faceDown = t.faceDown === true;
        const backImagePath =
          typeof t.backImagePath === 'string' && t.backImagePath.trim() !== ''
            ? t.backImagePath.trim()
            : undefined;
        clean[key] = {
          id: key,
          q: t.q,
          r: t.r,
          imagePath: t.imagePath,
          scale: typeof t.scale === 'number' ? clampScale(t.scale) : DEFAULT_HEX_TILE_SCALE,
          ...(span > 1 ? { span } : {}),
          ...(faceDown ? { faceDown: true } : {}),
          ...(backImagePath ? { backImagePath } : {}),
        };
      }
      if (Object.keys(clean).length > 0) base.scenes[scopeKey] = clean;
    }
  }

  base.roads = sanitizePathScopes(obj.roads);
  base.rivers = sanitizePathScopes(obj.rivers);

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
  private saveTimer: number | null = null;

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
    roadFolder: string;
    riverFolder: string;
    roadMappings: Readonly<PathShapeMap>;
    riverMappings: Readonly<PathShapeMap>;
    roadScaleMode: PathScaleMode;
    riverScaleMode: PathScaleMode;
    position?: ToolbarPosition | null | undefined;
    barVisible?: boolean | undefined;
    gmFogTranslucent?: boolean | undefined;
    revealRing?: boolean | undefined;
    gmFlipPeek?: boolean | undefined;
  }> {
    return this.data.preferences;
  }

  setPreferences(changes: Partial<{
    folder: string;
    scale: number;
    fogFolder: string;
    fogScale: number;
    roadFolder: string;
    riverFolder: string;
    roadMappings: PathShapeMap;
    riverMappings: PathShapeMap;
    roadScaleMode: PathScaleMode;
    riverScaleMode: PathScaleMode;
    position: ToolbarPosition | null;
    barVisible: boolean;
    gmFogTranslucent: boolean;
    revealRing: boolean;
    gmFlipPeek: boolean;
  }>): void {
    if (changes.folder !== undefined) this.data.preferences.folder = changes.folder;
    if (changes.scale !== undefined) this.data.preferences.scale = clampScale(changes.scale);
    if (changes.fogFolder !== undefined) this.data.preferences.fogFolder = changes.fogFolder;
    if (changes.fogScale !== undefined) this.data.preferences.fogScale = clampFogScale(changes.fogScale);
    if (changes.roadFolder !== undefined) this.data.preferences.roadFolder = changes.roadFolder;
    if (changes.riverFolder !== undefined) this.data.preferences.riverFolder = changes.riverFolder;
    if (changes.roadMappings !== undefined) this.data.preferences.roadMappings = sanitizePathMappings(changes.roadMappings);
    if (changes.riverMappings !== undefined) this.data.preferences.riverMappings = sanitizePathMappings(changes.riverMappings);
    if (changes.roadScaleMode !== undefined) this.data.preferences.roadScaleMode = sanitizePathScaleMode(changes.roadScaleMode);
    if (changes.riverScaleMode !== undefined) this.data.preferences.riverScaleMode = sanitizePathScaleMode(changes.riverScaleMode);
    if (changes.position !== undefined) this.data.preferences.position = changes.position;
    if (changes.barVisible !== undefined) this.data.preferences.barVisible = changes.barVisible;
    if (changes.gmFogTranslucent !== undefined) this.data.preferences.gmFogTranslucent = changes.gmFogTranslucent;
    if (changes.revealRing !== undefined) this.data.preferences.revealRing = changes.revealRing;
    if (changes.gmFlipPeek !== undefined) this.data.preferences.gmFlipPeek = changes.gmFlipPeek;
    this.notifyAndSave();
  }

  getPathMappings(kind: PathKind): Readonly<PathShapeMap> {
    return kind === 'road' ? this.data.preferences.roadMappings : this.data.preferences.riverMappings;
  }

  setPathBinding(kind: PathKind, shapeId: PathShapeId, binding: PathAssetBinding | null): void {
    const next: PathShapeMap = { ...this.getPathMappings(kind) };
    if (!binding || binding.imagePath.trim() === '') {
      delete next[shapeId];
    } else {
      const steps = rotationStepsForShapeId(shapeId);
      const rot = binding.rotation !== undefined ? ((binding.rotation % steps) + steps) % steps : 0;
      next[shapeId] = {
        imagePath: binding.imagePath,
        ...(rot > 0 ? { rotation: rot } : {}),
        ...(binding.flipX === true ? { flipX: true } : {}),
      };
    }
    if (kind === 'road') this.data.preferences.roadMappings = next;
    else this.data.preferences.riverMappings = next;
    this.notifyAndSave();
  }

  clearPathMappings(kind: PathKind, orientation?: GridOrientation): void {
    const current = this.getPathMappings(kind);
    if (Object.keys(current).length === 0) return;
    if (!orientation) {
      if (kind === 'road') this.data.preferences.roadMappings = {};
      else this.data.preferences.riverMappings = {};
      this.notifyAndSave();
      return;
    }
    const next: PathShapeMap = { ...current };
    let changed = false;
    for (const shape of pathShapesForOrientation(orientation)) {
      if (shape.id in next) {
        delete next[shape.id];
        changed = true;
      }
    }
    if (!changed) return;
    if (kind === 'road') this.data.preferences.roadMappings = next;
    else this.data.preferences.riverMappings = next;
    this.notifyAndSave();
  }

  getPathScaleMode(kind: PathKind): PathScaleMode {
    return kind === 'road' ? this.data.preferences.roadScaleMode : this.data.preferences.riverScaleMode;
  }

  setPathScaleMode(kind: PathKind, mode: PathScaleMode): void {
    const clean = sanitizePathScaleMode(mode);
    if (kind === 'road') this.data.preferences.roadScaleMode = clean;
    else this.data.preferences.riverScaleMode = clean;
    this.notifyAndSave();
  }

  getTiles(scopeKey: string): readonly HexTile[] {
    const rec = this.data.scenes[scopeKey];
    return rec ? Object.values(rec) : [];
  }

  getTileRecord(scopeKey: string): Readonly<Record<string, HexTile>> {
    return this.data.scenes[scopeKey] ?? {};
  }

  /**
   * Finds the tile covering `cell` in `scopeKey`, whether `cell` is the tile's
   * anchor or any interior cell inside a multi-cell tile's footprint.
   */
  findTileAtCell(
    scopeKey: string,
    cell: AxialCoord,
    orientation: GridOrientation = 'flat',
  ): HexTile | null {
    const rec = this.data.scenes[scopeKey];
    if (!rec) return null;
    const direct = rec[axialKey(cell)];
    if (direct) return direct;
    for (const tile of Object.values(rec)) {
      if ((tile.span ?? DEFAULT_TILE_SPAN) <= 1) continue;
      if (tileCoversCell(tile, cell, orientation)) return tile;
    }
    return null;
  }

  getPaths(scopeKey: string, kind: PathKind): readonly HexPathCell[] {
    const rec = this.pathScopes(kind)[scopeKey];
    return rec ? Object.values(rec) : [];
  }

  getPathRecord(scopeKey: string, kind: PathKind): Readonly<Record<string, HexPathCell>> {
    return this.pathScopes(kind)[scopeKey] ?? {};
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
    this.commit(scopeKey, before, { ...before, fog: nextFog });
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
    this.commit(scopeKey, before, { ...before, fog: { enabled: current.enabled, revealed: {} } });
  }

  canUndo(scopeKey: string): boolean {
    return this.past.some((e) => e.scopeKey === scopeKey);
  }

  canRedo(scopeKey: string): boolean {
    return this.future.some((e) => e.scopeKey === scopeKey);
  }

  /**
   * Applies tile changes immediately without recording an undo step yet (used mid-drag).
   * Any existing tile whose footprint overlaps a new entry is cleanly removed so no
   * orphaned tiles remain underneath multi-cell placements.
   */
  setTilesLive(
    scopeKey: string,
    entries: readonly HexTileInput[],
    orientation: GridOrientation = 'flat',
  ): boolean {
    if (entries.length === 0) return false;
    const next = cloneTiles(this.data.scenes[scopeKey] ?? {});
    let count = Object.keys(next).length;
    let changed = false;
    for (const entry of entries) {
      const key = axialKey(entry);
      const scale = clampScale(entry.scale ?? this.data.preferences.scale);
      const span = clampSpan(entry.span ?? DEFAULT_TILE_SPAN);
      const faceDown = entry.faceDown === true;
      const backImagePath =
        typeof entry.backImagePath === 'string' && entry.backImagePath.trim() !== ''
          ? entry.backImagePath.trim()
          : undefined;
      const prev = next[key];

      const overlappingKeys: string[] = [];
      for (const [otherKey, otherTile] of Object.entries(next)) {
        if (otherKey === key) continue;
        if (tilesOverlap({ q: entry.q, r: entry.r, span }, otherTile, orientation)) {
          overlappingKeys.push(otherKey);
        }
      }

      const unchangedSameSlot =
        prev !== undefined
        && overlappingKeys.length === 0
        && prev.imagePath === entry.imagePath
        && prev.scale === scale
        && (prev.span ?? DEFAULT_TILE_SPAN) === span
        && (prev.faceDown === true) === faceDown
        && (prev.backImagePath ?? '') === (backImagePath ?? '');
      if (unchangedSameSlot) continue;

      if (!prev && overlappingKeys.length === 0 && count >= MAX_HEX_TILES) continue;

      for (const otherKey of overlappingKeys) {
        delete next[otherKey];
        count -= 1;
      }
      if (!prev) count += 1;
      next[key] = {
        id: key,
        q: entry.q,
        r: entry.r,
        imagePath: entry.imagePath,
        scale,
        ...(span > 1 ? { span } : {}),
        ...(faceDown ? { faceDown: true } : {}),
        ...(backImagePath ? { backImagePath } : {}),
      };
      changed = true;
    }
    if (!changed) return false;
    this.applyTiles(scopeKey, next);
    for (const listener of this.listeners) listener();
    return true;
  }

  /** Sets `faceDown` on tiles covering `coords` immediately (used mid-drag). */
  setTilesFaceDownLive(
    scopeKey: string,
    coords: readonly AxialCoord[],
    faceDown: boolean,
    orientation: GridOrientation = 'flat',
  ): boolean {
    if (coords.length === 0) return false;
    const current = this.data.scenes[scopeKey];
    if (!current) return false;
    const next = cloneTiles(current);
    let changed = false;
    const seen = new Set<string>();
    for (const coord of coords) {
      const hit = this.findTileInRecord(next, coord, orientation);
      if (!hit || seen.has(hit.id)) continue;
      seen.add(hit.id);
      if ((hit.faceDown === true) === faceDown) continue;
      if (faceDown) {
        next[hit.id] = { ...hit, faceDown: true };
      } else {
        const { faceDown: _removed, ...rest } = hit;
        void _removed;
        next[hit.id] = rest;
      }
      changed = true;
    }
    if (!changed) return false;
    this.applyTiles(scopeKey, next);
    for (const listener of this.listeners) listener();
    return true;
  }

  /** Sets `faceDown` on tiles covering `coords` as one undo step. */
  setTilesFaceDown(
    scopeKey: string,
    coords: readonly AxialCoord[],
    faceDown: boolean,
    orientation: GridOrientation = 'flat',
  ): void {
    const before = this.snapshot(scopeKey);
    if (!this.setTilesFaceDownLive(scopeKey, coords, faceDown, orientation)) return;
    this.commit(scopeKey, before, this.snapshot(scopeKey));
  }

  /** Toggles `faceDown` on each unique tile covering `coords` immediately (used mid-drag). */
  flipTilesLive(
    scopeKey: string,
    coords: readonly AxialCoord[],
    orientation: GridOrientation = 'flat',
  ): boolean {
    if (coords.length === 0) return false;
    const current = this.data.scenes[scopeKey];
    if (!current) return false;
    const next = cloneTiles(current);
    let changed = false;
    const seen = new Set<string>();
    for (const coord of coords) {
      const hit = this.findTileInRecord(next, coord, orientation);
      if (!hit || seen.has(hit.id)) continue;
      seen.add(hit.id);
      if (hit.faceDown === true) {
        const { faceDown: _removed, ...rest } = hit;
        void _removed;
        next[hit.id] = rest;
      } else {
        next[hit.id] = { ...hit, faceDown: true };
      }
      changed = true;
    }
    if (!changed) return false;
    this.applyTiles(scopeKey, next);
    for (const listener of this.listeners) listener();
    return true;
  }

  /** Toggles `faceDown` on each unique tile covering `coords` as one undo step. */
  flipTiles(
    scopeKey: string,
    coords: readonly AxialCoord[],
    orientation: GridOrientation = 'flat',
  ): void {
    const before = this.snapshot(scopeKey);
    if (!this.flipTilesLive(scopeKey, coords, orientation)) return;
    this.commit(scopeKey, before, this.snapshot(scopeKey));
  }

  /** Flips every placed tile in `scopeKey` face-down or face-up in a single undo step. */
  flipAllTiles(scopeKey: string, faceDown: boolean): void {
    const before = this.snapshot(scopeKey);
    const keys = Object.keys(before.tiles);
    if (keys.length === 0) return;
    const nextTiles = cloneTiles(before.tiles);
    let changed = false;
    for (const key of keys) {
      const tile = nextTiles[key]!;
      if ((tile.faceDown === true) === faceDown) continue;
      if (faceDown) {
        nextTiles[key] = { ...tile, faceDown: true };
      } else {
        const { faceDown: _removed, ...rest } = tile;
        void _removed;
        nextTiles[key] = rest;
      }
      changed = true;
    }
    if (!changed) return;
    this.commit(scopeKey, before, { ...before, tiles: nextTiles });
  }

  /** Connects two adjacent cells on the road or river layer immediately (used mid-drag). */
  connectPathEdgeLive(
    scopeKey: string,
    kind: PathKind,
    from: AxialCoord,
    to: AxialCoord,
    orientation: GridOrientation = 'flat',
  ): boolean {
    const dir = edgeDirection(from, to, orientation);
    if (dir === null) return false;
    const opp = oppositeDirection(dir, orientation);
    const scopes = this.pathScopes(kind);
    const next = clonePaths(scopes[scopeKey] ?? {});
    const fromKey = axialKey(from);
    const toKey = axialKey(to);
    const fromBit = 1 << dir;
    const toBit = 1 << opp;

    const prevFrom = next[fromKey];
    const prevTo = next[toKey];
    const neededNew = (prevFrom ? 0 : 1) + (prevTo ? 0 : 1);
    if (Object.keys(next).length + neededNew > MAX_HEX_TILES) return false;

    const nextFromMask = (prevFrom?.mask ?? 0) | fromBit;
    const nextToMask = (prevTo?.mask ?? 0) | toBit;
    let changed = false;

    if (!prevFrom || prevFrom.mask !== nextFromMask) {
      next[fromKey] = { q: from.q, r: from.r, mask: nextFromMask, variant: 0 };
      changed = true;
    }
    if (!prevTo || prevTo.mask !== nextToMask) {
      next[toKey] = { q: to.q, r: to.r, mask: nextToMask, variant: 0 };
      changed = true;
    }
    if (!changed) return false;
    this.applyPaths(scopeKey, kind, next);
    for (const listener of this.listeners) listener();
    return true;
  }

  /** Connects two adjacent cells on the road or river layer as one undo step. */
  connectPathEdge(
    scopeKey: string,
    kind: PathKind,
    from: AxialCoord,
    to: AxialCoord,
    orientation: GridOrientation = 'flat',
  ): void {
    const before = this.snapshot(scopeKey);
    if (!this.connectPathEdgeLive(scopeKey, kind, from, to, orientation)) return;
    this.commit(scopeKey, before, this.snapshot(scopeKey));
  }

  /** Cycles the visual variant of an existing road or river cell (e.g. stub -> delta -> lake). */
  cyclePathVariant(scopeKey: string, kind: PathKind, coord: AxialCoord, variantCount: number): boolean {
    if (variantCount <= 1) return false;
    const key = axialKey(coord);
    const prev = this.pathScopes(kind)[scopeKey]?.[key];
    if (!prev) return false;
    const nextVariant = (prev.variant + 1) % variantCount;
    if (nextVariant === prev.variant) return false;
    const before = this.snapshot(scopeKey);
    const next = clonePaths(this.pathScopes(kind)[scopeKey] ?? {});
    next[key] = { ...prev, variant: nextVariant };
    const after: ScopeSnapshot = kind === 'road'
      ? { ...before, roads: next }
      : { ...before, rivers: next };
    this.commit(scopeKey, before, after);
    return true;
  }

  /** Removes road or river cells immediately and cleans up reciprocal edges on neighbors. */
  removePathsLive(
    scopeKey: string,
    kind: PathKind,
    coords: readonly AxialCoord[],
    orientation: GridOrientation = 'flat',
  ): boolean {
    const changed = this.removePathsInternal(scopeKey, kind, coords, orientation);
    if (!changed) return false;
    for (const listener of this.listeners) listener();
    return true;
  }

  removePaths(
    scopeKey: string,
    kind: PathKind,
    coords: readonly AxialCoord[],
    orientation: GridOrientation = 'flat',
  ): void {
    const before = this.snapshot(scopeKey);
    if (!this.removePathsLive(scopeKey, kind, coords, orientation)) return;
    this.commit(scopeKey, before, this.snapshot(scopeKey));
  }

  clearPaths(scopeKey: string, kind: PathKind): void {
    const before = this.snapshot(scopeKey);
    const existing = kind === 'road' ? before.roads : before.rivers;
    if (Object.keys(existing).length === 0) return;
    const after: ScopeSnapshot = kind === 'road'
      ? { ...before, roads: {} }
      : { ...before, rivers: {} };
    this.commit(scopeKey, before, after);
  }

  /**
   * Removes terrain tiles and any road/river overlays on `coords` immediately
   * without recording an undo step yet (used mid-drag by the main Eraser).
   */
  removeTilesLive(
    scopeKey: string,
    coords: readonly AxialCoord[],
    orientation: GridOrientation = 'flat',
  ): boolean {
    if (coords.length === 0) return false;
    const next = cloneTiles(this.data.scenes[scopeKey] ?? {});
    let changed = false;
    for (const coord of coords) {
      const hit = this.findTileInRecord(next, coord, orientation);
      if (hit) {
        delete next[hit.id];
        changed = true;
      }
    }
    if (changed) this.applyTiles(scopeKey, next);
    const roadsChanged = this.removePathsInternal(scopeKey, 'road', coords, orientation);
    const riversChanged = this.removePathsInternal(scopeKey, 'river', coords, orientation);
    if (!changed && !roadsChanged && !riversChanged) return false;
    for (const listener of this.listeners) listener();
    return true;
  }

  /** Records a completed drag stroke (paint, road, river, erase, reveal, or hide) as one undo step. */
  commitStroke(scopeKey: string, beforeSnapshot: ScopeSnapshot): void {
    const after = this.snapshot(scopeKey);
    if (snapshotsEqual(beforeSnapshot, after)) return;
    this.commit(scopeKey, beforeSnapshot, after);
  }

  /** Snapshot of the current scope's tiles, roads, rivers & fog (for `commitStroke`). */
  snapshot(scopeKey: string): ScopeSnapshot {
    return {
      tiles: cloneTiles(this.data.scenes[scopeKey] ?? {}),
      roads: clonePaths(this.data.roads[scopeKey] ?? {}),
      rivers: clonePaths(this.data.rivers[scopeKey] ?? {}),
      fog: cloneFog(this.data.fog[scopeKey]),
    };
  }

  setTiles(
    scopeKey: string,
    entries: readonly HexTileInput[],
    orientation: GridOrientation = 'flat',
  ): void {
    const before = this.snapshot(scopeKey);
    if (!this.setTilesLive(scopeKey, entries, orientation)) return;
    this.commit(scopeKey, before, this.snapshot(scopeKey));
  }

  removeTiles(
    scopeKey: string,
    coords: readonly AxialCoord[],
    orientation: GridOrientation = 'flat',
  ): void {
    const before = this.snapshot(scopeKey);
    if (!this.removeTilesLive(scopeKey, coords, orientation)) return;
    this.commit(scopeKey, before, this.snapshot(scopeKey));
  }

  clearTiles(scopeKey: string): void {
    const before = this.snapshot(scopeKey);
    if (
      Object.keys(before.tiles).length === 0
      && Object.keys(before.roads).length === 0
      && Object.keys(before.rivers).length === 0
    ) {
      return;
    }
    this.commit(scopeKey, before, { tiles: {}, roads: {}, rivers: {}, fog: before.fog });
  }

  /**
   * Moves or resizes one tile as it stood in `base`, the snapshot taken when the drag began.
   * Working from `base` each time means tiles the drag only passed over come back. Tiles
   * still under the new footprint are removed, and the tile keeps its fogged or revealed
   * state. Finish the drag with `commitStroke(scopeKey, base)`.
   */
  transformTileLive(
    scopeKey: string,
    base: ScopeSnapshot,
    from: AxialCoord,
    to: { readonly q: number; readonly r: number; readonly span: number },
    orientation: GridOrientation = 'flat',
  ): boolean {
    const fromKey = axialKey(from);
    const tile = base.tiles[fromKey];
    if (!tile) return false;
    const span = clampSpan(to.span);
    const toKey = axialKey(to);
    const next: Record<string, HexTile> = {};
    for (const [key, other] of Object.entries(base.tiles)) {
      if (key === fromKey || tilesOverlap({ q: to.q, r: to.r, span }, other, orientation)) continue;
      next[key] = other;
    }
    const { span: _span, ...rest } = tile;
    void _span;
    next[toKey] = { ...rest, id: toKey, q: to.q, r: to.r, ...(span > 1 ? { span } : {}) };
    this.applyTiles(scopeKey, next);

    // Fog is stored by anchor cell, so it has to follow the tile.
    const fog = cloneFog(base.fog);
    if (fog) {
      const revealed = fog.revealed[fromKey] === true;
      if (toKey !== fromKey) delete fog.revealed[fromKey];
      if (revealed) fog.revealed[toKey] = true;
      else delete fog.revealed[toKey];
      this.data.fog[scopeKey] = fog;
    }
    for (const listener of this.listeners) listener();
    return true;
  }

  /** Changes a tile's art or art size immediately (used while a slider is dragged). */
  updateTileLive(
    scopeKey: string,
    anchor: AxialCoord,
    changes: {
      readonly imagePath?: string;
      /** `null` or blank goes back to the automatically matched back. */
      readonly backImagePath?: string | null;
      readonly scale?: number;
    },
  ): boolean {
    const key = axialKey(anchor);
    const tile = this.data.scenes[scopeKey]?.[key];
    if (!tile) return false;
    const { backImagePath: currentBack, ...rest } = tile;
    const back = changes.backImagePath === undefined ? currentBack : (changes.backImagePath?.trim() ?? '');
    const imagePath = changes.imagePath?.trim() ?? '';
    const updated: HexTile = {
      ...rest,
      ...(imagePath ? { imagePath } : {}),
      ...(changes.scale !== undefined ? { scale: clampScale(changes.scale) } : {}),
      ...(back ? { backImagePath: back } : {}),
    };
    if (
      updated.imagePath === tile.imagePath
      && updated.scale === tile.scale
      && (updated.backImagePath ?? '') === (currentBack ?? '')
    ) {
      return false;
    }
    this.applyTiles(scopeKey, { ...this.data.scenes[scopeKey], [key]: updated });
    for (const listener of this.listeners) listener();
    return true;
  }

  /** Changes a tile's art or art size as one undo step. */
  updateTile(
    scopeKey: string,
    anchor: AxialCoord,
    changes: Parameters<HexTileStore['updateTileLive']>[2],
  ): void {
    const before = this.snapshot(scopeKey);
    if (!this.updateTileLive(scopeKey, anchor, changes)) return;
    this.commit(scopeKey, before, this.snapshot(scopeKey));
  }

  /**
   * Fogs or reveals one tile as one undo step. When the map's fog is off it is
   * turned on with every other tile revealed, so only this tile gets covered.
   */
  toggleTileFog(scopeKey: string, anchor: AxialCoord): void {
    const before = this.snapshot(scopeKey);
    const key = axialKey(anchor);
    if (!before.tiles[key]) return;
    let revealed: Record<string, true>;
    if (before.fog?.enabled) {
      revealed = { ...before.fog.revealed };
      if (revealed[key]) delete revealed[key];
      else revealed[key] = true;
    } else {
      revealed = {};
      for (const other of Object.keys(before.tiles)) {
        if (other !== key) revealed[other] = true;
      }
    }
    this.commit(scopeKey, before, { ...before, fog: { enabled: true, revealed } });
  }

  /** Puts a single-cell tile on each of `coords` that no tile covers yet. Returns how many. */
  fillEmptyCells(
    scopeKey: string,
    coords: readonly AxialCoord[],
    art: { readonly imagePath: string; readonly scale: number },
    orientation: GridOrientation = 'flat',
  ): number {
    const before = this.snapshot(scopeKey);
    const covered = new Set<string>();
    for (const tile of Object.values(before.tiles)) {
      for (const cell of tileFootprintCells(tile, tile.span ?? DEFAULT_TILE_SPAN, orientation)) {
        covered.add(axialKey(cell));
      }
    }
    const next = { ...before.tiles };
    let room = MAX_HEX_TILES - Object.keys(next).length;
    let added = 0;
    for (const { q, r } of coords) {
      const key = axialKey({ q, r });
      if (room <= 0) break;
      if (covered.has(key)) continue;
      covered.add(key);
      next[key] = { id: key, q, r, imagePath: art.imagePath, scale: clampScale(art.scale) };
      room -= 1;
      added += 1;
    }
    if (added > 0) this.commit(scopeKey, before, { ...before, tiles: next });
    return added;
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
    this.commit(scopeKey, before, { ...before, tiles: nextTiles });
  }

  /**
   * Sets (or clears back to auto-match when `null`) the explicit `backImagePath` on every
   * placed tile, or only on the tiles whose front is `frontPath`.
   */
  setAllBackImage(scopeKey: string, backImagePath: string | null, frontPath?: string): void {
    const clean = backImagePath && backImagePath.trim() !== '' ? backImagePath.trim() : undefined;
    const before = this.snapshot(scopeKey);
    const keys = Object.keys(before.tiles);
    if (keys.length === 0) return;
    const nextTiles = cloneTiles(before.tiles);
    let changed = false;
    for (const key of keys) {
      const tile = nextTiles[key]!;
      if (frontPath !== undefined && tile.imagePath !== frontPath) continue;
      if (tile.backImagePath === clean) continue;
      if (clean !== undefined) {
        nextTiles[key] = { ...tile, backImagePath: clean };
      } else {
        const { backImagePath: _removed, ...rest } = tile;
        void _removed;
        nextTiles[key] = rest;
      }
      changed = true;
    }
    if (!changed) return;
    this.commit(scopeKey, before, { ...before, tiles: nextTiles });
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
    const nextRoads: ScenesPathRecord = remap(this.data.roads);
    const nextRivers: ScenesPathRecord = remap(this.data.rivers);
    const nextFog = remap(this.data.fog);
    if (!changed) return;
    this.data.scenes = nextScenes;
    this.data.roads = nextRoads;
    this.data.rivers = nextRivers;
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
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    void this.persist(this.data);
  }

  private findTileInRecord(
    rec: Readonly<Record<string, HexTile>>,
    cell: AxialCoord,
    orientation: GridOrientation,
  ): HexTile | null {
    const direct = rec[axialKey(cell)];
    if (direct) return direct;
    for (const tile of Object.values(rec)) {
      if ((tile.span ?? DEFAULT_TILE_SPAN) <= 1) continue;
      if (tileCoversCell(tile, cell, orientation)) return tile;
    }
    return null;
  }

  private pathScopes(kind: PathKind): ScenesPathRecord {
    return kind === 'road' ? this.data.roads : this.data.rivers;
  }

  private removePathsInternal(
    scopeKey: string,
    kind: PathKind,
    coords: readonly AxialCoord[],
    orientation: GridOrientation = 'flat',
  ): boolean {
    if (coords.length === 0) return false;
    const current = this.pathScopes(kind)[scopeKey];
    if (!current) return false;
    const next = clonePaths(current);
    const deltas = edgeDeltas(orientation);
    let changed = false;

    for (const coord of coords) {
      const key = axialKey(coord);
      if (key in next) {
        delete next[key];
        changed = true;
      }
      // Clear reciprocal edges on every neighbor so no dangling cut-off edges remain.
      for (let dir = 0; dir < deltas.length; dir++) {
        const d = deltas[dir]!;
        const nKey = axialKey({ q: coord.q + d.q, r: coord.r + d.r });
        const neighbor = next[nKey];
        if (!neighbor) continue;
        const oppBit = 1 << oppositeDirection(dir, orientation);
        if ((neighbor.mask & oppBit) === 0) continue;
        const newMask = neighbor.mask & ~oppBit;
        if (newMask === 0) {
          delete next[nKey];
        } else {
          next[nKey] = { ...neighbor, mask: newMask, variant: 0 };
        }
        changed = true;
      }
    }

    if (!changed) return false;
    this.applyPaths(scopeKey, kind, next);
    return true;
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
    this.applyPaths(scopeKey, 'road', snap.roads);
    this.applyPaths(scopeKey, 'river', snap.rivers);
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

  private applyPaths(scopeKey: string, kind: PathKind, next: Record<string, HexPathCell>): void {
    const scopes = this.pathScopes(kind);
    if (Object.keys(next).length === 0) {
      delete scopes[scopeKey];
    } else {
      scopes[scopeKey] = clonePaths(next);
    }
  }

  private notifyAndSave(): void {
    for (const listener of this.listeners) listener();
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.persist(this.data);
    }, 250);
  }
}

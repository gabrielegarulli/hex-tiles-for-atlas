import {
  axialKey,
  clampScale,
  clampSpan,
  DEFAULT_HEX_TILE_SCALE,
  DEFAULT_TILE_SPAN,
  edgeDeltas,
  edgeDirection,
  hexNeighbors,
  MAX_HEX_TILES,
  oppositeDirection,
  tileFootprintCells,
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

/** One scene level at a moment. Its records are shared with the store and must not be changed. */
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

type TileRecord = Record<string, HexTile>;
type PathRecord = Record<string, HexPathCell>;

/** Which cells the multi-cell tiles of one tile record cover, so a cell is looked up, not searched for. */
interface CoverIndex {
  readonly orientation: GridOrientation;
  /** Cell key -> id of the multi-cell tile over it. Single-cell tiles are found by their own key. */
  readonly cells: Map<string, string>;
  count: number;
  /** Two footprints share a cell (saved on another grid type), so removing one needs a fresh index. */
  overlapping: boolean;
}

function isEmpty(rec: object): boolean {
  for (const key in rec) if (Object.hasOwn(rec, key)) return false;
  return true;
}

function pathsEqual(a: Readonly<PathRecord>, b: Readonly<PathRecord>): boolean {
  if (a === b) return true;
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

function sameTile(a: HexTile, b: HexTile): boolean {
  return a === b || (
    a.imagePath === b.imagePath
    && a.scale === b.scale
    && (a.span ?? DEFAULT_TILE_SPAN) === (b.span ?? DEFAULT_TILE_SPAN)
    && (a.faceDown === true) === (b.faceDown === true)
    && (a.backImagePath ?? '') === (b.backImagePath ?? '')
  );
}

function withFace(tile: HexTile, faceDown: boolean): HexTile {
  if (faceDown) return { ...tile, faceDown: true };
  const { faceDown: _removed, ...rest } = tile;
  void _removed;
  return rest;
}

/** True for `mapPath` itself and for each of its levels. */
function belongsToMap(scopeKey: string, mapPath: string): boolean {
  return scopeKey === mapPath || scopeKey.startsWith(`${mapPath}::`);
}

function snapshotsEqual(a: ScopeSnapshot, b: ScopeSnapshot): boolean {
  if (a.tiles !== b.tiles) {
    const aTileKeys = Object.keys(a.tiles);
    if (aTileKeys.length !== Object.keys(b.tiles).length) return false;
    for (const k of aTileKeys) {
      const at = a.tiles[k];
      const bt = b.tiles[k];
      if (!at || !bt || !sameTile(at, bt)) return false;
    }
  }

  if (!pathsEqual(a.roads, b.roads)) return false;
  if (!pathsEqual(a.rivers, b.rivers)) return false;

  const af = a.fog;
  const bf = b.fog;
  if (af === bf) return true;
  if ((af?.enabled ?? false) !== (bf?.enabled ?? false)) return false;
  if (af?.bareGround !== bf?.bareGround) return false;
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
        base.fog[scopeKey] = {
          enabled,
          revealed,
          ...(typeof f.bareGround === 'boolean' ? { bareGround: f.bareGround } : {}),
        };
      }
    }
  }

  return base;
}

/**
 * Manages hex tiles & hex fog of war across scenes & levels with unified undo/redo and persistence.
 *
 * Tiles and path cells are never changed once stored, only replaced. The records holding them
 * are shared with snapshots and the undo history, and copied before the first change after
 * that (`ownTiles`, `ownFog`), so a stroke copies the map once rather than on every cell.
 */
export class HexTileStore {
  private data: PluginPersistedData;
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  /** Records a snapshot or the history also holds: copy these before changing them. */
  private readonly shared = new WeakSet<object>();
  private readonly coverIndexes = new WeakMap<object, CoverIndex>();
  /** Goes up on every change to a scope, so a view can tell whether it has anything to redraw. */
  private readonly revisions = new Map<string, number>();
  private epoch = 0;
  private preferencesRevision = 0;
  /** What has changed since the last save: it wins over a `data.json` synced from elsewhere. */
  private dirtyScopes = new Set<string>();
  private dirtyPreferences = false;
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
    this.preferencesChanged();
  }

  getPathMappings(kind: PathKind): Readonly<PathShapeMap> {
    return kind === 'road' ? this.data.preferences.roadMappings : this.data.preferences.riverMappings;
  }

  /** Changes whenever the preferences or anything saved for `scopeKey` do. */
  getRevision(scopeKey: string): string {
    return `${this.epoch}.${this.preferencesRevision}.${this.revisions.get(scopeKey) ?? 0}`;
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
    this.preferencesChanged();
  }

  clearPathMappings(kind: PathKind, orientation?: GridOrientation): void {
    const current = this.getPathMappings(kind);
    if (Object.keys(current).length === 0) return;
    if (!orientation) {
      if (kind === 'road') this.data.preferences.roadMappings = {};
      else this.data.preferences.riverMappings = {};
      this.preferencesChanged();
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
    this.preferencesChanged();
  }

  getPathScaleMode(kind: PathKind): PathScaleMode {
    return kind === 'road' ? this.data.preferences.roadScaleMode : this.data.preferences.riverScaleMode;
  }

  setPathScaleMode(kind: PathKind, mode: PathScaleMode): void {
    const clean = sanitizePathScaleMode(mode);
    if (kind === 'road') this.data.preferences.roadScaleMode = clean;
    else this.data.preferences.riverScaleMode = clean;
    this.preferencesChanged();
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
    const id = this.tileIdAt(rec, axialKey(cell), orientation);
    return id === null ? null : (rec[id] ?? null);
  }

  /** `findTileAtCell` for a cell key, when only whether a tile is there matters. */
  isCellCovered(scopeKey: string, cellKey: string, orientation: GridOrientation): boolean {
    const rec = this.data.scenes[scopeKey];
    return rec !== undefined && this.tileIdAt(rec, cellKey, orientation) !== null;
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

  /** True when the fog also covers cells with no tile, up to the edge of the map. */
  isBareGroundFogged(scopeKey: string): boolean {
    const fog = this.data.fog[scopeKey];
    return fog?.enabled === true && fog.bareGround === true;
  }

  /** Turning the fog on covers the bare ground too, unless this scene has been set not to. */
  setFogEnabled(scopeKey: string, enabled: boolean): void {
    const before = this.snapshot(scopeKey);
    const current = before.fog;
    if ((current?.enabled ?? false) === enabled) return;
    const bareGround = current?.bareGround ?? (enabled ? true : undefined);
    this.commit(scopeKey, before, {
      ...before,
      fog: { enabled, revealed: current?.revealed ?? {}, ...(bareGround !== undefined ? { bareGround } : {}) },
    });
  }

  setBareGroundFogged(scopeKey: string, bareGround: boolean): void {
    const before = this.snapshot(scopeKey);
    if (!before.fog || (before.fog.bareGround === true) === bareGround) return;
    this.commit(scopeKey, before, { ...before, fog: { ...before.fog, bareGround } });
  }

  revealHexesLive(scopeKey: string, coords: readonly AxialCoord[]): boolean {
    const hidden = coords.map(axialKey).filter((key) => !this.data.fog[scopeKey]?.revealed[key]);
    if (hidden.length === 0) return false;
    const fog = this.ownFog(scopeKey);
    for (const key of hidden) fog.revealed[key] = true;
    this.changed(scopeKey);
    return true;
  }

  hideHexesLive(scopeKey: string, coords: readonly AxialCoord[]): boolean {
    const shown = coords.map(axialKey).filter((key) => this.data.fog[scopeKey]?.revealed[key]);
    if (shown.length === 0) return false;
    const fog = this.ownFog(scopeKey);
    for (const key of shown) delete fog.revealed[key];
    this.changed(scopeKey);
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

  /** Reveals every tile, and `ground`: the map's cells, when the fog covers those too. */
  revealAll(scopeKey: string, ground: readonly AxialCoord[] = []): void {
    this.revealHexes(scopeKey, [...this.getTiles(scopeKey), ...ground]);
  }

  hideAll(scopeKey: string): void {
    const before = this.snapshot(scopeKey);
    if (!before.fog || isEmpty(before.fog.revealed)) return;
    this.commit(scopeKey, before, { ...before, fog: { ...before.fog, revealed: {} } });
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
   * orphaned tiles remain underneath multi-cell placements. Painting a tile over itself
   * keeps its back and the side it shows, unless the entry says otherwise.
   */
  setTilesLive(
    scopeKey: string,
    entries: readonly HexTileInput[],
    orientation: GridOrientation = 'flat',
  ): boolean {
    let changed = false;
    for (const entry of entries) {
      const { q, r, imagePath } = entry;
      const id = axialKey(entry);
      const span = clampSpan(entry.span ?? DEFAULT_TILE_SPAN);
      const rec: TileRecord = this.data.scenes[scopeKey] ?? {};
      const prev = rec[id];
      const same = prev?.imagePath === imagePath ? prev : undefined;
      const faceDown = entry.faceDown ?? same?.faceDown === true;
      const backImagePath = entry.backImagePath === undefined ? same?.backImagePath : entry.backImagePath.trim();
      const tile: HexTile = {
        id,
        q,
        r,
        imagePath,
        scale: clampScale(entry.scale ?? this.data.preferences.scale),
        ...(span > 1 ? { span } : {}),
        ...(faceDown ? { faceDown: true } : {}),
        ...(backImagePath ? { backImagePath } : {}),
      };

      const replaced = this.tilesUnder(rec, tile, orientation);
      if (replaced.length === 0) {
        if (prev ? sameTile(prev, tile) : this.coverIndex(rec, orientation).count >= MAX_HEX_TILES) continue;
      }
      const next = this.ownTiles(scopeKey);
      for (const other of replaced) this.dropTile(next, other);
      this.putTile(next, tile, orientation);
      changed = true;
    }
    if (changed) this.changed(scopeKey);
    return changed;
  }

  /** Sets `faceDown` on tiles covering `coords` immediately (used mid-drag). */
  setTilesFaceDownLive(
    scopeKey: string,
    coords: readonly AxialCoord[],
    faceDown: boolean,
    orientation: GridOrientation = 'flat',
  ): boolean {
    const turned = this.tilesAt(scopeKey, coords, orientation).filter((t) => (t.faceDown === true) !== faceDown);
    return this.replaceTiles(scopeKey, turned.map((tile) => withFace(tile, faceDown)), orientation);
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
    const turned = this.tilesAt(scopeKey, coords, orientation).map((t) => withFace(t, t.faceDown !== true));
    return this.replaceTiles(scopeKey, turned, orientation);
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
    this.changeEveryTile(scopeKey, (tile) => ((tile.faceDown === true) === faceDown ? tile : withFace(tile, faceDown)));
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
    const next: PathRecord = { ...scopes[scopeKey] };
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
    this.changed(scopeKey);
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
    const next: PathRecord = { ...this.pathScopes(kind)[scopeKey] };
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
    if (!this.removePathsInternal(scopeKey, kind, coords, orientation)) return false;
    this.changed(scopeKey);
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
    const erased = this.tilesAt(scopeKey, coords, orientation);
    if (erased.length > 0) {
      const next = this.ownTiles(scopeKey);
      for (const tile of erased) this.dropTile(next, tile);
      this.tidyTiles(scopeKey);
    }
    const roadsChanged = this.removePathsInternal(scopeKey, 'road', coords, orientation);
    const riversChanged = this.removePathsInternal(scopeKey, 'river', coords, orientation);
    if (erased.length === 0 && !roadsChanged && !riversChanged) return false;
    this.changed(scopeKey);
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
    const snap = this.peek(scopeKey);
    this.share(snap);
    return snap;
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
    this.commit(scopeKey, before, { ...before, tiles: {}, roads: {}, rivers: {} });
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
    const next = this.copyTiles(base.tiles);
    this.dropTile(next, tile);
    const { span: _span, ...rest } = tile;
    void _span;
    const moved: HexTile = { ...rest, id: toKey, q: to.q, r: to.r, ...(span > 1 ? { span } : {}) };
    for (const other of this.tilesUnder(next, moved, orientation)) this.dropTile(next, other);
    this.putTile(next, moved, orientation);
    this.data.scenes[scopeKey] = next;

    // Fog is stored by anchor cell, so it has to follow the tile. Ground it uncovered stays uncovered.
    if (base.fog) {
      const revealed = { ...base.fog.revealed };
      const wasRevealed = revealed[fromKey] === true;
      if (toKey !== fromKey && base.fog.bareGround !== true) delete revealed[fromKey];
      if (wasRevealed) revealed[toKey] = true;
      else delete revealed[toKey];
      this.data.fog[scopeKey] = { ...base.fog, revealed };
    }
    this.changed(scopeKey);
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
    if (sameTile(updated, tile)) return false;
    this.ownTiles(scopeKey)[key] = updated;
    this.changed(scopeKey);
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
    if (before.fog?.enabled) {
      const revealed = { ...before.fog.revealed };
      if (revealed[key]) delete revealed[key];
      else revealed[key] = true;
      this.commit(scopeKey, before, { ...before, fog: { ...before.fog, revealed } });
      return;
    }
    const revealed: Record<string, true> = {};
    for (const other of Object.keys(before.tiles)) {
      if (other !== key) revealed[other] = true;
    }
    this.commit(scopeKey, before, { ...before, fog: { enabled: true, revealed, bareGround: false } });
  }

  /** Puts a single-cell tile on each of `coords` that no tile covers yet. Returns how many. */
  fillEmptyCells(
    scopeKey: string,
    coords: readonly AxialCoord[],
    art: { readonly imagePath: string; readonly scale: number },
    orientation: GridOrientation = 'flat',
  ): number {
    const before = this.snapshot(scopeKey);
    const next = this.copyTiles(before.tiles);
    const index = this.coverIndex(next, orientation);
    let added = 0;
    for (const { q, r } of coords) {
      if (index.count >= MAX_HEX_TILES) break;
      const id = axialKey({ q, r });
      if (this.tileIdAt(next, id, orientation) !== null) continue;
      this.putTile(next, { id, q, r, imagePath: art.imagePath, scale: clampScale(art.scale) }, orientation);
      added += 1;
    }
    if (added > 0) this.commit(scopeKey, before, { ...before, tiles: next });
    return added;
  }

  /**
   * Fills the gap around an empty cell with a tile, as far as the tiles around it and
   * `isInside` (the edge of the map) let it spread. Returns how many it placed.
   */
  fillGap(
    scopeKey: string,
    cell: AxialCoord,
    isInside: (cell: AxialCoord) => boolean,
    art: { readonly imagePath: string; readonly scale: number },
    orientation: GridOrientation = 'flat',
  ): number {
    const rec = this.data.scenes[scopeKey] ?? {};
    const isGap = (c: AxialCoord): boolean => this.tileIdAt(rec, axialKey(c), orientation) === null && isInside(c);
    if (!isGap(cell)) return 0;
    const gap: AxialCoord[] = [{ q: cell.q, r: cell.r }];
    const seen = new Set<string>([axialKey(cell)]);
    // `gap` grows as it is walked, outwards from the cell that was clicked.
    for (let i = 0; i < gap.length && gap.length < MAX_HEX_TILES; i++) {
      for (const next of hexNeighbors(gap[i]!, orientation)) {
        const key = axialKey(next);
        if (seen.has(key)) continue;
        seen.add(key);
        if (isGap(next)) gap.push(next);
      }
    }
    return this.fillEmptyCells(scopeKey, gap, art, orientation);
  }

  /**
   * Swaps the art of the tile on `cell`, and of the tiles with the same art that touch it or
   * each other, for `imagePath`. Tiles with that art elsewhere on the map are left alone.
   * Only the front changes: size, back, side and fog stay. Returns how many it swapped.
   */
  replacePatch(
    scopeKey: string,
    cell: AxialCoord,
    imagePath: string,
    orientation: GridOrientation = 'flat',
  ): number {
    const start = this.findTileAtCell(scopeKey, cell, orientation);
    if (!start || start.imagePath === imagePath) return 0;
    const patch = [start];
    const seen = new Set<string>([start.id]);
    // `patch` grows as it is walked, until no tile in it touches another of the same art.
    for (let i = 0; i < patch.length; i++) {
      const tile = patch[i]!;
      const around = tileFootprintCells(tile, tile.span ?? DEFAULT_TILE_SPAN, orientation)
        .flatMap((c) => hexNeighbors(c, orientation));
      for (const other of this.tilesAt(scopeKey, around, orientation)) {
        if (seen.has(other.id) || other.imagePath !== start.imagePath) continue;
        seen.add(other.id);
        patch.push(other);
      }
    }
    const before = this.snapshot(scopeKey);
    this.replaceTiles(scopeKey, patch.map((tile) => ({ ...tile, imagePath })), orientation);
    this.commit(scopeKey, before, this.snapshot(scopeKey));
    return patch.length;
  }

  setAllScale(scopeKey: string, scale: number): void {
    const clamped = clampScale(scale);
    this.changeEveryTile(scopeKey, (tile) => (tile.scale === clamped ? tile : { ...tile, scale: clamped }));
  }

  /**
   * Sets (or clears back to auto-match when `null`) the explicit `backImagePath` on every
   * placed tile, or only on the tiles whose front is `frontPath`.
   */
  setAllBackImage(scopeKey: string, backImagePath: string | null, frontPath?: string): void {
    const clean = backImagePath?.trim() ? backImagePath.trim() : undefined;
    this.changeEveryTile(scopeKey, (tile) => {
      if (frontPath !== undefined && tile.imagePath !== frontPath) return tile;
      if (tile.backImagePath === clean) return tile;
      const { backImagePath: _removed, ...rest } = tile;
      void _removed;
      return clean === undefined ? rest : { ...rest, backImagePath: clean };
    });
  }

  // ---- Scenes and images that move

  /**
   * Follows an `.atlasmap` file that was renamed in the vault, undo history included. What a
   * deleted scene of the new name left behind makes way for the renamed scene's own tiles.
   */
  renameScene(oldPath: string, newPath: string): void {
    this.moveScopes(
      (key) => (belongsToMap(key, oldPath) ? `${newPath}${key.slice(oldPath.length)}` : key),
      (key) => belongsToMap(key, newPath),
    );
  }

  /** Follows every scene in a folder that was renamed or moved. */
  renameSceneFolder(oldFolder: string, newFolder: string): void {
    const { scenes, roads, rivers, fog } = this.data;
    const inside = `${oldFolder}/`;
    const maps = new Set<string>();
    for (const key of [scenes, roads, rivers, fog].flatMap((part) => Object.keys(part))) {
      if (key.startsWith(inside)) maps.add(key.split('::')[0]!);
    }
    for (const map of maps) this.renameScene(map, `${newFolder}/${map.slice(inside.length)}`);
  }

  /**
   * A scene without levels is saved under its path alone. Once Atlas VTT gives it levels, what
   * was there is its first level's: without this, adding a level would hide every tile.
   */
  adoptFirstLevel(mapPath: string, firstLevelId: string): boolean {
    const levelKey = sceneLevelKey(mapPath, firstLevelId);
    if (!this.hasScope(mapPath) || this.hasScope(levelKey)) return false;
    return this.moveScopes((key) => (key === mapPath ? levelKey : key), (key) => key === levelKey);
  }

  /** Follows images and folders that were renamed in the vault, in the undo history too. */
  renameAssets(renameImage: (path: string) => string, renameFolder: (path: string) => string): boolean {
    const done = new Map<object, TileRecord>();
    const follow = (rec: TileRecord): TileRecord => {
      const known = done.get(rec);
      if (known) return known;
      let next = rec;
      for (const [id, tile] of Object.entries(rec)) {
        const imagePath = renameImage(tile.imagePath);
        const backImagePath = tile.backImagePath === undefined ? undefined : renameImage(tile.backImagePath);
        if (imagePath === tile.imagePath && backImagePath === tile.backImagePath) continue;
        if (next === rec) next = { ...rec };
        next[id] = { ...tile, imagePath, ...(backImagePath ? { backImagePath } : {}) };
      }
      if (next !== rec && this.shared.has(rec)) this.shared.add(next);
      done.set(rec, next);
      return next;
    };

    let changed = false;
    for (const [scopeKey, rec] of Object.entries(this.data.scenes)) {
      const next = follow(rec);
      if (next === rec) continue;
      this.data.scenes[scopeKey] = next;
      this.touch(scopeKey);
      changed = true;
    }
    const followEntry = (entry: HistoryEntry): HistoryEntry => ({
      ...entry,
      before: { ...entry.before, tiles: follow(entry.before.tiles) },
      after: { ...entry.after, tiles: follow(entry.after.tiles) },
    });
    this.past = this.past.map(followEntry);
    this.future = this.future.map(followEntry);

    const prefs = this.data.preferences;
    for (const key of ['roadMappings', 'riverMappings'] as const) {
      for (const [shapeId, binding] of Object.entries(prefs[key])) {
        const imagePath = renameImage(binding.imagePath);
        if (imagePath === binding.imagePath) continue;
        prefs[key] = { ...prefs[key], [shapeId]: { ...binding, imagePath } };
        this.dirtyPreferences = true;
        changed = true;
      }
    }
    for (const key of ['folder', 'fogFolder', 'roadFolder', 'riverFolder'] as const) {
      const folder = renameFolder(prefs[key]);
      if (folder === prefs[key]) continue;
      prefs[key] = folder;
      this.dirtyPreferences = true;
      changed = true;
    }
    if (changed) {
      this.epoch += 1;
      this.notifyAndSave();
    }
    return changed;
  }

  /**
   * Takes over a `data.json` that something other than this window wrote, such as a sync
   * service. Whatever changed here since the last save stays. Undo steps of a scene that came
   * in different are dropped, as undoing one would put the old map back over the new.
   */
  replaceData(raw: unknown): boolean {
    if (!raw || typeof raw !== 'object') return false;
    const next = sanitizePersisted(raw);
    for (const scopeKey of this.dirtyScopes) {
      for (const part of ['scenes', 'roads', 'rivers', 'fog'] as const) {
        const mine = this.data[part][scopeKey];
        if (mine) (next[part] as Record<string, typeof mine>)[scopeKey] = mine;
        else delete next[part][scopeKey];
      }
    }
    if (this.dirtyPreferences) next.preferences = this.data.preferences;

    const old = this.data;
    const differs = new Map<string, boolean>();
    const isSame = ({ scopeKey }: HistoryEntry): boolean => {
      let changed = differs.get(scopeKey);
      if (changed === undefined) {
        changed = !snapshotsEqual(this.peek(scopeKey, old), this.peek(scopeKey, next));
        differs.set(scopeKey, changed);
      }
      return !changed;
    };
    this.past = this.past.filter(isSame);
    this.future = this.future.filter(isSame);
    this.data = next;
    this.epoch += 1;
    if (this.dirtyScopes.size > 0 || this.dirtyPreferences) this.notifyAndSave();
    else this.emit();
    return true;
  }

  undo(scopeKey: string): boolean {
    for (let i = this.past.length - 1; i >= 0; i--) {
      if (this.past[i]!.scopeKey !== scopeKey) continue;
      const [entry] = this.past.splice(i, 1);
      if (!entry) return false;
      this.applySnapshot(scopeKey, entry.before);
      this.future.push(entry);
      this.touch(scopeKey);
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
      this.touch(scopeKey);
      this.notifyAndSave();
      return true;
    }
    return false;
  }

  /** Saves now whatever is waiting to be saved. */
  flushSave(): void {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.dirtyScopes.size > 0 || this.dirtyPreferences) this.save();
  }

  // ---- Tile records

  private coverIndex(rec: Readonly<TileRecord>, orientation: GridOrientation): CoverIndex {
    const known = this.coverIndexes.get(rec);
    if (known?.orientation === orientation) return known;
    const index: CoverIndex = { orientation, cells: new Map(), count: 0, overlapping: false };
    for (const tile of Object.values(rec)) {
      index.count += 1;
      this.cover(index, tile);
    }
    this.coverIndexes.set(rec, index);
    return index;
  }

  private cover(index: CoverIndex, tile: HexTile): void {
    const span = tile.span ?? DEFAULT_TILE_SPAN;
    if (span <= 1) return;
    for (const cell of tileFootprintCells(tile, span, index.orientation)) {
      const key = axialKey(cell);
      if (index.cells.has(key)) index.overlapping = true;
      else index.cells.set(key, tile.id);
    }
  }

  private tileIdAt(rec: Readonly<TileRecord>, cellKey: string, orientation: GridOrientation): string | null {
    if (rec[cellKey]) return cellKey;
    return this.coverIndex(rec, orientation).cells.get(cellKey) ?? null;
  }

  /** Each tile over any of `coords`, once. */
  private tilesAt(scopeKey: string, coords: readonly AxialCoord[], orientation: GridOrientation): HexTile[] {
    const rec = this.data.scenes[scopeKey];
    if (!rec) return [];
    const found = new Map<string, HexTile>();
    for (const coord of coords) {
      const id = this.tileIdAt(rec, axialKey(coord), orientation);
      const tile = id === null ? undefined : rec[id];
      if (tile) found.set(tile.id, tile);
    }
    return [...found.values()];
  }

  /** The other tiles that `tile`'s footprint would cover. */
  private tilesUnder(rec: Readonly<TileRecord>, tile: HexTile, orientation: GridOrientation): HexTile[] {
    const found = new Map<string, HexTile>();
    const { cells } = this.coverIndex(rec, orientation);
    for (const cell of tileFootprintCells(tile, tile.span ?? DEFAULT_TILE_SPAN, orientation)) {
      const key = axialKey(cell);
      for (const id of [key, cells.get(key)]) {
        const other = id === undefined || id === tile.id ? undefined : rec[id];
        if (other) found.set(other.id, other);
      }
    }
    return [...found.values()];
  }

  private copyTiles(rec: Readonly<TileRecord>): TileRecord {
    const copy = { ...rec };
    const index = this.coverIndexes.get(rec);
    if (index) this.coverIndexes.set(copy, { ...index, cells: new Map(index.cells) });
    return copy;
  }

  /** The scope's tile record, safe to change in place. */
  private ownTiles(scopeKey: string): TileRecord {
    const current = this.data.scenes[scopeKey] ?? {};
    const own = this.shared.has(current) ? this.copyTiles(current) : current;
    this.data.scenes[scopeKey] = own;
    return own;
  }

  private ownFog(scopeKey: string): SceneFogState {
    const current = this.data.fog[scopeKey] ?? { enabled: false, revealed: {} };
    const own = this.shared.has(current) ? { ...current, revealed: { ...current.revealed } } : current;
    this.data.fog[scopeKey] = own;
    return own;
  }

  /** Puts `tile` in a record this store owns, in place of any tile with its anchor. */
  private putTile(rec: TileRecord, tile: HexTile, orientation: GridOrientation): void {
    const prev = rec[tile.id];
    if (prev && (prev.span ?? DEFAULT_TILE_SPAN) > 1) this.dropTile(rec, prev);
    const index = this.coverIndex(rec, orientation);
    if (!rec[tile.id]) index.count += 1;
    rec[tile.id] = tile;
    this.cover(index, tile);
  }

  private dropTile(rec: TileRecord, tile: HexTile): void {
    if (!rec[tile.id]) return;
    delete rec[tile.id];
    const index = this.coverIndexes.get(rec);
    if (!index) return;
    index.count -= 1;
    const span = tile.span ?? DEFAULT_TILE_SPAN;
    if (span <= 1) return;
    if (index.overlapping) {
      this.coverIndexes.delete(rec);
      return;
    }
    for (const cell of tileFootprintCells(tile, span, index.orientation)) index.cells.delete(axialKey(cell));
  }

  /** Swaps tiles for versions of themselves on the same cells. */
  private replaceTiles(scopeKey: string, tiles: readonly HexTile[], orientation: GridOrientation): boolean {
    if (tiles.length === 0) return false;
    // Same cells, so the cover index still holds.
    this.coverIndex(this.data.scenes[scopeKey] ?? {}, orientation);
    const next = this.ownTiles(scopeKey);
    for (const tile of tiles) next[tile.id] = tile;
    this.changed(scopeKey);
    return true;
  }

  /** Changes tiles where they are, as one undo step. `change` returns the tile itself to leave it. */
  private changeEveryTile(scopeKey: string, change: (tile: HexTile) => HexTile): void {
    const before = this.snapshot(scopeKey);
    const next = this.copyTiles(before.tiles);
    let changed = false;
    for (const [id, tile] of Object.entries(before.tiles)) {
      const updated = change(tile);
      if (updated === tile) continue;
      next[id] = updated;
      changed = true;
    }
    if (changed) this.commit(scopeKey, before, { ...before, tiles: next });
  }

  private tidyTiles(scopeKey: string): void {
    if (isEmpty(this.data.scenes[scopeKey] ?? {})) delete this.data.scenes[scopeKey];
  }

  // ---- Scopes

  private hasScope(scopeKey: string): boolean {
    const { scenes, roads, rivers, fog } = this.data;
    return [scenes, roads, rivers, fog].some((part) => scopeKey in part);
  }

  /** Renames scope keys everywhere, dropping what `isInTheWay` says a renamed one replaces. */
  private moveScopes(rename: (key: string) => string, isInTheWay: (key: string) => boolean): boolean {
    const { data } = this;
    const keys = new Set([data.scenes, data.roads, data.rivers, data.fog].flatMap((part) => Object.keys(part)));
    const moving = [...keys].filter((key) => rename(key) !== key);
    if (moving.length === 0) return false;

    const remap = <T>(part: Readonly<Record<string, T>>): Record<string, T> => {
      const out: Record<string, T> = {};
      for (const [key, value] of Object.entries(part)) {
        const next = rename(key);
        if (next !== key || !isInTheWay(key)) out[next] = value;
      }
      return out;
    };
    data.scenes = remap(data.scenes);
    data.roads = remap(data.roads);
    data.rivers = remap(data.rivers);
    data.fog = remap(data.fog);

    const follow = (entries: readonly HistoryEntry[]): HistoryEntry[] => entries
      .filter(({ scopeKey }) => rename(scopeKey) !== scopeKey || !isInTheWay(scopeKey))
      .map((entry) => ({ ...entry, scopeKey: rename(entry.scopeKey) }));
    this.past = follow(this.past);
    this.future = follow(this.future);

    for (const key of [...keys].filter(isInTheWay)) this.dirtyScopes.add(key);
    for (const key of moving) {
      this.dirtyScopes.add(key);
      this.dirtyScopes.add(rename(key));
    }
    this.epoch += 1;
    this.notifyAndSave();
    return true;
  }

  /** The scope as it is now, without holding on to it. */
  private peek(scopeKey: string, data: Readonly<PluginPersistedData> = this.data): ScopeSnapshot {
    return {
      tiles: data.scenes[scopeKey] ?? {},
      roads: data.roads[scopeKey] ?? {},
      rivers: data.rivers[scopeKey] ?? {},
      fog: data.fog[scopeKey] ?? null,
    };
  }

  /** Path records are always replaced whole, so only tiles and fog need marking. */
  private share(snap: ScopeSnapshot): void {
    this.shared.add(snap.tiles);
    if (snap.fog) this.shared.add(snap.fog);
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
    const next: PathRecord = { ...current };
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

  private commit(scopeKey: string, before: ScopeSnapshot, after: ScopeSnapshot): void {
    this.applySnapshot(scopeKey, after);
    this.touch(scopeKey);
    this.past.push({ scopeKey, before, after });
    if (this.past.length > MAX_HISTORY) this.past.shift();
    for (let i = this.future.length - 1; i >= 0; i--) {
      if (this.future[i]!.scopeKey === scopeKey) this.future.splice(i, 1);
    }
    this.notifyAndSave();
  }

  private applySnapshot(scopeKey: string, snap: ScopeSnapshot): void {
    this.share(snap);
    if (isEmpty(snap.tiles)) delete this.data.scenes[scopeKey];
    else this.data.scenes[scopeKey] = snap.tiles;
    this.applyPaths(scopeKey, 'road', snap.roads);
    this.applyPaths(scopeKey, 'river', snap.rivers);
    if (!snap.fog || (!snap.fog.enabled && isEmpty(snap.fog.revealed))) delete this.data.fog[scopeKey];
    else this.data.fog[scopeKey] = snap.fog;
  }

  private applyPaths(scopeKey: string, kind: PathKind, next: PathRecord): void {
    const scopes = this.pathScopes(kind);
    if (isEmpty(next)) delete scopes[scopeKey];
    else scopes[scopeKey] = next;
  }

  // ---- Telling others, and saving

  private touch(scopeKey: string): void {
    this.revisions.set(scopeKey, (this.revisions.get(scopeKey) ?? 0) + 1);
    this.dirtyScopes.add(scopeKey);
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }

  /** A change in the middle of a stroke: shown now, saved when the stroke is committed. */
  private changed(scopeKey: string): void {
    this.touch(scopeKey);
    this.emit();
  }

  private preferencesChanged(): void {
    this.preferencesRevision += 1;
    this.dirtyPreferences = true;
    this.notifyAndSave();
  }

  private notifyAndSave(): void {
    this.emit();
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, 250);
  }

  private save(): void {
    const scopes = this.dirtyScopes;
    const preferences = this.dirtyPreferences;
    this.dirtyScopes = new Set();
    this.dirtyPreferences = false;
    const failed = (err: unknown): void => {
      for (const scopeKey of scopes) this.dirtyScopes.add(scopeKey);
      this.dirtyPreferences ||= preferences;
      console.error('[hex-tiles-for-atlas] Could not save the tiles:', err);
    };
    try {
      Promise.resolve(this.persist(this.data)).catch(failed);
    } catch (err) {
      failed(err);
    }
  }
}

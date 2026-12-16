export type HexOrientation = 'flat' | 'pointy';
export type HexGridType = 'hex-horizontal' | 'hex-vertical';

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface AxialCoord {
  readonly q: number;
  readonly r: number;
}

export interface MapRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface HexLayout {
  readonly orientation: HexOrientation;
  /** Flat-to-flat distance in pixels (Atlas VTT convention). */
  readonly size: number;
  readonly originX: number;
  readonly originY: number;
}

export interface HexTile {
  readonly id: string;
  readonly q: number;
  readonly r: number;
  /** Vault-relative path to the tile image. */
  readonly imagePath: string;
  /** Multiplier on the hex cell's full bounding extent. */
  readonly scale: number;
}

export interface HexTileInput {
  readonly q: number;
  readonly r: number;
  readonly imagePath: string;
  readonly scale?: number | undefined;
}

export type PathKind = 'road' | 'river';

/**
 * The 12 canonical hex path shapes (complete partition of all 63 non-empty 6-edge
 * combinations up to 60° rotation and horizontal mirroring).
 */
export type PathShapeId =
  | 'end'
  | 'straight'
  | 'bend-wide'
  | 'bend-tight'
  | 'fork-branch'
  | 'fork-fan'
  | 'fork-y'
  | 'cross-x'
  | 'cross-branch'
  | 'cross-fan'
  | 'five-way'
  | 'six-way';

/** Links a vault image to a canonical path shape, with optional 60° rotation / flip alignment. */
export interface PathAssetBinding {
  readonly imagePath: string;
  /** Clockwise 60° steps (`0..5`) to align the asset with the shape's canonical edges. */
  readonly rotation?: number | undefined;
  /** Horizontal mirror before rotation to align asymmetric art with the canonical shape. */
  readonly flipX?: boolean | undefined;
}

export type PathShapeMap = Partial<Record<PathShapeId, PathAssetBinding>>;

/**
 * How road/river overlay images are sized relative to each hex:
 * - `'match-tile'` matches the terrain tile scale on that hex (default);
 * - `'auto'` fits the pack's detected edge reach directly to the hex boundary;
 * - a positive number applies an explicit tile-scale multiplier (`0.5..3`).
 */
export type PathScaleMode = 'match-tile' | 'auto' | number;

export interface HexPathCell {
  readonly q: number;
  readonly r: number;
  /** 6-bit mask of connected hex edges in `HEX_EDGE_DELTAS` order (bits 0..5). */
  readonly mask: number;
  /** Variant index among matching assets for this edge mask (0 = primary). */
  readonly variant: number;
}

export type HexTileMode = 'paint' | 'road' | 'river' | 'erase' | 'reveal';

export interface ToolPreferences {
  mode: HexTileMode;
  folder: string;
  imagePath: string | null;
  scale: number;
}

export interface ToolbarPosition {
  readonly x: number;
  readonly y: number;
}

export interface SceneFogState {
  enabled: boolean;
  /** Keyed by axial `"q,r"` for every discovered hex on this scene/level. */
  revealed: Record<string, true>;
}

/** Keyed by `${mapPath}::${levelId}` -> record of `q,r` -> HexTile. */
export type ScenesTileRecord = Record<string, Record<string, HexTile>>;

/** Keyed by `${mapPath}::${levelId}` -> record of `q,r` -> HexPathCell. */
export type ScenesPathRecord = Record<string, Record<string, HexPathCell>>;

export interface PluginPersistedData {
  version: 1;
  scenes: ScenesTileRecord;
  roads: ScenesPathRecord;
  rivers: ScenesPathRecord;
  fog: Record<string, SceneFogState>;
  preferences: {
    folder: string;
    scale: number;
    /** Vault folder whose images are the fog clouds; empty or imageless means the built-in fog. */
    fogFolder: string;
    /** Size of a fog cloud relative to its hex. */
    fogScale: number;
    /** Vault folder for road overlays; empty means built-in drawn roads. */
    roadFolder: string;
    /** Vault folder for river overlays; empty means built-in drawn rivers. */
    riverFolder: string;
    /** Optional per-shape image overrides linked under Roads. */
    roadMappings: PathShapeMap;
    /** Optional per-shape image overrides linked under Rivers. */
    riverMappings: PathShapeMap;
    /** Sizing strategy for road overlays (`match-tile`, `auto`, or custom scale). */
    roadScaleMode: PathScaleMode;
    /** Sizing strategy for river overlays (`match-tile`, `auto`, or custom scale). */
    riverScaleMode: PathScaleMode;
    position?: ToolbarPosition | null | undefined;
    barVisible?: boolean | undefined;
    gmFogTranslucent?: boolean | undefined;
    revealRing?: boolean | undefined;
  };
}

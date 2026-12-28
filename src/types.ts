export type HexOrientation = 'flat' | 'pointy';
export type GridOrientation = HexOrientation | 'square';
export type HexGridType = 'hex-horizontal' | 'hex-vertical';
export type GridType = HexGridType | 'square';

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
  readonly orientation: GridOrientation;
  /** Flat-to-flat hex distance or square cell side length in pixels (Atlas VTT convention). */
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
  /**
   * Multi-cell footprint span (integer >= 1; omitted or `1` = single cell).
   * - Square grids: `N×N` cells anchored at top-left `(q, r)`.
   * - Hex grids: cluster centered at `(q, r)` with hex radius `span - 1`.
   */
  readonly span?: number | undefined;
  /** When true, the tile displays its paired back face instead of its front face. */
  readonly faceDown?: boolean | undefined;
  /** Optional explicit vault-relative path to a custom back image for this tile. */
  readonly backImagePath?: string | undefined;
}

export interface HexTileInput {
  readonly q: number;
  readonly r: number;
  readonly imagePath: string;
  readonly scale?: number | undefined;
  readonly span?: number | undefined;
  readonly faceDown?: boolean | undefined;
  readonly backImagePath?: string | undefined;
}

export type PathKind = 'road' | 'river';

/**
 * The 12 canonical hex path shapes (complete partition of all 63 non-empty 6-edge
 * combinations up to 60° rotation and horizontal mirroring).
 */
export type HexPathShapeId =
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

/**
 * The 5 canonical square path shapes (complete partition of all 15 non-empty 4-edge
 * combinations up to 90° rotation and horizontal mirroring).
 */
export type SquarePathShapeId =
  | 'square-end'
  | 'square-straight'
  | 'square-corner'
  | 'square-tee'
  | 'square-cross';

export type PathShapeId = HexPathShapeId | SquarePathShapeId;

/** Links a vault image to a canonical path shape, with optional rotation / flip alignment. */
export interface PathAssetBinding {
  readonly imagePath: string;
  /** Clockwise rotation steps (`0..5` × 60° for hex, `0..3` × 90° for square) to align with canonical edges. */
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
  /** Bitmask of connected edges (`0..5` in `HEX_EDGE_DELTAS` for hex; `0..3` in `SQUARE_EDGE_DELTAS` for square). */
  readonly mask: number;
  /** Variant index among matching assets for this edge mask (0 = primary). */
  readonly variant: number;
}

export type HexTileMode = 'select' | 'paint' | 'fill' | 'road' | 'river' | 'erase' | 'reveal';

export interface ToolPreferences {
  mode: HexTileMode;
  folder: string;
  imagePath: string | null;
  scale: number;
  /** Size of newly painted tiles: follows the last tile stretched while painting. */
  span: number;
}

export interface ToolbarPosition {
  readonly x: number;
  readonly y: number;
}

export interface SceneFogState {
  enabled: boolean;
  /** Keyed by axial `"q,r"` for every discovered hex on this scene/level. */
  revealed: Record<string, true>;
  /**
   * Whether the fog also covers cells with no tile. Left out on scenes fogged before this
   * could be chosen: they keep covering tiles only, until the fog is turned on again.
   */
  bareGround?: boolean | undefined;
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
    /** Show face-down card backs semi-translucently over front art in GM view. */
    gmFlipPeek?: boolean | undefined;
  };
}

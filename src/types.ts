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

export type HexTileMode = 'paint' | 'erase' | 'reveal';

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

export interface PluginPersistedData {
  version: 1;
  scenes: ScenesTileRecord;
  fog: Record<string, SceneFogState>;
  preferences: {
    folder: string;
    scale: number;
    /** Vault folder whose images are the fog clouds; empty or imageless means the built-in fog. */
    fogFolder: string;
    /** Size of a fog cloud relative to its hex. */
    fogScale: number;
    position?: ToolbarPosition | null | undefined;
    barVisible?: boolean | undefined;
    gmFogTranslucent?: boolean | undefined;
    revealRing?: boolean | undefined;
  };
}

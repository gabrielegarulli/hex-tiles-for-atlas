import type { App } from 'obsidian';
import { hexVertices } from './hexGeometry';
import type { GridOrientation, HexLayout } from './types';

export const TILE_IMAGE_EXTENSIONS = ['png', 'webp', 'jpg', 'jpeg', 'avif'] as const;
export const TILE_IMAGE_RE = /\.(png|webp|jpe?g|avif)$/i;

/** True when a file basename (without extension) uses the `_back` card-back suffix. */
export function isTileBackFileName(baseName: string): boolean {
  return /_back$/i.test(baseName);
}

/** True when a vault folder path is a dedicated `backs` subfolder. */
export function isTileBackFolderPath(folderPath: string): boolean {
  const trimmed = folderPath.replace(/\/+$/, '');
  if (!trimmed) return false;
  const last = trimmed.split('/').pop() ?? '';
  return last.toLowerCase() === 'backs';
}

/** Case-insensitive lookup map from lowercase vault path to canonical vault path. */
export function buildPathLookup(paths: Iterable<string>): Map<string, string> {
  const lookup = new Map<string, string>();
  for (const p of paths) {
    const lower = p.toLowerCase();
    if (!lookup.has(lower)) lookup.set(lower, p);
  }
  return lookup;
}

/** Lists all supported image file paths currently in the vault. */
export function listVaultImagePaths(app: App): string[] {
  const paths: string[] = [];
  for (const file of app.vault.getFiles()) {
    if (TILE_IMAGE_RE.test(file.path)) {
      paths.push(file.path);
    }
  }
  return paths;
}

function splitImagePath(imagePath: string): { folder: string; baseName: string; ext: string } {
  const slashIdx = imagePath.lastIndexOf('/');
  const folder = slashIdx >= 0 ? imagePath.slice(0, slashIdx) : '';
  const fileName = slashIdx >= 0 ? imagePath.slice(slashIdx + 1) : imagePath;
  const dotIdx = fileName.lastIndexOf('.');
  const baseName = dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName;
  const ext = dotIdx > 0 ? fileName.slice(dotIdx + 1).toLowerCase() : '';
  return { folder, baseName, ext };
}

function joinFolder(folder: string, relative: string): string {
  return folder ? `${folder}/${relative}` : relative;
}

function orderedExtensions(preferredExt: string): string[] {
  const exts: string[] = [];
  if (preferredExt && (TILE_IMAGE_EXTENSIONS as readonly string[]).includes(preferredExt)) {
    exts.push(preferredExt);
  }
  for (const ext of TILE_IMAGE_EXTENSIONS) {
    if (ext !== preferredExt) exts.push(ext);
  }
  return exts;
}

function findInLookup(
  candidate: string,
  available: ReadonlySet<string> | ReadonlyMap<string, string>,
): string | null {
  if ('get' in available) {
    return available.get(candidate.toLowerCase()) ?? null;
  }
  if (available.has(candidate)) return candidate;
  const lower = candidate.toLowerCase();
  for (const existing of available) {
    if (existing.toLowerCase() === lower) return existing;
  }
  return null;
}

/**
 * Resolves the paired back image for a tile front image using a deterministic fallback chain:
 * 0. Explicit `explicitBackPath` override (if provided and present in the vault)
 * 1. `<folder>/backs/<name>.<ext>` (matching basename, any supported image ext)
 * 2. `<folder>/<name>_back.<ext>`
 * 3. `<folder>/backs/default.<ext>`
 * Returns `null` when no back image exists (the layer falls back to a built-in card back).
 */
export function resolveTileBackPath(
  frontPath: string,
  available: ReadonlySet<string> | ReadonlyMap<string, string>,
  explicitBackPath?: string | null,
): string | null {
  const explicit = explicitBackPath?.trim();
  if (explicit) {
    const matched = findInLookup(explicit, available);
    if (matched) return matched;
  }

  const trimmedFront = frontPath.trim();
  if (!trimmedFront) return null;

  const { folder, baseName, ext } = splitImagePath(trimmedFront);
  if (!baseName) return null;

  const exts = orderedExtensions(ext);
  const prefixes = [
    joinFolder(folder, `backs/${baseName}`),
    joinFolder(folder, `${baseName}_back`),
    joinFolder(folder, 'backs/default'),
  ];

  for (const prefix of prefixes) {
    for (const candidateExt of exts) {
      const matched = findInLookup(`${prefix}.${candidateExt}`, available);
      if (matched) return matched;
    }
  }
  return null;
}

/** True when `backPath` is the shared `backs/default` image rather than a back made for one tile. */
export function isSharedTileBack(backPath: string): boolean {
  const { folder, baseName } = splitImagePath(backPath);
  return isTileBackFolderPath(folder) && baseName.toLowerCase() === 'default';
}

/** Traces the grid cell's shape, centred on the canvas and scaled by `insetFactor`. */
function traceCell(
  ctx: CanvasRenderingContext2D,
  orientation: GridOrientation,
  width: number,
  height: number,
  insetFactor: number,
): void {
  ctx.beginPath();
  if (orientation === 'square') {
    const side = width * insetFactor;
    ctx.rect((width - side) / 2, (height - side) / 2, side, side);
    return;
  }
  const baseSize = orientation === 'flat' ? height : width;
  const layout: HexLayout = { orientation, size: baseSize * insetFactor, originX: 0, originY: 0 };
  hexVertices(layout, { x: width / 2, y: height / 2 }).forEach((v, idx) => {
    if (idx === 0) ctx.moveTo(v.x, v.y);
    else ctx.lineTo(v.x, v.y);
  });
  ctx.closePath();
}

/**
 * What the GM sees on a face-down tile that has no back image yet: a blank cell with a
 * dashed border and an image icon. Players see `drawBuiltInCardBack` instead.
 */
export function drawEmptyTileBack(orientation: GridOrientation): HTMLCanvasElement | null {
  const width = orientation === 'square' ? 384 : (orientation === 'flat' ? 448 : 388);
  const height = orientation === 'square' ? 384 : (orientation === 'flat' ? 388 : 448);
  const canvas = createEl('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  traceCell(ctx, orientation, width, height, 1);
  ctx.fillStyle = '#1e1e1e';
  ctx.fill();

  traceCell(ctx, orientation, width, height, 0.86);
  ctx.strokeStyle = '#8f8f8f';
  ctx.lineWidth = 9;
  ctx.setLineDash([28, 22]);
  ctx.stroke();
  ctx.setLineDash([]);

  traceImageIcon(ctx, width, height);
  ctx.stroke();
  return canvas;
}

/** Stands in for a tile image that is no longer in the vault, or can't be read. */
export function drawMissingTile(orientation: GridOrientation): HTMLCanvasElement | null {
  const width = orientation === 'square' ? 384 : (orientation === 'flat' ? 448 : 388);
  const height = orientation === 'square' ? 384 : (orientation === 'flat' ? 388 : 448);
  const canvas = createEl('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  traceCell(ctx, orientation, width, height, 1);
  ctx.fillStyle = '#3a2323';
  ctx.fill();

  traceCell(ctx, orientation, width, height, 0.86);
  ctx.strokeStyle = '#c77b7b';
  ctx.lineWidth = 9;
  ctx.setLineDash([28, 22]);
  ctx.stroke();
  ctx.setLineDash([]);

  // The image icon, struck through.
  traceImageIcon(ctx, width, height);
  ctx.moveTo(2, 22);
  ctx.lineTo(22, 2);
  ctx.strokeStyle = '#e0a3a3';
  ctx.stroke();
  return canvas;
}

/** Traces the image icon on a 24-unit grid centred on the cell, and leaves `ctx` on that grid. */
function traceImageIcon(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const unit = Math.min(width, height) / 60;
  ctx.translate(width / 2 - 12 * unit, height / 2 - 12 * unit);
  ctx.scale(unit, unit);
  ctx.strokeStyle = '#b3b3b3';
  ctx.lineWidth = 1.7;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.roundRect(3, 3, 18, 18, 2);
  ctx.moveTo(11, 9);
  ctx.arc(9, 9, 2, 0, Math.PI * 2);
  ctx.moveTo(21, 15);
  ctx.lineTo(17.9, 11.9);
  ctx.quadraticCurveTo(16.5, 10.5, 15.1, 11.9);
  ctx.lineTo(6, 21);
}

/** Draws the round badge that shows a two-sided tile's other side. */
export function drawTileBadge(image: HTMLCanvasElement): HTMLCanvasElement | null {
  const size = 96;
  const canvas = createEl('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const mid = size / 2;

  ctx.beginPath();
  ctx.arc(mid, mid, mid - 5, 0, Math.PI * 2);
  ctx.save();
  ctx.clip();
  ctx.fillStyle = '#2b303b';
  ctx.fillRect(0, 0, size, size);
  const cover = size / Math.max(1, Math.min(image.width, image.height));
  const w = image.width * cover;
  const h = image.height * cover;
  ctx.drawImage(image, mid - w / 2, mid - h / 2, w, h);
  ctx.restore();

  ctx.beginPath();
  ctx.arc(mid, mid, mid - 5, 0, Math.PI * 2);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 8;
  ctx.stroke();
  return canvas;
}

/**
 * Draws a subtle built-in card back in code (no bundled images) for face-down tiles
 * that have no paired vault back image.
 */
export function drawBuiltInCardBack(orientation: GridOrientation): HTMLCanvasElement | null {
  const width = orientation === 'square' ? 256 : (orientation === 'flat' ? 224 : 194);
  const height = orientation === 'square' ? 256 : (orientation === 'flat' ? 194 : 224);
  const canvas = createEl('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = width / 2;
  const cy = height / 2;

  const traceOutline = (insetFactor: number): void => {
    ctx.beginPath();
    if (orientation === 'square') {
      const pad = (width * (1 - insetFactor)) / 2;
      const side = width - pad * 2;
      ctx.rect(pad, pad, side, side);
    } else {
      const baseSize = orientation === 'flat' ? height : width;
      const layout: HexLayout = { orientation, size: baseSize * insetFactor, originX: 0, originY: 0 };
      const verts = hexVertices(layout, { x: cx, y: cy });
      verts.forEach((v, idx) => {
        if (idx === 0) ctx.moveTo(v.x, v.y);
        else ctx.lineTo(v.x, v.y);
      });
      ctx.closePath();
    }
  };

  ctx.save();
  traceOutline(0.99);
  ctx.clip();

  // Warm dark slate parchment base with soft vignette.
  const grad = ctx.createRadialGradient(cx, cy, width * 0.08, cx, cy, Math.max(width, height) * 0.7);
  grad.addColorStop(0, '#363b47');
  grad.addColorStop(1, '#222630');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle cross-hatch texture lines.
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
  ctx.lineWidth = 1;
  const step = 18;
  for (let offset = -height; offset < width + height; offset += step) {
    ctx.beginPath();
    ctx.moveTo(offset, 0);
    ctx.lineTo(offset + height, height);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(offset + height, 0);
    ctx.lineTo(offset, height);
    ctx.stroke();
  }

  // Outer & inner decorative borders.
  traceOutline(0.96);
  ctx.strokeStyle = 'rgba(214, 194, 152, 0.55)';
  ctx.lineWidth = 4;
  ctx.stroke();

  traceOutline(0.86);
  ctx.strokeStyle = 'rgba(214, 194, 152, 0.28)';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Minimal compass diamond emblem in the center.
  const r = Math.min(width, height) * 0.16;
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx + r * 0.65, cy);
  ctx.lineTo(cx, cy + r);
  ctx.lineTo(cx - r * 0.65, cy);
  ctx.closePath();
  ctx.fillStyle = 'rgba(214, 194, 152, 0.16)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(214, 194, 152, 0.52)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.22, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(214, 194, 152, 0.55)';
  ctx.fill();

  ctx.restore();
  return canvas;
}

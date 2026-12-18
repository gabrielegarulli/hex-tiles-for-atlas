import { TFile, TFolder, type App } from 'obsidian';
import { edgeAngle, edgeCount, fullEdgeMask } from './hexGeometry';
import {
  ALL_PATH_SHAPES,
  analyzePathPack,
  buildPathRecipes,
  compareNatural,
  detectPathEdgeMasks,
  PATH_SHAPES,
  pathShapesForOrientation,
  SQUARE_PATH_SHAPES,
  type AlphaBitmap,
  type PathPackAnalysis,
  type PathRecipe,
} from './pathMatcher';
import type { GridOrientation, PathKind } from './types';

export {
  ALL_PATH_SHAPES,
  analyzePathPack,
  buildPathRecipes,
  detectPathEdgeMasks,
  PATH_SHAPES,
  pathShapesForOrientation,
  SQUARE_PATH_SHAPES,
  type PathPackAnalysis,
  type PathRecipe,
};

const IMAGE_FILE_RE = /\.(png|webp|jpe?g|avif)$/i;

/** Lists image files directly inside `folder`, sorted naturally so `1` precedes `6` precedes `10`. */
export function listPathImages(app: App, folder: string): string[] {
  const trimmed = folder.trim();
  if (!trimmed) return [];
  const dir = app.vault.getAbstractFileByPath(trimmed);
  if (!(dir instanceof TFolder)) return [];
  return dir.children
    .filter((f): f is TFile => f instanceof TFile && IMAGE_FILE_RE.test(f.path))
    .map((f) => f.path)
    .sort(compareNatural);
}

/**
 * Resolves the effective vault folder for roads or rivers.
 * An explicitly empty configured folder always means built-in drawn paths.
 * When still at the default path and that folder has no images yet, checks for a
 * `roads`/`rivers` subfolder inside the active tile folder.
 */
export function resolvePathFolder(
  app: App,
  configuredFolder: string,
  defaultFolder: string,
  tileFolder: string,
  kind: PathKind,
): string {
  const trimmed = configuredFolder.trim();
  if (trimmed === '') return '';
  if (listPathImages(app, trimmed).length > 0) return trimmed;

  if (trimmed === defaultFolder && tileFolder.trim() !== '') {
    const parent = app.vault.getAbstractFileByPath(tileFolder.trim());
    if (parent instanceof TFolder) {
      const targetName = kind === 'road' ? 'roads' : 'rivers';
      const sub = parent.children.find(
        (child): child is TFolder => child instanceof TFolder && child.name.toLowerCase() === targetName,
      );
      if (sub && listPathImages(app, sub.path).length > 0) {
        return sub.path;
      }
    }
  }
  return trimmed;
}

/** Extracts an `AlphaBitmap` from a decoded `HTMLCanvasElement` for edge classification. */
export function canvasToAlphaBitmap(canvas: HTMLCanvasElement): AlphaBitmap | null {
  if (canvas.width <= 0 || canvas.height <= 0) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  return { width: canvas.width, height: canvas.height, rgba: data };
}

/**
 * Renders a `PathRecipe` (1 or more pieces with optional mirroring, 60°/90° rotation,
 * and optional ±30° hex orientation adaptation) onto a single offscreen canvas.
 */
export function compositePathRecipe(
  recipe: PathRecipe,
  canvases: ReadonlyMap<string, HTMLCanvasElement>,
  extraAngleRad = 0,
  orientation: GridOrientation = 'flat',
): HTMLCanvasElement | null {
  if (recipe.length === 0) return null;
  const first = canvases.get(recipe[0]!.id);
  if (!first) return null;

  const stepAngle = orientation === 'square' ? Math.PI / 2 : Math.PI / 3;
  // A quarter turn swaps a non-square image's width and height. The canvas follows the
  // first piece's frame, so a composite whose pieces all turn by an odd number of 90° steps
  // (an E–W straight built from two dead ends, say) isn't clipped either.
  const swapDims = orientation === 'square'
    ? Math.abs(recipe[0]!.rotateSteps % 2) === 1
    : Math.abs(extraAngleRad) > 0.1;
  const srcW = first.width;
  const srcH = first.height;
  const outW = swapDims ? srcH : srcW;
  const outH = swapDims ? srcW : srcH;
  const canvas = createEl('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  for (const piece of recipe) {
    const src = canvases.get(piece.id);
    if (!src) continue;
    const totalAngle = piece.rotateSteps * stepAngle + extraAngleRad;
    ctx.save();
    ctx.translate(outW / 2, outH / 2);
    if (totalAngle !== 0) ctx.rotate(totalAngle);
    ctx.scale(piece.flipX ? -1 : 1, piece.flipY ? -1 : 1);
    ctx.drawImage(src, -srcW / 2, -srcH / 2, srcW, srcH);
    ctx.restore();
  }

  return canvas;
}

/**
 * Draws a crisp procedural road or river overlay on a full-cell canvas (`scale = 1`)
 * when the user has not configured a folder of road/river artwork yet.
 */
export function drawBuiltInPath(
  kind: PathKind,
  mask: number,
  orientation: GridOrientation,
): HTMLCanvasElement | null {
  const n = edgeCount(orientation);
  const bits = mask & fullEdgeMask(orientation);
  if (bits === 0) return null;

  const width = orientation === 'square' ? 200 : orientation === 'flat' ? 224 : 194;
  const height = orientation === 'square' ? 200 : orientation === 'flat' ? 194 : 224;
  const canvas = createEl('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = width / 2;
  const cy = height / 2;
  const apothem = Math.min(cx, cy);

  const endpoints: Array<{ x: number; y: number }> = [];
  for (let d = 0; d < n; d++) {
    if ((bits & (1 << d)) === 0) continue;
    const ang = edgeAngle(orientation, d);
    endpoints.push({
      x: cx + Math.cos(ang) * apothem,
      y: cy + Math.sin(ang) * apothem,
    });
  }

  const strokePaths = (lineWidth: number, color: string, dash?: readonly number[]): void => {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = endpoints.length === 1 ? 'round' : 'butt';
    ctx.lineJoin = 'round';
    if (dash) ctx.setLineDash([...dash]);

    ctx.beginPath();
    if (endpoints.length === 1) {
      const p = endpoints[0]!;
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(cx, cy);
    } else if (endpoints.length === 2) {
      const a = endpoints[0]!;
      const b = endpoints[1]!;
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cx, cy, b.x, b.y);
    } else {
      for (const p of endpoints) {
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(cx, cy);
      }
    }
    ctx.stroke();
    ctx.restore();
  };

  if (kind === 'river') {
    strokePaths(24, '#1e3a5f');
    strokePaths(17, '#4f86b8');
    strokePaths(7, '#8ec5e8');
    if (endpoints.length >= 3) {
      ctx.fillStyle = '#4f86b8';
      ctx.beginPath();
      ctx.arc(cx, cy, 11, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    strokePaths(19, '#4a3624');
    strokePaths(13, '#b89468');
    strokePaths(3, '#7a5c3c', [8, 8]);
    if (endpoints.length >= 3) {
      ctx.fillStyle = '#b89468';
      ctx.beginPath();
      ctx.arc(cx, cy, 8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  return canvas;
}

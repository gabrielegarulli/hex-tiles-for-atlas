import { TFile, TFolder, type App } from 'obsidian';

const IMAGE_FILE_RE = /\.(png|webp|jpe?g|avif)$/i;

/** The images directly inside `folder`, sorted by path: one fog variant each. */
export function listFogImages(app: App, folder: string): string[] {
  const dir = app.vault.getAbstractFileByPath(folder.trim());
  if (!(dir instanceof TFolder)) return [];
  return dir.children
    .filter((f): f is TFile => f instanceof TFile && IMAGE_FILE_RE.test(f.path))
    .map((f) => f.path)
    .sort((a, b) => a.localeCompare(b));
}

/** Number of built-in fog variants drawn when the fog folder has no images. */
export const BUILT_IN_FOG_VARIANTS = 3;

/** A deterministic pseudo-random sequence, so each built-in variant looks the same every load. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

/**
 * Draws a soft grey cloud for when no fog images are chosen: overlapping
 * radial puffs, opaque in the middle and fading at the edges, so that
 * neighbouring clouds blend into one blanket.
 */
export function drawBuiltInFog(doc: Document, variant: number): HTMLCanvasElement | null {
  const width = 224;
  const height = 194;
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const rand = seeded(variant * 7_919 + 17);
  const puffs = 14;
  for (let i = 0; i < puffs; i++) {
    const angle = rand() * Math.PI * 2;
    const dist = rand() * 0.28;
    const x = width / 2 + Math.cos(angle) * dist * width;
    const y = height / 2 + Math.sin(angle) * dist * height;
    const radius = (0.18 + rand() * 0.14) * width;
    const shade = Math.round(196 + rand() * 40);
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, `rgba(${shade}, ${shade}, ${shade + 6}, 0.95)`);
    gradient.addColorStop(0.6, `rgba(${shade}, ${shade}, ${shade + 6}, 0.6)`);
    gradient.addColorStop(1, `rgba(${shade}, ${shade}, ${shade + 6}, 0)`);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  return canvas;
}

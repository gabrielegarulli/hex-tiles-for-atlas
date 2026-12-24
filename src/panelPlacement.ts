/** A rectangle in the map view's own pixels, measured from its top left. */
export interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const EDGE = 12;
const GAP = 20;
/** Room for the size label that sits on top of the selected tile. */
const LABEL_GAP = 40;

function overlaps(a: ScreenRect, b: ScreenRect): boolean {
  return (
    a.left < b.left + b.width
    && b.left < a.left + a.width
    && a.top < b.top + b.height
    && b.top < a.top + a.height
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(min, max), Math.max(min, value));
}

/**
 * Where the selected tile's panel goes: under the tile, else over it, else to
 * its right or left, taking the first spot that fits in the view and clears
 * `avoid` (the toolbar). With no such spot it stays under the tile, pushed
 * back into view.
 */
export function placePanel(
  tile: ScreenRect,
  panel: { readonly width: number; readonly height: number },
  view: { readonly width: number; readonly height: number },
  avoid: readonly ScreenRect[] = [],
): { left: number; top: number } {
  const maxLeft = view.width - panel.width - EDGE;
  const maxTop = view.height - panel.height - EDGE;
  const centredLeft = clamp(tile.left + tile.width / 2 - panel.width / 2, EDGE, maxLeft);
  const centredTop = clamp(tile.top + tile.height / 2 - panel.height / 2, EDGE, maxTop);
  const spots = [
    { left: centredLeft, top: tile.top + tile.height + GAP },
    { left: centredLeft, top: tile.top - LABEL_GAP - panel.height },
    { left: tile.left + tile.width + GAP, top: centredTop },
    { left: tile.left - GAP - panel.width, top: centredTop },
  ];
  const fits = spots.find((spot) =>
    spot.left >= EDGE
    && spot.left <= maxLeft
    && spot.top >= EDGE
    && spot.top <= maxTop
    && !avoid.some((rect) => overlaps({ ...spot, ...panel }, rect)));
  return fits ?? { left: centredLeft, top: clamp(spots[0]!.top, EDGE, maxTop) };
}

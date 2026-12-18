import { setIcon, TFile, type App } from 'obsidian';
import { clampScale, edgeAngle, edgeCount, fullEdgeMask, HEX_TILE_SCALE_RANGE } from './hexGeometry';
import type { PathBankSummary } from './hexTileLayer';
import { listPathImages, pathShapesForOrientation, resolvePathFolder } from './pathAssets';
import { compareNatural, type PathShapeDefinition } from './pathMatcher';
import {
  DEFAULT_RIVER_FOLDER,
  DEFAULT_ROAD_FOLDER,
  type HexTileStore,
} from './tileStore';
import type { GridOrientation, PathKind, PathScaleMode } from './types';

export interface VaultImageOption {
  readonly path: string;
  readonly name: string;
  readonly url: string;
}

export interface PathMappingPanelContext {
  readonly app: App;
  readonly store: HexTileStore;
  readonly kind: PathKind;
  readonly tileFolder: string;
  readonly orientation: GridOrientation;
  readonly scopeKey: string | null;
  readonly folders: readonly string[];
  readonly byFolder: ReadonlyMap<string, readonly VaultImageOption[]>;
  readonly summary: PathBankSummary;
  readonly onSwitchTab: (next: PathKind) => void;
  readonly onPreload: (kind: PathKind) => void;
  readonly onRefresh: () => void;
}

function basenameOf(path: string): string {
  const leaf = path.split('/').pop() ?? path;
  return leaf.replace(/\.[^.]+$/, '');
}

function urlForPath(app: App, path: string): string | null {
  const file = app.vault.getAbstractFileByPath(path);
  return file instanceof TFile ? app.vault.getResourcePath(file) : null;
}

/** Builds a tiny inline SVG diagram showing the cell outline and connected edges for `shape`. */
function buildShapeDiagramSvg(shape: PathShapeDefinition, orientation: GridOrientation, kind: PathKind): SVGSVGElement {
  const svg = createSvg('svg', {
    cls: ['aht-shape-svg', `is-${kind}`],
    attr: { viewBox: '0 0 32 32', width: '28', height: '28', 'aria-hidden': 'true' },
  });

  const cx = 16;
  const cy = 16;
  const n = edgeCount(orientation);
  let apothem: number;

  if (orientation === 'square') {
    const half = 12;
    apothem = half;
    const pts = [
      `${(cx - half).toFixed(1)},${(cy - half).toFixed(1)}`,
      `${(cx + half).toFixed(1)},${(cy - half).toFixed(1)}`,
      `${(cx + half).toFixed(1)},${(cy + half).toFixed(1)}`,
      `${(cx - half).toFixed(1)},${(cy + half).toFixed(1)}`,
    ];
    svg.appendChild(createSvg('polygon', { cls: 'aht-shape-hex', attr: { points: pts.join(' ') } }));
  } else {
    const radius = 13.5;
    apothem = (radius * Math.sqrt(3)) / 2;
    const startAngle = orientation === 'pointy' ? -Math.PI / 2 : 0;
    const pts: string[] = [];
    for (let i = 0; i < 6; i++) {
      const a = startAngle + (Math.PI / 3) * i;
      pts.push(`${(cx + radius * Math.cos(a)).toFixed(1)},${(cy + radius * Math.sin(a)).toFixed(1)}`);
    }
    svg.appendChild(createSvg('polygon', { cls: 'aht-shape-hex', attr: { points: pts.join(' ') } }));
  }

  const endpoints: Array<{ x: number; y: number }> = [];
  for (let d = 0; d < n; d++) {
    if ((shape.canonicalMask & (1 << d)) === 0) continue;
    const a = edgeAngle(orientation, d);
    endpoints.push({ x: cx + Math.cos(a) * apothem, y: cy + Math.sin(a) * apothem });
  }

  const dAttr = endpoints.length === 2
    ? `M ${endpoints[0]!.x.toFixed(1)} ${endpoints[0]!.y.toFixed(1)} Q ${cx} ${cy} ${endpoints[1]!.x.toFixed(1)} ${endpoints[1]!.y.toFixed(1)}`
    : endpoints.map((p) => `M ${p.x.toFixed(1)} ${p.y.toFixed(1)} L ${cx} ${cy}`).join(' ');
  if (dAttr) {
    svg.appendChild(createSvg('path', { cls: 'aht-shape-path', attr: { d: dAttr } }));
  }

  return svg;
}

/**
 * Renders the Roads / Rivers overlay configuration popover: folder picker,
 * predefined per-shape asset links (with 60° rotate & flip controls), overlay
 * scale selector, and layer clear/reset buttons.
 */
export function renderPathMappingPanel(container: HTMLElement, ctx: PathMappingPanelContext): void {
  const { app, store, kind, tileFolder, orientation, scopeKey, folders, byFolder, summary } = ctx;
  const savedPrefs = store.getPreferences();
  const configured = kind === 'road' ? savedPrefs.roadFolder : savedPrefs.riverFolder;
  const defaultFolder = kind === 'road' ? DEFAULT_ROAD_FOLDER : DEFAULT_RIVER_FOLDER;
  const effectiveFolder = resolvePathFolder(app, configured, defaultFolder, tileFolder, kind);
  const foundPaths = listPathImages(app, effectiveFolder);
  const shapes = pathShapesForOrientation(orientation);
  const isSquare = orientation === 'square';
  const stepCount = edgeCount(orientation);
  const stepDeg = isSquare ? 90 : 60;
  const totalJunctions = fullEdgeMask(orientation);
  const mappings = store.getPathMappings(kind);
  const customLinkCount = shapes.filter((s) => Boolean(mappings[s.id])).length;
  const scaleMode = store.getPathScaleMode(kind);
  const placedCount = scopeKey ? store.getPaths(scopeKey, kind).length : 0;
  const plural = kind === 'road' ? 'roads' : 'rivers';
  const labelName = kind === 'road' ? 'Road image folder' : 'River image folder';

  const wrap = createDiv();
  wrap.className = 'aht-path-panel';

  // Roads | Rivers tabs
  const tabs = createDiv();
  tabs.className = 'aht-path-tabs';
  for (const tabKind of ['road', 'river'] as const) {
    const tabBtn = createEl('button');
    tabBtn.type = 'button';
    tabBtn.className = `aht-preset-btn${tabKind === kind ? ' is-selected' : ''}`;
    tabBtn.textContent = tabKind === 'road' ? 'Roads' : 'Rivers';
    tabBtn.addEventListener('click', () => ctx.onSwitchTab(tabKind));
    tabs.appendChild(tabBtn);
  }
  wrap.appendChild(tabs);

  // Image folder dropdown
  const folderLabel = createEl('label');
  folderLabel.className = 'aht-field';
  const labelText = createSpan();
  labelText.className = 'aht-label';
  labelText.textContent = labelName;

  const folderSelect = createEl('select');
  folderSelect.className = 'aht-select';

  const builtInOpt = createEl('option');
  builtInOpt.value = '';
  builtInOpt.textContent = `None: built-in ${plural}`;
  if (configured === '') builtInOpt.selected = true;
  folderSelect.appendChild(builtInOpt);

  const shownFolder = configured === '' ? '' : effectiveFolder;
  for (const dir of folders) {
    const opt = createEl('option');
    opt.value = dir;
    opt.textContent = dir || '/';
    if (dir === shownFolder) opt.selected = true;
    folderSelect.appendChild(opt);
  }
  if (shownFolder && !folders.includes(shownFolder)) {
    const missingOpt = createEl('option');
    missingOpt.value = shownFolder;
    missingOpt.textContent = `${shownFolder} (no images)`;
    missingOpt.selected = true;
    folderSelect.appendChild(missingOpt);
  }

  folderSelect.addEventListener('change', () => {
    if (kind === 'road') store.setPreferences({ roadFolder: folderSelect.value });
    else store.setPreferences({ riverFolder: folderSelect.value });
    ctx.onPreload(kind);
    ctx.onRefresh();
  });
  folderLabel.append(labelText, folderSelect);

  // Status summary
  const hint = createDiv();
  hint.className = 'aht-path-hint';
  if (foundPaths.length > 0 && summary.ready && summary.coveredMasks > 0) {
    const customNote = customLinkCount > 0 ? ` · ${customLinkCount} custom link${customLinkCount === 1 ? '' : 's'}` : '';
    const orientNote = !isSquare && summary.assetOrientation && summary.assetOrientation !== 'square' && summary.assetOrientation !== orientation
      ? ` · rotated from ${summary.assetOrientation}-top`
      : '';
    hint.textContent = `${foundPaths.length} ${kind} images · ${summary.coveredMasks}/${totalJunctions} junctions matched${customNote}${orientNote}`;
  } else if (foundPaths.length > 0 && !summary.ready) {
    hint.textContent = `Scanning ${foundPaths.length} ${kind} images…`;
  } else if (customLinkCount > 0) {
    hint.textContent = `${customLinkCount} custom ${kind} link${customLinkCount === 1 ? '' : 's'} active; unlinked shapes compose or use built-in ${plural}.`;
  } else if (foundPaths.length > 0 && summary.coveredMasks === 0) {
    hint.textContent = `${foundPaths.length} images found, but edges couldn't auto-detect. Link shapes manually below.`;
  } else {
    hint.textContent = `Using built-in drawn ${plural}. Pick a folder or link any vault image to a shape below.`;
  }
  wrap.append(folderLabel, hint);

  // Build candidate option lists once for all predefined path shape dropdowns.
  const folderEntries = [...(byFolder.get(effectiveFolder) ?? [])].sort((a, b) => compareNatural(a.name, b.name));
  const folderPathSet = new Set(folderEntries.map((e) => e.path));
  const otherEntries: VaultImageOption[] = [];
  const MAX_OTHER_OPTIONS = 120;
  for (const [dir, list] of byFolder) {
    if (dir === effectiveFolder) continue;
    // Prioritize tile/road/river/grid folders when a vault has thousands of unrelated images.
    if (folderEntries.length > 0 && !/hex|square|grid|road|river|path|tile|water/i.test(dir)) continue;
    for (const item of list) {
      if (!folderPathSet.has(item.path)) otherEntries.push(item);
      if (otherEntries.length >= MAX_OTHER_OPTIONS) break;
    }
    if (otherEntries.length >= MAX_OTHER_OPTIONS) break;
  }
  otherEntries.sort((a, b) => compareNatural(a.path, b.path));

  // Predefined path shapes list
  const linksHeader = createDiv();
  linksHeader.className = 'aht-path-section-head';
  const linksTitle = createSpan();
  linksTitle.className = 'aht-label';
  linksTitle.textContent = 'Predefined path shapes';
  linksHeader.appendChild(linksTitle);
  if (customLinkCount > 0) {
    const resetLinksBtn = createEl('button');
    resetLinksBtn.type = 'button';
    resetLinksBtn.className = 'aht-link-btn';
    resetLinksBtn.textContent = 'Reset all to Auto';
    resetLinksBtn.addEventListener('click', () => {
      store.clearPathMappings(kind, orientation);
      ctx.onPreload(kind);
      ctx.onRefresh();
    });
    linksHeader.appendChild(resetLinksBtn);
  }
  wrap.appendChild(linksHeader);

  const shapeList = createDiv();
  shapeList.className = 'aht-shape-list';

  for (const shape of shapes) {
    const binding = mappings[shape.id];
    const autoInfo = summary.byShape[shape.id];
    const row = createDiv();
    row.className = `aht-shape-row${binding ? ' is-custom' : ''}`;

    // 1. Canonical shape diagram
    row.appendChild(buildShapeDiagramSvg(shape, orientation, kind));

    // 2. Thumbnail preview of linked or auto-matched asset
    const thumb = createDiv();
    thumb.className = 'aht-shape-thumb';
    const previewPath = binding?.imagePath ?? autoInfo?.imagePath ?? null;
    const previewUrl = previewPath ? urlForPath(app, previewPath) : null;
    if (previewUrl) {
      const img = createEl('img');
      img.src = previewUrl;
      img.alt = basenameOf(previewPath!);
      img.loading = 'lazy';
      if (binding) {
        const rot = ((binding.rotation ?? 0) % stepCount + stepCount) % stepCount;
        const rotPrefix = isSquare ? 'aht-sq-rot-' : 'aht-rot-';
        img.className = `${rotPrefix}${rot}${binding.flipX ? ' is-flip-x' : ''}`;
      }
      thumb.appendChild(img);
    } else {
      setIcon(thumb, kind === 'road' ? 'route' : 'waves');
    }
    row.appendChild(thumb);

    // 3. Name + asset picker
    const info = createDiv();
    info.className = 'aht-shape-info';
    const nameEl = createSpan();
    nameEl.className = 'aht-shape-name';
    nameEl.textContent = shape.label;
    nameEl.title = shape.hint;

    const select = createEl('select');
    select.className = 'aht-select aht-shape-select';
    select.setAttribute('aria-label', `${shape.label} asset`);

    const autoOpt = createEl('option');
    autoOpt.value = '';
    if (autoInfo?.imagePath) {
      autoOpt.textContent = autoInfo.composite
        ? `Auto (composite)`
        : `Auto (${basenameOf(autoInfo.imagePath)})`;
    } else {
      autoOpt.textContent = 'Auto (built-in)';
    }
    if (!binding) autoOpt.selected = true;
    select.appendChild(autoOpt);

    if (folderEntries.length > 0) {
      const group = createEl('optgroup');
      group.label = effectiveFolder || 'Folder images';
      for (const entry of folderEntries) {
        const opt = createEl('option');
        opt.value = entry.path;
        opt.textContent = entry.name;
        if (binding?.imagePath === entry.path) opt.selected = true;
        group.appendChild(opt);
      }
      select.appendChild(group);
    }

    if (otherEntries.length > 0) {
      const group = createEl('optgroup');
      group.label = 'Other vault images';
      for (const entry of otherEntries) {
        const opt = createEl('option');
        opt.value = entry.path;
        opt.textContent = entry.path;
        if (binding?.imagePath === entry.path) opt.selected = true;
        group.appendChild(opt);
      }
      select.appendChild(group);
    }

    if (binding && !folderPathSet.has(binding.imagePath) && !otherEntries.some((e) => e.path === binding.imagePath)) {
      const missing = createEl('option');
      missing.value = binding.imagePath;
      missing.textContent = `${basenameOf(binding.imagePath)} (missing)`;
      missing.selected = true;
      select.appendChild(missing);
    }

    select.addEventListener('change', () => {
      if (!select.value) {
        store.setPathBinding(kind, shape.id, null);
      } else {
        store.setPathBinding(kind, shape.id, { imagePath: select.value, rotation: 0, flipX: false });
      }
      ctx.onPreload(kind);
      ctx.onRefresh();
    });

    info.append(nameEl, select);
    row.appendChild(info);

    // 4. Rotation / Flip / Reset buttons when manually linked
    if (binding) {
      const controls = createDiv();
      controls.className = 'aht-shape-actions';
      const curRot = ((binding.rotation ?? 0) % stepCount + stepCount) % stepCount;

      const rotBtn = createEl('button');
      rotBtn.type = 'button';
      rotBtn.className = 'aht-mini-btn';
      rotBtn.setAttribute('aria-label', `Rotate ${shape.label} ${stepDeg} degrees (${curRot * stepDeg}°)`);
      rotBtn.title = `Rotate ${stepDeg}° (${curRot * stepDeg}°)`;
      setIcon(rotBtn, 'rotate-cw');
      rotBtn.addEventListener('click', () => {
        store.setPathBinding(kind, shape.id, {
          imagePath: binding.imagePath,
          rotation: (curRot + 1) % stepCount,
          flipX: binding.flipX,
        });
        ctx.onPreload(kind);
        ctx.onRefresh();
      });

      const flipBtn = createEl('button');
      flipBtn.type = 'button';
      flipBtn.className = `aht-mini-btn${binding.flipX ? ' is-selected' : ''}`;
      flipBtn.setAttribute('aria-label', `Flip ${shape.label} horizontally`);
      flipBtn.title = binding.flipX ? 'Flipped horizontally' : 'Flip horizontally';
      setIcon(flipBtn, 'flip-horizontal-2');
      flipBtn.addEventListener('click', () => {
        store.setPathBinding(kind, shape.id, {
          imagePath: binding.imagePath,
          rotation: curRot,
          flipX: !binding.flipX,
        });
        ctx.onPreload(kind);
        ctx.onRefresh();
      });

      const resetBtn = createEl('button');
      resetBtn.type = 'button';
      resetBtn.className = 'aht-mini-btn';
      resetBtn.setAttribute('aria-label', `Reset ${shape.label} to Auto`);
      resetBtn.title = 'Reset to Auto';
      setIcon(resetBtn, 'x');
      resetBtn.addEventListener('click', () => {
        store.setPathBinding(kind, shape.id, null);
        ctx.onPreload(kind);
        ctx.onRefresh();
      });

      controls.append(rotBtn, flipBtn, resetBtn);
      row.appendChild(controls);
    }

    shapeList.appendChild(row);
  }
  wrap.appendChild(shapeList);

  // Overlay scale mode (Match tile / Auto-fit / Custom)
  const scaleRow = createDiv();
  scaleRow.className = 'aht-path-scale-row';
  const scaleLabel = createSpan();
  scaleLabel.className = 'aht-label';
  scaleLabel.textContent = 'Overlay scale';

  const scaleSelect = createEl('select');
  scaleSelect.className = 'aht-select aht-path-scale-select';
  scaleSelect.setAttribute('aria-label', `${kind === 'road' ? 'Road' : 'River'} overlay scale mode`);
  const scaleOptions: Array<{ value: string; label: string }> = [
    { value: 'match-tile', label: 'Match tile scale' },
    { value: 'auto', label: summary.autoScale ? `Auto-fit (${summary.autoScale.toFixed(2)}×)` : `Auto-fit to ${isSquare ? 'square' : 'hex'}` },
    { value: 'custom', label: 'Custom scale' },
  ];
  const currentScaleKey = typeof scaleMode === 'number' ? 'custom' : scaleMode;
  for (const item of scaleOptions) {
    const opt = createEl('option');
    opt.value = item.value;
    opt.textContent = item.label;
    if (item.value === currentScaleKey) opt.selected = true;
    scaleSelect.appendChild(opt);
  }
  scaleSelect.addEventListener('change', () => {
    const val = scaleSelect.value;
    const next: PathScaleMode = val === 'auto'
      ? 'auto'
      : val === 'custom'
        ? (typeof scaleMode === 'number' ? scaleMode : (summary.autoScale ?? savedPrefs.scale))
        : 'match-tile';
    store.setPathScaleMode(kind, next);
    ctx.onRefresh();
  });
  scaleRow.append(scaleLabel, scaleSelect);

  if (typeof scaleMode === 'number') {
    const numInput = createEl('input');
    numInput.type = 'number';
    numInput.className = 'aht-path-scale-input';
    numInput.setAttribute('aria-label', 'Custom overlay scale');
    numInput.min = String(HEX_TILE_SCALE_RANGE.min);
    numInput.max = String(HEX_TILE_SCALE_RANGE.max);
    numInput.step = String(HEX_TILE_SCALE_RANGE.step);
    numInput.value = scaleMode.toFixed(2);
    numInput.addEventListener('input', () => {
      const parsed = Number.parseFloat(numInput.value);
      if (Number.isFinite(parsed) && parsed >= HEX_TILE_SCALE_RANGE.min && parsed <= HEX_TILE_SCALE_RANGE.max) {
        store.setPathScaleMode(kind, clampScale(parsed));
      }
    });
    numInput.addEventListener('blur', () => {
      const cur = store.getPathScaleMode(kind);
      if (typeof cur === 'number') numInput.value = cur.toFixed(2);
    });
    scaleRow.appendChild(numInput);
  }
  wrap.appendChild(scaleRow);

  // Clear layer button
  const clearLayerBtn = createEl('button');
  clearLayerBtn.type = 'button';
  clearLayerBtn.className = 'aht-preset-btn aht-path-clear-btn';
  clearLayerBtn.textContent = placedCount > 0 ? `Clear all ${plural} (${placedCount})` : `No ${plural} placed`;
  clearLayerBtn.disabled = placedCount === 0;
  clearLayerBtn.addEventListener('click', () => {
    if (scopeKey) store.clearPaths(scopeKey, kind);
    ctx.onRefresh();
  });
  wrap.appendChild(clearLayerBtn);

  container.replaceChildren(wrap);
}

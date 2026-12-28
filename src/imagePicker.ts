import { setIcon, TFile, type App } from 'obsidian';
import { isTileBackFileName, isTileBackFolderPath, TILE_IMAGE_RE } from './tileBackAssets';

export interface VaultImageEntry {
  readonly path: string;
  readonly name: string;
  readonly url: string;
}

export interface VaultImages {
  readonly folders: readonly string[];
  readonly byFolder: ReadonlyMap<string, readonly VaultImageEntry[]>;
}

/** The lists by whether they leave tile backs out, until an image in the vault changes. */
const listed = new Map<boolean, VaultImages>();

/** Forgets the lists of images, so the next use reads the vault again. */
export function forgetVaultImages(): void {
  listed.clear();
}

/** Every folder of the vault that holds images, with those images in name order. */
export function collectVaultFolders(app: App, excludeTileBacks = false): VaultImages {
  const known = listed.get(excludeTileBacks);
  if (known) return known;
  const images = readVaultFolders(app, excludeTileBacks);
  listed.set(excludeTileBacks, images);
  return images;
}

function readVaultFolders(app: App, excludeTileBacks: boolean): VaultImages {
  const byFolder = new Map<string, VaultImageEntry[]>();
  for (const file of app.vault.getFiles()) {
    if (!(file instanceof TFile) || !TILE_IMAGE_RE.test(file.path)) continue;
    const folder = file.parent?.path ?? '';
    if (excludeTileBacks && (isTileBackFileName(file.basename) || isTileBackFolderPath(folder))) {
      continue;
    }
    let list = byFolder.get(folder);
    if (!list) {
      list = [];
      byFolder.set(folder, list);
    }
    list.push({ path: file.path, name: file.basename, url: app.vault.getResourcePath(file) });
  }
  for (const list of byFolder.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  const folders = Array.from(byFolder.keys()).sort((a, b) => a.localeCompare(b));
  return { folders, byFolder };
}

/** A file path without its folder and extension. */
export function imageName(path: string): string {
  const leaf = path.split('/').pop() ?? path;
  return leaf.replace(/\.[^.]+$/, '');
}

export function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(0, slash) : '';
}

/** The blank, dashed slot that stands for "no image here yet". */
export function createEmptyThumb(): HTMLElement {
  const slot = createSpan({ cls: 'aht-empty-thumb' });
  setIcon(slot, 'image');
  return slot;
}

export function createThumb(url: string): HTMLElement {
  return createEl('img', { cls: 'aht-thumb', attr: { src: url, alt: '', loading: 'lazy' } });
}

export interface ImagePickerOptions {
  readonly images: VaultImages;
  readonly folder: string;
  readonly query: string;
  readonly selectedPath: string | null;
  /** A first choice that isn't an image of the folder, such as "None". */
  readonly leading?: {
    readonly name: string;
    readonly url: string | null;
    readonly selected: boolean;
    readonly onPick: () => void;
  };
  readonly onFolder: (folder: string) => void;
  readonly onQuery: (query: string) => void;
  readonly onPick: (image: VaultImageEntry) => void;
}

function createSwatch(name: string, thumb: HTMLElement, selected: boolean, onPick: () => void): HTMLButtonElement {
  const btn = createEl('button', {
    cls: `aht-swatch${selected ? ' is-selected' : ''}`,
    attr: { type: 'button', 'aria-label': name, 'aria-pressed': String(selected) },
  });
  btn.append(thumb, createSpan({ cls: 'aht-swatch-name', text: name }));
  btn.addEventListener('click', onPick);
  return btn;
}

/** Fills `parent` with a folder list and a search box on one row, over that folder's images. */
export function renderImagePicker(parent: HTMLElement, options: ImagePickerOptions): void {
  const { images } = options;
  const filters = parent.createDiv({ cls: 'aht-picker-filters' });

  const folderField = filters.createEl('label', { cls: 'aht-field' });
  folderField.createSpan({ cls: 'aht-label', text: 'Folder' });
  const select = folderField.createEl('select', { cls: 'aht-select dropdown' });
  for (const dir of images.folders) {
    const option = select.createEl('option', { text: dir || '/', value: dir });
    option.selected = dir === options.folder;
  }
  select.addEventListener('change', () => options.onFolder(select.value));

  const searchField = filters.createEl('label', { cls: 'aht-field' });
  searchField.createSpan({ cls: 'aht-label', text: 'Search' });
  const search = searchField.createEl('input', {
    cls: 'aht-search',
    attr: { type: 'search', placeholder: 'Filter tiles…' },
  });
  search.value = options.query;

  const grid = parent.createDiv({ cls: 'aht-grid' });
  const renderGrid = (): void => {
    grid.replaceChildren();
    const query = search.value.trim();
    const all = images.byFolder.get(options.folder) ?? [];
    const found = all.filter((image) => image.name.toLowerCase().includes(query.toLowerCase()));
    const { leading } = options;
    if (leading && !query) {
      const thumb = leading.url ? createThumb(leading.url) : createEmptyThumb();
      grid.appendChild(createSwatch(leading.name, thumb, leading.selected, leading.onPick));
    }
    for (const image of found) {
      const selected = image.path === options.selectedPath;
      grid.appendChild(createSwatch(image.name, createThumb(image.url), selected, () => options.onPick(image)));
    }
    if (found.length === 0) {
      grid.createDiv({
        cls: 'aht-empty',
        text: query ? `No tile here is called “${query}”.` : 'No images in this folder.',
      });
    }
  };
  search.addEventListener('input', () => {
    options.onQuery(search.value);
    renderGrid();
  });
  renderGrid();
}

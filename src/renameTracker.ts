/**
 * Collects the renames of images and folders, so that what is saved can follow them in one go.
 * Obsidian reports a folder's rename and that of each file in it, in no fixed order.
 */
export class RenameTracker {
  private readonly files = new Map<string, string>();
  private readonly folders = new Map<string, string>();

  add(oldPath: string, newPath: string, isFolder: boolean): void {
    if (oldPath === newPath) return;
    const moves = isFolder ? this.folders : this.files;
    // Renamed twice before anyone asked: one step from the first name to the last.
    for (const [from, to] of moves) if (to === oldPath) moves.set(from, newPath);
    if (!moves.has(oldPath)) moves.set(oldPath, newPath);
  }

  isEmpty(): boolean {
    return this.files.size === 0 && this.folders.size === 0;
  }

  hasFolders(): boolean {
    return this.folders.size > 0;
  }

  /** Where the folder `path` is now, itself moved or inside one that was. */
  folderPath(path: string): string {
    const moved = this.folders.get(path);
    if (moved !== undefined) return moved;
    let best = '';
    for (const from of this.folders.keys()) {
      if (from.length > best.length && path.startsWith(`${from}/`)) best = from;
    }
    return best ? `${this.folders.get(best) ?? best}${path.slice(best.length)}` : path;
  }

  /** Where the image `path` is now. */
  imagePath(path: string): string {
    return this.files.get(path) ?? this.folderPath(path);
  }

  /** The renamed files as `[old, new]`, leaving the tracker empty. */
  takeFiles(): Array<[string, string]> {
    const files = [...this.files];
    this.files.clear();
    this.folders.clear();
    return files;
  }
}

// The `obsidian` package is types only: Obsidian provides the code. This stands in for the
// parts of it that the code under test uses (see `alias` in vitest.config).
class TAbstractFile {
  path = '';
}

export class TFile extends TAbstractFile {
  extension = 'png';
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
}

# Contributing

Thanks for helping with Hex Tiles for Atlas.

## Reporting a problem

[Open an issue](../../issues/new/choose). Please include your Obsidian
version, the plugin's and Atlas VTT's versions (**Settings → Community
plugins**), what you did and what you expected. Screenshots help.

## Contributing code

**Pull requests are welcome.** CI runs the checks below on each one, and the
maintainer squash-merges it once it's reviewed.

### Branches

| Branch | What it is | Who merges into it |
| --- | --- | --- |
| `develop` | Where work happens. Start here. | The maintainer, from pull requests |
| `main` | The released plugin: Obsidian reads `manifest.json` and the README from it | Only the maintainer, from `develop`, for a release |

1. Fork the repository and clone your fork.
2. Branch from `develop`: `git switch develop && git switch -c fix/short-name`.
3. Open your pull request **against `develop`**, not `main`. GitHub suggests
   `main` by default, so change the base branch when you open it.

Both branches are protected: no direct pushes, no force pushes, and CI must
pass before a merge.

- **For anything bigger than a fix, open an issue first**, so we can agree on
  the shape before you spend the time.
- **No art in the repository.** Players bring their own tiles and fog clouds,
  and the plugin reads them from their vault. Where the plugin needs a
  default (the built-in fog), it draws it in code (`src/fogAssets.ts`).
- **Keep to what Obsidian's directory accepts.** `npm run lint` runs
  [eslint-plugin-obsidianmd](https://github.com/obsidianmd/eslint-plugin)'s
  recommended rules, the same ones the directory reviews a release with, and
  fails on its warnings too, since the plugin's public page lists each one as
  a "Risk". Use `createEl`/`createDiv`, CSS classes and `setCssProps` for CSS
  variables rather than inline styles, `window.setTimeout` rather than
  `setTimeout`, and `activeDocument` rather than `document`.

## Building and checking

You need Node.js 22.

```bash
npm ci
npm run typecheck   # TypeScript
npm run lint        # ESLint, with Obsidian's directory rules
npm run build       # → dist/main.js, dist/manifest.json, dist/styles.css
npm test            # Vitest
npm run preflight   # what Obsidian's plugin directory checks, after the build
```

**CI** (`plugin-ci.yml`) runs all five on every push to `main` and every pull
request, with no secrets.

## Running it in a test vault

The tests cover the hex geometry, the tile store, and the pointer and drawing
code against stand-ins for Atlas VTT. They don't cover the toolbar or a real map,
so try every change in Obsidian itself.

1. **Make a vault just for this**, with the **Atlas VTT** plugin and a scene
   on a hex grid, a folder of tile images and, to try the fog, a folder of
   cloud images.
2. **Point the vault's plugin folder at `dist/`**, so every build lands
   without copying:

   ```bash
   # macOS / Linux
   ln -s "$PWD/dist" "<vault>/.obsidian/plugins/hex-tiles-for-atlas"
   ```

   ```bat
   :: Windows (Command Prompt; a junction needs no admin rights)
   mklink /J "<vault>\.obsidian\plugins\hex-tiles-for-atlas" "%CD%\dist"
   ```

3. **Enable it** in **Settings → Community plugins**.
4. **While you work**, run `npm run dev`. It rebuilds `dist/` on every save.
   Reload the plugin to pick it up: turn it off and on, or run **Reload app
   without saving** from the command palette.

Check your change in both the light and the dark theme.

## Where things live

| File | What it does |
| --- | --- |
| `src/main.ts` | The plugin: finds Atlas VTT views and mounts a layer and toolbar on each |
| `src/atlasBridge.ts` | Reaches into an Atlas VTT view: its grid, its PIXI viewport, its scene |
| `src/atlasHub.ts` | Lists the plugin and its CHANGELOG.md in Atlas VTT's updates window |
| `src/hexGeometry.ts` | Hex maths: pixel ↔ hex, neighbours, draw order |
| `src/hexTileLayer.ts` | Draws tiles and fog on the map |
| `src/hexTileController.ts` | Turns pointer input into select, move, resize, paint, fill, erase and reveal |
| `src/hexTileToolbar.ts` | The toolbar and its popovers |
| `src/tileOverlay.ts` | The selected tile's outline, handles and panel |
| `src/panelPlacement.ts` | Where that panel goes, clear of the toolbar |
| `src/imagePicker.ts` | Folder, search and image grid, shared by the palette and the panel |
| `src/keepFocus.ts` | Keeps the keyboard focus on a control when its panel is drawn again |
| `src/renameTracker.ts` | Collects renamed images and folders, so saved tiles can follow them |
| `src/tileBackAssets.ts` | Finds a tile's back image, and draws the built-in backs and badges |
| `src/tileStore.ts` | Saved tiles, fog, undo/redo and preferences, per scene and level |
| `src/fogAssets.ts` | Lists the fog folder's images, and draws the built-in clouds |
| `src/settingsTab.ts` | The settings tab: fog image folder and cloud size |

## Releases

The maintainer merges `develop` into `main`, bumps the version in `manifest.json`, `package.json` and
`versions.json`, adds the version's section to `CHANGELOG.md`
(`## 0.1.0 - 2026-12-16`, with `###` for headings inside it), then runs
**Actions → Prepare Plugin Release** with that version. It runs every check above, attests the build, and creates a **draft**
release tagged with the bare version (`0.1.0`, never `v0.1.0`, as Obsidian and
BRAT expect) carrying `main.js`, `manifest.json` and `styles.css`. Publishing
the draft is done by hand.

## Licensing your contribution

By contributing you agree that your contribution is licensed under this
repository's [MIT licence](LICENSE).

## Security

See [SECURITY.md](SECURITY.md). Please don't report a vulnerability in a public
issue.

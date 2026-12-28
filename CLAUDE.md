# CLAUDE.md — Hex Tiles for Atlas

Instructions for Claude Code (and any other AI assistant) working in this
repository. Humans: [CONTRIBUTING.md](CONTRIBUTING.md) says the same things at
more length.

## What this is

An Obsidian plugin (`id: hex-tiles-for-atlas`) that paints 2.5D terrain
tiles and a fog of war onto the hex and square grids of the Atlas VTT plugin's
scenes. It is a community extension, not made or supported by Atlas VTT.
TypeScript, bundled by esbuild, tested with Vitest. Desktop only.

## Branches

- **Work from `develop`.** Branch from it, and open pull requests against it.
- **Never target `main`.** `main` is the released plugin: Obsidian reads its
  `manifest.json` and README. Only the maintainer merges into it.
- Never push to `main` or `develop` directly, and never force-push either.
  Both are protected and the push is refused anyway.

## Rules

1. **No art in the repository.** No images (PNG, JPEG, WebP, SVG artwork,
   …), not even as test fixtures. Tiles and fog clouds are the user's own
   images, read from their vault; defaults are drawn in code
   (`src/fogAssets.ts`). `npm run preflight` fails on any image file.
2. **Obsidian's directory rules are the lint.** `npm run lint` runs
   `eslint-plugin-obsidianmd`'s recommended config, which is what the
   directory reviews a release with, and makes every rule its public page
   counts as a "Risk" an error too. Don't disable a rule to get past it. In
   particular:
   - no `element.style.x = …`: use a CSS class, or `setCssProps` for a CSS
     variable;
   - no `document.createElement` or `innerHTML`: build DOM with `createEl` /
     `createDiv` / `createSpan`;
   - `window.setTimeout`, `window.setInterval`, `window.requestAnimationFrame`
     (and their `clear…`), not the bare globals;
   - `activeDocument`, or an element's `ownerDocument`, not `document`;
   - no `instanceof` on DOM classes (it fails in popout windows): compare
     `tagName`, or use `composedPath()` for event targets;
   - no `any` flowing into assignments or member access: type it, or narrow
     `unknown`;
   - no `!important` in `styles.css` (the directory's CSS lint flags each
     one): start the selector with `.aht-root.aht-root` to outrank Obsidian's
     button styles instead. `npm run preflight` fails on one;
   - settings go in `getSettingDefinitions()` (`src/settingsTab.ts`); no
     `display()`, which is deprecated. `minAppVersion` is 1.13.0, so newer
     API needs no fallback until it goes past that.
3. **No network requests**, no `eval`, no `child_process`. The README promises
   the plugin makes none.
4. **Don't change the version** in `manifest.json`, `package.json` or
   `versions.json`, and don't add a release. The maintainer does that.
5. **Atlas VTT's internals are not a public API.** Its PIXI viewport, grid
   and scene are reached through `src/atlasBridge.ts`; keep new access there,
   written defensively (null checks, `try`/`catch`), so an Atlas update breaks
   one place. The one exception is `syncMetricsFromAtlas` in
   `src/hexTileToolbar.ts`, which reads Atlas's toolbar CSS classes to match
   its look.

## Before calling a change done

```bash
npm ci
npm run typecheck
npm run lint
npm run build      # → dist/main.js, dist/manifest.json, dist/styles.css
npm test
npm run preflight  # after the build
```

All five must pass; CI runs the same on every pull request. A new behaviour in
`src/tileStore.ts` or `src/hexGeometry.ts` gets a test in `tests/`.
`tests/hexTileController.test.ts` and `tests/hexTileLayer.test.ts` run the pointer
and the drawing against stand-ins for Atlas VTT. The toolbar and the real map
can't be tested here, so say in the pull request what you
tried in Obsidian and what you couldn't check (CONTRIBUTING.md, "Running it in
a test vault").

## Where things live

| File | What it does |
| --- | --- |
| `src/main.ts` | The plugin: finds Atlas VTT views and mounts a layer and toolbar on each |
| `src/atlasBridge.ts` | Reaches into an Atlas VTT view: its grid, PIXI viewport and scene |
| `src/atlasHub.ts` | Lists the plugin and its CHANGELOG.md in Atlas VTT's updates window |
| `src/hexGeometry.ts` | Grid maths: pixel ↔ cell (flat/pointy hex & square), neighbours, draw order |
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
| `src/pathMatcher.ts` | Predefined hex (12) & square (5) path shapes, edge-mask analysis, and D6/D4 junction solver |
| `src/pathAssets.ts` | Lists road/river vault folders, composites recipes, and draws built-in paths |
| `src/pathMappingPanel.ts` | Renders the Roads & Rivers predefined shape links and scale popover |
| `src/settingsTab.ts` | The settings tab: fog, road and river image folders and cloud size |
| `scripts/preflight.mjs` | The community directory's checks, run in CI |

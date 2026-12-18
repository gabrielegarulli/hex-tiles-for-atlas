# Hex Tiles for Atlas

Hex Tiles for Atlas is a community extension. It is not made, endorsed or supported by Atlas VTT or Atlas Online. [Get support here](https://github.com/gabrielegarulli/hex-tiles-for-atlas/issues).

An Obsidian plugin that paints 2.5D terrain tiles onto the hex and square grids of
Atlas VTT scenes. Pick a tile from a folder in
your vault and click or drag across the grid. Tiles interlock from top to
bottom, so the taller art on each tile overlaps the row behind it the way a
hand-drawn map does.

It is still young. Please [report what you find](../../issues).

## What it does

- **Paint** a tile on a hex, or drag to paint a run of them. Paint over a tile
  to swap it.
- **Draw roads and rivers** in separate overlay layers over your terrain tiles
  (rivers below roads so roads cross rivers cleanly). Drag hex to hex to
  auto-connect straights, bends and junctions, click a placed hex to cycle
  alternate styles (such as dead-ends, deltas or lakes), and **Alt** or
  right-click to erase just that layer.
- **Erase** tiles (and any roads or rivers on them), or hold **Alt** while painting.
- **Scale** the tiles to fit your art, per hex or for every tile at once.
- **Fog of war and reveal**: cover the map in fog and uncover it hex by hex.
  **Alt** hides a hex again. The clouds are your own images, or plain
  built-in ones.
- **Undo and redo**, and a toolbar you can drag anywhere on the map.

Each scene, and each level of a scene, keeps its own tiles and fog.

## You need

- **Obsidian 1.13 or later on a computer** (Windows, macOS or Linux). The plugin doesn't run
  on phones or tablets.
- **The Atlas VTT plugin**, with a scene that has a **hex or square grid**.
- **Tile images** in your vault: PNG, WebP, JPEG or AVIF. The plugin looks in
  `atlas-vtt/assets/hex-tiles` first, and you can choose any folder from the
  toolbar. No art comes with the plugin.

## Installing

Hex Tiles for Atlas is not in Obsidian's **Community plugins** browser yet.
Until it is, install it with BRAT or from a release.

### With BRAT

1. Install and enable **BRAT** from **Settings → Community plugins → Browse**.
2. In **Settings → BRAT**, click **Add beta plugin** and paste
   `gabrielegarulli/hex-tiles-for-atlas`.
3. Enable **Hex Tiles for Atlas** in **Settings → Community plugins**.

### From a GitHub release

1. Open the [latest release](../../releases/latest) and download `main.js`,
   `manifest.json` and `styles.css`.
2. In your vault, make the folder `.obsidian/plugins/hex-tiles-for-atlas` and
   put the three files in it. (`.obsidian` is hidden: on Windows 11 use
   **View → Show → Hidden items**, on macOS press **Cmd + Shift + .**)
3. In **Settings → Community plugins**, click the reload button and enable
   **Hex Tiles for Atlas**.

## Using it

Open an Atlas VTT scene with a hex or square grid. The Hex Tiles toolbar appears at the
bottom right of the map. If it doesn't, click the hexagon in the ribbon or run
**Toggle Hex Tiles bar** from the command palette. **Reset Hex Tiles toolbar
position** brings a toolbar you dragged off screen back.

1. Open the **tile palette**, choose a **tile folder** and click a tile.
2. Click or drag on the map to paint.
3. Use the **tile scale** control if your art is larger or smaller than the
   grid's hexes.

## Fog images

The plugin ships no art, so the fog of war draws plain grey clouds until you
give it your own.

1. Put your cloud images in a vault folder, for example
   `atlas-vtt/assets/hex-fog`. PNG or WebP with a transparent background
   works best. Each image is one cloud, and the plugin picks one per hex, so
   two or three different clouds look more natural than one.
2. Open **Settings → Hex Tiles for Atlas** and choose that folder as the
   **Fog image folder**. It shows how many images it found.
3. Adjust **Fog cloud size** until neighbouring clouds blanket the map
   without gaps.

Adding, changing or removing an image in the folder updates the map's fog
straight away.

## Roads and rivers

Like tiles and fog, the plugin ships no road or river art; until you choose
folders of transparent hex overlay PNGs or WebPs, it draws clean built-in
roads and rivers.

1. Put your road overlays in a `roads` subfolder inside your tile folder (or
   any folder in your vault) and your river overlays in a `rivers` subfolder.
2. Pick **Draw roads** or **Draw rivers** on the toolbar, then drag across
   adjacent hexes. Each hex matches its connected edges automatically, and
   clicking an existing road or river hex cycles alternate variants for those
   edges.
3. Open the toolbar's **Road & river overlays** button (the layers icon beside
   Road and River) to pick a folder, inspect or override which image is linked
   to each canonical path shape (12 hex shapes with 60° rotate and flip
   controls, or 5 square shapes with 90° rotate and flip controls), and set the
   overlay scale (**Match tile**, **Auto-fit**, or custom). You can also set the
   default folders in **Settings → Hex Tiles for Atlas**.

## What it reads and writes

- It reads the image files in the tile, road, river and fog folders you choose.
- It keeps your tiles, roads, rivers, fog and toolbar settings in the plugin's
  own `data.json`, inside `.obsidian/plugins/hex-tiles-for-atlas/`. It does not
  change your scene files.
- It makes no network requests.

## Contributing

Bug reports, ideas and pull requests are welcome. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the details. In short:

- **Start from `develop`.** Fork the repository, branch from `develop`, and
  open your pull request against `develop`.
- **`main` is what's released.** It holds the version Obsidian installs, and
  only the maintainer merges into it, when `develop` is ready for a release.
- **CI must pass** on every pull request: typecheck, lint, build, tests and
  the directory preflight.
- **Using Claude Code or another AI assistant?** [CLAUDE.md](CLAUDE.md) holds
  the rules it should follow here.

## Licence

The code is [MIT](LICENSE).

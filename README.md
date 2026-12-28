# Hex Tiles for Atlas

Hex Tiles for Atlas is a community extension. It is not made, endorsed or supported by Atlas VTT or Atlas Online. [Get support here](https://github.com/gabrielegarulli/hex-tiles-for-atlas/issues).

An Obsidian plugin that paints 2.5D terrain tiles onto the hex and square grids of
Atlas VTT scenes. Pick a tile from a folder in
your vault and click or drag across the grid. Tiles interlock from top to
bottom, so the taller art on each tile overlaps the row behind it the way a
hand-drawn map does.

It is still young. Please [report what you find](../../issues).

## What it does

- **Paint** a tile on a hex or square, or drag to paint a run of them. Paint
  over a tile to swap it.
- **Fill**: click a tile to change it and the matching tiles touching it to
  another image, or click a gap to fill it.
- **Select** a tile to change it right on the map: drag its middle to move it,
  or pull a corner to stretch it over more cells.
- **Give a tile two sides**: choose an image for its back, then turn it over.
- **Draw roads and rivers** in separate overlay layers over your terrain tiles
  (rivers below roads so roads cross rivers cleanly). Drag hex to hex to
  auto-connect straights, bends and junctions, click a placed hex to cycle
  alternate styles (such as dead-ends, deltas or lakes), and **Alt** or
  right-click to erase just that layer.
- **Erase** tiles (and any roads or rivers on them), or hold **Alt** while painting.
- **Scale** the art to fit your grid, for one tile or for every tile at once.
- **Fog of war and reveal**: cover the whole map, only your tiles, or just one
  tile in fog, and uncover it tile by tile.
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

### Painting

1. Click **Paint**, choose a **folder** and click a tile.
2. Click or drag on the map to paint. Right-click erases.
3. A tile you paint on its own gets **corner handles** straight away. Pull one
   to make the tile bigger. Tiles you paint next take the same size.

### Filling

Click **Fill**, choose a tile image, then click on the map:

- **On a tile**: it changes to the chosen image, and so do the tiles with the
  same image that touch it. Tiles with that image elsewhere on the map stay as
  they are. Size, back and fog stay too.
- **On an empty cell**: the gap around it is filled, up to the tiles around it
  and the edge of the map. The scene needs a map image, which sets that edge.

A scene can hold 10,000 tiles.

### Changing a tile

Click **Select**, then click a tile. Drag its middle to move it, or a corner to
resize it. Tiles under its new place are replaced. The panel beside it has:

- **Front** and **Back**: click either to choose its image. When you choose a
  back you can put it on every other tile with the same front.
- **Turn over**: shows the other side.
- **Art size**: the size of the image on its cells. You can use the same size on
  every tile, and on new ones.
- **Fog**: the cloud is filled in while the tile is under fog. If the map's fog
  is off, only this tile is covered.
- **Erase**.

A tile with a back has a **round badge** showing its other side. With **Select**
in use, click the badge to turn the tile over. A tile turned over with no back
image looks like an empty slot to you, and like a plain card back to players.

Backs can also be found by name: for `forest.png` the plugin looks for
`backs/forest.png`, then `forest_back.png`, then `backs/default.png`, in the
same folder.

### The whole map

The **…** button fills the empty cells, turns every tile over, opens the road
and river images, hides the toolbar, or clears the map. **Undo** takes any of the
map changes back.

**X** turns the tools on and off, and **Escape** steps back out of what is open.
While the tools are on, **Ctrl/Cmd + Z** undoes, and **Ctrl/Cmd + Shift + Z** or
**Ctrl/Cmd + Y** redoes.

### Fog of war

Click the **cloud** and turn the fog on, then drag over the map to uncover it.
**Alt** or a right-click covers it again. **Cover ground with no tile** decides
whether the fog is over the whole map or only over your tiles. It is on when you
turn the fog on, but a scene that already had fog before this choice existed
keeps covering only its tiles until you switch it on.

Players don't see roads and rivers on a tile that is face down.

### Renaming and missing images

Rename or move tile images, their folders and scenes inside Obsidian and your
maps follow. A tile whose image is gone shows a red dashed placeholder until the
image is back or you choose another.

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
3. Open **… → Road and river images** on the toolbar to pick a folder, inspect or override which image is linked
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
- With Atlas VTT 0.25 or later, it lists itself in Atlas VTT's updates window
  (**Atlas VTT: View updates**). Atlas VTT then checks this repository on GitHub
  for a newer version, unless you turn its update checks off.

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

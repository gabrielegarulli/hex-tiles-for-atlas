# Changelog

## 0.5.1 - 2026-12-28

### Updates in Atlas VTT

Hex Tiles for Atlas now shows up in Atlas VTT's updates window. Run **Atlas VTT: View updates** to read what changed in each release, and Atlas VTT tells you when a newer version is out.

- This needs **Atlas VTT 0.25 or later**. On an older Atlas VTT, everything else works as before.
- Atlas VTT looks for new versions on GitHub, unless you turn its update checks off. The plugin itself still makes no network requests.

Nothing changes on your maps. Still requires Obsidian 1.13.0 or later, desktop only.

## 0.5.0 - 2026-12-28

### Fill a patch or a gap

Pick **Fill** on the toolbar and choose a tile image.

- **Click a tile** to change it and the matching tiles touching it. The same image elsewhere on the map stays as it is, and so do each tile's size, back and fog.
- **Click an empty cell** to fill the gap around it, up to the tiles around it and the edge of the map. The scene needs a map image, which sets that edge.

### Fog over the whole map

Fog can now cover ground with no tile, not only your tiles. **Cover ground with no tile** in the fog panel turns that on or off. Players also no longer see roads and rivers on a tile that is face down.

### Your tiles stay put

- Adding levels to a scene no longer makes its tiles disappear. Tiles that vanished this way come back on the first level, unless you have put tiles, roads or fog there since.
- Rename or move images, their folders and scenes inside Obsidian, and your maps follow.
- Changes synced from another computer are no longer overwritten.
- A tile whose image is gone shows a placeholder until the image is back.

#### Also fixed

- Fast drags no longer skip cells when you paint, erase, reveal or hide.
- The tools and keys work in popout windows, and **Ctrl/Cmd + Y** redoes.
- Painting a tile over itself keeps its back and the side it shows.
- Fog made from 2 or 4 cloud images no longer forms a pattern.
- **Fill empty cells** says so when it reaches the 10,000 tile limit, or when the scene has no map image.
- Buttons keep the keyboard focus.
- Painting is much faster on maps with thousands of tiles.

#### Changes to know about

- Turning the fog on now covers the whole map. A scene that already has fog keeps covering only its tiles until you switch on **Cover ground with no tile**, or turn its fog off and on again.
- Right-click with **Select** no longer erases a tile. It opens Atlas VTT's own menu.

The plugin still makes no network requests. Still requires Obsidian 1.13.0 or later, desktop only.

## 0.4.0 - 2026-12-24

### Edit tiles right on the map

Click **Select**, then click a tile. Everything about that tile is now on or beside it, instead of in toolbar menus.

- **Resize** a tile by pulling one of its corners. On square grids it grows to 2 × 2, 3 × 3 and so on; on hex grids it grows by rings of hexes.
- **Move** a tile by dragging its middle.
- **Give it a back.** The panel beside the tile has its **Front** and **Back**; click either to choose the image. You can put the same back on every other tile with that front.
- **Turn it over** from the panel, or by clicking the round badge that shows a two-sided tile's other side. If the back has no image, you see an empty slot and players see a plain card back.
- **Art size**, **Fog** and **Erase** for that one tile are in the same panel.

Tiles under a tile's new place are replaced. Each drag is one step to undo.

#### Painting

A tile you paint gets its corner handles straight away, and the size you pull it to is used for the next tiles you paint. The folder list and a search box sit together above the images.

#### A shorter toolbar

The toolbar now has Select, Paint, roads, rivers, erase, fog, undo, redo and a **…** menu for the whole map: fill, turn every tile over, road and river images, hide the toolbar, and clear.

#### Changes to know about

- **Fill** now only fills empty cells. It no longer replaces tiles already on the map.
- **Fill** and **Clear** no longer ask first. **Undo** puts the map back.

The plugin still makes no network requests. Still requires Obsidian 1.13.0 or later, desktop only.

## 0.3.0 - 2026-12-18

### Square grids

Hex Tiles for Atlas now works on Atlas VTT scenes with a **square grid** as well as flat-top and pointy-top hex grids. Everything the plugin does on hexes now works on squares too: tiles, fog of war, roads and rivers.

- **Tiles** fill each square. Square art fits one to one, and taller 2.5D art keeps its proportions and overlaps the row behind it, as on hex maps.
- **Fog of war** covers and reveals squares. With **Reveal adjacent ring** on, clicking a square also uncovers all 8 squares around it.
- **Roads and rivers** connect across the four sides of a square. Fast drags step from side to side, so a diagonal stroke becomes a staircase with no gaps.
- The toolbar's labels and tooltips say "squares" on a square grid, and the palette button shows a square when no tile is chosen.
- On a scene with the grid turned off, the painting tools switch off.

#### Square road and river art

Square grids have their own 5 path shapes: **dead end**, **straight**, **corner**, **T-junction** and **4-way cross**. As with hexes, the plugin reads each image to work out which sides it connects, then rotates (in 90° steps) and mirrors images to cover the combinations a pack doesn't ship.

- The **Road & river overlays** panel shows the 5 square shapes on a square grid, with 90° rotate and flip controls for linking an image by hand.
- Links you make for square shapes are kept apart from your hex links, so a vault with both kinds of maps keeps both sets. **Reset all to Auto** clears only the links for the grid you're on.
- With no images, the plugin draws simple built-in square roads and rivers.

Existing hex maps and data load unchanged. The plugin still makes no network requests.

Still requires Obsidian 1.13.0 or later, desktop only.

## 0.2.0 - 2026-12-16

### Roads and rivers

You can now draw roads and rivers on your hex maps, in two overlay layers over the terrain tiles. Rivers sit under roads, so a road can cross a river like a bridge, and the 2.5D tiles still overlap row by row as before.

- **Draw roads** and **Draw rivers** are new toolbar buttons. Drag from hex to hex and each hex picks the right piece for its connected edges: straights, bends, forks and junctions up to six ways.
- **Click a placed road or river hex** to cycle its alternative styles, such as a dead end, a delta or a lake. Click an empty hex next to the end of a road or river to extend it by one hex.
- **Alt or right-click** in road or river mode erases only that layer. The main Eraser removes the tile, road and river on a hex, and **Clear all** now clears roads and rivers too. Undo and redo cover everything.

#### Your own road and river art

Like tiles and fog, the plugin ships no art. With no images it draws simple built-in roads and rivers. To use your own transparent PNG or WebP overlays, put them in a `roads` and a `rivers` subfolder of your tile folder, or pick any folder.

- The plugin works out which hex edges each image connects by reading the image itself, so file names don't matter. It rotates and mirrors images to cover the edge combinations a pack doesn't ship, and combines pieces for the junctions it still can't cover.
- Flat-top art is turned to fit pointy-top grids, and pointy-top art to fit flat-top grids.
- The new **Road & river overlays** button (the layers icon) opens a panel with Roads and Rivers tabs. There you can pick the folder, see which image each of the 12 path shapes uses, link any vault image to a shape by hand (with 60° rotate and flip controls), set the overlay size (**Match tile**, **Auto-fit** or a custom scale), and clear a layer.
- The road and river folders can also be set in **Settings → Hex Tiles for Atlas → Roads and rivers**. Adding, changing or removing an image there updates the map straight away.

Roads and rivers are saved per scene and level in the plugin's own `data.json`, next to your tiles and fog. Existing data loads unchanged. The plugin still makes no network requests.

Still requires Obsidian 1.13.0 or later, desktop only.

## 0.1.1 - 2026-12-16

A maintenance release: no change to what the plugin does, and it now needs **Obsidian 1.13 or later**. On an older Obsidian, 0.1.0 keeps working.

- **Popout windows.** The toolbar's timers, document lookups and element checks now work in a map opened in a popout window, as Obsidian's guidelines ask.
- **Settings search.** The fog settings are declared to Obsidian, so its settings search finds them.
- **Directory checks.** The plugin now passes every check Obsidian's community directory runs on its code and styles, warnings included, and CI fails on any new one.

## 0.1.0 - 2026-12-16

The first release of Hex Tiles for Atlas, a community extension. It is not made, endorsed or supported by Atlas VTT or Atlas Online.

Paint 2.5D hex terrain tiles onto Atlas VTT hex grids, with tiles that interlock from top to bottom like a hand-drawn hex map.

### What's in it

- **Paint, swap and erase** tiles by clicking or dragging across the grid. Hold **Alt** to erase.
- **Tile scale**, per hex or for every tile at once.
- **Fog of war and reveal**, hex by hex. **Alt** hides a hex again.
- **Your own fog clouds**: choose a vault folder of cloud images in **Settings → Hex Tiles for Atlas**. Without one, the plugin draws plain grey clouds.
- **Undo and redo**, and a toolbar you can drag anywhere on the map.
- Tiles and fog are kept per scene and per level.

The plugin ships no art: tiles and fog clouds are your own images, read from your vault. It makes no network requests.

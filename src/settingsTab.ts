import { PluginSettingTab, TFolder, type App, type Plugin, type SettingDefinitionItem } from 'obsidian';
import { listFogImages } from './fogAssets';
import { listPathImages, resolvePathFolder } from './pathAssets';
import {
  DEFAULT_FOG_FOLDER,
  DEFAULT_FOG_SCALE,
  DEFAULT_RIVER_FOLDER,
  DEFAULT_ROAD_FOLDER,
  FOG_SCALE_RANGE,
  type HexTileStore,
} from './tileStore';

/** Every folder in the vault, sorted, for the fog folder dropdown. */
function vaultFolders(app: App): string[] {
  return app.vault
    .getAllLoadedFiles()
    .filter((f): f is TFolder => f instanceof TFolder && !f.isRoot())
    .map((f) => f.path)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Where the fog of war's clouds come from. The plugin ships no art: the fog is
 * whatever images are in the chosen vault folder, and soft built-in clouds
 * when that folder has none.
 *
 * Obsidian draws the tab from `getSettingDefinitions()` (1.13, the plugin's
 * minAppVersion), which is also what its settings search finds.
 */
export class HexTilesSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    plugin: Plugin,
    private readonly store: HexTileStore,
  ) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const prefs = this.store.getPreferences();
    const current = prefs.fogFolder;
    const found = current ? listFogImages(this.app, current).length : 0;
    const status = !current
      ? `Using the built-in clouds. Put your own in a folder such as ${DEFAULT_FOG_FOLDER} and choose it above.`
      : found > 0
        ? `${found} fog image${found === 1 ? '' : 's'} found in ${current}.`
        : `No images in ${current} yet, so the built-in clouds are used.`;

    const roadEffective = resolvePathFolder(this.app, prefs.roadFolder, DEFAULT_ROAD_FOLDER, prefs.folder, 'road');
    const roadCount = listPathImages(this.app, roadEffective).length;
    const roadLinkCount = Object.keys(this.store.getPathMappings('road')).length;
    const roadLinkNote = roadLinkCount > 0 ? ` ${roadLinkCount} predefined shape${roadLinkCount === 1 ? '' : 's'} linked manually.` : '';
    const roadStatus = !prefs.roadFolder
      ? `Using built-in drawn roads.${roadLinkNote} Choose a folder above or link shapes from the toolbar's Road & river overlays button.`
      : roadCount > 0
        ? `${roadCount} road image${roadCount === 1 ? '' : 's'} found in ${roadEffective}.${roadLinkNote}`
        : `No images in ${prefs.roadFolder} yet, so built-in drawn roads are used.${roadLinkNote}`;

    const riverEffective = resolvePathFolder(this.app, prefs.riverFolder, DEFAULT_RIVER_FOLDER, prefs.folder, 'river');
    const riverCount = listPathImages(this.app, riverEffective).length;
    const riverLinkCount = Object.keys(this.store.getPathMappings('river')).length;
    const riverLinkNote = riverLinkCount > 0 ? ` ${riverLinkCount} predefined shape${riverLinkCount === 1 ? '' : 's'} linked manually.` : '';
    const riverStatus = !prefs.riverFolder
      ? `Using built-in drawn rivers.${riverLinkNote} Choose a folder above or link shapes from the toolbar's Road & river overlays button.`
      : riverCount > 0
        ? `${riverCount} river image${riverCount === 1 ? '' : 's'} found in ${riverEffective}.${riverLinkNote}`
        : `No images in ${prefs.riverFolder} yet, so built-in drawn rivers are used.${riverLinkNote}`;

    return [
      {
        type: 'group',
        heading: 'Fog of war',
        items: [
          {
            name: 'Fog image folder',
            desc:
              'Each image in this folder is one fog cloud, picked per tile. PNG or WebP with a transparent background works best. '
              + 'With no images, the plugin draws plain grey clouds.',
            aliases: ['fog', 'clouds'],
            render: (setting) => {
              setting.addDropdown((dropdown) => {
                const folders = vaultFolders(this.app);
                dropdown.addOption('', 'None: built-in clouds');
                for (const path of folders) dropdown.addOption(path, path);
                if (current && !folders.includes(current)) dropdown.addOption(current, `${current} (missing)`);
                dropdown.setValue(current);
                dropdown.onChange((value) => {
                  this.store.setPreferences({ fogFolder: value });
                  this.refresh();
                });
              });
            },
          },
          { name: 'Fog images found', desc: status, searchable: false },
          {
            name: 'Fog cloud size',
            desc: `How large each cloud is, relative to its tile. Larger clouds overlap their neighbours more. Default ${DEFAULT_FOG_SCALE}.`,
            aliases: ['fog scale'],
            render: (setting) => {
              setting
                .addSlider((slider) =>
                  slider
                    .setLimits(FOG_SCALE_RANGE.min, FOG_SCALE_RANGE.max, 0.05)
                    .setValue(prefs.fogScale)
                    .onChange((value) => this.store.setPreferences({ fogScale: value })),
                )
                .addExtraButton((button) =>
                  button
                    .setIcon('rotate-ccw')
                    .setTooltip('Reset to default')
                    .onClick(() => {
                      this.store.setPreferences({ fogScale: DEFAULT_FOG_SCALE });
                      this.refresh();
                    }),
                );
            },
          },
        ],
      },
      {
        type: 'group',
        heading: 'Roads and rivers',
        items: [
          {
            name: 'Road image folder',
            desc:
              'Transparent road overlays, matched automatically to connected tile edges on hex and square grids. '
              + 'With no images, the plugin draws simple dirt paths.',
            aliases: ['roads', 'paths'],
            render: (setting) => {
              setting.addDropdown((dropdown) => {
                const folders = vaultFolders(this.app);
                dropdown.addOption('', 'None: built-in roads');
                for (const path of folders) dropdown.addOption(path, path);
                const selected = prefs.roadFolder === '' ? '' : roadEffective;
                if (selected && !folders.includes(selected)) dropdown.addOption(selected, `${selected} (missing)`);
                dropdown.setValue(selected);
                dropdown.onChange((value) => {
                  this.store.setPreferences({ roadFolder: value });
                  this.refresh();
                });
              });
            },
          },
          { name: 'Road images found', desc: roadStatus, searchable: false },
          {
            name: 'River image folder',
            desc:
              'Transparent river overlays, rendered above terrain and under roads so roads can cross rivers on hex and square grids. '
              + 'With no images, the plugin draws simple rivers.',
            aliases: ['rivers', 'water'],
            render: (setting) => {
              setting.addDropdown((dropdown) => {
                const folders = vaultFolders(this.app);
                dropdown.addOption('', 'None: built-in rivers');
                for (const path of folders) dropdown.addOption(path, path);
                const selected = prefs.riverFolder === '' ? '' : riverEffective;
                if (selected && !folders.includes(selected)) dropdown.addOption(selected, `${selected} (missing)`);
                dropdown.setValue(selected);
                dropdown.onChange((value) => {
                  this.store.setPreferences({ riverFolder: value });
                  this.refresh();
                });
              });
            },
          },
          { name: 'River images found', desc: riverStatus, searchable: false },
        ],
      },
    ];
  }

  /** Redraws after a change that alters the rows themselves. */
  private refresh(): void {
    this.update();
  }
}

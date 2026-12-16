import {
  PluginSettingTab,
  requireApiVersion,
  Setting,
  TFolder,
  type App,
  type Plugin,
  type SettingDefinitionEmpty,
  type SettingDefinitionGroup,
  type SettingDefinitionRender,
} from 'obsidian';
import { listFogImages } from './fogAssets';
import { DEFAULT_FOG_FOLDER, DEFAULT_FOG_SCALE, FOG_SCALE_RANGE, type HexTileStore } from './tileStore';

/**
 * A row of the tab: `render` adds controls to a `Setting` already named and
 * described, or, with no `render`, a line of text. Only these two shapes, so
 * the `display()` fallback below can draw every row Obsidian 1.13 would.
 */
type SettingRow = (SettingDefinitionRender & { render: (setting: Setting) => void }) | SettingDefinitionEmpty;

interface SettingsGroup extends Pick<SettingDefinitionGroup, 'heading'> {
  type: 'group';
  items: SettingRow[];
}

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
 * Obsidian 1.13 and later draws the tab from `getSettingDefinitions()`, which
 * is also what its settings search finds. Earlier versions call `display()`,
 * which walks the same definitions into `Setting`s, so the two cannot drift.
 */
export class HexTilesSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    plugin: Plugin,
    private readonly store: HexTileStore,
  ) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingsGroup[] {
    const prefs = this.store.getPreferences();
    const current = prefs.fogFolder;
    const found = current ? listFogImages(this.app, current).length : 0;
    const status = !current
      ? `Using the built-in clouds. Put your own in a folder such as ${DEFAULT_FOG_FOLDER} and choose it above.`
      : found > 0
        ? `${found} fog image${found === 1 ? '' : 's'} found in ${current}.`
        : `No images in ${current} yet, so the built-in clouds are used.`;

    return [
      {
        type: 'group',
        heading: 'Fog of war',
        items: [
          {
            name: 'Fog image folder',
            desc:
              'Each image in this folder is one fog cloud, picked per hex. PNG or WebP with a transparent background works best. '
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
            desc: `How large each cloud is, relative to its hex. Larger clouds overlap their neighbours more. Default ${DEFAULT_FOG_SCALE}.`,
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
    ];
  }

  /** Obsidian before 1.13: draws the same definitions by hand. */
  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    for (const group of this.getSettingDefinitions()) {
      new Setting(containerEl).setName(group.heading ?? '').setHeading();
      for (const row of group.items) {
        const setting = new Setting(containerEl).setName(row.name);
        if (row.desc !== undefined) setting.setDesc(row.desc);
        if (row.render) row.render(setting);
      }
    }
  }

  /** Redraws after a change that alters the rows themselves. */
  private refresh(): void {
    if (requireApiVersion('1.13.0')) this.update();
    else this.display();
  }
}

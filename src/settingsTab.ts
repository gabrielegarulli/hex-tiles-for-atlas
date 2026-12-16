import { PluginSettingTab, Setting, TFolder, type App, type Plugin } from 'obsidian';
import { listFogImages } from './fogAssets';
import { DEFAULT_FOG_FOLDER, DEFAULT_FOG_SCALE, FOG_SCALE_RANGE, type HexTileStore } from './tileStore';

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
 */
export class HexTilesSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    plugin: Plugin,
    private readonly store: HexTileStore,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName('Fog of war').setHeading();

    const prefs = this.store.getPreferences();
    const folders = vaultFolders(this.app);
    const current = prefs.fogFolder;

    new Setting(containerEl)
      .setName('Fog image folder')
      .setDesc(
        'Each image in this folder is one fog cloud, picked per hex. PNG or WebP with a transparent background works best. '
          + 'With no images, the plugin draws plain grey clouds.',
      )
      .addDropdown((dropdown) => {
        dropdown.addOption('', 'None: built-in clouds');
        for (const path of folders) dropdown.addOption(path, path);
        if (current && !folders.includes(current)) dropdown.addOption(current, `${current} (missing)`);
        dropdown.setValue(current);
        dropdown.onChange((value) => {
          this.store.setPreferences({ fogFolder: value });
          this.display();
        });
      });

    const found = current ? listFogImages(this.app, current).length : 0;
    containerEl.createEl('p', {
      cls: 'setting-item-description',
      text: current
        ? found > 0
          ? `${found} fog image${found === 1 ? '' : 's'} found in ${current}.`
          : `No images in ${current} yet, so the built-in clouds are used.`
        : `Using the built-in clouds. Put your own in a folder such as ${DEFAULT_FOG_FOLDER} and choose it here.`,
    });

    new Setting(containerEl)
      .setName('Fog cloud size')
      .setDesc(`How large each cloud is, relative to its hex. Larger clouds overlap their neighbours more. Default ${DEFAULT_FOG_SCALE}.`)
      .addSlider((slider) =>
        slider
          .setLimits(FOG_SCALE_RANGE.min, FOG_SCALE_RANGE.max, 0.05)
          .setValue(prefs.fogScale)
          .setDynamicTooltip()
          .onChange((value) => this.store.setPreferences({ fogScale: value })),
      )
      .addExtraButton((button) =>
        button
          .setIcon('rotate-ccw')
          .setTooltip('Reset to default')
          .onClick(() => {
            this.store.setPreferences({ fogScale: DEFAULT_FOG_SCALE });
            this.display();
          }),
      );

  }
}

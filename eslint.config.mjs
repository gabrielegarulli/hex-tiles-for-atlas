// What Obsidian's community directory lints a plugin with: the recommended
// config of eslint-plugin-obsidianmd. Its errors fail a release review, and
// its warnings show as Risks on the plugin's public page, so CI runs this and
// fails on errors.
import { defineConfig, globalIgnores } from 'eslint/config';
import obsidianmd from 'eslint-plugin-obsidianmd';

export default defineConfig([
  globalIgnores(['node_modules', 'dist', 'scripts', '**/*.mjs', 'vitest.config.ts']),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: { projectService: true },
    },
  },
]);

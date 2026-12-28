// Builds the three files Obsidian installs into dist/: main.js, manifest.json
// and styles.css.
//
//   npm run build   # once, for a release
//   npm run dev     # rebuild on every save
import esbuild from 'esbuild';
import fs from 'node:fs';
import process from 'node:process';

const prod = process.argv[2] === 'production';

fs.mkdirSync('dist', { recursive: true });

/** Copies manifest.json and styles.css next to main.js after each build. */
const copyStatic = {
  name: 'copy-static',
  setup(build) {
    build.onEnd(() => {
      for (const f of ['manifest.json', 'styles.css']) fs.copyFileSync(f, `dist/${f}`);
    });
  },
};

const ctx = await esbuild.context({
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: ['obsidian', 'electron'],
  // CHANGELOG.md goes into the bundle, for Atlas VTT's updates window.
  loader: { '.md': 'text' },
  format: 'cjs',
  target: 'es2022',
  logLevel: 'info',
  sourcemap: prod ? false : 'inline',
  treeShaking: true,
  outfile: 'dist/main.js',
  plugins: [copyStatic],
});

if (prod) {
  await ctx.rebuild();
  await ctx.dispose();
} else {
  await ctx.watch();
}

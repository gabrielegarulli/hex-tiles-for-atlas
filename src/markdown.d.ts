/** esbuild bundles a Markdown file as its text (`loader` in esbuild.config.mjs). */
declare module '*.md' {
  const text: string;
  export default text;
}

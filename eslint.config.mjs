// What Obsidian's community directory lints a plugin with, held stricter:
// eslint-plugin-obsidianmd's recommended config, with every rule the
// directory's review fails a release on, and every rule its public page
// counts as a "Risk", as an error. CI fails on any of them, so a new one
// never reaches a release.
//
//   npm run lint
import { defineConfig, globalIgnores } from 'eslint/config';
import obsidianmd from 'eslint-plugin-obsidianmd';

const recommended = obsidianmd.configs.recommended;

// The directory reports typescript-eslint's type-checked rules as warnings,
// where the recommended config makes some of them errors. Warnings here, as
// there, except the ones its page counts (below).
const typescriptAsWarnings = Object.fromEntries(
  [...new Set(recommended.flatMap((c) => Object.keys(c.rules ?? {})))]
    .filter((rule) => rule.startsWith('@typescript-eslint/'))
    .map((rule) => [rule, 'warn']),
);

// The rules the recommended config switches on, as its last word on each says.
const severity = (value) => (Array.isArray(value) ? value[0] : value);
const enabledRules = new Set(
  Object.entries(Object.assign({}, ...recommended.map((c) => c.rules ?? {})))
    .filter(([, value]) => !['off', 0].includes(severity(value)))
    .map(([rule]) => rule),
);

// What the directory's page counts as a Risk: these type-checked rules, and
// every obsidianmd rule the recommended config switches on.
const SCORECARD_TYPESCRIPT = [
  'no-unsafe-argument',
  'no-unsafe-assignment',
  'no-unsafe-call',
  'no-unsafe-member-access',
  'no-unsafe-return',
  'unbound-method',
  'no-unnecessary-type-assertion',
  'no-deprecated',
];
const scorecardAsErrors = Object.fromEntries([
  ...SCORECARD_TYPESCRIPT.map((rule) => [`@typescript-eslint/${rule}`, 'error']),
  ...[...enabledRules]
    .filter((rule) => rule.startsWith('obsidianmd/') && rule !== 'obsidianmd/validate-manifest')
    .map((rule) => [rule, 'error']),
]);

export default defineConfig([
  // Tool configs and scripts run in Node, never in Obsidian; the directory
  // leaves them out, and so does this.
  globalIgnores(['node_modules', 'dist', 'scripts', '**/*.mjs', 'vitest.config.ts']),
  ...recommended,
  {
    languageOptions: {
      parserOptions: { projectService: true },
    },
  },
  { files: ['**/*.ts'], rules: typescriptAsWarnings },
  {
    files: ['src/**/*.ts'],
    rules: {
      ...scorecardAsErrors,
      // The directory refuses `typeof this.method === 'function'` as a guard
      // for newer API: requireApiVersion('<version>') is the accepted form.
      'no-restricted-syntax': [
        'error',
        {
          selector: "BinaryExpression > UnaryExpression[operator='typeof'] > MemberExpression[object.type='ThisExpression']",
          message: "Obsidian's directory does not accept a typeof test as an API guard: use requireApiVersion('<version>').",
        },
      ],
    },
  },
  { files: ['manifest.json'], rules: { 'obsidianmd/validate-manifest': 'error' } },
]);

/**
 * Lint rules, kept to the ones that catch classes of bug this codebase can actually produce.
 *
 * `react-hooks/exhaustive-deps` is the reason this file exists. The UI rebuild rewrote every
 * effect in the app — scroll pinning, visual-viewport tracking, media queries, the prefill
 * listener — and a stale closure in any of them fails silently and intermittently, which is the
 * worst way for a bug to fail. Reviewing for it by eye does not scale.
 *
 * `jsx-a11y` is here for the same reason the contrast script is: the accessibility work on this
 * branch is only as durable as the thing that re-checks it.
 *
 * The type-aware block below is the second reason, and it was measured rather than assumed:
 * `npx eslint --print-config` reported `parserOptions.project: {}` and not one type-checked rule,
 * because `tseslint.configs.recommended` is the NON-type-checked preset. So `no-floating-promises`
 * was absent in a codebase with 32 `void promise` sites — including the one `Composer` uses for
 * every Send, whose orchestrator ran five store writes outside its own `try`. `chatStore` records
 * what that costs when it fires: "no bubble, no answer, no banner, no lock. Send did nothing, for
 * ever."
 *
 * Only the three rules that catch that class are enabled, not the whole `recommendedTypeChecked`
 * preset. The rest of that preset is mostly `no-unsafe-*`, which fires all over code that
 * deliberately handles `unknown` at a process boundary — this file's own rule is that a lint rule
 * earns its place by catching a bug this codebase can produce.
 *
 * Runs on ESLint 10 although eslint-plugin-jsx-a11y (6.10.2, its latest) declares support only up
 * to 9: `package.json` `overrides` points that plugin's `eslint` peer at ours. The plugin's rules
 * were checked to still load and fire under 10; drop the override once it declares 10.
 */

import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';

export default tseslint.config(
  // `.claude/worktrees/**` is Claude Code's per-agent scratch: a throwaway git worktree, which is a
  // full copy of this repository. eslint does not read `.gitignore`, so without this a run while an
  // agent worktree exists lints the copy as well as the source — measured at 37,368 errors, none of
  // them in a file anyone edits. Only `worktrees/` is ignored, matching `.gitignore`.
  //
  // `.chemclaw3/**` is the same shape and arrived the same way: `.github/workflows/ci.yml` checks
  // the **service** out there at the pinned commit for `npm run contract:check`, and
  // `actions/checkout` may only write inside the workspace — so another repository's source lands
  // where this one's globs reach. Driven: the push lane failed on 10 `no-undef`/`no-unused-vars`
  // errors in `.chemclaw3/src/chemclaw/api/static/app.js`, a browser script written against rules
  // this config does not apply to it. A local run pointing `CHEMCLAW3_DIR` at a checkout *outside*
  // the workspace cannot see that, which is why it reached CI.
  //
  // `.jenkins-lib/**` is the *same repository* one pipeline over, and it was ignored nowhere.
  // `Jenkinsfile`'s `Preflight` clones Chemclaw3 into `${WORKSPACE}/.jenkins-lib`, and the
  // `Gate` stage's contract check fetches the pinned commit into it. It is latent only
  // because `RUN_GATE` ships `false`, and that parameter is a supported flip rather than a
  // decision: ticking the box reds the lane that ships the image, on another repository's file.
  //
  // `.chemclaw3-mock/**` is the workflow's `oidc-mock` job's checkout of Chemclaw3_mock (Python,
  // but a `.js` under it would be linted all the same).
  //
  // None of these names is free to change here alone: `tests/delivery.test.ts` derives every in-workspace
  // sibling checkout from *both* pipelines and asserts all four surfaces cover each one — this
  // list, `.prettierignore`, `.gitignore` and `.dockerignore` — because two declarations of one
  // directory with nothing reconciling them is how the next lane grows a blind spot.
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      'playwright-report/**',
      'playwright-report-kind/**',
      'test-results/**',
      'test-results-kind/**',
      // Generated from the pinned contract (`scripts/generate-api.mjs`); `generate:check` holds it.
      'shared/generated/**',
      '.claude/worktrees/**',
      '.chemclaw3/**',
      '.chemclaw3-mock/**',
      '.jenkins-lib/**',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { 'react-hooks': reactHooks, 'jsx-a11y': jsxA11y },
    rules: {
      ...reactHooks.configs.recommended.rules,
      ...jsxA11y.flatConfigs.recommended.rules,

      // The store deliberately discards keys by destructuring; `_`-prefixed names are intent.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],

      // `title` is not an accessible name, and this codebase used to lean on it heavily. Every
      // icon-only control now carries an aria-label; keep it that way.
      'jsx-a11y/control-has-associated-label': 'off', // too many false positives on Radix asChild
      'jsx-a11y/no-autofocus': 'error',

      // Two checkers disagree here and both are right, so the rule is widened rather than
      // silenced. `axe` fails a scrollable region that nothing inside it can focus — the content
      // past the edge is unreachable without a pointer — and the fix is `tabindex="0"` on the
      // scroller. This rule's default then objects that a `<pre>` or a `<div>` is not
      // interactive. The markup that satisfies both is a *named* `role="region"`, which is also
      // what WAI-ARIA recommends for a focusable scroll container, so `region` joins the allowed
      // roles. A bare `tabIndex` on an unnamed, unroled element is still an error.
      'jsx-a11y/no-noninteractive-tabindex': ['error', { roles: ['tabpanel', 'region'] }],
    },
  },

  // Type-aware linting, scoped to the application code that `tsconfig.json` actually includes.
  // `projectService` rather than a `project` glob: it resolves each file through the nearest
  // tsconfig, so nothing has to be listed twice and a new directory does not silently drop out of
  // the check.
  {
    files: ['src/**/*.{ts,tsx}', 'server/**/*.ts', 'shared/**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // The three that catch a promise nobody is holding. `void` still silences the first
      // deliberately — that is what it is for — so an existing `void promise` is unaffected and a
      // NEW un-awaited call has to be marked as intended.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
    },
  },

  // A classic <script> that runs before the bundle: browser globals, no module semantics.
  {
    files: ['public/**/*.js'],
    languageOptions: { globals: globals.browser, sourceType: 'script' },
  },

  // Scripts and the fixture service are plain Node ESM, not typed application code. Node *and*
  // browser globals, because a script that drives Playwright carries `page.evaluate` bodies that
  // really do run in a browser — `globals.node` alone reported `requestAnimationFrame` as undefined
  // in the one place where it is the whole point.
  {
    files: ['scripts/**/*.mjs', 'e2e/**/*.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { 'no-console': 'off' },
  },
);

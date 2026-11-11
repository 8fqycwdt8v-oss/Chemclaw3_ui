# Browsers

The default e2e run (`npm run test:e2e`, the gate) is Chromium only: the `desktop` and `mobile`
projects. `npm run test:e2e:browsers` adds the other engines through `PW_BROWSERS=all` and runs
only them, so the gate stays as fast as it is.

| Project         | Engine / profile                      | Why                                                   |
| --------------- | ------------------------------------- | ----------------------------------------------------- |
| `firefox`       | Gecko, desktop 1280x860               | the other engine with its own focus and CSS behaviour |
| `webkit`        | Safari engine, desktop 1280x860       | Safari and every iOS browser                          |
| `webkit-mobile` | Safari engine, `iPhone 13` descriptor | touch, small viewport, `dvh`, sticky layout           |

Setup: `npx playwright install firefox webkit`, then build the dev-auth client as for any e2e run
(`ALLOW_DEV_AUTH=true CLIENT_OUT_DIR=dist/client-dev-auth npm run build:client`, and
`npm run build:server`). Add `-- e2e/<spec>` to run one file.

**Firefox in a Linux container.** Playwright's Firefox 157 build (`firefox-1555`) cannot start
headless on macOS 27.2 ("Could not find profile folder" for any profile path, sandbox or not), so
on such a host run the project in the matching official image instead:
`npm run test:e2e:firefox-container` (`scripts/e2e-firefox-container.sh`, extra arguments go to
Playwright, e.g. `e2e/chat.spec.ts`). It uses `mcr.microsoft.com/playwright:v<version of
@playwright/test in the lock>-noble` with `--init --ipc=host --memory=3g --cpus=3`, copies the repo
to `/work`, installs dependencies into the Docker volume `ffe2e-nm` (the host's macOS
`node_modules` is not used), builds the server and the dev-auth client, and runs `--project=firefox
--workers=2`. No backend or database is started; the e2e is fixture-based.

## What differs between the engines

- **Focus on click.** Safari (and Firefox on macOS) do not focus a button when it is clicked, so
  `document.activeElement` is `<body>` when a panel opens. `currentOpener()` in
  `src/components/ui/returnFocus.ts` takes the last pressed control instead, which is what an
  overlay gives focus back to on close.
- **Tab and links.** Safari's Tab skips links unless "Press Tab to highlight each item" is on, so
  the skip-link spec is skipped on WebKit.
- **Resource hints.** WebKit opens a TCP connection for `<link rel=preconnect>` whatever the CSP
  says. The sandbox shell removes hint links before the artefact is shown and guards the page's own
  script (`server/sandboxHints.ts`); `e2e/sandbox.spec.ts` and `e2e/sandboxHints.spec.ts` run on
  WebKit and Chromium.
- **`document.cookie` in an opaque-origin frame.** WebKit returns an empty string where the
  others throw; both leave the app's cookie unreadable.
- **Popups from a sandboxed frame.** Without `allow-popups`, `window.open` returns `null` in
  Chromium and WebKit and throws `InvalidAccessError` in Firefox; the sandbox spec accepts both.
- **Speculative connections.** Headless Firefox opens no `preconnect`/`prefetch` socket even on a
  page without a policy, so the resource-hint spec, whose control needs one, is skipped there.
- **V8 flags.** The RDKit stack-limit spec passes `--js-flags`, which only Chromium takes; it runs
  there alone.
- **Mouse wheel.** Playwright cannot send one to mobile WebKit; the wheel specs run on desktop
  WebKit.

## What these projects do not cover

Real Safari on iOS or macOS, real touch and the on-screen keyboard (`visualViewport`, rubber-band
scroll, safe-area insets), and IME composition on a device. Playwright's WebKit is a build of the
engine, not Safari.

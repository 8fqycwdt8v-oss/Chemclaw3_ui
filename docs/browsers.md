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

## What differs between the engines

- **Focus on click.** Safari (and Firefox on macOS) do not focus a button when it is clicked, so
  `document.activeElement` is `<body>` when a panel opens. `currentOpener()` in
  `src/components/ui/returnFocus.ts` takes the last pressed control instead, which is what an
  overlay gives focus back to on close.
- **Tab and links.** Safari's Tab skips links unless "Press Tab to highlight each item" is on, so
  the skip-link spec is skipped on WebKit.
- **Resource hints.** WebKit opens a TCP connection for `preconnect` and fetch-`preload` hints
  whatever the CSP says; the sandbox spec skips WebKit and `ISSUES.md` (issue 25) records it.
- **`document.cookie` in an opaque-origin frame.** WebKit returns an empty string where the
  others throw; both leave the app's cookie unreadable.
- **Mouse wheel.** Playwright cannot send one to mobile WebKit; the wheel specs run on desktop
  WebKit.

## What these projects do not cover

Real Safari on iOS or macOS, real touch and the on-screen keyboard (`visualViewport`, rubber-band
scroll, safe-area insets), and IME composition on a device. Playwright's WebKit is a build of the
engine, not Safari.

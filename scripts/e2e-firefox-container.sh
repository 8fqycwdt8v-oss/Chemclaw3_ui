#!/usr/bin/env bash
# Runs the Firefox e2e project on Linux in a container (OrbStack/Docker), for hosts where
# Playwright's Firefox cannot start headless (macOS 27.2 with the Firefox 157 build).
#
#   scripts/e2e-firefox-container.sh [playwright args...]     e.g. e2e/chat.spec.ts
#
# The repo is copied (no node_modules, dist, .git) into the container's /work, dependencies are
# installed there into the named volume `ffe2e-nm` (the host's macOS node_modules are never
# touched), the server and the dev-auth client are built, and `--project=firefox` runs.
# The e2e is fixture-based: no backend or database is started.
# Limits: 3 GB memory, 3 CPUs, 2 Playwright workers. Drop the cache with `docker volume rm ffe2e-nm`.
set -euo pipefail
cd "$(dirname "$0")/.."

PW_VERSION="$(node -p "require('./package-lock.json').packages['node_modules/@playwright/test'].version")"
IMAGE="${FFE2E_IMAGE:-mcr.microsoft.com/playwright:v${PW_VERSION}-noble}"
NAME="${FFE2E_NAME:-ffe2e-run}"

exec docker run --rm --name "$NAME" --init --ipc=host --memory=3g --cpus=3 \
  -v "$PWD":/src:ro -v ffe2e-nm:/work/node_modules \
  -e CI=1 -e PW_BROWSERS=all \
  "$IMAGE" bash -euc '
    mkdir -p /work
    tar -C /src --exclude=./node_modules --exclude=./dist --exclude=./.git --exclude=./.claude \
      --exclude=./test-results --exclude=./playwright-report -cf - . | tar -C /work -xf -
    cd /work
    npm ci --no-audit --no-fund
    npm run build:server
    ALLOW_DEV_AUTH=true CLIENT_OUT_DIR=dist/client-dev-auth npm run build:client
    npx playwright --version
    npx playwright test --project=firefox --workers=2 --reporter=list "$@"
  ' _ "$@"

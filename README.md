# Chemclaw3 UI

A React chat frontend for [Chemclaw3](https://github.com/8fqycwdt8v-oss/Chemclaw3), the FastAPI
agent service for pharmaceutical and chemical process R&D.

```
browser ──▶ chemclaw3-ui (Node BFF)  ──▶ chemclaw3 (FastAPI)
            SPA + /api proxy              agent, tools, durable jobs
```

The browser never calls the service directly. The BFF proxies a whitelist of `/api` routes
server-to-server, so the backend needs no CORS. Sign-in is the BFF's too: it completes the OIDC
exchange, holds the tokens, and puts the bearer on each proxied request — the browser holds one
`HttpOnly` session cookie and never sees a token.

Operators: building, configuring, deploying, verifying and troubleshooting are in
[`docs/operations.md`](docs/operations.md). What is enforced, bounded and accepted is in
[`docs/production-readiness.md`](docs/production-readiness.md); open items in
[`ISSUES.md`](ISSUES.md).

## What it does

- **Streams a turn** and renders every event in the service's contract (`shared/events.ts`):
  tokens, plan revisions, tool calls, jobs, notes, questions, approvals and the final answer, with
  a one-line activity row that becomes the turn's summary when it settles.
- **Shows the agent's work** as a step rail; a refused call is shown as _held_, not failed.
- **Renders structures** with RDKit (in a worker) and accepts them by SMILES, `.mol`/`.sdf` drop or
  the Ketcher sketcher.
- **Renders tool results in the answer** through a shape-keyed registry (`src/results/`): hazard
  tables, ICH limits, charge tables, structure grids, series, generic tables — with the result's
  own verdict above the data.
- **Experiment protocols** (`/protocols`) are editable documents; a save is a new revision bound to
  the revision it was written on, so concurrent edits get a refusal and a re-read.
- **Artefacts** (code and API name `exhibit`): versioned working documents in a right-hand pane,
  editable by the chemist, exportable, listed at `/artefacts`, deletable (after a confirmation) by
  the conversation's owner or the artefact's creator. Off when the service has
  `agent_exhibits_enabled` off. Not to be confused with **calculation files** (API name calc
  artifact, `/calc-artifacts/content`): a job's stored by-products, downloaded from its result.
  The name mapping is in `CLAUDE.md`, "Names: product vs code".
- **Citations** resolve to notes with provenance and validity window.
- **Several conversations at once**: up to four answers run in parallel (a fifth waits for a slot
  and can be cancelled), each conversation keeps its own composer, and a sidebar strip, a top-bar
  count and the **Activity** board (`/activity`) say which conversations need you, are running or
  hold a new result. A calculation you stopped is shown as stopped, not as a result.
- **Projects** group conversations in the sidebar when the service supports them; a conversation
  can be moved by menu or by dragging.
- **Quick switcher** (`Ctrl/⌘ K`): jump to a conversation or start one, filter with `is:needs`,
  `is:running`, `is:new` and `@project`. `?` lists every shortcut.
- **Notifications** are private by default: an operating-system notification says only that
  something happened ("Chemclaw", "Answer ready"), never what it was about. "Show details in
  notifications" in the notifications panel is an opt-in, stored per account, that adds the
  project, title and first line.
- **`/review`** lists plans awaiting a decision and held-open questions across conversations;
  **`/jobs`** is the durable run registry. A plan decision posts to
  `POST /sessions/{id}/plan/decision`, bound to the hash of the plan shown.
- **Decide from the lists.** A plan can be approved or declined, and a held-open question answered,
  from the attention strip's popover, the sidebar's "Needs you" rows and the overview and activity
  boards, without opening the conversation. The card shows the plan (and the tools approving
  authorises) or the question; a choice waits six seconds with an Undo before it is sent
  (`docs/inline-actions.md`).
- **Shared conversations**: an owner adds members; each message runs as its sender, only a plan's
  author can decide it, and members follow each other's turns live.
- **What stays in this browser** (`localStorage`, per account): conversations and their drafts, the
  finished-run feed, the notices list, the details opt-in, which sidebar groups are folded and a
  hint that the service has projects. Signing out or "Reset" removes all of it, in every tab of
  the browser. No token is ever stored (see below).
- **Entra SSO through a token handler** (`AUTH_MODE=bff`): the BFF does the auth-code + PKCE
  exchange and refreshes tokens; the browser has an `HttpOnly; SameSite=Strict` cookie and nothing
  else (`docs/operations.md`, "Token custody").

## Quick start

Node **22.12 or newer**.

**Both servers with Docker Compose** (Chemclaw3 checked out as a sibling, or `CHEMCLAW_REPO`):

```sh
export CHEMCLAW_LLM_BASE_URL=https://<gateway>/v1   # any OpenAI-compatible /v1 base
export CHEMCLAW_LLM_MODEL=...
export CHEMCLAW_LLM_API_KEY=...
ALLOW_DEV_AUTH=true ALLOW_INSECURE_AUTH=true docker compose up --build
open http://localhost:3000
```

`ALLOW_DEV_AUTH=true` compiles the no-sign-in dev provider into the image (without it the page
refuses `AUTH_MODE=dev`); `ALLOW_INSECURE_AUTH=true` lets the BFF serve dev auth on a non-loopback
bind. The UI publishes on `127.0.0.1` only; `UI_BIND=0.0.0.0` shares it.

**Against a locally-run backend:**

```sh
# in Chemclaw3
uvicorn chemclaw.api.app:create_app --factory --port 8080
# here
npm ci
npm run dev            # Vite on 127.0.0.1:5173, BFF on :8787, sandbox on :8788
```

Open `http://127.0.0.1:5173` exactly (it is the sandbox's `APP_ORIGIN`). `CHEMCLAW_API_URL`
overrides the backend address (default `http://127.0.0.1:8080`).

`npm run smoke [base-url]` checks that stream frames arrive **incrementally** through the chain —
a buffered stream is correct but arrives all at once.

## Configuration

All configuration is environment, tabled in [`docs/operations.md`](docs/operations.md) §3.
Browser-facing values are served at runtime by `GET /config.js`, so one image runs in any tenant.

### What the BFF refuses to start with

`validateConfig` (`server/config.ts`) logs one `config:` line per problem and exits 1 for:

- `CHEMCLAW_API_URL` not an http(s) URL, or carrying a path (put a prefix in the ingress);
- `AUTH_MODE` other than `dev` or `bff` (`msal` is refused by name: it no longer exists);
- `MAX_MESSAGE_CHARS` not a whole number above zero;
- under `bff`: missing `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `API_SCOPE`, `ENTRA_CLIENT_SECRET` (or
  `ENTRA_CLIENT_AUTH=none`) or `APP_ORIGIN`; a plain-http `APP_ORIGIN` off loopback; an
  `ENTRA_AUTHORITY` that is not https (loopback excepted), names `common`/`organizations`/
  `consumers`, or carries a query, fragment or userinfo; `ALLOW_FRAMING=true`; a `SESSION_KEY`
  under 32 characters;
- `AUTH_MODE=dev` on a non-loopback `BIND_HOST` without `ALLOW_INSECURE_AUTH=true`;
- sandbox settings that are not plain http(s) origins, `SANDBOX_ORIGIN` without or equal to
  `APP_ORIGIN`, an http sandbox under an https app, `SANDBOX_PORT` outside 1–65535 or equal to
  `PORT` while the sandbox is on, `HTML_SCRIPTS_DEFAULT` other than `on`/`off`;
- `DOCS_BASE_URL` neither an http(s) URL nor a path on this origin.

A listener that cannot bind exits 1 with one line naming the address.

### Enabling Entra SSO

Set `AUTH_MODE=bff` when the backend has `CHEMCLAW_ENTRA_REQUIRED=true`, plus (none of it is sent
to the browser):

| Variable              | Value                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------- |
| `ENTRA_TENANT_ID`     | tenant GUID                                                                            |
| `ENTRA_CLIENT_ID`     | **this BFF's** app registration (platform: Web, redirect `<APP_ORIGIN>/auth/callback`) |
| `ENTRA_CLIENT_SECRET` | its client secret (or `ENTRA_CLIENT_SECRET_FILE`, a mounted Secret)                    |
| `APP_ORIGIN`          | the origin the browser reaches the app at, exactly                                     |
| `API_SCOPE`           | `api://<api-client-id>/<scope>`                                                        |
| `REVIEWER_ROLES`      | the backend's `CHEMCLAW_ENTRA_PRIVILEGED_ROLES`, comma-separated                       |
| `ENTRA_AUTHORITY`     | optional; default `https://login.microsoftonline.com/<tenant>`; https only             |

The usual causes of "token looks fine, API returns 401": the scope is not the API's (an ID token's
`aud` is the SPA); the API registration does not issue v2 tokens (`accessTokenAcceptedVersion: 2`);
or `CHEMCLAW_ENTRA_AUDIENCE` does not match. The backend has no `CHEMCLAW_ENTRA_CLIENT_ID`.

The CSP does not depend on `AUTH_MODE`: the browser never talks to the authority (sign-in is a
top-level navigation the BFF starts), so no origin of the identity provider is opened. The
registration, the session store and what a human must verify against a real tenant are in
`docs/operations.md`, "Token custody".

The RDKit worker script (`/assets/rdkit.worker-<hash>.js`) is served with `RDKIT_WORKER_CSP`, the
only policy containing `'unsafe-eval'` (Embind needs `Function(...)`). A proxy or CDN must pass
per-path CSP headers through, or no structure is drawn.

### HTML sandbox (artefacts)

An `html` artefact is markup and script the agent wrote. It never runs on the app's origin: the
BFF's **second listener** serves `GET /sandbox/frame` (and nothing else) on a different origin,
under `default-src 'none'; connect-src 'none'` and `frame-ancestors <APP_ORIGIN>`, embedded with
`sandbox="allow-scripts"` only. The app listener answers that path 404. The shell posts
`{type: "ready"}`, receives the artefact from `APP_ORIGIN` only, and posts back only its height.

**Scripts run by default** (owner decision). The view says so, says what a running script can
still do, and offers **Disable scripts** (not persisted). `HTML_SCRIPTS_DEFAULT=off` is the kill
switch: nothing runs until someone presses **Run scripts**.

The shell strips resource-hint links (`preconnect` and the like, which WebKit honours despite the CSP) from the markup and guards the page's own script against adding them.

What a running script can still do (accepted risk, `ISSUES.md` Issue 25): send data over WebRTC,
including anything typed into the artefact, and write the clipboard after a click. CSP does not
govern WebRTC in today's browsers; the shell sends `webrtc 'block'` for the ones that will, and a
prelude removes the WebRTC constructors and clipboard writers, which any nested frame (a plain
`about:blank` one is enough) gets back. Browser policy narrows it: Firefox
`media.peerconnection.enabled=false` closes WebRTC; Chrome/Edge `WebRtcIPHandling=
disable_non_proxied_udp` stops direct UDP only, so TURN over TCP to an outside server needs egress
filtering. A `Permissions-Policy` on the shell refuses camera, microphone, location, screen
capture, the async clipboard and the rest, for every frame inside it. It cannot navigate anywhere
else (`e2e/sandbox.spec.ts`). The frame's height is the artefact's `height`; taller content scrolls
inside it.

If no `ready` arrives within `SANDBOX_READY_TIMEOUT_MS` (`shared/sandbox.ts`), the view shows the
source with "The sandbox did not answer". The help link resolves this section against
`DOCS_BASE_URL`. **Export** saves the source as text, `<name>.html.txt`, under the name the
service gives it.

| Variable               | Value                                                                          |
| ---------------------- | ------------------------------------------------------------------------------ |
| `SANDBOX_ORIGIN`       | origin the browser reaches the sandbox at; unset = sandbox off                 |
| `APP_ORIGIN`           | origin the browser reaches the app at; required with `SANDBOX_ORIGIN`          |
| `SANDBOX_PORT`         | second listener's port (default `8081`), not `PORT`                            |
| `SANDBOX_BIND_HOST`    | its bind address (default `BIND_HOST`)                                         |
| `METRICS_PORT`         | the metrics listener's port (default `8082`), never routed                     |
| `HTML_SCRIPTS_DEFAULT` | `on` (default) or `off`                                                        |
| `DOCS_BASE_URL`        | where the app links to this README (default: this repository on the NAS Gitea) |

Both origins are what the browser types, exactly; at any other address the artefact is shown as
escaped source with a notice naming both. Unset `SANDBOX_ORIGIN` (or `ALLOW_FRAMING=true`, which
turns the sandbox off) shows HTML as source. One startup line says `html sandbox on: …` or
`html sandbox off: <reason>`.

| How you run it                 | App                      | Sandbox                                       |
| ------------------------------ | ------------------------ | --------------------------------------------- |
| `docker compose up`            | `http://localhost:3000`  | `http://localhost:3001`                       |
| `npm run dev`                  | `http://127.0.0.1:5173`  | `http://127.0.0.1:8788`                       |
| the browser suite              | `http://127.0.0.1:4321`  | `http://127.0.0.1:4323` (kill switch: 4324/5) |
| kind (Chemclaw3 `deploy/kind`) | `http://127.0.0.1:15173` | `http://sandbox.localhost:15174`              |
| `start.sh` (hosted preview)    | the platform's           | off — no reliable second public port to use   |

In a deployment the sandbox needs its own Route and host (edge TLS, no SSO in front, CSP passed
through untouched) on a separate registrable domain: on the app's own site a browser may run it in
the app's process, and a parent-domain cookie reaches it. The BFF warns at boot when the two look
like one site. See
[`deploy/openshift/`](deploy/openshift/README.md).

## Layout

```
server/   the BFF — route whitelist, streaming proxy, static host, /config.js, access log,
          /readyz, the browser log sink, the sandbox and metrics listeners
src/      the SPA — api/ auth/ state/ hooks/ chem/ components/ results/ lib/
shared/   imported by SPA and BFF: wire types generated from the pinned core contract
          (generated/, wire.ts, protocols.ts, events.ts, exhibits.ts) and shared constants
contracts/ the pinned core API contract (verbatim copy) and its lock
scripts/  the gate (ci.mjs) and its checks, dev launcher, server bundler, smoke test
tests/    vitest unit tests
e2e/      Playwright specs and the SSE fixture service
public/   theme boot script, favicon
deploy/   example OpenShift manifests (not a chart)
docs/     operations, production-readiness record, dependency record
```

## Testing

```sh
npm run ci             # the whole gate — what both pipelines run (scripts/ci.mjs)
npm run ci -- --list   # its steps
npm run ci:container   # build the image and assert it serves (skips without Docker)
npm test               # vitest
npm run typecheck
npm run lint
npm run test:e2e       # Playwright against the real BFF and e2e/fixture-service.ts
npm run test:e2e:oidc-mock   # real sign-in through the BFF against Chemclaw3_mock (CI's oidc-mock job)
npm run check:live     # smoke + the served contract vs the pin; needs a live service, operator-run
npm run contract:check # the committed API contract is core's file at the pinned commit
```

`test:e2e:full-stack` and `test:e2e:kind` need the whole four-repository system already up.

The e2e fixture emits SSE frames with real gaps, through the real BFF, so a buffering chain fails.
The wire types are generated from the API contract Chemclaw3 publishes, pinned at a commit in
`contracts/` (`docs/api-contract.md`). `npm run contract:check` compares the committed copy with
core's file at that commit (`CHEMCLAW3_DIR`, else `../Chemclaw3`); with no checkout it says it
skipped, and `CHEMCLAW3_REQUIRED=1` makes that a failure.

## Delivery

GitHub Actions runs `npm run ci` on pushes to `main`, on pull requests, and on manual dispatch.
`Jenkinsfile` publishes the image **by digest** and rolls it out with `oc set image`; it re-runs
the gate only when `RUN_GATE` is set. The four-repo release order (UI last) is in Chemclaw3's
`deploy/jenkins/README.md`.

## Backend requirements

List routes (`GET /sessions`, `/sessions/{id}/messages`, `/jobs`, `/protocols`, `/exhibits`) fold a
404 into an empty result, so an older service yields a smaller app; fetch routes for a specific
item do not. Conversation history needs `CHEMCLAW_SESSION_STORE=postgres`. Every backend setting
the UI depends on is in [`docs/operations.md`](docs/operations.md) §4.

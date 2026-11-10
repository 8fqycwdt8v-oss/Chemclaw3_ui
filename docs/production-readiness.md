# Production readiness

What `Chemclaw3_ui` (the SPA and its Node BFF) enforces, bounds and accepts, each with the test
that holds it.

| Word         | Claim                                                                  |
| ------------ | ---------------------------------------------------------------------- |
| **Enforced** | Something is refused or impossible, and a test drives the refusal.     |
| **Bounded**  | Something has a stated ceiling, and the ceiling is asserted.           |
| **Measured** | A number someone ran, with its conditions. Not a promise.              |
| **Accepted** | A real risk nobody has removed; it names who decides and what changes. |

## 1. The gate

- **Enforced.** One gate definition, `scripts/ci.mjs`; both pipelines run `npm run ci` and hold no
  inline assertions of their own. Every script under `scripts/` is reachable from an npm script
  (`tests/gate.test.ts`).
- **Enforced.** The gate leaves `dist/client` free of the dev-auth provider; the dev-auth bundle
  goes to `dist/client-dev-auth`, and the last step asserts the marker is absent from one and
  present in the other (`scripts/assert-no-dev-auth.mjs`, `tests/gate.test.ts`).
- **Bounded.** Not in the gate: `ci:container` (needs a container runtime; `CI_REQUIRE_CONTAINER=1`
  fails instead of skipping), `check:live` (needs a live service) and the full-stack/kind lanes
  (`tests/gate.test.ts`).
- **Accepted.** `check:live` is on no schedule — no pipeline runner can reach a service. `npm run ci`
  does not install a browser; each pipeline installs one before the gate.

## 2. The wire contract with Chemclaw3

- **Enforced.** The wire types are generated from core's API contract, pinned by commit
  (`contracts/core.lock`); the committed copy is core's file at that commit and
  `shared/generated/` is what it produces (`npm run contract:check`, `npm run generate:check`,
  `tests/contractPin.test.ts`; `docs/api-contract.md`).
- **Enforced.** Every whitelisted route and every request `src/api/` makes is declared by the
  document; request bodies are `satisfies` their generated model; every event kind the document
  declares has a case in the reducer (`tests/pinnedContract.test.ts`, `tsc`).
- **Enforced.** Every event-union member round-trips through `normalizeEvent` with every field
  (`tests/eventContract.test.ts`).
- **Accepted.** With no Chemclaw3 checkout the comparison with core is skipped, loudly; the pipelines
  set `CHEMCLAW3_REQUIRED=1`, which makes it a failure. Jenkins runs the gate only when `RUN_GATE`
  is set. What a deployment actually serves, semantics, and the design-lifecycle table are outside
  it (`ISSUES.md`).

## 3. Path encoding

- **Enforced.** Every path-segment interpolation that can reach the service is `encodeURIComponent`,
  checked over the tree with the TypeScript compiler (templates, `+` concatenation, hoisted and
  imported constants), plus behavioural tests on the fetch and XHR seams
  (`tests/pathEncoding.test.ts`).
- **Accepted.** Encoded `%00`/`%0A` inside wide-class ids is forwarded; traversal is refused by
  `isTraversal` (`tests/routes.test.ts`). `ISSUES.md` Issue 15.

## 4. The BFF

- **Enforced.** The proxy is a whitelist of method + per-id-shape patterns; anything else 404s
  without reaching the service (`tests/routes.test.ts`).
- **Enforced.** Upstream headers: the bearer passes verbatim; `cookie`, `proxy-authorization`,
  `x-chemclaw-*` and `x-forwarded-*` are dropped (`tests/proxyAuth.test.ts`). Downstream: the
  upstream cannot relax this origin's policy or set cookies/CORS here
  (`tests/securityHeaders.test.ts`).
- **Enforced.** No user-controlled destination: the upstream is `CHEMCLAW_API_URL`, the path comes
  from the matched route, and a path prefix in the URL is refused (`tests/serverConfig.test.ts`).
- **Bounded.** Body size, upstream timeouts, connection and socket pools; a held stream or hung
  request cannot take `/api` down (`tests/serverLimits.test.ts`, `tests/upstreamPool.test.ts`,
  `tests/upstreamHang.test.ts`).
- **Bounded.** `POST /api/client-events` is unauthenticated and rate-limited
  (`CLIENT_EVENTS_RATE_PER_MIN`, 429 + `Retry-After`); a message cannot forge a log line. Metric
  labels are route patterns only (`tests/bffObservability.test.ts`, `tests/clientLogging.test.ts`).
- **Enforced.** `/healthz` is liveness; `/readyz` probes the service, single-flighted. SIGTERM fails
  `/readyz` first, then closes (`tests/bffObservability.test.ts`, `tests/bffLifecycle.test.ts`).
- **Enforced.** Invalid sandbox configuration is refused at boot; the app origin never serves
  `/sandbox/frame`; the sandbox listener serves only that page under a closed CSP
  (`tests/sandboxServer.test.ts`). In a browser the sandboxed page cannot fetch, read app storage,
  navigate or open popups (`e2e/sandbox.spec.ts`). The OpenShift examples match
  (`tests/openshiftManifests.test.ts`).
- **Enforced.** The shell refuses every device and the async clipboard by `Permissions-Policy`
  (`tests/sandboxServer.test.ts`).
- **Accepted.** HTML artefact scripts run by default (owner decision) and can still send data over
  WebRTC and write the clipboard after a click. `HTML_SCRIPTS_DEFAULT=off` removes it.
  `ISSUES.md` Issue 25.
- **Required.** The sandbox on a separate registrable domain; the BFF warns at boot otherwise.

## 5. Identity

- **Enforced.** An unknown `AUTH_MODE` is refused; dev auth on a non-loopback bind needs
  `ALLOW_INSECURE_AUTH` (`tests/serverConfig.test.ts`).
- **Enforced.** Under `bff`, a backend that serves anonymous `/sessions` makes the pod unready
  (`tests/upstreamPosture.test.ts`).
- **Enforced.** The browser holds no token: the session is an `HttpOnly; SameSite=Strict` cookie, no
  response body, header, storage or `/config.js` carries a credential, and a browser-supplied
  `Authorization` is dropped (`tests/bffFlow.test.ts`, `tests/bffProxy.test.ts`,
  `e2e/bff-auth.spec.ts`).
- **Enforced.** The ID token is validated (signature, issuer, audience, expiry, nonce), `state` is
  single-use and bound to the browser, and a session id is never reused across a sign-in
  (`tests/bffFlow.test.ts`).
- **Enforced.** One refresh per session at a time, a refused refresh ends the session, a backend 401
  renews once and replays (`tests/bffTokens.test.ts`, `tests/bffProxy.test.ts`).
- **Enforced.** A sign-in in progress is a sealed cookie, not server state, so an anonymous flood of
  `/auth/login` cannot lock anyone out; tamper, replay and expiry of that cookie are refused
  (`tests/bffFlow.test.ts`, `tests/bffSealed.test.ts`).
- **Enforced.** Every `/api` request, GET included, carries `X-Chemclaw-Csrf`; sign-out, expiry and
  a refused refresh end the session's live streams (`tests/bffProxy.test.ts`).
- **Accepted.** Sessions are in each pod's memory: a release signs people in again (silently), and
  more than one replica needs router affinity. `ISSUES.md` Issue 26.
- **Not verified here.** A real Entra tenant. `docs/operations.md`, "What a human verifies".

## 5a. Decisions made from a list

- **Enforced.** A plan decision or an answer is an explicit user act: nothing is sent on a timer
  the person did not start, a page hide or sign-out drops a choice still in its window
  (`tests/inlineQueue.test.ts`), and a choice is never repeated automatically after a failure.
- **Accepted.** The six-second undo is client-side only: until the window ends nothing has reached
  the service, and after it there is no undo. The service stays the authority (plan hash binding,
  author rule, 403/409), and its refusal is shown as such (`e2e/inline-actions.spec.ts`).

## 6. One tab holds the job streams

The backend caps event streams per user; a `BroadcastChannel` leader election keeps several tabs
to one set of streams.

- **Enforced.** Simultaneous open, leader close, crash, suspension, split brain and no
  `BroadcastChannel` at all; the leader watches the round-robin merge of every tab's interest and
  rotates when the budget starves a tab (`tests/jobStreamElection.test.ts`).
- **Enforced.** A relayed throttle is a notice, not a budget change
  (`tests/streamThrottleNotice.test.tsx`, `tests/jobStreamRateLimit.test.ts`).
- **Enforced.** A job ending lost with a leader that died before relaying it is read again: by the
  user stream's cursor on reconnect, by the tracker's polling of `GET /jobs/{id}` for every run
  known to be open (at most `MAX_POLLS_PER_MINUTE` = 30 a minute, oldest overdue first), and by the
  takeover's reconcile. The run record carries every field the job card reads
  (`tests/jobReconcile.test.ts`, `tests/jobTracker.test.ts`).
- **Enforced.** The BFF bounds the event streams a person can hold: `MAX_EVENT_STREAMS_PER_SESSION`
  = 6, a fixed constant (not configuration), counted per account over `GET /events` and a
  conversation's `GET …/events`, only with `AUTH_MODE=bff` (`tests/bffStreamCap.test.ts`). A
  request that is the page's own schedule (`Route.background`, or `Route.pollable` with
  `x-chemclaw-poll: 1`) never renews the session's idle clock. An upstream that dies mid-stream
  makes the BFF hang up on the browser, so the SPA reconnects.

## 7. Chemistry on the client

- **Enforced.** Only the RDKit worker script gets `'unsafe-eval'` (`RDKIT_WORKER_CSP`); the document
  never does (`tests/workerCsp.test.ts`, `tests/csp.test.ts`, `e2e/rdkit.spec.ts`).
- **Enforced.** A dead or silent worker, or a stack exhaustion, is never reported as "not a molecule"
  (`tests/rdkitWorker.test.ts`).
- **Measured.** The worker takes a 600-character draw from 587 ms of blocked main thread to 0
  (`scripts/measure-rdkit-placement.mjs`, through the Vite dev server).
- **Accepted.** Canonicalisation of a long legal chain can answer "too complex" depending on stack
  state; no consumer keys a molecule by its raw spelling (`tests/rdkitUnavailable.test.tsx`,
  `tests/rdkitTooComplex.test.tsx`). `ISSUES.md` Issue 11.

## 8. Routing and links

- **Enforced.** `/open/:sessionId` is a second-device link for the owner (non-owners get a 404 from
  the service); the legacy `/s/` path explains itself and mints nothing (`tests/routing.test.tsx`).
- **Accepted.** A link copied before a session id rotates points at a session the chemist has left.

## 9. What the browser keeps

- **Bounded.** Persistence has a byte budget; a newer persisted version is refused
  (`tests/persistBudget.test.ts`, `tests/persistQuota.test.ts`, `tests/persistence.test.ts`).
- **Enforced.** Two tabs merge rather than overwrite each other's conversations
  (`tests/persistBudget.test.ts`).
- **Accepted.** No live cross-tab sync of local conversations; another tab's appear on reload.

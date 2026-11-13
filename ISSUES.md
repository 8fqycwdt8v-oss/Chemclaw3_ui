# Open issues — Chemclaw3_ui

Open items and accepted risks. A closed item is deleted in the change that closes it; git keeps
the history. File new ones in the Gitea issue tracker of `robert/Chemclaw3_ui` (http://git-server.internal:3030).

## Open

### The contract is looser than the service in places the UI works around

- Fields with a default are not `required` in the document and carry no `default` when it is
  `None` or a factory, so the generated types say "may be absent" while the service always sends
  them; `Served` in `shared/wire.ts` reads responses as complete. Marking them required in core is
  not a flag: fifteen models (`ExperimentDesign` and the models inside it, `Setpoints` among them)
  are both request and response bodies, so required response fields need core to publish separate
  input and output schemas, which renames those components.
- Sent and not read by any surface: `NoteRef.artifact_refs` / `calc_refs`, `NeighborRef.relations_in`
  / `relations_out`, `ArmRow`'s `atmosphere`, `concentration_molar`, `ph`, `pressure_bar`,
  `PendingRequestOut.reminders`, and `DesignListOut.total` / `.truncated` (the protocols panel has no
  copy for a truncated listing; its owner decides).

### Running work across conversations: what is still open

Several conversations answer at once; the status layer (`conversationStatus`, `jobTracker`,
`knownJobs`) combines this browser's transcripts with the account's `GET /activity` snapshot and the
per-user `GET /events` stream. A service that predates them (404) leaves the UI on its local view and
the per-conversation streams. What is not built:

- **A listing's `jobs_running` as a quick seed.** A session listing says how many runs are open in
  each conversation, which would show "calculating" before the first snapshot; only `turn_running`
  is read from it.
- **A server-backed conversation index.** The sidebar lists what `GET /sessions` pages, what each
  active project's own first page adds (`GET /sessions?project=`, read once per project for the
  twelve first), and what this browser holds; a project's conversations beyond that first page are
  not paged in its group, and the transcript cache still keeps 30.
- **A question the agent asks inside its answer, and a failed answer, are not handled from a
  list.** Those are answered by sending a message, which belongs in its conversation (the
  composer's dry-run and profile controls are there), so a row only opens it. Plans and held-open
  questions (`GET /pending`) are decided from the lists (`docs/inline-actions.md`).
- **Result headlines are in-app by default.** A row, the New popover and the board show the first
  line of an answer or a run's headline. An OS notification is generic until the person turns on
  "Show details in notifications" (stored per account): then its title is the event's and its body
  is `Project · Title: detail`, which puts the first line of an answer on a lock screen. Without
  it the title is "Chemclaw" and the body names only the kind of event (and the conversation's
  title only when the person renamed it themselves).
- **A run's progress is not shown as a fraction.** `GET /activity` and a run's status name its
  start, kind and plan step and carry no completion estimate, so a running calculation draws an
  indeterminate line and a "still running N min" past ten minutes. A determinate bar needs core to
  report one.
- A rejected plan reads as still waiting until the person writes.
- A tab that does not lead the streams learns of a run started elsewhere from a snapshot read (its
  own, 25 s while in front, or one another tab read and shared over the election's channel), not
  from the leader's stream: the leader relays endings, questions and artefacts, and a start only as
  the supersession of an earlier ending of the same run, never as a newly open one.
- A hidden leader tab shows the OS notification for a run's ending while another visible tab shows
  the toast: tabs do not tell each other which one is in front.

### Readings the pinned contract does not type

- A completion's `summary` is a bare object in the document. The keys core sends are named on
  `JobSummary` (`shared/events.ts`) and read as optional: `job` (`report` for a development report),
  `note_id`, `note_ref`, `exhibit_id` (a report), `template`, `degraded` (a template run), and
  `connector`, `summary`. A report's ending that names no artefact is read once from
  `GET /jobs/{id}?session_id=` (`src/state/reportLink.ts`), keyed on the exact kind or `job`
  `report`. Ask core to type the summary per job family and the optional keys become fields.
- The `X-Chemclaw-Stream-Cap: 1` and `X-Budget-Scope` response headers are documented, but the
  generator gives a header no reader, so they are read by name (`src/state/userStream.ts`,
  `src/api/errors.ts`) and `tests/pinnedContract.test.ts` holds the names against the document.

### Issue 28: ESLint 10 runs on a peer override for eslint-plugin-jsx-a11y

`eslint-plugin-jsx-a11y` (6.10.2, its latest) declares `eslint` up to 9, so `npm ci` fails with
ERESOLVE on ESLint 10. `package.json` `overrides` points the plugin's `eslint` peer at ours. All its
rules still load and fire under 10 (checked with an `<img>` without `alt`, and by a clean `npm run
lint`). Drop the override once the plugin declares 10.

### Issue 29: RDKit 2026.9 breaks its own drawing after a long chain

`@rdkit/rdkit` 2026.9.1 canonicalises a chain of ~590 carbons (inside `MAX_PARSED_SMILES_CHARS`)
where 2025.3.4 throws a `RangeError` (`too-complex`), and afterwards every depiction in that runtime
fails (`table index is out of bounds`, or a `WebAssembly.Exception`) while `get_mol` still parses,
so `stillAlive` does not poison it and each structure on the page draws as nothing. Held at
2025.3.4 until upstream fixes it, or the engine's liveness probe draws as well as parses and the cap
is re-measured on the new build. The bump also needs `Mol` / `MainModule` for `JSMol` /
`RDKitModule`, and the binary from the exported subpath `@rdkit/rdkit/RDKit_minimal.wasm`.

### Issue 20: TypeScript 7 waits on typescript-eslint

The repo is on TypeScript 6.0. TypeScript 7 is the native compiler and ships no classic JS compiler
API (`require('typescript')` has only an `unstable` surface), which typescript-eslint
(`typescript <6.1.0`) and openapi-typescript (peer `^5.x`, overridden to the installed version in
`package.json`) load. Move to 7 when typescript-eslint supports it, or replace the linter.

### Issue 22: shared sessions — what still needs the service

Queued turns, withdraw, the `turn_started` hand-over, `stream_lagged` reattach and live following
of another member's turn, named by the line's `running_turn`, are built (`src/state/sharedSync.ts`).
Upstream ask: a push hint instead of the 5 s queue poll.

### Issue 23: the OIDC browser lanes' limits

`e2e/bff-auth.spec.ts` (default suite) signs in against a fixture provider and `e2e/oidc-mock.spec.ts`
(the `oidc-mock` CI job) against Chemclaw3_mock's tenant. Open: `e2e/oidc-upstream.ts` is a stand-in
for core's token validator, not core; the mock lane signs in as a public client
(`ENTRA_CLIENT_AUTH=none`) and so does not exercise the client-secret exchange of a Web
registration; both lanes run on one site (`127.0.0.1`), so a browser's cross-site cookie rule for
the redirect back from the provider is checked by hand (`docs/operations.md`, "What a human
verifies").

### Known gaps

- **Flaky once:** `e2e/protocols.spec.ts` ("an edit becomes a new revision…") timed out once on the
  mobile project. Keep the trace from the next occurrence.
- **No screenshot baselines.** The axe pass covers accessibility, not layout regressions.
- **`check:live` is on no schedule.** `smoke` and `check:live-contract` need a live service and run only when an
  operator types them; `tests/gate.test.ts` keeps it out of both pipelines.
- **The sketcher canvas (Ketcher) has no accessible path.** The SMILES field and `.mol`/`.sdf` drop
  are the accessible alternatives, announced in the dialog (`SKETCHER_ALTERNATIVE`); axe excludes
  only `[data-sketcher-canvas]`. Changes if Ketcher ships keyboard editing.

## Accepted risks

### Issue 26: sessions live in one pod's memory

The BFF holds each signed-in person's tokens in its own memory (`AUTH_MODE=bff`, `docs/operations.md`
§8). A release or a dead pod forgets them, so people sign in again (silently while the identity
provider's session lasts), and more than one replica needs the router to keep a browser on one pod
(OpenShift's default cookie affinity does; `deploy/openshift/routes.yaml` states it). Chosen over a
sealed cookie, a core API and Postgres; revisit when releases are frequent enough that the silent
re-sign-in is noticed, or a deployment needs replicas affinity cannot serve.

### Issue 27: no cap on sessions per account

`SESSION_MAX_SESSIONS` bounds a pod's sessions, evicting the least recently used, but nothing
bounds one account's: a person (or an attacker holding valid credentials) who signs in repeatedly
can push others' sessions out of a pod that is near its cap. Accepted because the cap is far above
the pod's load (10,000 sessions for ~200 people), each sign-in needs the identity provider's
consent, and the provider's own policy is where an account's session count is governed. Revisit
if sessions move to a shared store (Issue 26), which can count per account cheaply.

### Issue 11: `canonicalSmiles` may answer "too complex" for a legal long chain

The answer depends on the JavaScript stack at the moment of the call, not only on the input. Every
consumer drops such a molecule rather than keying it by its raw spelling, and the UI says a retry
may differ (`TOO_COMPLEX_EXPLANATION`) without offering one.

### Issue 15: encoding is not a character policy

`%00` / `%0A` inside a wide-class id (`NOTE`, `JOB`, `PENDING` in `server/routes.ts`) is forwarded
encoded; traversal is refused by `isTraversal`. A URL base that is not a compile-time string is
outside the path-encoding scan. Changes if an ingress normalises paths before the service.

### Issue 25: HTML artefact scripts run by default and can still reach the network over WebRTC

Accepted risk, owner decision. Artefact scripts run as soon as an artefact is shown
(`HTML_SCRIPTS_DEFAULT=on`, the default; `off` is the kill switch). Running, in an opaque-origin frame on
`SANDBOX_ORIGIN` under `connect-src 'none'` and a `Permissions-Policy` that refuses every device
and the async clipboard, a script can still send data (including anything typed into the page)
over WebRTC from a nested frame, possibly through STUN/TURN host-name lookups, and write the
clipboard after a click (`execCommand`). Resource hints are mostly closed: WebKit opens a TCP connection for `<link rel=preconnect>`
whatever the CSP says (no other hint, beacon, ping, form or media channel opened one in
WebKit), so the shell removes every hint `<link>`, `<meta http-equiv=refresh|link>` and `<base>`
from the markup before showing it, and a guard in the scripted page filters hints the page's own
script adds through the DOM (`server/sandboxHints.ts`, `e2e/sandbox.spec.ts`). What stays open:
the guard is a speed bump like the WebRTC prelude, not a boundary (a script may reach pristine
DOM natives from another realm); script-created `about:blank` frames are not guarded, though
WebKit opened no connection for a hint written there; and a `dns-prefetch` lookup of an outside
host name cannot be observed by the tests (the markup filter removes it, the guard filters it
from script). The shell's `webrtc 'block'` closes WebRTC once browsers
enforce it. Controls today: `HTML_SCRIPTS_DEFAULT=off`; Firefox `media.peerconnection.enabled=false`;
egress filtering; a sandbox on a separate registrable domain (also keeps a busy script out of the
app's process). See README, "HTML sandbox (artefacts)".

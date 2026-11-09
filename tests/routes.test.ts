import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveRoute } from '../server/routes.ts';

const SID = 'a'.repeat(32);
/** A stored result's ref is the SHA-256 hex digest of the result text: 64 lowercase hex chars. */
const REF = 'b'.repeat(64);
/** A design id is `design-` plus twelve lowercase hex characters, and nothing else. */
const DESIGN = 'design-0123456789ab';
/** An artefact id is `xb-` plus sixteen lowercase hex characters, minted at random. */
const XID = 'xb-0123456789abcdef';

describe('proxy route whitelist', () => {
  it('resolves every route the UI actually calls', () => {
    const cases: [string, string, string][] = [
      ['GET', '/api/healthz', '/healthz'],
      ['GET', '/api/readyz', '/readyz'],
      ['POST', '/api/sessions', '/sessions'],
      ['GET', '/api/sessions', '/sessions'],
      ['PATCH', `/api/sessions/${SID}`, `/sessions/${SID}`],
      ['GET', '/api/events', '/events'],
      ['GET', '/api/activity', '/activity'],
      ['GET', '/api/projects', '/projects'],
      ['POST', '/api/projects', '/projects'],
      ['PATCH', `/api/projects/${SID}`, `/projects/${SID}`],
      ['DELETE', `/api/projects/${SID}`, `/projects/${SID}`],
      ['GET', `/api/sessions/${SID}/messages`, `/sessions/${SID}/messages`],
      ['POST', `/api/sessions/${SID}/messages`, `/sessions/${SID}/messages`],
      ['POST', `/api/sessions/${SID}/turn/stop`, `/sessions/${SID}/turn/stop`],
      ['GET', `/api/sessions/${SID}/turn/stream`, `/sessions/${SID}/turn/stream`],
      ['DELETE', `/api/sessions/${SID}/queue/42`, `/sessions/${SID}/queue/42`],
      ['GET', `/api/sessions/${SID}/queue`, `/sessions/${SID}/queue`],
      ['GET', `/api/sessions/${SID}/events`, `/sessions/${SID}/events`],
      ['POST', `/api/sessions/${SID}/attachments`, `/sessions/${SID}/attachments`],
      ['GET', `/api/sessions/${SID}/plan`, `/sessions/${SID}/plan`],
      ['POST', `/api/sessions/${SID}/plan/decision`, `/sessions/${SID}/plan/decision`],
      ['GET', '/api/plans/pending', '/plans/pending'],
      ['GET', '/api/sessions/shared', '/sessions/shared'],
      ['GET', `/api/sessions/${SID}/members`, `/sessions/${SID}/members`],
      ['PUT', `/api/sessions/${SID}/members/dev-user`, `/sessions/${SID}/members/dev-user`],
      ['DELETE', `/api/sessions/${SID}/members/dev-user`, `/sessions/${SID}/members/dev-user`],
      ['GET', `/api/sessions/${SID}/tool-results/${REF}`, `/sessions/${SID}/tool-results/${REF}`],
      ['GET', '/api/notes/note-suzuki-42', '/notes/note-suzuki-42'],
      ['GET', '/api/profiles', '/profiles'],
      ['GET', '/api/check-ins', '/check-ins'],
      ['GET', '/api/jobs', '/jobs'],
      ['GET', '/api/jobs/qm-7', '/jobs/qm-7'],
      ['DELETE', '/api/jobs/qm-7', '/jobs/qm-7'],
      ['GET', '/api/watches', '/watches'],
      ['DELETE', '/api/watches/42', '/watches/42'],
      ['GET', '/api/protocols', '/protocols'],
      ['GET', `/api/protocols/${DESIGN}`, `/protocols/${DESIGN}`],
      ['POST', `/api/protocols/${DESIGN}/revisions`, `/protocols/${DESIGN}/revisions`],
      ['GET', `/api/protocols/${DESIGN}/diff`, `/protocols/${DESIGN}/diff`],
      ['POST', `/api/protocols/${DESIGN}/status`, `/protocols/${DESIGN}/status`],
      ['GET', '/api/proposals', '/proposals'],
      ['POST', '/api/proposals/skill/house-workup', '/proposals/skill/house-workup'],
      ['GET', '/api/skills/mine', '/skills/mine'],
      ['POST', '/api/skills/mine', '/skills/mine'],
      ['GET', '/api/skills/mine/house-workup', '/skills/mine/house-workup'],
      ['DELETE', '/api/skills/mine/house-workup', '/skills/mine/house-workup'],
      ['GET', '/api/skills/org', '/skills/org'],
      ['POST', '/api/skills/org', '/skills/org'],
      ['GET', '/api/skills/org/house-workup', '/skills/org/house-workup'],
      ['DELETE', '/api/skills/org/house-workup', '/skills/org/house-workup'],
      ['GET', '/api/skills/org/house-workup/versions', '/skills/org/house-workup/versions'],
      ['POST', '/api/skills/org/house-workup/revert', '/skills/org/house-workup/revert'],
      ['GET', `/api/sessions/${SID}/exhibits`, `/sessions/${SID}/exhibits`],
      ['POST', `/api/sessions/${SID}/exhibits`, `/sessions/${SID}/exhibits`],
      ['GET', `/api/sessions/${SID}/exhibits/${XID}`, `/sessions/${SID}/exhibits/${XID}`],
      ['DELETE', `/api/sessions/${SID}/exhibits/${XID}`, `/sessions/${SID}/exhibits/${XID}`],
      [
        'GET',
        `/api/sessions/${SID}/exhibits/${XID}/revisions`,
        `/sessions/${SID}/exhibits/${XID}/revisions`,
      ],
      [
        'POST',
        `/api/sessions/${SID}/exhibits/${XID}/revisions`,
        `/sessions/${SID}/exhibits/${XID}/revisions`,
      ],
      ['GET', `/api/sessions/${SID}/exhibits/${XID}/diff`, `/sessions/${SID}/exhibits/${XID}/diff`],
      [
        'GET',
        `/api/sessions/${SID}/exhibits/${XID}/export.csv`,
        `/sessions/${SID}/exhibits/${XID}/export.csv`,
      ],
      ['GET', '/api/exhibits', '/exhibits'],
    ];
    for (const [method, path, upstream] of cases) {
      expect(resolveRoute(method, path), `${method} ${path}`).toMatchObject({ path: upstream });
    }
  });

  it('leaves no document claiming the stop route does not exist', () => {
    // `D-2026-08-27-a-disconnect-is-a-detach-not-a-stop` replaced the mechanism, and the code
    // followed it the same day — but `README.md` and the comment on `res.on('close')` in
    // `server/proxy.ts` went on describing the old one for a release: "the service has no cancel
    // endpoint, so propagating the disconnect is the only way it releases the session's turn
    // lock". Both are the places a reader goes to learn how Stop works, so both were teaching the
    // superseded contract while the route sat in the whitelist above.
    //
    // This catches that sentence, not every way of writing it. It is worth having anyway: the
    // claim is load-bearing and its exact phrasing is what survived a rewrite of the code beneath
    // it.
    expect(resolveRoute('POST', `/api/sessions/${SID}/turn/stop`)).not.toBeNull();
    for (const file of ['README.md', 'server/proxy.ts']) {
      // Whitespace-collapsed, because both places wrap prose: in `README.md` the claim ran
      // across a line break as "has\n  no cancel endpoint", which a literal-space pattern reads
      // as absent.
      const prose = readFileSync(file, 'utf8').replace(/\s+/g, ' ');
      expect(prose, file).not.toMatch(/(is|has) no cancel endpoint/);
    }
  });

  it('marks exactly the streaming routes as SSE', () => {
    expect(resolveRoute('POST', `/api/sessions/${SID}/messages`)?.sse).toBe(true);
    expect(resolveRoute('GET', `/api/sessions/${SID}/events`)?.sse).toBe(true);
    // The per-user stream is the same kind of thing: streamed, never buffered, in the stream pool.
    expect(resolveRoute('GET', '/api/events')?.sse).toBe(true);
    expect(resolveRoute('GET', '/api/activity')?.sse).toBe(false);
    // The reattach after `stream_lagged` is the same turn's events by another door.
    expect(resolveRoute('GET', `/api/sessions/${SID}/turn/stream`)?.sse).toBe(true);
    expect(resolveRoute('DELETE', `/api/sessions/${SID}/queue/42`)?.sse).toBe(false);
    // A non-streaming route must not get the SSE header handling, or its content-length is
    // stripped for no reason.
    expect(resolveRoute('GET', `/api/sessions/${SID}/messages`)?.sse).toBe(false);
    expect(resolveRoute('POST', '/api/sessions')?.sse).toBe(false);
  });

  it('refuses service routes the UI has no business reaching', () => {
    // The service exposes these; an open wildcard proxy to an internal host is the real risk a
    // whitelist exists to prevent.
    for (const path of ['/api/metrics', '/api/schedules', '/api/events/knowledge-merged']) {
      expect(resolveRoute('GET', path), path).toBeNull();
      expect(resolveRoute('POST', path), path).toBeNull();
    }
  });

  it('does not proxy the deleted approval-hold routes', () => {
    // `D-2026-08-27-a-hold-nothing-can-open-is-not-a-hold` deleted `GET /approvals`,
    // `GET /approvals/{id}` and `POST /approvals/{id}/decision` from the service: nothing could
    // ever open a hold, so the three consumers were a control that read as real and was not.
    // Whitelisting them again would proxy straight to a 404 and re-teach the whole shape — the
    // Approve button that silently does nothing, which is worse than no button at all.
    for (const [method, path] of [
      ['GET', '/api/approvals'],
      ['GET', '/api/approvals/approval-q-42'],
      ['POST', '/api/approvals/approval-q-42/decision'],
    ] as const) {
      expect(resolveRoute(method, path), `${method} ${path}`).toBeNull();
    }
  });

  it('does not proxy the deleted knowledge-proposal routes, whose name is now something else', () => {
    // The same shape as the approval holds above, one gate later. Chemclaw3 deleted the PR gate and
    // its `GET /proposals/{id}` and `POST /proposals/{id}/decision`
    // (`D-2026-09-05-the-gate-follows-behaviour-not-knowledge`): knowledge is written directly and
    // corrected, so there is nothing left to approve.
    //
    // **`/proposals` itself came back for a different subject and that is the interesting part.**
    // It now lists *behaviour* proposals — a skill the agent suggests, decided by the person it
    // would act on (`D-2026-09-20-a-behaviour-change-is-gated-by-its-blast-radius`) — so the
    // collection is live while the two id-shaped routes under it stay dead. What keeps them dead is
    // the decision route's `kind` segment being a closed two-value set rather than a free id: an
    // old `POST /proposals/42/decision` cannot match `POST /proposals/{kind}/{name}`, so a stale
    // caller still gets a resolver that says no rather than a clean forward to a 404.
    for (const [method, path] of [
      ['GET', '/api/proposals/42'],
      ['POST', '/api/proposals/42/decision'],
      ['POST', '/api/proposals/notakind/my-workup'],
    ] as const) {
      expect(resolveRoute(method, path), `${method} ${path}`).toBeNull();
    }

    expect(resolveRoute('GET', '/api/proposals'), 'the behaviour queue is live').not.toBeNull();
    expect(
      resolveRoute('POST', '/api/proposals/skill/my-workup'),
      'deciding a behaviour proposal is live',
    ).not.toBeNull();
  });

  it('refuses a malformed session id, which also blocks traversal', () => {
    for (const bad of [
      '/api/sessions/../../etc/passwd/messages',
      '/api/sessions/NOTHEX00000000000000000000000000/messages',
      `/api/sessions/${'a'.repeat(31)}/messages`,
      `/api/sessions/${'A'.repeat(32)}/messages`, // uppercase: uuid4().hex is lowercase
    ]) {
      expect(resolveRoute('GET', bad), bad).toBeNull();
    }
  });

  it('takes only a number as a ticket in a session’s line', () => {
    // The service's ticket is an identity column. Anything else is a path this proxy would be
    // inventing — and a `..` here would walk out of the session the path names.
    for (const bad of ['abc', '..', '%2e%2e', '-1', '1.5', '1'.repeat(20)]) {
      const path = `/api/sessions/${SID}/queue/${bad}`;
      expect(resolveRoute('DELETE', path), path).toBeNull();
    }
    // One ticket is withdrawn, never read: the line is read whole (`GET …/queue`), so a ticket's
    // own path answers only DELETE.
    expect(resolveRoute('GET', `/api/sessions/${SID}/queue/42`)).toBeNull();
    expect(resolveRoute('DELETE', `/api/sessions/${SID}/queue`)).toBeNull();
    expect(resolveRoute('GET', `/api/sessions/${SID}/queue`)?.sse).toBe(false);
  });

  it('matches on method, so a route is not reachable by the wrong verb', () => {
    expect(resolveRoute('DELETE', `/api/sessions/${SID}/messages`)).toBeNull();
    expect(resolveRoute('POST', `/api/sessions/${SID}/events`)).toBeNull();
    // Reading the plan and deciding on it are separate routes, not one path with two verbs.
    expect(resolveRoute('POST', `/api/sessions/${SID}/plan`)).toBeNull();
    expect(resolveRoute('GET', `/api/sessions/${SID}/plan/decision`)).toBeNull();
    // The inbox is a read. A decision is answered on the session that raised it, and a POST here
    // would be a decision with no session named in the path — which is not a route the service
    // has, and must not become a path this proxy invents.
    expect(resolveRoute('POST', '/api/plans/pending')).toBeNull();
    // The check-in mailbox is claimed by reading it, and the service serves a GET only. A POST
    // here would be a path this proxy invented for a route that does not exist.
    expect(resolveRoute('POST', '/api/check-ins')).toBeNull();
    // A watch is saved by a turn, never by this route, and its id is digits only.
    expect(resolveRoute('POST', '/api/watches')).toBeNull();
    expect(resolveRoute('DELETE', '/api/watches/..%2Fjobs')).toBeNull();
  });

  describe('tool-result refs', () => {
    // Narrower than every other id here, and it can be: the ref is defined upstream as the
    // SHA-256 of the result text, so the set is exactly 64 lowercase hex characters. That
    // narrowness is the same structural traversal protection the session id gets.
    it('refuses anything that is not a 64-char lowercase hex digest', () => {
      for (const bad of [
        'b'.repeat(63),
        'b'.repeat(65),
        'B'.repeat(64),
        `${'b'.repeat(60)}../x`,
        'not-a-digest',
      ]) {
        expect(resolveRoute('GET', `/api/sessions/${SID}/tool-results/${bad}`), bad).toBeNull();
      }
    });

    it('is scoped to a session, so a bare ref is not a route at all', () => {
      // Upstream, the session is the authorization: a ref names bytes, the link names whose
      // conversation produced them. A `/tool-results/{ref}` with no session would have to invent
      // an auth story, and does not exist on either side.
      expect(resolveRoute('GET', `/api/tool-results/${REF}`)).toBeNull();
    });
  });

  describe('session member ids', () => {
    // Chemclaw3 #483. The service validates an actor id as `Path(min_length=1)` and nothing else —
    // an Entra `oid` is a GUID, the dev principal is `dev-user`, and neither is this repo's to pin.
    it.each([
      'dev-user',
      '6f1c2a3e-8b4d-4c1e-9f2a-0d3b5e7a9c11',
      'someone@example.com',
      'Müller',
      "o'brien",
    ])('passes %s through, encoded', (actor) => {
      const encoded = encodeURIComponent(actor);
      for (const method of ['PUT', 'DELETE']) {
        expect(
          resolveRoute(method, `/api/sessions/${SID}/members/${encoded}`),
          `${method} ${actor}`,
        ).toMatchObject({
          path: `/sessions/${SID}/members/${encoded}`,
          template: '/sessions/{id}/members/{actor}',
        });
      }
    });

    it('refuses an encoded separator, a parent reference, a raw slash and the wrong verb', () => {
      for (const bad of ['..%2F..%2Fmetrics', '%2e%2e', '..', '.', 'a%2Fb', 'a%5Cb', 'x%zz']) {
        expect(resolveRoute('PUT', `/api/sessions/${SID}/members/${bad}`), bad).toBeNull();
        expect(resolveRoute('DELETE', `/api/sessions/${SID}/members/${bad}`), bad).toBeNull();
      }
      expect(resolveRoute('PUT', `/api/sessions/${SID}/members/a/b`)).toBeNull();
      expect(resolveRoute('PUT', `/api/sessions/${SID}/members/${'a'.repeat(513)}`)).toBeNull();
      expect(resolveRoute('GET', `/api/sessions/${SID}/members/dev-user`)).toBeNull();
      expect(resolveRoute('POST', `/api/sessions/${SID}/members`)).toBeNull();
      // The session half is still `SID`: the wide actor class does not widen the session id.
      expect(resolveRoute('PUT', '/api/sessions/shared/members/dev-user')).toBeNull();
      expect(resolveRoute('DELETE', '/api/sessions/shared')).toBeNull();
    });
  });

  describe('note ids', () => {
    // A note id is `note-{slug}`, and the slug comes
    // from whatever the note is about, which for a compound note is a name the model wrote.
    it.each(['note-suzuki-42', 'note-2-MeTHF', "note-o'brien", 'note-Pd(OAc)2'])(
      'passes through %s',
      (id) => {
        const encoded = encodeURIComponent(id);
        expect(resolveRoute('GET', `/api/notes/${encoded}`)).toMatchObject({
          path: `/notes/${encoded}`,
        });
      },
    );

    it('refuses an ENCODED separator and a parent reference, not only a raw one', () => {
      // The wide segments (`NOTE`, `JOB`, `PENDING`) admit `.` and `%` on purpose, so every one of
      // these matched the pattern and was forwarded still-encoded. Driven through the real
      // `createRequestListener()` before this: `GET /api/notes/..%2F..%2Fmetrics` answered 200 and
      // the upstream was asked for `/notes/..%2F..%2Fmetrics`.
      //
      // Against a direct uvicorn + Starlette service that is harmless — it decodes once and
      // `/notes/{id}` compiles to `[^/]+`, which cannot span the decoded slashes — but that is a
      // property of the upstream, and `server/routes.ts` stated it as a property of itself. An
      // ingress or sidecar that unescapes before forwarding turns it into a traversal, with this
      // process being the one everybody would believe had refused it.
      for (const bad of [
        '..%2F..%2Fmetrics',
        '..%2f..%2fmetrics',
        '%2e%2e%2f%2e%2e%2fmetrics',
        '..%5C..%5Cmetrics',
        'note-a%2Fb',
        '..',
        '%2e%2e',
        'note-100%zz', // a malformed escape: encodeURIComponent cannot emit one
      ]) {
        expect(resolveRoute('GET', `/api/notes/${bad}`), bad).toBeNull();
        expect(resolveRoute('GET', `/api/jobs/${bad}`), bad).toBeNull();
        expect(resolveRoute('POST', `/api/pending/${bad}/answer`), bad).toBeNull();
      }
    });

    it('still passes an encoded id that is merely unusual, which is why the set is wide', () => {
      // The refusal above must not become "refuse anything with a % in it": a note id is
      // `note-{slug}` where the slug is a name the model wrote, and the whole argument for the
      // wide character class is that such an id must not 404 at the BFF.
      for (const id of ['note-Löslichkeit', 'note-Pd(OAc)2', 'note-a b', 'note-50%-yield']) {
        const encoded = encodeURIComponent(id);
        expect(resolveRoute('GET', `/api/notes/${encoded}`), id).toMatchObject({
          path: `/notes/${encoded}`,
        });
      }
    });

    it('forwards an encoded control character verbatim, which is a decision and not a gap', () => {
      // `ISSUES.md` Issue 15, the half that is accepted rather than fixed. Encoding is not a
      // character policy: `%00` and `%0A` are neither a separator nor a parent reference once
      // decoded, so `isTraversal` passes them and the wide classes admit them, and the segment
      // reaches the service still encoded — where Starlette decodes it once into a `[^/]+` path
      // parameter that no such character can widen. Held here so that the day this changes it is
      // a diff somebody argued for (a character policy, because an ingress in front of this
      // process started normalising) rather than a side effect of narrowing a class for some
      // other reason — and so that the entry describing it cannot quietly stop being true.
      for (const [method, path, upstream] of [
        ['GET', '/api/notes/note-a%00b', '/notes/note-a%00b'],
        ['GET', '/api/notes/note-a%0Ab', '/notes/note-a%0Ab'],
        ['GET', '/api/jobs/qm%00-1', '/jobs/qm%00-1'],
      ] as const) {
        expect(resolveRoute(method, path), path).toMatchObject({ path: upstream });
      }
    });

    it('refuses a raw separator, an over-long id, and the wrong verb', () => {
      expect(resolveRoute('GET', '/api/notes/note-a/b')).toBeNull();
      expect(resolveRoute('GET', `/api/notes/${'n'.repeat(513)}`)).toBeNull();
      // The graph is written through the PR gate, never by a client PUT.
      expect(resolveRoute('POST', '/api/notes/note-1')).toBeNull();
      expect(resolveRoute('DELETE', '/api/notes/note-1')).toBeNull();
    });

    it('resolves a note slug whose characters cost three bytes each', () => {
      // **The cap is measured against the ENCODED segment.** The character class here is wide on
      // purpose — the docstring argues a model-written slug must never 404 at the BFF — and the
      // old 128 then refused any non-ASCII slug past about 42 characters, because
      // `encodeURIComponent` spends three characters per byte. Seventeen CJK characters was
      // enough, and `api.getNote` does not swallow a 404, so the citation chip hard-errored.
      const cjk = `note-${'酸化的リン酸化阻害剤'.repeat(2)}`;
      const encoded = encodeURIComponent(cjk);
      expect(encoded.length).toBeGreaterThan(128);
      expect(resolveRoute('GET', `/api/notes/${encoded}`)).toMatchObject({
        path: `/notes/${encoded}`,
      });
    });
  });

  describe('jobs', () => {
    it('reaches a job by both of its verbs, and refuses a raw separator', () => {
      // GET reads it, DELETE asks for cancellation. The role gate is upstream: refusing to proxy
      // DELETE would break the caller who *is* entitled to use it.
      expect(resolveRoute('GET', '/api/jobs/calc-Suzuki(A)')).toMatchObject({
        path: '/jobs/calc-Suzuki(A)',
      });
      expect(resolveRoute('DELETE', '/api/jobs/a/b')).toBeNull();
      expect(resolveRoute('DELETE', `/api/jobs/${'j'.repeat(513)}`)).toBeNull();
    });
  });

  describe('skill names', () => {
    // Every route that names a skill, as `[method, prefix, suffix]` around the name segment.
    const SKILL_ROUTES = [
      ['GET', '/skills/mine/', ''],
      ['DELETE', '/skills/mine/', ''],
      ['GET', '/skills/org/', ''],
      ['DELETE', '/skills/org/', ''],
      ['GET', '/skills/org/', '/versions'],
      ['POST', '/skills/org/', '/revert'],
      ['POST', '/proposals/skill/', ''],
    ] as const;

    it.each(['löslichkeit-workup', 'pd(OAc)2-removal', '_draft', '-x', 'a+b@site', 'house-workup'])(
      'resolves %s on every skill route, because the service stores it',
      (name) => {
        // The service's rule is a refusal list (`/`, a leading `.`, whitespace, non-printables),
        // not an alphabet. An ASCII-alphanumeric segment 404'd each of the first five here, so a
        // skill acting on every turn could not be deleted from the UI.
        const encoded = encodeURIComponent(name);
        for (const [method, prefix, suffix] of SKILL_ROUTES) {
          expect(
            resolveRoute(method, `/api${prefix}${encoded}${suffix}`),
            `${method} ${prefix}${name}${suffix}`,
          ).toMatchObject({ path: `${prefix}${encoded}${suffix}` });
        }
      },
    );

    it('resolves a name the service accepts in full even when every character costs twelve', () => {
      // One four-byte character encodes to twelve; the cap is on the encoded segment.
      const encoded = encodeURIComponent('𝛼'.repeat(64));
      expect(encoded.length).toBeGreaterThan(512);
      expect(resolveRoute('GET', `/api/skills/mine/${encoded}`)).not.toBeNull();
    });

    it('refuses a current-directory segment, which a normalising hop would collapse', () => {
      // `/skills/org/./revert` normalises to `/skills/org/revert`, and `DELETE /skills/mine/.` to
      // `DELETE /skills/mine/` — routes other than the one matched. This proxy forwards verbatim,
      // so the next hop is the one that would collapse it.
      for (const bad of ['.', '%2e', '%2E']) {
        for (const [method, prefix, suffix] of SKILL_ROUTES) {
          expect(
            resolveRoute(method, `/api${prefix}${bad}${suffix}`),
            `${method} ${bad}`,
          ).toBeNull();
        }
      }
      // A dot inside a name is still a name.
      expect(resolveRoute('GET', '/api/skills/mine/a.b')).not.toBeNull();
    });

    it('refuses an encoded separator, a parent reference, a raw slash and a malformed escape', () => {
      for (const bad of ['..', '..%2F', '..%2F..%2Fmetrics', '%2e%2e', 'a%5Cb', 'a/b', 'x%zz']) {
        for (const [method, prefix, suffix] of SKILL_ROUTES) {
          expect(
            resolveRoute(method, `/api${prefix}${bad}${suffix}`),
            `${method} ${bad}`,
          ).toBeNull();
        }
      }
      expect(resolveRoute('GET', `/api/skills/mine/${'s'.repeat(1025)}`)).toBeNull();
    });

    it('labels a proposal decision by the upstream shape, never by the name it carries', () => {
      expect(resolveRoute('POST', '/api/proposals/skill/house-workup')?.template).toBe(
        '/proposals/{kind}/{name}',
      );
      expect(resolveRoute('GET', `/api/sessions/${SID}/tool-results/${REF}`)?.template).toBe(
        '/sessions/{id}/tool-results/{ref}',
      );
      expect(resolveRoute('GET', '/api/skills/org/house-workup/versions')?.template).toBe(
        '/skills/org/{id}/versions',
      );
    });
  });

  describe('experiment protocols', () => {
    it('takes a design id as `design-` plus twelve lowercase hex, and nothing else', () => {
      // As narrow as a session id and for the same reason: the service mints the whole string, so
      // there is nothing here this repo does not own — unlike a note id, whose slug is a name the
      // model wrote, or a job id, which embeds a workflow id this repo cannot pin. That narrowness
      // is also the traversal protection: a segment matching it holds no separator and no escape.
      for (const bad of [
        'design-0123456789AB', // uppercase
        'design-0123456789a', // eleven
        'design-0123456789abc', // thirteen
        'design_0123456789ab',
        '0123456789ab',
        'design-../../etc/passwd',
        `design-${'0'.repeat(12)}/extra`,
      ]) {
        expect(resolveRoute('GET', `/api/protocols/${bad}`), bad).toBeNull();
      }
    });

    it('offers each protocol route by one verb only', () => {
      // A revision is written by POSTing to the collection; a design is read by GET. Nothing here
      // deletes: a design is retired by a status move, which records who did it and why, where a
      // DELETE would take the revision history of a document somebody may have run with.
      for (const [method, path] of [
        ['POST', `/api/protocols/${DESIGN}`],
        ['DELETE', `/api/protocols/${DESIGN}`],
        ['PUT', `/api/protocols/${DESIGN}`],
        ['DELETE', `/api/protocols/${DESIGN}/revisions`],
        ['GET', `/api/protocols/${DESIGN}/revisions`],
        ['GET', `/api/protocols/${DESIGN}/status`],
        ['POST', `/api/protocols/${DESIGN}/diff`],
        ['POST', '/api/protocols'],
      ] as const) {
        expect(resolveRoute(method, path), `${method} ${path}`).toBeNull();
      }
    });

    it('refuses a protocol path that is not one of the five', () => {
      // The whitelist is the whole boundary. A sub-path this UI never calls must not be reachable
      // just because its prefix is, which is exactly what a `startsWith('/api/protocols')` proxy
      // would have given away.
      for (const path of [
        `/api/protocols/${DESIGN}/export`,
        `/api/protocols/${DESIGN}/revisions/3`,
        '/api/protocols/all',
        '/api/protocols/../jobs',
      ]) {
        expect(resolveRoute('GET', path), path).toBeNull();
      }
    });

    it('labels a design route by its shape, never by the design it names', () => {
      // A per-design metric label mints a time series per document, which is the same leak the
      // session id gets its `{id}` for.
      expect(resolveRoute('GET', `/api/protocols/${DESIGN}/diff`)?.template).toBe(
        '/protocols/{id}/diff',
      );
    });
  });

  describe('artefacts (exhibits)', () => {
    it('takes an artefact id as `xb-` plus sixteen lowercase hex, and nothing else', () => {
      // As narrow as a design id, for the same reason: the service mints the whole string, so a
      // segment matching it holds no separator and no escape — the traversal protection is the
      // pattern itself.
      for (const bad of [
        'xb-0123456789ABCDEF', // uppercase
        'xb-0123456789abcde', // fifteen
        'xb-0123456789abcdef0', // seventeen
        'xb_0123456789abcdef',
        '0123456789abcdef',
        'xb-..%2F..%2Fmetrics',
      ]) {
        expect(resolveRoute('GET', `/api/sessions/${SID}/exhibits/${bad}`), bad).toBeNull();
      }
    });

    it('exports only the four formats the service renders', () => {
      // SDF and SVG are made in the browser; a request for them here could only be a 404 upstream,
      // and a format list wider than the service's is a door to whatever `export.{x}` means later.
      // `xyz` is the geometry kind's (wave 2).
      for (const format of ['md', 'csv', 'smi', 'xyz']) {
        expect(
          resolveRoute('GET', `/api/sessions/${SID}/exhibits/${XID}/export.${format}`),
        ).not.toBeNull();
      }
      for (const format of ['sdf', 'svg', 'pdf', 'csv/x', 'CSV', 'XYZ', 'mol2', '']) {
        expect(
          resolveRoute('GET', `/api/sessions/${SID}/exhibits/${XID}/export.${format}`),
          format,
        ).toBeNull();
      }
    });

    it('offers each artefact route by its verbs only', () => {
      for (const [method, path] of [
        ['PUT', `/api/sessions/${SID}/exhibits/${XID}`],
        ['POST', `/api/sessions/${SID}/exhibits/${XID}`],
        ['POST', `/api/sessions/${SID}/exhibits/${XID}/diff`],
        ['POST', `/api/sessions/${SID}/exhibits/${XID}/export.csv`],
        ['POST', '/api/exhibits'],
        ['DELETE', '/api/exhibits'],
        ['DELETE', `/api/sessions/${SID}/exhibits/${XID}/revisions`],
        ['GET', `/api/exhibits/${XID}`],
      ] as const) {
        expect(resolveRoute(method, path), `${method} ${path}`).toBeNull();
      }
    });

    it('labels an artefact route by its shape, never by the artefact or session it names', () => {
      expect(resolveRoute('GET', `/api/sessions/${SID}/exhibits/${XID}/export.smi`)?.template).toBe(
        '/sessions/{id}/exhibits/{xid}/export.{fmt}',
      );
      expect(resolveRoute('GET', `/api/sessions/${SID}/exhibits/${XID}`)?.template).toBe(
        '/sessions/{id}/exhibits/{xid}',
      );
    });

    it('is never an event stream', () => {
      expect(resolveRoute('GET', `/api/sessions/${SID}/exhibits`)?.sse).toBe(false);
      expect(resolveRoute('GET', `/api/sessions/${SID}/exhibits/${XID}/export.md`)?.sse).toBe(
        false,
      );
    });
  });
  describe('calculation files (the C4 byte route)', () => {
    const PATH = '/api/calc-artifacts/content';
    const ref = (value: string): string => `?ref=${encodeURIComponent(value)}`;
    /**
     * A key shaped as the calc server writes one: its engine version is
     * `tblite-{v}/rdkit-{v}/scipy-{v}/{rev}`, so a real key carries `/` and `+`. The first pattern
     * here allowed only the alphabet a key looked written in and refused every real one.
     */
    const KEY =
      'xtb_opt@gfn2+xtb+xtb-6.7.1/tblite-0.4.0/rdkit-2025.03.4/scipy-1.15.2/a1b2c3d:abc:def';

    it('forwards one encoded `ref` naming `<calc_key>#<name>`, query and all', () => {
      const resolved = resolveRoute('GET', PATH, ref(`${KEY}#xtbopt.xyz`));
      expect(resolved?.path).toBe('/calc-artifacts/content');
      expect(resolved?.template).toBe('/calc-artifacts/content');
      expect(resolved?.sse).toBe(false);
      // The leading `?` is optional to the resolver, as the raw URL slice may or may not carry it.
      expect(resolveRoute('GET', PATH, ref(`${KEY}#hessian`).slice(1))).not.toBeNull();
      // A version with a build suffix and a name with a second dot are ordinary.
      expect(
        resolveRoute('GET', PATH, ref('crest@3.0.2+gfn2:aa:bb#crest_conformers.xyz')),
      ).not.toBeNull();
    });

    it('takes a real calc key — slashes, plusses, at-signs and colons — and refuses whitespace or a second `#`', () => {
      for (const key of [
        KEY,
        'xtb_opt@gfn2+xtb+xtb-6.7.1/tblite-0.4.0:abc:def',
        'crest@3.0.2:aa:bb',
        'k',
      ]) {
        expect(resolveRoute('GET', PATH, ref(`${key}#xtbopt.xyz`)), key).not.toBeNull();
      }
      for (const key of ['a b', 'a\tb', 'a\nb', 'a#b', '']) {
        expect(resolveRoute('GET', PATH, ref(`${key}#xtbopt.xyz`)), JSON.stringify(key)).toBeNull();
      }
    });

    it('is not whitelisted at all without exactly that query', () => {
      for (const search of [
        '',
        '?',
        ref('xtbopt.xyz'), // no calc key
        ref(`${KEY}#`), // no name
        ref(`${KEY}#..`), // a name that is only dots
        ref(`${KEY}#.`),
        ref(`${KEY}#../../etc/passwd`),
        ref(`${KEY}#a/b`),
        ref(`${KEY} #x`), // whitespace
        ref(`${KEY}#x#y`), // two fragments
        `${ref(`${KEY}#x`)}&ref=${encodeURIComponent(`${KEY}#y`)}`, // two refs
        `${ref(`${KEY}#x`)}&limit=5`, // a second key
        '?ref=%zz', // a malformed escape
        `?REF=${encodeURIComponent(`${KEY}#x`)}`,
      ]) {
        expect(resolveRoute('GET', PATH, search), search).toBeNull();
      }
    });

    it('takes GET only, and no path below it', () => {
      const ok = ref(`${KEY}#xtbopt.xyz`);
      expect(resolveRoute('POST', PATH, ok)).toBeNull();
      expect(resolveRoute('DELETE', PATH, ok)).toBeNull();
      expect(resolveRoute('GET', `${PATH}/x`, ok)).toBeNull();
      expect(resolveRoute('GET', '/api/calc-artifacts', ok)).toBeNull();
    });
  });
  describe('a job, read with the session that launched it', () => {
    const JOB_PATH = '/api/jobs/calc-compare_solvents-0123456789abcdef';

    it('forwards no query, or exactly one 32-hex `session_id`', () => {
      expect(resolveRoute('GET', JOB_PATH, '')?.path).toBe(
        '/jobs/calc-compare_solvents-0123456789abcdef',
      );
      expect(resolveRoute('GET', JOB_PATH, `?session_id=${SID}`)).not.toBeNull();
    });

    it('refuses anything else in the query, so the read cannot be widened', () => {
      for (const search of [
        '?session_id=',
        `?session_id=${SID.toUpperCase()}`,
        `?session_id=${SID}0`,
        `?session_id=${SID}&session_id=${SID}`,
        `?session_id=${SID}&limit=1`,
        '?session_id=..%2F..',
        '?session_id=%zz',
        '?limit=1',
      ]) {
        expect(resolveRoute('GET', JOB_PATH, search), search).toBeNull();
      }
      // The cancel takes no query and is not affected.
      expect(resolveRoute('DELETE', JOB_PATH)).not.toBeNull();
    });
  });
});

describe('the multi-project routes', () => {
  const PID = 'c'.repeat(32);

  it('forwards a project id only in the shape the service mints', () => {
    for (const bad of [
      '',
      'C'.repeat(32),
      'c'.repeat(31),
      'c'.repeat(33),
      '..',
      '%2e%2e',
      `${PID}/x`,
    ]) {
      expect(resolveRoute('PATCH', `/api/projects/${bad}`), bad).toBeNull();
      expect(resolveRoute('DELETE', `/api/projects/${bad}`), bad).toBeNull();
    }
  });

  it('refuses a method the route does not name', () => {
    // Unknown methods stay refused: nothing here is a wildcard.
    expect(resolveRoute('PUT', `/api/projects/${PID}`)).toBeNull();
    expect(resolveRoute('POST', `/api/projects/${PID}`)).toBeNull();
    expect(resolveRoute('GET', `/api/projects/${PID}`)).toBeNull();
    expect(resolveRoute('PUT', '/api/projects')).toBeNull();
    expect(resolveRoute('POST', '/api/activity')).toBeNull();
    expect(resolveRoute('POST', '/api/events')).toBeNull();
    expect(resolveRoute('DELETE', '/api/events')).toBeNull();
    expect(resolveRoute('PUT', `/api/sessions/${SID}`)).toBeNull();
    expect(resolveRoute('PATCH', '/api/sessions')).toBeNull();
    expect(resolveRoute('PATCH', `/api/sessions/${SID}/messages`)).toBeNull();
  });

  it('admits PATCH /sessions/{id} only for a session id', () => {
    expect(resolveRoute('PATCH', `/api/sessions/${'A'.repeat(32)}`)).toBeNull();
    expect(resolveRoute('PATCH', '/api/sessions/shared')).toBeNull();
    expect(resolveRoute('PATCH', '/api/sessions/..')).toBeNull();
  });

  it('validates ?since= as an ISO-8601 instant and nothing else', () => {
    const at = (search: string) => resolveRoute('GET', '/api/activity', search);
    expect(at('')).not.toBeNull();
    expect(at('?since=2026-11-05T10:20:30Z')).not.toBeNull();
    expect(at('?since=2026-11-05T10:20:30.123456%2B00:00')).not.toBeNull();
    expect(at('?since=2026-11-05T10:20:30.5-05:00')).not.toBeNull();
    for (const bad of [
      '?since=yesterday',
      '?since=1730802030000',
      '?since=2026-11-05',
      '?since=2026-11-05T10:20:30',
      '?since=2026-11-05T10:20:30Z&since=2026-11-05T10:20:30Z',
      '?since=2026-11-05T10:20:30Z&x=1',
      '?other=1',
      '?since=%E0%A4%A',
    ]) {
      expect(at(bad), bad).toBeNull();
    }
  });

  it('validates the events cursor as <event>-<seq>, and forwards no other key', () => {
    const at = (search: string) => resolveRoute('GET', '/api/events', search);
    expect(at('')).not.toBeNull();
    expect(at('?after=12-34')).not.toBeNull();
    for (const bad of [
      '?after=12',
      '?after=a-b',
      '?after=1-2-3',
      '?after=',
      '?x=1',
      '?after=1-2&after=3-4',
    ]) {
      expect(at(bad), bad).toBeNull();
    }
  });

  it('lists projects with include_archived only', () => {
    const at = (search: string) => resolveRoute('GET', '/api/projects', search);
    expect(at('?include_archived=true')).not.toBeNull();
    expect(at('?include_archived=false')).not.toBeNull();
    expect(at('?include_archived=1')).toBeNull();
    expect(at('?owner=someone')).toBeNull();
  });

  it.each([
    ['POST', '/api/projects'],
    ['PATCH', `/api/projects/${PID}`],
    ['DELETE', `/api/projects/${PID}`],
    ['PATCH', `/api/sessions/${SID}`],
  ])('takes %s %s with a body and no query, and refuses any', (method, path) => {
    expect(resolveRoute(method, path, ''), 'bare').not.toBeNull();
    expect(resolveRoute(method, path, '?'), 'empty query').not.toBeNull();
    for (const bad of ['?x=1', '?owner=someone', '?project=' + PID, '?include_archived=true']) {
      expect(resolveRoute(method, path, bad), bad).toBeNull();
    }
  });

  it('marks the page’s own reads as background and its two event streams as capped', () => {
    const at = (path: string) => resolveRoute('GET', path);
    expect(at('/api/events')).toMatchObject({ background: true, capped: true });
    expect(at('/api/activity')).toMatchObject({ background: true, capped: false });
    expect(at(`/api/sessions/${SID}/events`)).toMatchObject({ background: true, capped: true });
    // A held turn is the person being there, and so is any ordinary request.
    expect(resolveRoute('POST', `/api/sessions/${SID}/messages`)).toMatchObject({
      background: false,
      capped: false,
    });
    expect(at(`/api/sessions/${SID}/turn/stream`)).toMatchObject({ background: false });
    expect(at('/api/sessions')).toMatchObject({ background: false });
  });

  it('lists every read the page repeats on a timer, each one background or pollable', () => {
    // The page's periodic requests: if one is added, it is added here, and so decides whether it
    // renews the idle clock.
    const periodic: [string, 'background' | 'pollable'][] = [
      ['/api/events', 'background'],
      [`/api/sessions/${SID}/events`, 'background'],
      ['/api/activity', 'background'],
      [`/api/sessions/${SID}/queue`, 'pollable'],
      [`/api/jobs/${'a'.repeat(32)}`, 'pollable'],
    ];
    for (const [path, kind] of periodic) {
      const route = resolveRoute('GET', path);
      expect(route, path).not.toBeNull();
      expect(route?.background === true || route?.pollable === true, path).toBe(true);
      expect(route?.[kind], path).toBe(true);
    }
    // The routes people use by hand never opt out of the idle clock on their own.
    expect(resolveRoute('GET', '/api/sessions')).toMatchObject({
      background: false,
      pollable: false,
    });
  });

  it('pages sessions by cursor and by project, and refuses other keys', () => {
    const at = (search: string) => resolveRoute('GET', '/api/sessions', search);
    expect(at('')).not.toBeNull();
    expect(at(`?project=${PID}`)).not.toBeNull();
    expect(at('?after=MjAyNi0xMS0wNVQxMDoyMDozMCswMDowMHxhYWFh')).not.toBeNull();
    expect(at(`?project=${PID}&after=abc_-`)).not.toBeNull();
    for (const bad of [
      '?project=../x',
      '?project=ABC',
      `?project=${PID}&project=${PID}`,
      '?after=a%2Fb',
      '?after=a b',
      `?after=${'a'.repeat(201)}`,
      '?owner=x',
    ]) {
      expect(at(bad), bad).toBeNull();
    }
  });

  it('labels each route by its shape, so an id never becomes a series', () => {
    expect(resolveRoute('PATCH', `/api/projects/${PID}`)?.template).toBe('/projects/{id}');
    expect(resolveRoute('PATCH', `/api/sessions/${SID}`)?.template).toBe('/sessions/{id}');
    expect(resolveRoute('GET', '/api/events')?.template).toBe('/events');
  });
});

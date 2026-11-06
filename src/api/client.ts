/**
 * Non-streaming calls to the Chemclaw service, through the BFF.
 *
 * List routes (sessions, transcripts, jobs) fold a 404 into an empty result so an older service
 * yields a smaller app; note that a deleted route then looks like an empty list. Fetch routes (one
 * tool result, one note) do not: they are only called when the turn said the thing exists, so a 404
 * is a real fault.
 */

import { POLL_HEADER } from '../../shared/auth.ts';
import { config } from '../env.ts';
import { logger } from '../lib/logger.ts';
import type { AuthProvider } from '../auth/types.ts';
import type {
  DesignDiff,
  DesignListOut,
  DesignOut,
  DesignStatus,
  DesignSummary,
  ExperimentDesign,
  RevisionOut,
} from '../../shared/protocols.ts';
import type {
  AttachmentSummary,
  Authorship,
  CheckInOut,
  DecisionIn,
  Digest,
  DurableJobStatus,
  ExhibitIn,
  ExhibitRevisionIn,
  HealthzOut,
  JobRecordSummary,
  LocalSkillIn,
  LocalSkillOut,
  LocalSkillsOut,
  NoteRef,
  NoteView,
  OrgSkillIn,
  OrgSkillOut,
  OrgSkillRevertIn,
  OrgSkillsOut,
  OrgSkillVersion,
  OrgSkillVersionsOut,
  PendingAnswerIn,
  PendingPlan,
  PendingPlansOut,
  PendingRequest,
  PendingRequestsOut,
  PlanDecisionIn,
  PlanStatusOut,
  ProposalOut,
  ProposalsOut,
  QueuedMessageOut,
  RevisionIn,
  SessionIn,
  SessionMemberOut,
  SessionMembersOut,
  SessionOut,
  SessionQueueOut,
  SessionSummary,
  SharedSessionSummary,
  StatusIn,
  StoredToolResult,
  TranscriptMessage,
  TranscriptToolCall,
  TranscriptTurnStatus,
  TurnStopOut,
  WatchesOut,
} from '../../shared/wire.ts';
import {
  ApiError,
  CORRELATION_HEADER,
  StaleRevisionError,
  errorFromStatus,
  readFailure,
} from './errors.ts';
import type {
  ExhibitDiff,
  ExhibitHeader,
  ExhibitListOut,
  ExhibitRevision,
  ExhibitRevisionsOut,
  ExhibitSpec,
  ExhibitView,
  RawExhibitSpec,
  ExportFormat,
  ExhibitIndexOut,
} from '../../shared/exhibits.ts';
import { keys, queryClient } from './queryClient.ts';
import { CALC_ARTIFACT_REF } from '../../shared/exhibitConstants.ts';
import { SESSION_ID_RE } from '../../shared/events.ts';
import { CSRF_HEADER, CSRF_VALUE } from '../../shared/auth.ts';

/**
 * The artefact decoders (`shared/exhibits.ts`), loaded on the first artefact body rather than in
 * the first load, so deployments without artefacts never pay for the valibot schema.
 */
const exhibitDecoders = () => import('../../shared/exhibits.ts');

/**
 * How a request authenticates: a bare token getter, or an auth provider that can also recover from
 * a 401 (silent refresh or interactive redirect). `request` asks once, so every route gets the same
 * recovery.
 */
export type TokenGetter =
  (() => Promise<string | null>) | Pick<AuthProvider, 'getAccessToken' | 'handleUnauthorized'>;

/** The bearer for this request, from either accepted shape. */
export const tokenFrom = async (auth: TokenGetter): Promise<string | null> =>
  typeof auth === 'function' ? auth() : auth.getAccessToken();

/**
 * Ask the provider to recover from a 401. Only `true` means "a fresh token is available, retry
 * once"; a bare getter, a redirect in flight or a re-auth cooldown all give `false`.
 */
export const recoverFrom = async (auth: TokenGetter): Promise<boolean> =>
  typeof auth === 'function' ? false : auth.handleUnauthorized();

async function send(path: string, auth: TokenGetter, init: RequestInit): Promise<Response> {
  let token: string | null;
  try {
    token = await tokenFrom(auth);
  } catch (err) {
    // Token acquisition failed before any request was sent (e.g. a silent-refresh network error).
    // Surface it as an `ApiError` so callers do not mistake it for a detached stream.
    logger.warn('auth.token_acquisition_failed', {
      message: err instanceof Error ? err.message : String(err),
    });
    throw new ApiError(
      'token_unavailable',
      'Could not obtain a valid session token. Check your connection and try again.',
      undefined,
      { retryable: true },
    );
  }
  try {
    return await fetch(`${config.apiBase}${path}`, {
      ...init,
      // `no-store` by default: sessions, transcripts and lists are mutable and session-scoped.
      // Content-addressed routes opt out (`contentAddressed`).
      cache: init.cache ?? 'no-store',
      headers: {
        accept: 'application/json',
        // Answered by the BFF's cross-site check, never forwarded (`server/auth/csrf.ts`).
        [CSRF_HEADER]: CSRF_VALUE,
        ...(init.body && !(init.body instanceof FormData)
          ? { 'content-type': 'application/json' }
          : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ApiError('network', 'Could not reach the Chemclaw service.');
  }
}

/** A read the page repeats on a timer: the BFF then leaves the session's idle clock alone. */
interface PollOption {
  poll?: boolean;
}

const pollInit = (options: PollOption): RequestInit =>
  options.poll ? { headers: { [POLL_HEADER]: '1' } } : {};

async function request<T>(path: string, auth: TokenGetter, init: RequestInit = {}): Promise<T> {
  let res = await send(path, auth, init);
  // One retry, only on 401, only when the caller can recover; a second attempt would be a redirect
  // loop. Bodies here are strings, so re-sending is safe. `uploadAttachment` (XHR) carries its own
  // copy.
  if (res.status === 401 && (await recoverFrom(auth))) {
    res = await send(path, auth, init);
  }

  if (!res.ok) {
    // Read back rather than sent: the service issues the id and stamps it on its own log records,
    // so quoting it is what joins a banner a chemist screenshotted to one line in the logs.
    const failure = await readFailure(res);
    // The one refusal that carries a number the caller acts on, so it is raised as its own type
    // here — the body is consumed by `readFailure`, and nothing after this line can read it again.
    if (res.status === 409 && failure.code === 'stale_revision') {
      throw new StaleRevisionError(
        failure.headRevision ?? null,
        failure.detail || 'This artefact was revised after you opened it.',
        failure.correlationId,
      );
    }
    throw errorFromStatus(
      res.status,
      failure.detail,
      res.headers.get('retry-after'),
      failure.correlationId,
      failure.code,
      res.headers.get('x-budget-scope'),
      res.headers.get('x-chemclaw-stream-cap'),
    );
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/**
 * `request` for a listing whose continuation is the `X-Next-Cursor` header (`''` on the last page).
 * The body is cast here to the wire model so the contract check can read it.
 */
async function requestPage<T>(path: string, auth: TokenGetter): Promise<{ body: T; next: string }> {
  let res = await send(path, auth, {});
  // `recoverFrom` re-checks the session (and may start a sign-in), so listings must call it like
  // every other route.
  if (res.status === 401 && (await recoverFrom(auth))) {
    res = await send(path, auth, {});
  }
  if (!res.ok) {
    const failure = await readFailure(res);
    throw errorFromStatus(
      res.status,
      failure.detail,
      res.headers.get('retry-after'),
      failure.correlationId,
      failure.code,
      res.headers.get('x-budget-scope'),
      res.headers.get('x-chemclaw-stream-cap'),
    );
  }
  return { body: (await res.json()) as T, next: res.headers.get('x-next-cursor') ?? '' };
}

/**
 * `request` for a route whose URL changes whenever its bytes do: lets the browser cache the answer
 * (`default` instead of `no-store`). Sharing a read between components is react-query's job
 * (`queries.ts`, `IMMUTABLE`). The service sets no `Cache-Control` on these routes, so this gets
 * revalidation at best.
 */
function contentAddressed<T>(path: string, auth: TokenGetter): Promise<T> {
  return request<T>(path, auth, { cache: 'default' });
}

/**
 * Fold a 404 from a list route into `[]`, and log it: an empty sidebar and a service that predates
 * the route should not be indistinguishable to an operator.
 */
async function orEmpty<T>(route: string, load: () => Promise<T[]>): Promise<T[]> {
  try {
    return await load();
  } catch (err) {
    if (err instanceof ApiError && err.kind === 'session_not_found') {
      logger.warn('api.list_route_missing', { route });
      return [];
    }
    throw err;
  }
}

/*
 * ── Wire models ── Generated from the pinned core contract and aliased under the names callers
 * import from here (`shared/wire.ts`, `shared/protocols.ts`). This file declares none of them.
 */
export type {
  Authorship,
  AttachmentSummary,
  Digest,
  DurableJobStatus,
  JobRecordSummary,
  LocalSkillOut,
  LocalSkillsOut,
  NoteRef,
  NoteView,
  OrgSkillOut,
  OrgSkillsOut,
  OrgSkillVersion,
  OrgSkillVersionsOut,
  PendingPlan,
  PendingPlansOut,
  PendingRequest,
  PendingRequestsOut,
  PlanStatusOut,
  ProposalOut,
  ProposalsOut,
  QueuedMessageOut,
  SessionMemberOut,
  SessionMembersOut,
  SessionOut,
  SessionQueueOut,
  SessionSummary,
  SharedSessionSummary,
  StoredToolResult,
  TranscriptMessage,
  TranscriptToolCall,
  TranscriptTurnStatus,
};
export type { CheckInOut, DesignListOut, RevisionOut };

/** What the check-in section renders: the wire row as it arrives. */
export type CheckIn = CheckInOut;
export type PendingRequests = PendingRequestsOut;
export type PlanStatus = PlanStatusOut;
export type PendingPlans = PendingPlansOut;
export type BehaviourProposal = ProposalOut;
export type RevisionWritten = RevisionOut;

/** One skill a chemist keeps or the organisation publishes; one shape for both tiers. */
export type SkillDocument = LocalSkillOut | OrgSkillOut;

/**
 * One design at one revision plus its whole revision history — `DesignOut`, the service's flat
 * shape (`view.revision` is a number). Kept as the wire shape rather than translated.
 */
export type ProtocolView = DesignOut;

/** One page of `GET /sessions`, plus the cursor that continues it. */
export interface SessionPage {
  sessions: SessionSummary[];
  /**
   * `X-Next-Cursor`, or `''` on the last page. Following a cursor the service did not advertise is
   * a 422.
   */
  next: string;
}

/**
 * One page of the durable-run registry. The cursor is a `job_id`, advertised only when a further
 * row exists.
 */
export interface JobPage {
  jobs: JobRecordSummary[];
  /** `''` when this page is the whole answer. */
  next: string;
}

/**
 * POST one file to a session's attachment route with progress. XHR because `fetch` cannot report
 * upload progress. A function so `uploadAttachment` can call it again after a recovered 401.
 */
function upload(
  sessionId: string,
  file: File,
  token: string | null,
  options: { onProgress?: (fraction: number) => void; signal?: AbortSignal },
): Promise<AttachmentSummary> {
  const form = new FormData();
  form.append('file', file);

  return new Promise<AttachmentSummary>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${config.apiBase}/sessions/${encodeURIComponent(sessionId)}/attachments`);
    xhr.responseType = 'json';
    xhr.setRequestHeader('accept', 'application/json');
    xhr.setRequestHeader(CSRF_HEADER, CSRF_VALUE);
    if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`);

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) options.onProgress?.(e.loaded / e.total);
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.response as AttachmentSummary);
        return;
      }
      const body =
        typeof xhr.response === 'object' && xhr.response !== null
          ? (xhr.response as { detail?: unknown; correlation_id?: unknown })
          : {};
      // Read the correlation id back as `request` does, so upload failures join the service's logs.
      const correlationId =
        xhr.getResponseHeader(CORRELATION_HEADER)?.trim() ||
        (typeof body.correlation_id === 'string' ? body.correlation_id : '');
      reject(
        errorFromStatus(
          xhr.status,
          typeof body.detail === 'string' ? body.detail : undefined,
          xhr.getResponseHeader('retry-after'),
          correlationId,
        ),
      );
    };
    xhr.onerror = () => reject(new ApiError('network', 'Could not reach the Chemclaw service.'));
    xhr.onabort = () => reject(new ApiError('aborted', 'Upload cancelled.'));

    options.signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(form);
  });
}

export const api = {
  /**
   * Behaviour proposals waiting on this person. Not wrapped in `orEmpty`: the service answers 503
   * where proposals are disabled, which must not read as "nothing is waiting".
   */
  listProposals(getToken: TokenGetter, state = 'open'): Promise<BehaviourProposal[]> {
    return request<ProposalsOut>(`/proposals?state=${encodeURIComponent(state)}`, getToken).then(
      (page) => page.proposals ?? [],
    );
  },

  /**
   * Accept or decline one proposal, bound to the shown document by `content_hash`, so a superseded
   * proposal is not authorized by name.
   */
  decideProposal(
    getToken: TokenGetter,
    kind: string,
    name: string,
    contentHash: string,
    accepted: boolean,
    reason = '',
  ): Promise<ProposalOut> {
    return request<ProposalOut>(
      `/proposals/${encodeURIComponent(kind)}/${encodeURIComponent(name)}`,
      getToken,
      {
        method: 'POST',
        body: JSON.stringify({
          content_hash: contentHash,
          accepted,
          reason,
        } satisfies DecisionIn),
      },
    );
  },

  /** The names of the skills acting on this chemist's own turns. Throws on 503, for `listProposals`' reason. */
  listMySkills(getToken: TokenGetter): Promise<string[]> {
    return request<LocalSkillsOut>('/skills/mine', getToken).then((page) => page.skills ?? []);
  },

  /** One of this chemist's own skills, verbatim — the body a turn is actually given. */
  readMySkill(getToken: TokenGetter, name: string): Promise<SkillDocument> {
    return request<LocalSkillOut>(`/skills/mine/${encodeURIComponent(name)}`, getToken);
  },

  /** Stop one of this chemist's own skills acting. */
  forgetMySkill(getToken: TokenGetter, name: string): Promise<string[]> {
    return request<LocalSkillsOut>(`/skills/mine/${encodeURIComponent(name)}`, getToken, {
      method: 'DELETE',
    }).then((page) => page.skills ?? []);
  },

  /** This chemist's standing queries, and whether the deployment evaluates any of them. */
  listWatches(getToken: TokenGetter): Promise<WatchesOut> {
    return request<WatchesOut>('/watches', getToken);
  },

  /** Stop one of this chemist's standing queries. A 404 (already gone) throws. */
  async stopWatch(getToken: TokenGetter, watchId: number): Promise<void> {
    await request<void>(`/watches/${encodeURIComponent(String(watchId))}`, getToken, {
      method: 'DELETE',
    });
  },

  /** The names of the skills acting on every turn in this deployment. Open to any caller. */
  listOrgSkills(getToken: TokenGetter): Promise<string[]> {
    return request<OrgSkillsOut>('/skills/org', getToken).then((page) => page.skills ?? []);
  },

  /** One organisation skill, verbatim. */
  readOrgSkill(getToken: TokenGetter, name: string): Promise<SkillDocument> {
    return request<OrgSkillOut>(`/skills/org/${encodeURIComponent(name)}`, getToken);
  },

  /**
   * Every body ever activated under this name, newest first; readable by everyone because this tier
   * acts on everyone.
   */
  listOrgSkillVersions(getToken: TokenGetter, name: string): Promise<OrgSkillVersion[]> {
    return request<OrgSkillVersionsOut>(
      `/skills/org/${encodeURIComponent(name)}/versions`,
      getToken,
    ).then((page) => page.versions ?? []);
  },

  /**
   * Keep one skill for yourself, replacing any earlier version of that name (from its frontmatter).
   * The service's 409 (reserved name or row cap) and 422 (not a valid `SKILL.md`) messages are
   * surfaced as-is.
   */
  saveMySkill(getToken: TokenGetter, body: string): Promise<SkillDocument> {
    return request<LocalSkillOut>('/skills/mine', getToken, {
      method: 'POST',
      body: JSON.stringify({ body } satisfies LocalSkillIn),
    });
  },

  /** Publish one skill to the whole deployment. 403 without the privileged role. */
  publishOrgSkill(getToken: TokenGetter, body: string): Promise<SkillDocument> {
    return request<OrgSkillOut>('/skills/org', getToken, {
      method: 'POST',
      body: JSON.stringify({ body } satisfies OrgSkillIn),
    });
  },

  /** Make a body this tier already holds active again; a hash it does not hold is a 404. */
  revertOrgSkill(getToken: TokenGetter, name: string, contentHash: string): Promise<SkillDocument> {
    return request<OrgSkillOut>(`/skills/org/${encodeURIComponent(name)}/revert`, getToken, {
      method: 'POST',
      body: JSON.stringify({ content_hash: contentHash } satisfies OrgSkillRevertIn),
    });
  },

  /** Stop one organisation skill acting, keeping its history. 403 without the privileged role. */
  retireOrgSkill(getToken: TokenGetter, name: string): Promise<string[]> {
    return request<OrgSkillsOut>(`/skills/org/${encodeURIComponent(name)}`, getToken, {
      method: 'DELETE',
    }).then((page) => page.skills ?? []);
  },
  async health(): Promise<boolean> {
    try {
      await request<HealthzOut>('/healthz', async () => null);
      return true;
    } catch {
      return false;
    }
  },

  /**
   * Mint a backend session, optionally on a named agent profile (a name the service does not know
   * is a 400).
   */
  createSession(getToken: TokenGetter, profile?: string): Promise<SessionOut> {
    return request<SessionOut>('/sessions', getToken, {
      method: 'POST',
      // Omitted rather than sent as null when there is no profile: the service's `SessionIn` is
      // optional in full, and an explicit null is a different thing from an absent field.
      ...(profile ? { body: JSON.stringify({ profile } satisfies SessionIn) } : {}),
    });
  },

  /** The profiles this deployment offers. Degrades to `[]`, which the picker reads as "do not
   *  offer a choice" — a service without the route has exactly one profile. */
  listProfiles(getToken: TokenGetter): Promise<string[]> {
    return orEmpty('/profiles', () => request<string[]>('/profiles', getToken));
  },

  /** The caller's sessions. Returns `[]` if the backend predates this endpoint (404) or has
   *  nothing durable to list, so the sidebar simply stays local-only. */
  listSessions(getToken: TokenGetter): Promise<SessionSummary[]> {
    return orEmpty('/sessions', () => request<SessionSummary[]>('/sessions', getToken));
  },

  /**
   * One page of sessions with the next cursor. Separate from `listSessions` (which folds 404 to
   * `[]`) so "no more pages" and "no such route" stay distinguishable.
   */
  async pageSessions(
    getToken: TokenGetter,
    after?: string,
    /** Only the conversations this person filed in this project of theirs (shared ones included). */
    project?: string,
  ): Promise<SessionPage> {
    const params = new URLSearchParams();
    if (after) params.set('after', after);
    if (project) params.set('project', project);
    const query = params.size > 0 ? `?${params.toString()}` : '';
    try {
      // Through `requestPage` so the first authenticated call on boot can trigger sign-in.
      const page = await requestPage<SessionSummary[]>(`/sessions${query}`, getToken);
      return { sessions: page.body, next: page.next };
    } catch (err) {
      // For the plain listing a 404 means the route is missing. For a project's it names a project
      // that is not this person's (deleted elsewhere): also an empty page, but not a missing route.
      if (err instanceof ApiError && err.kind === 'session_not_found') {
        logger.warn('api.list_route_missing', {
          route: '/sessions',
          ...(project ? { project } : {}),
        });
        return { sessions: [], next: '' };
      }
      throw err;
    }
  },

  /**
   * Stop the session's running turn; closing the stream only detaches. `false` when there was
   * nothing to stop (finished in the race, or an older service).
   *
   * `keepalive` is for a `pagehide` caller (requests are capped at 64 KiB and share a budget with
   * the log sink). `reason: 'unload'` lets the service defer the stop and cancel it if a reload
   * reattaches; older services ignore it and stop at once.
   */
  async stopTurn(
    sessionId: string,
    getToken: TokenGetter,
    options: { keepalive?: boolean; reason?: 'unload' } = {},
  ): Promise<boolean> {
    const reason = options.reason ? `?reason=${encodeURIComponent(options.reason)}` : '';
    try {
      await request<TurnStopOut>(
        `/sessions/${encodeURIComponent(sessionId)}/turn/stop${reason}`,
        getToken,
        {
          method: 'POST',
          ...(options.keepalive ? { keepalive: true } : {}),
        },
      );
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.kind === 'session_not_found') return false;
      throw err;
    }
  },

  /**
   * Withdraw this person's queued message from a shared conversation (`DELETE
   * /sessions/{id}/queue/{ticket}`). Not `stopTurn`: the running turn is somebody else's. `false`
   * on 404 — it already started or was withdrawn; the caller then falls back to stopping.
   */
  async withdrawQueued(
    sessionId: string,
    ticket: number,
    getToken: TokenGetter,
    options: { keepalive?: boolean } = {},
  ): Promise<boolean> {
    try {
      await request<void>(
        `/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(String(ticket))}`,
        getToken,
        {
          method: 'DELETE',
          ...(options.keepalive ? { keepalive: true } : {}),
        },
      );
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.kind === 'session_not_found') return false;
      throw err;
    }
  },

  /**
   * A shared session's line — `GET /sessions/{id}/queue`. `null` on 404 (older service or no longer
   * a member): the caller stops polling without a banner.
   */
  async getQueue(
    sessionId: string,
    getToken: TokenGetter,
    options: PollOption = {},
  ): Promise<SessionQueueOut | null> {
    try {
      return await request<SessionQueueOut>(
        `/sessions/${encodeURIComponent(sessionId)}/queue`,
        getToken,
        pollInit(options),
      );
    } catch (err) {
      if (err instanceof ApiError && err.kind === 'session_not_found') return null;
      throw err;
    }
  },

  /** A session's transcript. Same graceful degradation as `listSessions`: a backend without this
   *  route, or a session whose history is gone, yields an empty transcript rather than an error. */
  getMessages(sessionId: string, getToken: TokenGetter): Promise<TranscriptMessage[]> {
    return orEmpty('/sessions/{id}/messages', () =>
      request<TranscriptMessage[]>(`/sessions/${encodeURIComponent(sessionId)}/messages`, getToken),
    );
  },

  /**
   * Upload a working file with progress and cancel; adds the one-shot 401 recovery around `upload`.
   */
  async uploadAttachment(
    sessionId: string,
    file: File,
    auth: TokenGetter,
    options: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
  ): Promise<AttachmentSummary> {
    try {
      return await upload(sessionId, file, await tokenFrom(auth), options);
    } catch (err) {
      if (err instanceof ApiError && err.kind === 'unauthorized' && (await recoverFrom(auth))) {
        return upload(sessionId, file, await tokenFrom(auth), options);
      }
      throw err;
    }
  },

  /**
   * The full text of one tool result, fetched only on demand. Not swallowed: it is only called when
   * the turn carried a `result_ref`.
   */
  getToolResult(sessionId: string, ref: string, getToken: TokenGetter): Promise<StoredToolResult> {
    return contentAddressed<StoredToolResult>(
      `/sessions/${encodeURIComponent(sessionId)}/tool-results/${encodeURIComponent(ref)}`,
      getToken,
    );
  },

  /**
   * One knowledge note with its neighbourhood (`hops` clamped upstream; 1 = direct links). The id
   * is encoded: note slugs may contain path-significant characters.
   */
  getNote(noteId: string, getToken: TokenGetter, hops = 1): Promise<NoteView> {
    return contentAddressed<NoteView>(
      `/notes/${encodeURIComponent(noteId)}?hops=${encodeURIComponent(String(hops))}`,
      getToken,
    );
  },

  /**
   * Delete one conversation on the service (transcript, checkpoints, attachments). A 404 counts as
   * success: the service answers 404 for unknown and not-yours alike. Every other failure is
   * reported.
   */
  async deleteSession(sessionId: string, getToken: TokenGetter): Promise<void> {
    try {
      await request<void>(`/sessions/${encodeURIComponent(sessionId)}`, getToken, {
        method: 'DELETE',
      });
    } catch (err) {
      if (err instanceof ApiError && err.kind === 'session_not_found') return;
      throw err;
    }
  },

  /**
   * Branch this conversation onto a new session carrying its history. Refusals: 409 turn in flight,
   * 501 no durable session store, 404 unknown or not yours.
   */
  forkSession(sessionId: string, getToken: TokenGetter): Promise<SessionOut> {
    return request<SessionOut>(`/sessions/${encodeURIComponent(sessionId)}/fork`, getToken, {
      method: 'POST',
    });
  },

  /**
   * Who is in a session. Not swallowed: a 404 means removed or an older service, and the panel says
   * it could not tell.
   */
  listMembers(sessionId: string, getToken: TokenGetter): Promise<SessionMembersOut> {
    return request<SessionMembersOut>(
      `/sessions/${encodeURIComponent(sessionId)}/members`,
      getToken,
    );
  },

  /**
   * Let `actor` into this session (owner only). Refusals keep the service's sentence: 403 not
   * owner, 409 owner named themself, 422 blank id. A repeat is a 204.
   */
  async addMember(sessionId: string, actor: string, getToken: TokenGetter): Promise<void> {
    await request<void>(
      `/sessions/${encodeURIComponent(sessionId)}/members/${encodeURIComponent(actor)}`,
      getToken,
      { method: 'PUT' },
    );
  },

  /** Remove `actor` (owner) or leave (own id). 404 "not a member" stays an error. */
  async removeMember(sessionId: string, actor: string, getToken: TokenGetter): Promise<void> {
    await request<void>(
      `/sessions/${encodeURIComponent(sessionId)}/members/${encodeURIComponent(actor)}`,
      getToken,
      { method: 'DELETE' },
    );
  },

  /** Sessions others own that the caller was let into, newest first; 404 folds to `[]`. */
  listSharedSessions(getToken: TokenGetter): Promise<SharedSessionSummary[]> {
    return orEmpty('/sessions/shared', () =>
      request<SharedSessionSummary[]>('/sessions/shared', getToken),
    );
  },

  /**
   * Claim the standing-query digests for this chemist. The read is destructive (claimed rows are
   * never re-delivered), so the caller persists the result immediately; it is read once at boot.
   * Losing one loses a notification, not knowledge. 404 folds to `[]`.
   */
  listDigests(getToken: TokenGetter): Promise<Digest[]> {
    return orEmpty('/digests', () => request<Digest[]>('/digests', getToken));
  },

  /**
   * Claim the check-in mailbox (destructive, like `listDigests`), reporting which emptiness
   * happened: `'absent'` on a 404 rather than `[]`, because the section says "nothing of yours is
   * blocked". A deployment with the sweep off also answers `200 []`, which is not detectable here.
   */
  async listCheckIns(getToken: TokenGetter): Promise<CheckIn[] | 'absent'> {
    try {
      return await request<CheckInOut[]>('/check-ins', getToken);
    } catch (err) {
      if (err instanceof ApiError && err.kind === 'session_not_found') {
        logger.warn('api.list_route_missing', { route: '/check-ins' });
        return 'absent';
      }
      throw err;
    }
  },

  /**
   * Questions waiting on this chemist to answer, across conversations, filtered by the service to
   * what the caller may answer. Not swallowed: "nothing waiting" and "could not ask" must differ.
   */
  listPendingRequests(getToken: TokenGetter): Promise<PendingRequestsOut> {
    return request<PendingRequestsOut>('/pending', getToken);
  },

  /**
   * Answer one held-open question. Refusals: 404 unknown, 403 not routed to you, 409 already
   * decided (surfaced to the reader), 503 broker did not take it.
   */
  answerPendingRequest(
    requestId: string,
    payload: Record<string, unknown>,
    getToken: TokenGetter,
  ): Promise<void> {
    return request<void>(`/pending/${encodeURIComponent(requestId)}/answer`, getToken, {
      method: 'POST',
      body: JSON.stringify({ payload } satisfies PendingAnswerIn),
    });
  },

  /** The durable-run registry, not scoped to the caller. `text` searches the recorded rationale. */
  async listJobs(
    getToken: TokenGetter,
    options: { text?: string; connector?: string } = {},
  ): Promise<JobRecordSummary[]> {
    const query = new URLSearchParams();
    if (options.text) query.set('text', options.text);
    if (options.connector) query.set('connector', options.connector);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return orEmpty('/jobs', () => request<JobRecordSummary[]>(`/jobs${suffix}`, getToken));
  },

  /**
   * One page of durable runs with the `X-Next-Cursor` cursor; needed because the search is capped
   * (`job_record_search_limit`).
   */
  async pageJobs(
    getToken: TokenGetter,
    options: { text?: string; connector?: string; after?: string } = {},
  ): Promise<JobPage> {
    const query = new URLSearchParams();
    if (options.text) query.set('text', options.text);
    if (options.connector) query.set('connector', options.connector);
    if (options.after) query.set('after', options.after);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    try {
      const page = await requestPage<JobRecordSummary[]>(`/jobs${suffix}`, getToken);
      return { jobs: page.body, next: page.next };
    } catch (err) {
      // An older service without the route answers an empty page, as `listJobs` does.
      if (err instanceof ApiError && err.kind === 'session_not_found') {
        logger.warn('api.list_route_missing', { route: '/jobs' });
        return { jobs: [], next: '' };
      }
      throw err;
    }
  },

  /**
   * One run's status from the registry. `sessionId` is the card's conversation: the service returns
   * a result's `exhibit_id` only to a caller naming the run's origin session. Only a session id is
   * ever sent; the BFF refuses other queries.
   */
  getJob(
    jobId: string,
    getToken: TokenGetter,
    sessionId?: string,
    options: PollOption = {},
  ): Promise<DurableJobStatus> {
    const suffix =
      sessionId && SESSION_ID_RE.test(sessionId)
        ? `?session_id=${encodeURIComponent(sessionId)}`
        : '';
    return request<DurableJobStatus>(
      `/jobs/${encodeURIComponent(jobId)}${suffix}`,
      getToken,
      pollInit(options),
    );
  },

  /**
   * Request cancellation of a running job (202): a workflow past its last cancellation point still
   * finishes, so do not tell the chemist it stopped.
   */
  cancelJob(jobId: string, getToken: TokenGetter): Promise<void> {
    return request<void>(`/jobs/${encodeURIComponent(jobId)}`, getToken, { method: 'DELETE' });
  },

  /** The plan a session is proposing, read for the hash that binds a decision to it. */
  getPlan(sessionId: string, getToken: TokenGetter): Promise<PlanStatusOut> {
    return request<PlanStatusOut>(`/sessions/${encodeURIComponent(sessionId)}/plan`, getToken);
  },

  /**
   * Every undecided plan of the caller's. Not folded to `[]`: a failure must let the screen say it
   * could not ask.
   */
  listPendingPlans(getToken: TokenGetter): Promise<PendingPlansOut> {
    return request<PendingPlansOut>('/plans/pending', getToken);
  },

  /**
   * Approve or reject a plan, bound to the exact plan shown by `planHash`. A 409 here means the
   * plan moved and is re-kinded, since 409 on the message route means a turn is running.
   */
  async decidePlan(
    sessionId: string,
    approved: boolean,
    planHash: string,
    getToken: TokenGetter,
  ): Promise<void> {
    try {
      await request<void>(`/sessions/${encodeURIComponent(sessionId)}/plan/decision`, getToken, {
        method: 'POST',
        body: JSON.stringify({ approved, plan_hash: planHash } satisfies PlanDecisionIn),
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        throw new ApiError('plan_changed', err.message, 409);
      }
      throw err;
    } finally {
      // Invalidate the inbox after the write settles, never before (an early refetch could cache
      // the still-pending plan). Not awaited: the caller waits on the decision only.
      void queryClient.invalidateQueries({ queryKey: keys.pendingPlans });
    }
  },

  /**
   * Experiment designs, newest activity first. Unwrapped inside `orEmpty` so a 404 folds to an
   * empty list.
   */
  async listProtocols(
    getToken: TokenGetter,
    options: { status?: DesignStatus; project?: string; limit?: number } = {},
  ): Promise<DesignSummary[]> {
    const query = new URLSearchParams();
    if (options.status) query.set('status', options.status);
    if (options.project) query.set('project', options.project);
    // Floored to an integer: the service validates it, but a fractional or `NaN` limit is a bug on
    // this side and sending it would get a 422 back describing the wrong problem.
    if (options.limit !== undefined && Number.isFinite(options.limit)) {
      query.set('limit', String(Math.trunc(options.limit)));
    }
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return orEmpty('/protocols', async () => {
      const body = await request<DesignListOut>(`/protocols${suffix}`, getToken);
      return body.designs;
    });
  },

  /** One design at its head or a given revision. Not swallowed: opened from a row that exists. */
  getProtocol(designId: string, getToken: TokenGetter, revision?: number): Promise<ProtocolView> {
    // Coerced rather than interpolated: `revision` reaches this from a URL and from a history row,
    // and the BFF forwards the query string untouched, so this is where it stops being arbitrary.
    const suffix =
      revision !== undefined && Number.isFinite(revision)
        ? `?revision=${encodeURIComponent(String(Math.trunc(revision)))}`
        : '';
    return request<DesignOut>(`/protocols/${encodeURIComponent(designId)}${suffix}`, getToken);
  },

  /**
   * Write a new revision of a design against `parentRevision`, never defaulted to the current head,
   * so a save cannot silently overwrite someone else's revision. A 409 is re-kinded to
   * `revision_conflict`.
   */
  async putProtocolRevision(
    designId: string,
    document: ExperimentDesign,
    parentRevision: number,
    changeNote: string,
    getToken: TokenGetter,
  ): Promise<RevisionOut> {
    try {
      return await request<RevisionOut>(
        `/protocols/${encodeURIComponent(designId)}/revisions`,
        getToken,
        {
          method: 'POST',
          body: JSON.stringify({
            document,
            parent_revision: parentRevision,
            change_note: changeNote,
          } satisfies RevisionIn),
        },
      );
    } catch (err) {
      // Carry the correlation id across the re-kind so the banner keeps its reference. `retryable`
      // follows from the kind.
      if (err instanceof ApiError && err.status === 409) {
        throw new ApiError('revision_conflict', err.message, 409, {
          correlationId: err.correlationId,
        });
      }
      throw err;
    }
  },

  /** What changed between two revisions. Opened by a click, so nothing is swallowed. */
  getProtocolDiff(
    designId: string,
    from: number,
    to: number,
    getToken: TokenGetter,
  ): Promise<DesignDiff> {
    // The route binds `from_revision`/`to_revision`; FastAPI silently ignores unknown parameters.
    const query = new URLSearchParams({
      from_revision: String(Math.trunc(from)),
      to_revision: String(Math.trunc(to)),
    });
    return request<DesignDiff>(
      `/protocols/${encodeURIComponent(designId)}/diff?${query.toString()}`,
      getToken,
    );
  },

  /**
   * Move a design's status (204), with a reason. `expectedRevision` (the revision on screen) and
   * `expectedStatus` (the badge on screen) are compare-and-set guards: the service refuses a stale
   * revision with 409 and a stale status with `status_conflict`. The `catch` handles older services
   * whose 409 carries no code.
   */
  async setProtocolStatus(
    designId: string,
    status: DesignStatus,
    expectedRevision: number,
    expectedStatus: DesignStatus,
    reason: string,
    getToken: TokenGetter,
  ): Promise<void> {
    try {
      await request<void>(`/protocols/${encodeURIComponent(designId)}/status`, getToken, {
        method: 'POST',
        body: JSON.stringify({
          status,
          expected_revision: expectedRevision,
          expected_status: expectedStatus,
          reason,
        } satisfies StatusIn),
      });
    } catch (err) {
      // Keep the correlation id across the re-kind, as in `putProtocolRevision`.
      if (err instanceof ApiError && err.status === 409 && err.kind === 'turn_in_flight') {
        throw new ApiError('revision_conflict', err.message, 409, {
          correlationId: err.correlationId,
        });
      }
      throw err;
    }
  },

  /*
   * ── Artefacts ── The service's `exhibit` routes. Each body is cast to the contract's model name
   * and then decoded (`shared/exhibits.ts`, whose fields `tests/pinnedContract.test.ts` holds
   * against the document), so a malformed spec becomes a message rather than a `TypeError`.
   */

  /**
   * One session's artefacts and whether this deployment has them. A 404 folds to `enabled: false`
   * (logged), not an empty enabled list.
   */
  async listExhibits(sessionId: string, getToken: TokenGetter): Promise<ExhibitListOut> {
    try {
      const body = await request<ExhibitListOut>(
        `/sessions/${encodeURIComponent(sessionId)}/exhibits`,
        getToken,
      );
      return (await exhibitDecoders()).decodeExhibitList(body);
    } catch (err) {
      // Only a route that is not there reads as "artefacts off": the BFF's own refusal, or a
      // service without the route. A session that is gone, or one the reader was removed from, is
      // a real failure and is said as one.
      if (err instanceof ApiError && err.kind === 'session_not_found' && routeAbsent(err)) {
        logger.warn('api.list_route_missing', { route: '/sessions/{id}/exhibits' });
        return { enabled: false, html_enabled: false, exhibits: [] };
      }
      throw err;
    }
  },

  /** One artefact at its head or a given revision (`0`/absent = head). Not swallowed. */
  async getExhibit(
    sessionId: string,
    exhibitId: string,
    getToken: TokenGetter,
    revision?: number,
  ): Promise<ExhibitView> {
    // Coerced rather than interpolated, for `getProtocol`'s reason: the number reaches this from a
    // picker and from a stream frame, and the BFF forwards the query string untouched.
    const suffix =
      revision !== undefined && Number.isFinite(revision) && revision > 0
        ? `?revision=${encodeURIComponent(String(Math.trunc(revision)))}`
        : '';
    const body = await request<ExhibitView>(
      `/sessions/${encodeURIComponent(sessionId)}/exhibits/${encodeURIComponent(exhibitId)}${suffix}`,
      getToken,
    );
    return (await exhibitDecoders()).decodeExhibitView(body);
  },

  /** Every revision of one artefact, ascending — what the revision picker lists. */
  async listExhibitRevisions(
    sessionId: string,
    exhibitId: string,
    getToken: TokenGetter,
  ): Promise<ExhibitRevision[]> {
    const body = await request<ExhibitRevisionsOut>(
      `/sessions/${encodeURIComponent(sessionId)}/exhibits/${encodeURIComponent(exhibitId)}/revisions`,
      getToken,
    );
    return (await exhibitDecoders()).decodeExhibitRevisions(body).revisions;
  },

  /**
   * What changed between two revisions, in `DesignDiff`'s shape for `RevisionDiff`. Parameter
   * spelling `from`/`to` is pinned by the contract test.
   */
  async getExhibitDiff(
    sessionId: string,
    exhibitId: string,
    from: number,
    to: number,
    getToken: TokenGetter,
  ): Promise<ExhibitDiff> {
    const query = new URLSearchParams({
      from: String(Math.trunc(from)),
      to: String(Math.trunc(to)),
    });
    const body = await request<ExhibitDiff>(
      `/sessions/${encodeURIComponent(sessionId)}/exhibits/${encodeURIComponent(exhibitId)}/diff?${query.toString()}`,
      getToken,
    );
    return (await exhibitDecoders()).decodeExhibitDiff(body);
  },

  /**
   * Write a chemist's revision of an artefact against `parentRevision` (never defaulted to the
   * head). A 409 raises `StaleRevisionError` carrying the head. `title` is sent only when it
   * changes.
   */
  async postExhibitRevision(
    sessionId: string,
    exhibitId: string,
    edit: { parentRevision: number; spec: RawExhibitSpec; changeNote: string; title?: string },
    getToken: TokenGetter,
  ): Promise<ExhibitView> {
    let body: ExhibitView;
    try {
      // The URL written out whole at the call, because the contract check reads the route off the
      // literal — a path held in a variable is a request it cannot see.
      body = await request<ExhibitView>(
        `/sessions/${encodeURIComponent(sessionId)}/exhibits/${encodeURIComponent(exhibitId)}/revisions`,
        getToken,
        {
          method: 'POST',
          // `title: undefined` is dropped by `JSON.stringify`, which is exactly "keep the title".
          body: JSON.stringify({
            parent_revision: edit.parentRevision,
            spec: edit.spec,
            change_note: edit.changeNote,
            title: edit.title,
          } satisfies ExhibitRevisionIn),
        },
      );
    } catch (err) {
      // On this route every 409 means the artefact moved: one without the `stale_revision` code
      // (a proxy, an older service) still gets the rebase prompt, which re-reads the head, rather
      // than "a turn is already running".
      if (err instanceof ApiError && err.status === 409 && !(err instanceof StaleRevisionError)) {
        throw new StaleRevisionError(
          null,
          'This artefact was revised after you opened it.',
          err.correlationId,
        );
      }
      throw asInvalidSpec(err);
    }
    return (await exhibitDecoders()).decodeExhibitView(body);
  },

  /**
   * Delete an artefact and every revision of it: the session's owner or its creator. A 403 names
   * that rule; a 404 means it is already gone, which the caller treats as done.
   */
  async deleteExhibit(sessionId: string, exhibitId: string, getToken: TokenGetter): Promise<void> {
    // The URL written out whole at the call, for the contract check (see `postExhibitRevision`).
    await request<void>(
      `/sessions/${encodeURIComponent(sessionId)}/exhibits/${encodeURIComponent(exhibitId)}`,
      getToken,
      { method: 'DELETE' },
    );
  },

  /**
   * Create a chemist's own artefact — today a pinned tool result (`kind: "result"`), which the
   * service checks the session holds. A 409 `exhibit_limit` has its own error kind.
   */
  async createExhibit(
    sessionId: string,
    exhibit: { kind: ExhibitIn['kind']; title: string; spec: ExhibitSpec },
    getToken: TokenGetter,
  ): Promise<ExhibitView> {
    const body = await request<ExhibitView>(
      `/sessions/${encodeURIComponent(sessionId)}/exhibits`,
      getToken,
      {
        method: 'POST',
        body: JSON.stringify({
          kind: exhibit.kind,
          title: exhibit.title,
          spec: exhibit.spec,
        } satisfies ExhibitIn),
      },
    ).catch((err: unknown) => {
      throw asInvalidSpec(err);
    });
    return (await exhibitDecoders()).decodeExhibitView(body);
  },

  /** Every artefact of the caller's across sessions; 404 folds to `[]`. */
  listMyExhibits(getToken: TokenGetter, limit = 50): Promise<ExhibitHeader[]> {
    const query = new URLSearchParams({ limit: String(Math.trunc(limit)) });
    return orEmpty('/exhibits', async () => {
      const body = await request<ExhibitIndexOut>(`/exhibits?${query.toString()}`, getToken);
      return (await exhibitDecoders()).decodeMyExhibits(body).exhibits;
    });
  },

  /**
   * Download one artefact in a service-rendered format. Fetched, not linked, because the BFF
   * forwards a bearer header, not a cookie. The filename comes from `Content-Disposition`.
   */
  async exportExhibit(
    sessionId: string,
    exhibitId: string,
    format: ExportFormat,
    getToken: TokenGetter,
    revision?: number,
  ): Promise<{ blob: Blob; filename: string }> {
    const suffix =
      revision !== undefined && Number.isFinite(revision) && revision > 0
        ? `?revision=${encodeURIComponent(String(Math.trunc(revision)))}`
        : '';
    // Written out whole at the one `send`, for the contract check (see `postExhibitRevision`).
    const fetchFile = (): Promise<Response> =>
      send(
        `/sessions/${encodeURIComponent(sessionId)}/exhibits/${encodeURIComponent(exhibitId)}/export.${encodeURIComponent(format)}${suffix}`,
        getToken,
        { headers: { accept: '*/*' } },
      );
    let res = await fetchFile();
    if (res.status === 401 && (await recoverFrom(getToken))) res = await fetchFile();
    if (!res.ok) {
      const failure = await readFailure(res);
      throw errorFromStatus(
        res.status,
        failure.detail,
        res.headers.get('retry-after'),
        failure.correlationId,
        failure.code,
      );
    }
    return {
      blob: await res.blob(),
      filename: filenameFrom(res.headers.get('content-disposition'), `${exhibitId}.${format}`),
    };
  },

  /**
   * One calculation by-product's bytes — `GET /calc-artifacts/content?ref=<calc_key>#<name>`. Not
   * session-scoped (the calc cache is shared). The ref is one query parameter encoded whole; the
   * BFF validates it against `CALC_ARTIFACT_REF`. Fetched, not linked, for the bearer header. A 404
   * means evicted and a 413 means over the deployment's download cap.
   */
  async getCalcArtifact(
    ref: string,
    getToken: TokenGetter,
  ): Promise<{ blob: Blob; filename: string; mediaType: string }> {
    // A ref the BFF would refuse is never asked about: its 404 would otherwise read as the calc
    // store having reclaimed a file that was never a file at all.
    if (!CALC_ARTIFACT_REF.test(ref)) throw errorFromStatus(404, NOT_A_CALC_REF);
    // Written out whole at the one `send`, for the contract check (see `postExhibitRevision`).
    const fetchFile = (): Promise<Response> =>
      send(`/calc-artifacts/content?ref=${encodeURIComponent(ref)}`, getToken, {
        headers: { accept: '*/*' },
      });
    let res = await fetchFile();
    if (res.status === 401 && (await recoverFrom(getToken))) res = await fetchFile();
    if (!res.ok) {
      const failure = await readFailure(res);
      // The BFF's own refusal is a bare `{"detail": "not found"}` (`server/app.ts`); only the
      // service's 404 means the file was evicted.
      const sentence =
        res.status === 404 && failure.detail === BFF_NOT_FOUND
          ? NOT_A_CALC_REF
          : res.status === 404
            ? 'That calculation file is no longer stored. By-products are reclaimed over time; re-running the calculation stores it again.'
            : res.status === 413
              ? 'That calculation file is larger than this deployment will send to a browser.'
              : failure.detail;
      throw errorFromStatus(
        res.status,
        sentence,
        res.headers.get('retry-after'),
        failure.correlationId,
        failure.code,
      );
    }
    const name = ref.slice(ref.lastIndexOf('#') + 1) || 'calculation-file';
    return {
      blob: await res.blob(),
      filename: filenameFrom(res.headers.get('content-disposition'), name),
      mediaType: res.headers.get('content-type') ?? 'application/octet-stream',
    };
  },
};

/** The BFF's body for a request it refuses to forward (`server/app.ts`), verbatim. */
const BFF_NOT_FOUND = 'not found';

/**
 * Whether a 404 says the route is not there — the BFF's refusal, or a framework's bare "Not Found"
 * from a service that predates it — rather than that the thing asked about is gone.
 */
const routeAbsent = (err: ApiError): boolean => err.message.trim().toLowerCase() === BFF_NOT_FOUND;

/** A 422 from an artefact write is about the artefact, not a message's length. */
function asInvalidSpec(err: unknown): unknown {
  return err instanceof ApiError && err.status === 422 && err.kind !== 'invalid_spec'
    ? new ApiError(
        'invalid_spec',
        err.message || 'The service refused this artefact as written.',
        422,
        { correlationId: err.correlationId },
      )
    : err;
}

/**
 * What a saved file's name may not hold: control characters (a NUL or a newline is a different file
 * on some systems) and bidirectional overrides, which make `report‮txt.html` display as
 * `reportlmth.txt`.
 */
// Control characters are exactly what this pattern is for.
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME = /[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g;

/** A file name a chemist can trust: no path, no hidden or invisible parts, of a sane length. */
export function safeFileName(name: string, fallback: string): string {
  const safe = name
    .replace(UNSAFE_NAME, '')
    .replace(/[\\/]/g, '_')
    .trim()
    // A leading dot hides the file on Unix; trailing dots and spaces are dropped by Windows.
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
    .slice(0, 120);
  // A Windows device name is not a file anyone can open.
  return !safe
    ? fallback
    : /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(safe)
      ? `_${safe}`
      : safe;
}

/** What a reference that cannot name a calc file is called — never "no longer stored". */
const NOT_A_CALC_REF =
  'That reference is not a calculation file (expected `<calculation key>#<file name>`), so there is nothing to download.';

/**
 * The filename from `Content-Disposition: attachment`, or the fallback. Prefers
 * `filename*=UTF-8''…` (RFC 6266); the name is made safe by `safeFileName`, so a service-chosen name
 * cannot hide its extension or travel out of the download folder.
 */
export function filenameFrom(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const extended = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header)?.[1];
  let name: string | undefined;
  if (extended) {
    try {
      name = decodeURIComponent(extended.trim());
    } catch {
      name = undefined;
    }
  }
  name ??= /filename\s*=\s*"?([^";]+)"?/i.exec(header)?.[1]?.trim();
  return safeFileName(name ?? '', fallback);
}

export { StaleRevisionError };
export type { ExhibitDiff, ExhibitHeader, ExhibitRevision, ExhibitView };

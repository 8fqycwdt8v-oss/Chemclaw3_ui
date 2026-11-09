/**
 * Scripted multi-session behaviour for `e2e/fixture-service.ts`. Every `POST /sessions` mints its
 * own id. A spec registers a script for a session (`POST /__fixture/script`): turns with durations
 * and durable jobs, optionally in a `group` that shares a concurrency cap (the service's 429).
 * Scripted turns are detached as upstream: they outlive their client, can be followed again through
 * `GET /turn/stream`, and `POST /turn/stop` ends them (an `unload` stop waits for a reattach). A job
 * ends through the session `/events` stream and through `GET /jobs/{id}`, per its `via`. The routes
 * a service of the previous contract lacks (`/activity`, the user `/events`, `/projects`, `PATCH
 * /sessions/{id}`) answer only once switched on, and then in the shapes the pinned contract gives
 * them: `stream_ready` first with a cursor on every frame's `id:`, `session_id` on job frames, jobs
 * nested under their session in the snapshot, a project with `archived_at` and `session_count`.
 * Imports are type-only, as in the fixture: it runs under Node's type stripping.
 */

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ChemclawEvent } from '../shared/events.ts';
import type { DurableJobStatus, TranscriptMessage } from '../src/api/client.ts';
import type { TurnStopOut } from '../shared/wire.ts';

export interface ScriptedJob {
  jobId: string;
  kind?: string;
  /** How long after it launches the run ends. */
  runMs: number;
  outcome?: 'completed' | 'failed';
  /**
   * How the ending is delivered: `events` (only the session stream), `poll` (only `GET /jobs/{id}`)
   * or `both`. The stream is a destructive claim, so `poll` models a completion the model's next
   * turn took first.
   */
  via?: 'events' | 'poll' | 'both';
}

export interface ScriptedTurn {
  /** Wall time from the first frame to the answer. */
  durationMs?: number;
  /** The answer; also streamed as tokens. */
  text?: string;
  /** Jobs launched right after the first token. */
  jobs?: ScriptedJob[];
}

export interface ScriptBody {
  sessionId: string;
  /** Sessions sharing a group share a concurrency cap. */
  group?: string;
  /** The group's cap; the first registration wins. Default 4. */
  limit?: number;
  turns?: ScriptedTurn[];
}

interface Run {
  correlationId: string;
  question: string;
  subscribers: Set<ServerResponse>;
  stopped: boolean;
  finished: boolean;
}

interface Script {
  sessionId: string;
  group: string | null;
  turns: ScriptedTurn[];
  used: number;
  transcript: TranscriptMessage[];
  run: Run | null;
  stops: { immediate: number; deferred: number; reattached: number };
  deferredStop: ReturnType<typeof setTimeout> | null;
}

interface LaunchedJob {
  sessionId: string;
  job: ScriptedJob;
  launchedAt: number;
}

/** How long an `unload` stop waits for a reattach before it takes effect. */
const DEFERRED_STOP_MS = 20_000;

const scripts = new Map<string, Script>();
const groups = new Map<string, { limit: number; active: Set<string> }>();
const launched = new Map<string, LaunchedJob>();
const eventQueues = new Map<string, ChemclawEvent[]>();
const eventStreams = new Map<string, Set<ServerResponse>>();

type Flag = 'activity' | 'userEvents' | 'projects' | 'rename';
/** Switched on for every request (`POST /__fixture/backend`); a spec that shares the fixture with others uses the header below. */
const backend: Record<Flag, boolean> = {
  activity: false,
  userEvents: false,
  projects: false,
  rename: false,
};

/**
 * Whether a route is switched on for this request: globally, or by the `x-fixture-backend` header
 * a spec's page adds (`withBackend` in `e2e/multi.ts`). The header keeps one spec's service from
 * being every parallel spec's.
 */
function on(req: IncomingMessage, flag: Flag): boolean {
  if (backend[flag]) return true;
  const header = req.headers['x-fixture-backend'];
  return typeof header === 'string' && header.split(',').includes(flag);
}
interface FixtureProject {
  id: string;
  name: string;
  color: string;
  position: number;
  created_at: string;
  archived_at: string | null;
}
const projects: FixtureProject[] = [];
const placements = new Map<string, string | null>();
const titles = new Map<string, string>();

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const json = (res: ServerResponse, status: number, body: unknown, headers = {}): void => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

function readJson<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (body += chunk));
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}') as T);
      } catch {
        resolve({} as T);
      }
    });
  });
}

const hex32 = (): string => randomUUID().replaceAll('-', '');

const write = (res: ServerResponse, event: ChemclawEvent): void => {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
};

/* ── session events (the destructive job claim) ─────────────────────────────── */

function pushSessionEvent(sessionId: string, event: ChemclawEvent): void {
  const streams = eventStreams.get(sessionId);
  const live = streams ? [...streams].find((s) => !s.writableEnded && !s.destroyed) : undefined;
  if (live) {
    write(live, event);
    return;
  }
  eventQueues.set(sessionId, [...(eventQueues.get(sessionId) ?? []), event]);
}

function openEventStream(req: IncomingMessage, res: ServerResponse, sessionId: string): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const set = eventStreams.get(sessionId) ?? new Set<ServerResponse>();
  set.add(res);
  eventStreams.set(sessionId, set);
  for (const event of eventQueues.get(sessionId) ?? []) write(res, event);
  eventQueues.delete(sessionId);
  const beat = setInterval(() => res.write(': keep-alive\n\n'), 5000);
  req.on('close', () => {
    clearInterval(beat);
    set.delete(res);
  });
}

/* ── jobs ───────────────────────────────────────────────────────────────────── */

function endEvent(sessionId: string, job: ScriptedJob): ChemclawEvent {
  return job.outcome === 'failed'
    ? {
        type: 'job_failed',
        job_id: job.jobId,
        session_id: sessionId,
        reason: 'The calculation did not converge.',
      }
    : {
        type: 'job_completed',
        job_id: job.jobId,
        session_id: sessionId,
        summary: { converged: true, total_energy_hartree: -154.7593 },
      };
}

function launch(sessionId: string, job: ScriptedJob): void {
  launched.set(job.jobId, { sessionId, job, launchedAt: Date.now() });
  userEvents.push({
    type: 'job_started',
    job_id: job.jobId,
    kind: job.kind ?? 'calc',
    plan_step: '',
    session_id: sessionId,
  });
  setTimeout(() => {
    userEvents.push(endEvent(sessionId, job));
    if ((job.via ?? 'both') !== 'poll') pushSessionEvent(sessionId, endEvent(sessionId, job));
  }, job.runMs);
}

function jobStatus(jobId: string): DurableJobStatus | null {
  const known = launched.get(jobId);
  if (!known) return null;
  const over = Date.now() >= known.launchedAt + known.job.runMs;
  if (!over) {
    return {
      job_id: jobId,
      status: 'running',
      summary: null,
      result: {},
      calc_refs: [],
      rationale: 'Scripted calculation.',
    };
  }
  return known.job.outcome === 'failed'
    ? {
        job_id: jobId,
        status: 'failed',
        summary: 'The calculation did not converge.',
        result: {},
        calc_refs: [],
        rationale: 'Scripted calculation.',
      }
    : {
        job_id: jobId,
        status: 'completed',
        summary: 'Converged.',
        result: { converged: true, total_energy_hartree: -154.7593 },
        calc_refs: [],
        rationale: 'Scripted calculation.',
      };
}

/* ── the user event stream and activity stub (behind the switch) ────────────── */

/** The frames the user stream carries, in order; a frame's cursor is its index plus one. */
const userEvents: ChemclawEvent[] = [];

/** How many times a spec asked for the stream to be refused with the per-user cap's 429. */
let userStreamRefusals = 0;
/** The `Last-Event-ID` of each connection, for a spec that checks what a reconnect sent. */
const userStreamResumes: (string | null)[] = [];
/** The open user-stream connections, so a spec can cut them. */
const userStreams = new Set<ServerResponse>();

const cursorOf = (n: number): string => `${n}-0`;

/** The snapshot, jobs nested under their session as `GET /activity` gives them. */
function activitySnapshot(): unknown {
  const now = Date.now();
  const sessions = [...scripts.values()]
    .map((script) => {
      const mine = [...launched.entries()].filter(([, j]) => j.sessionId === script.sessionId);
      const job = ([id, j]: [string, LaunchedJob]) => ({
        job_id: id,
        kind: j.job.kind ?? 'calc',
        plan_step: '',
        started_at: new Date(j.launchedAt).toISOString(),
        ended_at:
          now >= j.launchedAt + j.job.runMs
            ? new Date(j.launchedAt + j.job.runMs).toISOString()
            : null,
        state:
          now < j.launchedAt + j.job.runMs
            ? 'running'
            : j.job.outcome === 'failed'
              ? 'failed'
              : 'completed',
      });
      return {
        session_id: script.sessionId,
        owned: true,
        title: titles.get(script.sessionId) ?? null,
        updated_at: null,
        turn_running: Boolean(script.run && !script.run.finished),
        queued: [],
        awaiting: 0,
        jobs_running: mine.filter(([, j]) => now < j.launchedAt + j.job.runMs).map(job),
        jobs_finished: mine.filter(([, j]) => now >= j.launchedAt + j.job.runMs).map(job),
      };
    })
    .filter((s) => s.turn_running || s.jobs_running.length > 0 || s.jobs_finished.length > 0);
  return {
    since: new Date(now - 3_600_000).toISOString(),
    generated_at: new Date(now).toISOString(),
    durable: true,
    sessions,
  };
}

const frameOf = (event: ChemclawEvent, cursor: string): string =>
  `id: ${cursor}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

/**
 * Non-destructive: every reader gets every frame after its cursor. A fresh connection starts at
 * the tail and replays nothing; a cursor past the tail (or malformed) is moved to the tail, and
 * `stream_ready` then names the position actually used, as the service does.
 */
function openUserStream(req: IncomingMessage, res: ServerResponse): void {
  const header = req.headers['last-event-id'];
  const sent = typeof header === 'string' && header ? header : null;
  userStreamResumes.push(sent);
  if (userStreamRefusals > 0) {
    userStreamRefusals -= 1;
    // The stream cap: no `Retry-After` (that is the request limiter's word), and a header that
    // says which refusal this is.
    return json(
      res,
      429,
      { detail: 'too many concurrent event streams; close one and retry' },
      { 'x-chemclaw-stream-cap': '1' },
    );
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const asked = sent ? /^(\d+)-0$/.exec(sent) : null;
  let position = asked ? Math.min(Number(asked[1]), userEvents.length) : userEvents.length;
  res.write(frameOf({ type: 'stream_ready', cursor: cursorOf(position) }, cursorOf(position)));
  const flush = (): void => {
    for (; position < userEvents.length; position += 1) {
      const event = userEvents[position];
      if (event && !res.writableEnded) res.write(frameOf(event, cursorOf(position + 1)));
    }
  };
  flush();
  const tick = setInterval(() => {
    flush();
    res.write(': keep-alive\n\n');
  }, 250);
  userStreams.add(res);
  req.on('close', () => {
    clearInterval(tick);
    userStreams.delete(res);
  });
}

/* ── turns ──────────────────────────────────────────────────────────────────── */

function register(body: ScriptBody): Script {
  const existing = scripts.get(body.sessionId);
  const group = body.group ?? existing?.group ?? null;
  if (group && !groups.has(group)) {
    groups.set(group, { limit: body.limit ?? 4, active: new Set() });
  }
  const script: Script = {
    sessionId: body.sessionId,
    group,
    turns: body.turns ?? existing?.turns ?? [],
    used: 0,
    transcript: existing?.transcript ?? [],
    run: existing?.run ?? null,
    stops: existing?.stops ?? { immediate: 0, deferred: 0, reattached: 0 },
    deferredStop: existing?.deferredStop ?? null,
  };
  scripts.set(body.sessionId, script);
  return script;
}

function frames(
  turn: ScriptedTurn,
  question: string,
  sessionId: string,
): { event: ChemclawEvent; gapMs: number; job?: ScriptedJob }[] {
  const text = turn.text ?? `Answer to: ${question}`;
  const words = text.split(' ');
  const total = Math.max(turn.durationMs ?? 1_200, 100);
  const gap = Math.floor(total / (words.length + 1));
  const out: { event: ChemclawEvent; gapMs: number; job?: ScriptedJob }[] = [];
  words.forEach((word, i) => {
    out.push({
      event: { type: 'token', text: i === 0 ? word : ` ${word}`, agent: '' },
      gapMs: gap,
    });
    if (i === 0) {
      for (const job of turn.jobs ?? []) {
        out.push({
          event: {
            type: 'job_started',
            job_id: job.jobId,
            kind: job.kind ?? 'calc',
            session_id: sessionId,
          },
          gapMs: 20,
          job,
        });
      }
    }
  });
  out.push({
    event: {
      type: 'answer',
      text,
      confidence: 0.9,
      review_required: false,
      unsupported_claims: [],
      verified_by: 'citation-gate',
      checks_run: ['verifier'],
      challenged: false,
      review_hold_id: null,
    },
    gapMs: 0,
  });
  return out;
}

function finishRun(script: Script, run: Run, answer: string | null): void {
  run.finished = true;
  if (script.group) groups.get(script.group)?.active.delete(script.sessionId);
  script.transcript.push({
    index: script.transcript.length,
    role: 'user',
    text: run.question,
    tool_calls: [],
  });
  if (answer !== null) {
    script.transcript.push({
      index: script.transcript.length,
      role: 'assistant',
      text: answer,
      tool_calls: [],
      correlation_id: run.correlationId,
      turn_status: 'done',
    });
  }
  for (const sub of run.subscribers) if (!sub.writableEnded) sub.end();
  run.subscribers.clear();
}

async function drive(script: Script, run: Run, turn: ScriptedTurn): Promise<void> {
  let answer: string | null = null;
  for (const frame of frames(turn, run.question, script.sessionId)) {
    if (run.stopped) break;
    if (frame.job) launch(script.sessionId, frame.job);
    for (const sub of run.subscribers) write(sub, frame.event);
    if (frame.event.type === 'answer') answer = frame.event.text;
    if (frame.gapMs > 0) await sleep(frame.gapMs);
  }
  finishRun(script, run, run.stopped ? null : answer);
}

const headersFor = (run: Run): Record<string, string> => ({
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache',
  connection: 'keep-alive',
  'x-chemclaw-correlation-id': run.correlationId,
  'x-chemclaw-turn-correlation-id': run.correlationId,
});

async function startTurn(req: IncomingMessage, res: ServerResponse, script: Script): Promise<void> {
  const body = await readJson<{ message?: string }>(req);
  const group = script.group ? groups.get(script.group) : undefined;
  if (group && !group.active.has(script.sessionId) && group.active.size >= group.limit) {
    return json(
      res,
      429,
      { detail: 'too many concurrent turns for this user' },
      { 'retry-after': '1' },
    );
  }
  if (script.run && !script.run.finished) {
    // The service queues a busy session's message; the fixture refuses it, which no spec needs.
    return json(res, 409, { detail: 'a turn is already running for this session' });
  }
  const turn = script.turns[Math.min(script.used, script.turns.length - 1)] ?? {};
  script.used += 1;
  const run: Run = {
    correlationId: `turn-${randomUUID().slice(0, 8)}`,
    question: body.message ?? '',
    subscribers: new Set([res]),
    stopped: false,
    finished: false,
  };
  script.run = run;
  group?.active.add(script.sessionId);
  res.writeHead(200, headersFor(run));
  res.on('close', () => run.subscribers.delete(res));
  void drive(script, run, turn);
}

function reattach(res: ServerResponse, script: Script): void {
  const run = script.run;
  if (!run || run.finished) {
    return json(res, 404, { detail: 'no turn is running for this session' });
  }
  // A page that came back for its turn cancels the stop its unload deferred.
  script.stops.reattached += 1;
  if (script.deferredStop) {
    clearTimeout(script.deferredStop);
    script.deferredStop = null;
  }
  res.writeHead(200, headersFor(run));
  run.subscribers.add(res);
  res.on('close', () => run.subscribers.delete(res));
}

function stop(res: ServerResponse, sessionId: string, deferred: boolean): void {
  const script = scripts.get(sessionId);
  const out: TurnStopOut = { stopped: false, deferred };
  if (script?.run && !script.run.finished) {
    const run = script.run;
    if (deferred) {
      script.stops.deferred += 1;
      script.deferredStop ??= setTimeout(() => {
        script.deferredStop = null;
        run.stopped = true;
      }, DEFERRED_STOP_MS);
      out.stopped = true;
    } else {
      script.stops.immediate += 1;
      run.stopped = true;
      out.stopped = true;
    }
  }
  json(res, 200, out);
}

/** The service's session listing with this person's placements, once projects are switched on. */
export function withPlacements<T extends { session_id: string }>(
  sessions: readonly T[],
  req: IncomingMessage,
): unknown[] {
  return sessions.map((row) => {
    const script = scripts.get(row.session_id);
    return {
      ...row,
      ...(on(req, 'activity')
        ? {
            turn_running: Boolean(script?.run && !script.run.finished),
            jobs_running: [...launched.values()].filter(
              (j) => j.sessionId === row.session_id && Date.now() < j.launchedAt + j.job.runMs,
            ).length,
          }
        : {}),
      ...(on(req, 'projects') ? { project_id: placements.get(row.session_id) ?? null } : {}),
    };
  });
}

function state(): unknown {
  return {
    projects,
    userStreamResumes,
    placements: Object.fromEntries(placements),
    titles: Object.fromEntries(titles),
    scripts: [...scripts.values()].map((s) => ({
      sessionId: s.sessionId,
      group: s.group,
      used: s.used,
      running: Boolean(s.run && !s.run.finished),
      stops: s.stops,
      transcript: s.transcript.length,
    })),
    groups: [...groups.entries()].map(([name, g]) => ({
      name,
      limit: g.limit,
      active: [...g.active],
    })),
  };
}

/**
 * Answer the request if it is one of this module's, else return false and let the fixture carry
 * on. Called first, so scripted sessions never reach the canned turn.
 */
export async function handleMulti(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  const path = url.pathname;
  const method = req.method ?? 'GET';

  if (path === '/sessions' && method === 'POST') {
    req.resume();
    json(res, 200, { session_id: hex32() });
    return true;
  }

  if (path.startsWith('/__fixture/')) {
    if (path === '/__fixture/script' && method === 'POST') {
      const body = await readJson<ScriptBody>(req);
      register(body);
      json(res, 200, { ok: true });
    } else if (path === '/__fixture/backend' && method === 'POST') {
      Object.assign(backend, await readJson<Partial<typeof backend>>(req));
      json(res, 200, backend);
    } else if (path === '/__fixture/user-stream' && method === 'POST') {
      // `refuse`: answer the next N connects with the per-user cap's 429; `emit`: add frames; `drop`:
      // cut every open connection.
      const body = await readJson<{ refuse?: number; emit?: ChemclawEvent[]; drop?: boolean }>(req);
      if (body.refuse) userStreamRefusals = body.refuse;
      if (body.drop) for (const stream of userStreams) stream.destroy();
      for (const event of body.emit ?? []) userEvents.push(event);
      json(res, 200, { frames: userEvents.length });
    } else if (path === '/__fixture/state' && method === 'GET') {
      json(res, 200, state());
    } else if (path === '/__fixture/reset' && method === 'POST') {
      const { sessionId } = await readJson<{ sessionId?: string }>(req);
      if (sessionId) scripts.delete(sessionId);
      else scripts.clear();
      json(res, 200, { ok: true });
    } else {
      json(res, 404, { detail: 'unknown control route' });
    }
    return true;
  }

  const session = /^\/sessions\/([0-9a-f]{32})(\/.*)?$/.exec(path);
  const sessionId = session?.[1] ?? '';
  const tail = session?.[2] ?? '';
  const script = scripts.get(sessionId);

  if (session && tail === '/turn/stop' && method === 'POST') {
    req.resume();
    stop(res, sessionId, url.searchParams.get('reason') === 'unload');
    return true;
  }
  if (script && tail === '/messages' && method === 'POST') {
    await startTurn(req, res, script);
    return true;
  }
  if (script && tail === '/messages' && method === 'GET') {
    json(res, 200, script.transcript);
    return true;
  }
  if (script && tail === '/turn/stream' && method === 'GET') {
    reattach(res, script);
    return true;
  }
  if (script && tail === '/queue' && method === 'GET') {
    json(res, 200, { running: false, waiting: [] });
    return true;
  }
  if (script && tail === '/events' && method === 'GET') {
    openEventStream(req, res, sessionId);
    return true;
  }

  if (path.startsWith('/jobs/') && method === 'GET') {
    const status = jobStatus(decodeURIComponent(path.slice('/jobs/'.length)));
    if (status) {
      json(res, 200, status);
      return true;
    }
    return false;
  }

  // Routes the service does not have yet: absent (the fixture's 404) until switched on.
  if (on(req, 'activity') && path === '/activity' && method === 'GET') {
    json(res, 200, activitySnapshot());
    return true;
  }
  if (path === '/events' && method === 'GET') {
    // A service of the previous contract has no user stream: its `/events` is a 404, and the page
    // listens per conversation instead.
    if (on(req, 'userEvents')) openUserStream(req, res);
    else json(res, 404, { detail: 'Not Found' });
    return true;
  }
  if (on(req, 'projects') && path === '/projects') {
    if (method === 'GET') {
      const all = url.searchParams.get('include_archived') === 'true';
      json(
        res,
        200,
        projects
          .filter((p) => all || p.archived_at === null)
          .map((p) => ({
            ...p,
            session_count: [...placements.values()].filter((x) => x === p.id).length,
          })),
      );
    } else if (method === 'POST') {
      const body = await readJson<{ name?: string; color?: string; position?: number | null }>(req);
      const project: FixtureProject = {
        id: hex32(),
        name: body.name ?? '',
        color: body.color ?? '',
        position: body.position ?? projects.length,
        created_at: new Date().toISOString(),
        archived_at: null,
      };
      projects.push(project);
      json(res, 201, { ...project, session_count: 0 });
    } else json(res, 405, { detail: 'method not allowed' });
    return true;
  }
  const projectRoute = /^\/projects\/([^/]+)$/.exec(path);
  if (on(req, 'projects') && projectRoute && (method === 'PATCH' || method === 'DELETE')) {
    const index = projects.findIndex((p) => p.id === decodeURIComponent(projectRoute[1] ?? ''));
    const project = projects[index];
    if (!project) {
      json(res, 404, { detail: 'no such project' });
      return true;
    }
    if (method === 'DELETE') {
      projects.splice(index, 1);
      for (const [id, filed] of placements) if (filed === project.id) placements.set(id, null);
      res.writeHead(204).end();
      return true;
    }
    const patch = await readJson<{
      name?: string | null;
      color?: string | null;
      position?: number | null;
      archived?: boolean | null;
    }>(req);
    if (typeof patch.name === 'string') project.name = patch.name;
    if (typeof patch.color === 'string') project.color = patch.color;
    if (typeof patch.position === 'number') project.position = patch.position;
    if (typeof patch.archived === 'boolean') {
      project.archived_at = patch.archived ? new Date().toISOString() : null;
    }
    json(res, 200, {
      ...project,
      session_count: [...placements.values()].filter((x) => x === project.id).length,
    });
    return true;
  }
  if (
    backend.projects &&
    path === '/sessions' &&
    method === 'GET' &&
    url.searchParams.has('project')
  ) {
    const id = url.searchParams.get('project');
    if (!projects.some((p) => p.id === id)) {
      json(res, 404, { detail: 'no such project' });
      return true;
    }
    return false;
  }
  if (on(req, 'rename') && session && tail === '' && method === 'PATCH') {
    const body = await readJson<{ title?: string | null; project_id?: string | null }>(req);
    if (body.project_id && !projects.some((p) => p.id === body.project_id)) {
      json(res, 404, { detail: 'no such project' });
      return true;
    }
    if (typeof body.title === 'string') titles.set(sessionId, body.title);
    if (body.project_id !== undefined) placements.set(sessionId, body.project_id);
    const now = new Date().toISOString();
    json(res, 200, {
      session_id: sessionId,
      created_at: now,
      updated_at: now,
      title: titles.get(sessionId) ?? null,
      turn_running: false,
      jobs_running: 0,
      project_id: placements.get(sessionId) ?? null,
      owned: true,
    });
    return true;
  }
  return false;
}

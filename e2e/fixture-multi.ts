/**
 * Scripted multi-session behaviour for `e2e/fixture-service.ts`. Every `POST /sessions` mints its
 * own id. A spec registers a script for a session (`POST /__fixture/script`): turns with durations
 * and durable jobs, optionally in a `group` that shares a concurrency cap (the service's 429).
 * Scripted turns are detached as upstream: they outlive their client, can be followed again through
 * `GET /turn/stream`, and `POST /turn/stop` ends them (an `unload` stop waits for a reattach). A job
 * ends through the session `/events` stream and through `GET /jobs/{id}`, per its `via`. Stubs for
 * `/activity`, user `/events`, `/projects` and `PATCH /sessions/{id}` answer only once switched on.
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

const backend = { activity: false, userEvents: false, projects: false, rename: false };
const projects: { id: string; name: string; color: string; archived: boolean }[] = [];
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

function endEvent(job: ScriptedJob): ChemclawEvent {
  return job.outcome === 'failed'
    ? { type: 'job_failed', job_id: job.jobId, reason: 'The calculation did not converge.' }
    : {
        type: 'job_completed',
        job_id: job.jobId,
        summary: { converged: true, total_energy_hartree: -154.7593 },
      };
}

function launch(sessionId: string, job: ScriptedJob): void {
  launched.set(job.jobId, { sessionId, job, launchedAt: Date.now() });
  userEvents.push({ id: `${job.jobId}:start`, sessionId, kind: 'job_started', jobId: job.jobId });
  setTimeout(() => {
    userEvents.push({
      id: `${job.jobId}:end`,
      sessionId,
      kind: job.outcome === 'failed' ? 'job_failed' : 'job_completed',
      jobId: job.jobId,
    });
    if ((job.via ?? 'both') !== 'poll') pushSessionEvent(sessionId, endEvent(job));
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

interface UserEvent {
  id: string;
  sessionId: string;
  kind: 'job_started' | 'job_completed' | 'job_failed';
  jobId: string;
}
const userEvents: UserEvent[] = [];

function activitySnapshot(): unknown {
  const sessions = [...scripts.values()].map((script) => ({
    session_id: script.sessionId,
    turn_running: Boolean(script.run && !script.run.finished),
    jobs_running: [...launched.values()].filter(
      (j) => j.sessionId === script.sessionId && Date.now() < j.launchedAt + j.job.runMs,
    ).length,
    project_id: placements.get(script.sessionId) ?? null,
  }));
  const jobs = [...launched.entries()].map(([jobId, j]) => ({
    job_id: jobId,
    session_id: j.sessionId,
    kind: j.job.kind ?? 'calc',
    started_at: new Date(j.launchedAt).toISOString(),
    state:
      Date.now() < j.launchedAt + j.job.runMs
        ? 'running'
        : j.job.outcome === 'failed'
          ? 'failed'
          : 'completed',
  }));
  return { as_of: new Date().toISOString(), sessions, jobs };
}

/** Non-destructive: every reader gets every event after its cursor. */
function openUserStream(req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const after = Number(req.headers['last-event-id'] ?? -1);
  let sent = Number.isFinite(after) ? after + 1 : 0;
  const flush = (): void => {
    for (; sent < userEvents.length; sent += 1) {
      const e = userEvents[sent];
      if (!e || res.writableEnded) continue;
      res.write(
        `id: ${sent}\nevent: ${e.kind}\ndata: ${JSON.stringify({
          type: e.kind,
          job_id: e.jobId,
          session_id: e.sessionId,
        })}\n\n`,
      );
    }
  };
  flush();
  const tick = setInterval(() => {
    flush();
    res.write(': keep-alive\n\n');
  }, 250);
  req.on('close', () => clearInterval(tick));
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
          event: { type: 'job_started', job_id: job.jobId, kind: job.kind ?? 'calc' },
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
  for (const frame of frames(turn, run.question)) {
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
): unknown[] {
  return sessions.map((row) =>
    backend.projects && placements.has(row.session_id)
      ? { ...row, project_id: placements.get(row.session_id) }
      : row,
  );
}

function state(): unknown {
  return {
    projects,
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
  if (backend.activity && path === '/activity' && method === 'GET') {
    json(res, 200, activitySnapshot());
    return true;
  }
  if (backend.userEvents && path === '/events' && method === 'GET') {
    openUserStream(req, res);
    return true;
  }
  if (backend.projects && path === '/projects') {
    if (method === 'GET') json(res, 200, projects);
    else if (method === 'POST') {
      const body = await readJson<{ name?: string; color?: string }>(req);
      const project = {
        id: `p-${projects.length + 1}`,
        name: body.name ?? '',
        color: body.color ?? '',
        archived: false,
      };
      projects.push(project);
      json(res, 201, project);
    } else json(res, 405, { detail: 'method not allowed' });
    return true;
  }
  const projectRoute = /^\/projects\/([^/]+)$/.exec(path);
  if (backend.projects && projectRoute && method === 'PATCH') {
    const project = projects.find((p) => p.id === decodeURIComponent(projectRoute[1] ?? ''));
    if (!project) {
      json(res, 404, { detail: 'not found' });
      return true;
    }
    Object.assign(project, await readJson<Partial<typeof project>>(req));
    json(res, 200, project);
    return true;
  }
  if (backend.rename && session && tail === '' && method === 'PATCH') {
    const body = await readJson<{ title?: string; project_id?: string | null }>(req);
    if (body.title !== undefined) titles.set(sessionId, body.title);
    if (body.project_id !== undefined) placements.set(sessionId, body.project_id);
    json(res, 200, { session_id: sessionId, title: titles.get(sessionId) ?? null });
    return true;
  }
  return false;
}

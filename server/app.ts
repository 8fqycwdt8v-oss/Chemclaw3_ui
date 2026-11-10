/**
 * The BFF's request handling and socket limits, as an unstarted server (`index.ts` is the entry
 * point), so tests can drive real sockets.
 *
 * Proxies a fixed route list, serves `/config.js` and static assets with SPA fallback, answers
 * `/healthz` and `/readyz`, and accepts browser logs on `/api/client-events`; `/metrics` is a
 * listener of its own (`createMetricsServer`). Bare `node:http`: compression middleware breaks
 * SSE. Every response gets one access-log line and metrics, labelled by route pattern.
 */

import http from 'node:http';
import { existsSync } from 'node:fs';
import sirv from 'sirv';
import { cfg, isRdkitWorkerScript, RDKIT_WORKER_CSP } from './config.ts';
import { POLL_HEADER } from '../shared/auth.ts';
import { EVENTS_CURSOR, resolveRoute } from './routes.ts';
import { proxy } from './proxy.ts';
import { serveConfigJs } from './runtimeConfig.ts';
import { log } from './log.ts';
import { handleClientEvents } from './clientEvents.ts';
import { readiness } from './ready.ts';
import {
  authEventRecorded,
  renderMetrics,
  requestFinished,
  requestStarted,
  sessionsCountedBy,
} from './metrics.ts';
import { CORRELATION_HEADER, mintCorrelationId } from './correlation.ts';
import type { RequestTrace } from './proxy.ts';
import { AuthService } from './auth/service.ts';
import { SessionEnded } from './auth/custody.ts';
import { csrfRefusal } from './auth/csrf.ts';
import { IdpUnavailable } from './auth/oidc.ts';
import { clearCookie } from './auth/cookies.ts';
import { createSandboxHandler } from './sandbox.ts';
import { SANDBOX_FRAME_PATH } from '../shared/sandbox.ts';

/**
 * Security headers for every response, including `/api/*` and `/config.js` (a proxied response is a
 * same-origin document). The SPA's `script-src 'self'` is what keeps the RDKit SVG injected via
 * `dangerouslySetInnerHTML` (`src/components/Molecule.tsx`) from executing script, and a proxied
 * HTML-typed body must not run script on the origin that holds the bearer token.
 */
/**
 * The app needs no camera, microphone, location or screen, and keeps the clipboard to itself (the
 * copy buttons): so it can never delegate any of them to a frame, the sandbox's included.
 */
export const APP_PERMISSIONS_POLICY = [
  'camera=()',
  'microphone=()',
  'geolocation=()',
  'display-capture=()',
  'clipboard-read=(self)',
  'clipboard-write=(self)',
  'payment=()',
  'usb=()',
  'serial=()',
  'hid=()',
  'bluetooth=()',
  'browsing-topics=()',
].join(', ');

export function setSecurityHeaders(res: http.ServerResponse, path = ''): void {
  // The RDKit worker script gets `RDKIT_WORKER_CSP`, keyed on the request path (not `sirv`'s hook,
  // which a 304 bypasses).
  res.setHeader('content-security-policy', isRdkitWorkerScript(path) ? RDKIT_WORKER_CSP : cfg.csp);
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('permissions-policy', APP_PERMISSIONS_POLICY);
  // Both anti-framing controls move together, and on their own switch: tying them to
  // `AUTH_MODE=dev` dropped them for the deployment that requires no sign-in at all.
  if (!cfg.allowFraming) res.setHeader('x-frame-options', 'DENY');
}

/**
 * Whether an asset's URL changes with its bytes (`/assets/<name>-<hash>.<ext>`), and so may be
 * cached immutably. Files from `public/` are not.
 */
function isContentHashed(pathname: string): boolean {
  return /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/.test(pathname);
}

/** Static assets, or a handler that makes the "will 404" warning true rather than fatal. */
function createAssetHandler(): (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  next?: () => void,
) => void {
  // Under `npm run dev` there is no client build; skip `sirv` (which throws on a missing directory)
  // and 404 instead.
  if (!existsSync(cfg.clientDir)) {
    log.warn(`client directory ${cfg.clientDir} does not exist — static assets will 404.`);
    log.warn('Run `npm run build:client` first, or use `npm run dev` for the Vite dev server.');
    return (_req, res, next) => {
      if (next) return next();
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('client build not present');
    };
  }

  return sirv(cfg.clientDir, {
    // SPA fallback, so /auth/callback and any client route resolve to index.html.
    single: true,
    etag: true,
    // Serve the precompressed `.gz`/`.br` siblings `scripts/compress-assets.mjs` writes; no runtime
    // compression (`tests/staticAssets.test.ts`).
    gzip: true,
    brotli: true,
    setHeaders(res, pathname) {
      // The HTML shell (root, `/index.html`, and any extensionless deep link via `single`) must
      // never be cached: a deploy must take effect and an authenticated shell must not sit in a
      // shared cache.
      const servesHtmlShell =
        pathname === '/' || pathname === '/index.html' || !/\.[^/]+$/.test(pathname);
      if (servesHtmlShell) {
        res.setHeader('cache-control', 'no-cache');
        return;
      }
      // Every other asset gets an explicit policy rather than heuristic freshness.
      res.setHeader(
        'cache-control',
        isContentHashed(pathname)
          ? 'public, max-age=31536000, immutable'
          : // Unhashed, so its URL is stable across deploys and its bytes are not: `favicon.svg`
            // and `theme-boot.js` from `public/`. `no-cache` is a revalidation, not a refusal —
            // the ETag turns it into a 304 — and it is what makes changing one of these take.
            'no-cache',
      );
    },
  });
}

/**
 * Count bytes written for one response by wrapping `write`/`end` (socket counters span keep-alive
 * responses). Return values are preserved for backpressure.
 */
function countBytes(res: http.ServerResponse): () => number {
  let bytes = 0;
  const add = (chunk: unknown): void => {
    if (typeof chunk === 'string') bytes += Buffer.byteLength(chunk);
    else if (chunk instanceof Uint8Array) bytes += chunk.byteLength;
  };
  const write = res.write.bind(res);
  const end = res.end.bind(res);
  res.write = ((chunk: never, ...rest: never[]) => {
    add(chunk);
    return write(chunk, ...rest);
  }) as typeof res.write;
  res.end = ((chunk?: never, ...rest: never[]) => {
    // `res.end(callback)` is a legal call with no body at all.
    if (typeof chunk !== 'function') add(chunk);
    return end(chunk, ...rest);
  }) as typeof res.end;
  return () => bytes;
}

/**
 * The status booked for a response the client abandoned (nginx's 499), since `res.statusCode` would
 * misreport it.
 */
const CLIENT_CLOSED_REQUEST = 499;

/**
 * One access-log line and the metrics per response, on `close` (not `finish`), which fires exactly
 * once for completed and aborted responses alike — so the in-flight gauge stays correct and long
 * streams are logged with their real duration.
 */
function observe(req: http.IncomingMessage, res: http.ServerResponse, trace: RequestTrace): void {
  const startedAt = Date.now();
  const bytes = countBytes(res);
  requestStarted();
  res.on('close', () => {
    const durationMs = Date.now() - startedAt;
    // `writableFinished` is whether the response actually completed.
    const aborted = !res.writableFinished;
    const status = aborted ? CLIENT_CLOSED_REQUEST : res.statusCode;
    requestFinished(trace.route, req.method ?? 'GET', status, durationMs / 1000);
    log.info('request', {
      method: req.method ?? 'GET',
      // The PATTERN, never the id-bearing path: see `ResolvedRoute.template`.
      route: trace.route,
      status,
      duration_ms: durationMs,
      bytes: bytes(),
      // The 499 is what queries aggregate on; this says what status the stream had been sending.
      ...(aborted ? { aborted: true, sent_status: res.statusCode } : {}),
      ...(trace.upstreamMs === null ? {} : { upstream_ms: trace.upstreamMs }),
      // Correlation id on every line (see `server/correlation.ts`).
      correlation_id: trace.correlationId,
    });
  });
}

/**
 * Handle a rejected request handler: answer 500 if nothing was written, otherwise leave it to the
 * access line. Prevents an `unhandledRejection` (fatal on Node 22) taking down every stream.
 */
function failRequest(
  res: http.ServerResponse,
  trace: RequestTrace,
  stage: string,
  error: unknown,
): void {
  log.error('request handler failed', {
    route: trace.route,
    stage,
    error: error instanceof Error ? error.message : String(error),
    correlation_id: trace.correlationId,
  });
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(500, { 'content-type': 'application/json' });
  res.end('{"detail":"internal error"}');
}

/**
 * Send a proxied request upstream under the session's bearer, or answer why it cannot go. The
 * session is the cookie's, the bearer is fetched (and renewed) here and handed to the proxy, and a
 * session the provider has ended is a 401 the SPA answers by signing in again.
 */
function proxyAsSession(
  auth: AuthService,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  route: {
    path: string;
    sse: boolean;
    upload: boolean;
    background: boolean;
    capped: boolean;
    pollable: boolean;
    resumable: boolean;
  },
  query: string,
  trace: RequestTrace,
  eventStreams: Map<string, number>,
): void {
  const refusal = csrfRefusal(req, cfg.appOrigin);
  if (refusal) {
    auth.refuse(res, refusal);
    return;
  }
  if (route.resumable) {
    const resume = req.headers['last-event-id'];
    if (resume !== undefined && !(typeof resume === 'string' && EVENTS_CURSOR.test(resume))) {
      res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end('{"detail":"invalid Last-Event-ID","code":"invalid_cursor"}');
      return;
    }
  }
  // A read the page makes on its own schedule does not count as the person being there.
  const background = route.background || (route.pollable && req.headers[POLL_HEADER] === '1');
  const session = auth.sessionFor(req, { touch: !background });
  if (!session) {
    authEventRecorded('session_missing');
    res.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end('{"detail":"sign-in required","code":"session_required"}');
    return;
  }
  // Per account, not per session: signing in again must not double what one person may hold.
  if (route.capped && !holdEventStream(eventStreams, session.account.id, res)) {
    // Not `Retry-After`: that is the request limiter's word, and waiting does not free a slot that
    // another tab of this person holds. The header says which refusal this is.
    warnStreamCap(session.account.id, trace);
    res.writeHead(429, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      [STREAM_CAP_HEADER]: '1',
    });
    res.end('{"detail":"too many open event streams","code":"stream_cap"}');
    return;
  }
  void auth.custody
    .bearer(session)
    .then((bearer) =>
      proxy(
        req,
        res,
        route.path + query,
        route.sse,
        trace,
        route.upload ? cfg.maxUploadBytes : cfg.maxBodyBytes,
        {
          bearer,
          renew: (refused) => auth.custody.renewAfterRefusal(session, refused),
          replayable: !route.upload,
          watch: (end) => auth.sessions.watch(session, end),
          touch: background ? () => undefined : () => void auth.sessions.get(session.id),
          touchEveryMs: Math.max(250, Math.min(60_000, cfg.sessionIdleMs / 4)),
          endedSetCookie: clearCookie(cfg.sessionCookieName, {
            secure: cfg.cookieSecure,
            sameSite: 'Strict',
          }),
        },
      ),
    )
    .catch((error: unknown) => {
      if (error instanceof SessionEnded) {
        res.writeHead(401, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          'set-cookie': clearCookie(cfg.sessionCookieName, {
            secure: cfg.cookieSecure,
            sameSite: 'Strict',
          }),
        });
        res.end('{"detail":"session expired","code":"session_expired"}');
      } else if (error instanceof IdpUnavailable) {
        res.writeHead(503, {
          'content-type': 'application/json',
          'retry-after': '5',
          'cache-control': 'no-store',
        });
        res.end('{"detail":"identity provider unavailable","code":"idp_unavailable"}');
      } else {
        failRequest(res, trace, 'session', error);
      }
    });
}

/**
 * How many event streams (`GET /events` and a conversation's `GET /sessions/{id}/events`) one
 * account may hold at once through this process, whatever sessions it has. The service caps a
 * person's streams, but cannot tell this process's tabs apart, so a runaway page (or a script with
 * a cookie) would otherwise open as many as the pool allows. One tab holds one; the margin is for
 * a reconnect that overlaps the stream it replaces.
 */
export const MAX_EVENT_STREAMS_PER_SESSION = 6;

/** The header that tells a refusal for the stream cap from one for the request limiter. */
export const STREAM_CAP_HEADER = 'x-chemclaw-stream-cap';

/** One warning per account per interval: a page in a retry loop must not fill the log. */
const STREAM_CAP_WARN_EVERY_MS = 10_000;
const lastStreamCapWarn = new Map<string, number>();

function warnStreamCap(accountId: string, trace: RequestTrace): void {
  const now = Date.now();
  if (now - (lastStreamCapWarn.get(accountId) ?? 0) < STREAM_CAP_WARN_EVERY_MS) return;
  if (lastStreamCapWarn.size > 1_000) lastStreamCapWarn.clear();
  lastStreamCapWarn.set(accountId, now);
  log.warn('refused event stream over the per-account cap', {
    route: trace.route,
    cap: MAX_EVENT_STREAMS_PER_SESSION,
    correlation_id: trace.correlationId,
  });
}

/**
 * Count one more stream for an account, or say it is over the cap. The slot is given back exactly
 * once when the response closes however it ends (finished, aborted, answered early with an error,
 * ended with its session), so a refused or abandoned request cannot leak one.
 */
function holdEventStream(
  held: Map<string, number>,
  sessionId: string,
  res: http.ServerResponse,
): boolean {
  const open = held.get(sessionId) ?? 0;
  if (open >= MAX_EVENT_STREAMS_PER_SESSION) return false;
  held.set(sessionId, open + 1);
  res.once('close', () => {
    const left = (held.get(sessionId) ?? 1) - 1;
    if (left > 0) held.set(sessionId, left);
    else held.delete(sessionId);
  });
  return true;
}

export function createRequestListener(): http.RequestListener {
  const assets = createAssetHandler();
  const eventStreams = new Map<string, number>();
  // Sessions live in this object, so exactly one per process, and only when the mode needs it.
  const auth = cfg.authMode === 'bff' ? new AuthService() : null;
  if (auth) sessionsCountedBy(() => auth.sessions.live());

  return (req, res) => {
    const rawUrl = req.url ?? '/';
    const path = rawUrl.split('?', 1)[0] ?? '/';
    setSecurityHeaders(res, path);
    const method = req.method ?? 'GET';

    // One trace per request. The correlation id is minted here, before routing, and set on the
    // response at once; a proxied response may replace it with the service's.
    const trace: RequestTrace = {
      route: 'static',
      upstreamMs: null,
      correlationId: mintCorrelationId(),
    };
    res.setHeader(CORRELATION_HEADER, trace.correlationId);
    observe(req, res, trace);

    if (path === '/healthz') {
      // Liveness, a literal answer: restart decisions must not depend on the backend. Readiness is
      // `/readyz`.
      trace.route = '/healthz';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"status":"ok"}');
      return;
    }

    if (path === '/readyz') {
      trace.route = '/readyz';
      void readiness()
        .then((state) => {
          res.writeHead(state.ready ? 200 : 503, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              status: state.ready ? 'ready' : 'degraded',
              upstream_status: state.upstreamStatus,
              ...(state.detail ? { detail: state.detail } : {}),
            }),
          );
        })
        .catch((error: unknown) => failRequest(res, trace, 'readiness', error));
      return;
    }

    if (path === '/metrics') {
      // Served on `METRICS_PORT` only (`createMetricsServer`), never on the port the Route reaches;
      // answered here so the SPA fallback does not hand back the shell under this name.
      trace.route = '/metrics';
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    if (path === '/config.js') {
      trace.route = '/config.js';
      serveConfigJs(res);
      return;
    }

    if (auth && AuthService.owns(path)) {
      trace.route = path;
      const params = new URLSearchParams(rawUrl.slice(path.length + 1));
      void auth
        .handle(req, res, path, params, trace.correlationId)
        .catch((error: unknown) => failRequest(res, trace, 'auth', error));
      return;
    }

    if (path === '/api/client-events') {
      // Answered HERE, never forwarded: the service has no such route, so this pod's log is the
      // sink. It is not in `server/routes.ts` because that list is what gets proxied.
      trace.route = '/api/client-events';
      void handleClientEvents(req, res).catch((error: unknown) =>
        failRequest(res, trace, 'client-events', error),
      );
      return;
    }

    if (path.startsWith('/api/')) {
      // The query rides along for the one route that holds its id there (`CALC_ARTIFACT_REF`).
      const route = resolveRoute(method, path, rawUrl.slice(path.length));
      if (!route) {
        // Not whitelisted: one bucket label, never the attacker-chosen path.
        trace.route = '/api:blocked';
        log.debug('blocked un-whitelisted request', { method, path });
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"detail":"not found"}');
        return;
      }
      trace.route = `/api${route.template}`;
      // Preserve the query string — the backend takes none today, but dropping it silently
      // would be a confusing bug the day it does.
      const query = rawUrl.slice(path.length);
      if (auth && !route.public) {
        proxyAsSession(auth, req, res, route, query, trace, eventStreams);
        return;
      }
      proxy(
        req,
        res,
        route.path + query,
        route.sse,
        trace,
        route.upload ? cfg.maxUploadBytes : cfg.maxBodyBytes,
        auth ? 'anonymous' : undefined,
      );
      return;
    }

    if (path === SANDBOX_FRAME_PATH) {
      // Never served on the app origin; answered explicitly because the SPA fallback would
      // otherwise serve something here.
      trace.route = SANDBOX_FRAME_PATH;
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    assets(req, res, () => {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not Found');
    });
  };
}

/** The header-phase bound applied: clamped to the whole-request bound, as Node requires. */
const headersTimeout = Math.min(cfg.headersTimeoutMs, cfg.requestTimeoutMs);

/** The socket-level options both listeners share — see `createBffServer` for each one's reason. */
function serverOptions(): http.ServerOptions {
  return {
    connectionsCheckingInterval: Math.max(1_000, Math.min(30_000, Math.floor(headersTimeout / 4))),
    requestTimeout: cfg.requestTimeoutMs,
    keepAliveTimeout: 120_000,
    headersTimeout,
  };
}

/**
 * The HTML sandbox listener, started by `index.ts` only when `cfg.sandboxEnabled`. A separate port
 * (a different origin), serving `server/sandbox.ts`'s one page and nothing else, without the app's
 * `frame-ancestors 'none'`. Observed like every other response.
 */
export function createSandboxServer(appOrigin: string = cfg.appOrigin): http.Server {
  const handle = createSandboxHandler(appOrigin);
  const server = http.createServer(serverOptions(), (req, res) => {
    const trace: RequestTrace = {
      route: 'sandbox:other',
      upstreamMs: null,
      correlationId: mintCorrelationId(),
    };
    observe(req, res, trace);
    trace.route = handle(req, res);
  });
  server.maxConnections = cfg.maxConnections;
  return server;
}

/**
 * The metrics listener, started by `index.ts` on `METRICS_PORT`: `GET /metrics` and nothing else.
 * The exposition says how busy the pod is and how many people are signed in, so it is for an
 * in-cluster scraper, not for anyone who can reach the app's host. Scrapes are not counted or
 * access-logged: they are not the app's traffic.
 */
export function createMetricsServer(): http.Server {
  const server = http.createServer(serverOptions(), (req, res) => {
    const path = (req.url ?? '/').split('?', 1)[0];
    if (path !== '/metrics' || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    // No actor, session, correlation id or path is ever a label (`metrics.ts`).
    const body = renderMetrics();
    res.writeHead(200, {
      'content-type': 'text/plain; version=0.0.4; charset=utf-8',
      'content-length': Buffer.byteLength(body),
    });
    res.end(body);
  });
  server.maxConnections = cfg.maxConnections;
  return server;
}

/** The server, configured but not listening. */
export function createBffServer(): http.Server {
  const server = http.createServer(
    {
      // Node enforces the request/header timeouts only on a sweep, so derive the sweep interval
      // from the tighter timeout.
      connectionsCheckingInterval: Math.max(
        1_000,
        Math.min(30_000, Math.floor(headersTimeout / 4)),
      ),
      // Time to receive a request (not to respond); see `cfg.requestTimeoutMs`.
      requestTimeout: cfg.requestTimeoutMs,
      // Must exceed any fronting load balancer's idle timeout, or reused connections race into
      // 502s.
      keepAliveTimeout: 120_000,
      headersTimeout,
    },
    createRequestListener(),
  );

  // A connection ceiling this process chooses; see `cfg.maxConnections`.
  server.maxConnections = cfg.maxConnections;

  return server;
}

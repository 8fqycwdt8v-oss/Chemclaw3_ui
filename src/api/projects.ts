/**
 * Projects (a person's own folders for conversations), read and written defensively.
 *
 * The service may not have `/projects` or `PATCH /sessions/{id}` yet. That is not an error: the
 * first read answers `absent`, the answer is remembered, and the projects UI stays hidden, because
 * folders kept only in this browser would be a lie when they are meant to follow the person to
 * another device. The shapes below are declared here, not generated, because the routes are not in
 * the pinned contract; they hold only what the UI reads and move to `shared/wire.ts` when the
 * contract is bumped. Like `activity.ts`, its routes are listed in `PROVISIONAL_ROUTES`
 * (`tests/clientRequests.ts`).
 */

import { config } from '../env.ts';
import { CSRF_HEADER, CSRF_VALUE } from '../../shared/auth.ts';
import { ABSENT_STATUSES } from './activity.ts';
import { tokenFrom, type TokenGetter } from './client.ts';

export interface Project {
  id: string;
  name: string;
  /** A name from `PROJECT_COLORS`; anything the service sends that is not one reads as the first. */
  color: ProjectColor;
  archived: boolean;
}

/** The six colours a project may carry; each is a token pair in `index.css`. */
export const PROJECT_COLORS = ['sky', 'teal', 'amber', 'rose', 'violet', 'slate'] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];

export const asProjectColor = (value: unknown): ProjectColor =>
  PROJECT_COLORS.find((name) => name === value) ?? PROJECT_COLORS[0];

/** `absent`: no such route (404, 405, 501). `failed`: the route exists and errored. */
export type ProjectsResult =
  { state: 'ok'; projects: Project[] } | { state: 'absent' } | { state: 'failed' };

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * Read a listing: a bare array or `{projects: [...]}`, an id under `id` or `project_id`, archived
 * as a flag or as a timestamp. `null` when the body is neither, so a proxy's HTML page is not "no
 * projects".
 */
export function readProjects(raw: unknown): Project[] | null {
  const rows: unknown =
    Array.isArray(raw) || typeof raw !== 'object' || raw === null
      ? raw
      : (raw as Record<string, unknown>).projects;
  if (!Array.isArray(rows)) return null;
  const projects: Project[] = [];
  for (const row of rows as unknown[]) {
    if (typeof row !== 'object' || row === null) continue;
    const r = row as Record<string, unknown>;
    const id = str(r.id) || str(r.project_id);
    const name = str(r.name).trim();
    if (!id || !name) continue;
    projects.push({
      id,
      name,
      color: asProjectColor(r.color),
      archived: r.archived === true || Boolean(str(r.archived_at)),
    });
  }
  // Rows that are all unreadable are some other listing (or a newer shape), not "no projects".
  return projects.length === 0 && rows.length > 0 ? null : projects;
}

/** How long a missing route is remembered, so a service without it is not asked on every mount. */
export const PROJECTS_RECHECK_MS = 5 * 60 * 1000;

let absentUntil = 0;

/** Forget that the route was missing (a sign-out, a test). */
export function resetProjectsProbe(): void {
  absentUntil = 0;
}

export async function request(
  auth: TokenGetter,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: unknown,
): Promise<Response> {
  const token = await tokenFrom(auth);
  return fetch(`${config.apiBase}${path}`, {
    method,
    cache: 'no-store',
    headers: {
      accept: 'application/json',
      [CSRF_HEADER]: CSRF_VALUE,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Ask for the person's projects. Never throws. */
export async function fetchProjects(
  auth: TokenGetter,
  now: number = Date.now(),
): Promise<ProjectsResult> {
  if (now < absentUntil) return { state: 'absent' };
  try {
    const res = await request(auth, 'GET', '/projects');
    if (ABSENT_STATUSES.has(res.status)) {
      absentUntil = now + PROJECTS_RECHECK_MS;
      return { state: 'absent' };
    }
    if (!res.ok) return { state: 'failed' };
    const projects = readProjects(await res.json());
    if (!projects) {
      absentUntil = now + PROJECTS_RECHECK_MS;
      return { state: 'absent' };
    }
    absentUntil = 0;
    return { state: 'ok', projects };
  } catch {
    return { state: 'failed' };
  }
}

/** A write's outcome. */
export type WriteResult<T> = { ok: true; value: T } | { ok: false; status: number };

/**
 * Change a session's own fields: its title (owner only) or this person's placement (`project_id`,
 * `null` to unfile), which is per person so a member can file a shared conversation.
 */
export async function patchSession(
  auth: TokenGetter,
  sessionId: string,
  patch: { title?: string; project_id?: string | null },
): Promise<WriteResult<null>> {
  try {
    const res = await request(auth, 'PATCH', `/sessions/${encodeURIComponent(sessionId)}`, patch);
    return res.ok ? { ok: true, value: null } : { ok: false, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** The placement a session summary carries, when the service sends one. */
export function projectIdOf(summary: object): string | null {
  const id = (summary as { project_id?: unknown }).project_id;
  return typeof id === 'string' && id ? id : null;
}
